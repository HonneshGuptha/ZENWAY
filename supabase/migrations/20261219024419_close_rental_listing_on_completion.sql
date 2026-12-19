-- Pause a vehicle after rental completion until its owner deliberately relists it.

CREATE OR REPLACE FUNCTION public.protect_rental_request_owner()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_actual_owner_id uuid;
    v_vehicle_status public.listing_status;
    v_hourly_rate numeric(10,2);
    v_daily_rate numeric(10,2);
    v_deposit_amount numeric(10,2);
    v_rate numeric(10,2);
    v_duration_hours integer;
BEGIN
    IF TG_OP = 'INSERT' THEN
        SELECT owner_id, status, hourly_rate, daily_rate, deposit_amount
        INTO v_actual_owner_id, v_vehicle_status, v_hourly_rate, v_daily_rate, v_deposit_amount
        FROM public.vehicles
        WHERE id = NEW.vehicle_id;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Invalid Vehicle: The referenced vehicle does not exist.';
        END IF;

        IF v_vehicle_status != 'available' THEN
            RAISE EXCEPTION 'Vehicle Unavailable: Cannot request a vehicle that is not currently listed as available.';
        END IF;

        IF auth.uid() IS NOT NULL AND NOT public.has_active_admin_session() THEN
            NEW.renter_id := auth.uid();
        END IF;

        NEW.owner_id := v_actual_owner_id;

        IF NEW.renter_id = NEW.owner_id THEN
            RAISE EXCEPTION 'Invalid Request: You cannot submit a rental booking for your own vehicle.';
        END IF;

        IF NEW.start_time IS NULL OR NEW.end_time IS NULL THEN
            RAISE EXCEPTION 'Invalid Schedule: Start and end times must be specified.';
        END IF;

        IF NEW.end_time <= NEW.start_time THEN
            RAISE EXCEPTION 'Invalid Schedule: Rental end time must be after start time.';
        END IF;

        v_duration_hours := ceil(extract(epoch from (NEW.end_time - NEW.start_time)) / 3600.0)::integer;
        IF v_duration_hours < 1 THEN
            v_duration_hours := 1;
        END IF;

        IF v_duration_hours > 720 THEN
            RAISE EXCEPTION 'Invalid Duration: Maximum rental duration is 30 days.';
        END IF;

        IF v_hourly_rate IS NOT NULL AND v_hourly_rate > 0 THEN
            v_rate := v_hourly_rate;
        ELSIF v_daily_rate IS NOT NULL AND v_daily_rate > 0 THEN
            v_rate := round(v_daily_rate / 24.0, 2);
        ELSE
            v_rate := 100.00;
        END IF;

        NEW.total_price := round(v_duration_hours * v_rate, 2);
        NEW.deposit_amount := COALESCE(v_deposit_amount, 0.00);
        NEW.status := 'pending';
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF (NEW.vehicle_id IS DISTINCT FROM OLD.vehicle_id) OR
           (NEW.renter_id IS DISTINCT FROM OLD.renter_id) OR
           (NEW.owner_id IS DISTINCT FROM OLD.owner_id) THEN
            RAISE EXCEPTION 'Immutable Fields: Vehicle, renter, and owner references cannot be modified.';
        END IF;

        IF OLD.status IN ('accepted', 'active', 'completed', 'rejected', 'cancelled') AND
           (NEW.start_time IS DISTINCT FROM OLD.start_time OR
            NEW.end_time IS DISTINCT FROM OLD.end_time OR
            NEW.total_price IS DISTINCT FROM OLD.total_price OR
            NEW.deposit_amount IS DISTINCT FROM OLD.deposit_amount) THEN
            RAISE EXCEPTION 'Immutable Fields: Cannot modify schedule or pricing on an accepted or completed rental.';
        END IF;

        IF NEW.status IS DISTINCT FROM OLD.status THEN
            IF NOT public.has_active_admin_session() THEN
                IF OLD.status = 'pending' THEN
                    IF NEW.status = 'accepted' THEN
                        IF current_setting('zenway.in_accept_rental_rpc', true) IS DISTINCT FROM 'true' THEN
                            RAISE EXCEPTION 'Direct acceptance not allowed: Rental requests must be accepted via accept_rental_request().';
                        END IF;
                        IF auth.uid() != OLD.owner_id THEN
                            RAISE EXCEPTION 'Access Denied: Only the vehicle owner can accept rental requests.';
                        END IF;
                    ELSIF NEW.status = 'rejected' THEN
                        IF auth.uid() != OLD.owner_id THEN
                            RAISE EXCEPTION 'Access Denied: Only the vehicle owner can reject rental requests.';
                        END IF;
                    ELSIF NEW.status = 'cancelled' THEN
                        IF auth.uid() != OLD.renter_id AND auth.uid() != OLD.owner_id THEN
                            RAISE EXCEPTION 'Access Denied: Only booking participants can cancel a pending rental.';
                        END IF;
                    ELSE
                        RAISE EXCEPTION 'Invalid Transition: Pending rentals can only transition to accepted, rejected, or cancelled.';
                    END IF;
                ELSIF OLD.status = 'accepted' THEN
                    IF NEW.status = 'active' THEN
                        IF auth.uid() != OLD.owner_id THEN
                            RAISE EXCEPTION 'Access Denied: Only the vehicle owner can confirm vehicle handoff to active.';
                        END IF;
                    ELSIF NEW.status = 'completed' THEN
                        IF current_setting('zenway.in_mutual_completion_rpc', true) IS DISTINCT FROM 'true' THEN
                            RAISE EXCEPTION 'Direct completion not allowed: Rental bookings must be mutually confirmed via confirm_mutual_completion().';
                        END IF;
                    ELSIF NEW.status = 'cancelled' THEN
                        IF auth.uid() != OLD.renter_id AND auth.uid() != OLD.owner_id THEN
                            RAISE EXCEPTION 'Access Denied: Only booking participants can cancel an accepted rental.';
                        END IF;
                    ELSE
                        RAISE EXCEPTION 'Invalid Transition: Accepted rentals can only transition to active, completed, or cancelled.';
                    END IF;
                ELSIF OLD.status = 'active' THEN
                    IF NEW.status = 'completed' THEN
                        IF current_setting('zenway.in_mutual_completion_rpc', true) IS DISTINCT FROM 'true' THEN
                            RAISE EXCEPTION 'Direct completion not allowed: Rental bookings must be mutually confirmed via confirm_mutual_completion().';
                        END IF;
                    ELSE
                        RAISE EXCEPTION 'Invalid Transition: Active rentals can only transition to completed.';
                    END IF;
                ELSIF OLD.status IN ('completed', 'rejected', 'cancelled') THEN
                    RAISE EXCEPTION 'Terminal State: Cannot modify status of a completed, rejected, or cancelled rental.';
                END IF;
            END IF;

            -- Completion closes the listing. Keep previously accepted bookings and their payments intact.
            IF OLD.status IN ('accepted', 'active') AND NEW.status = 'completed' THEN
                UPDATE public.vehicles
                SET status = 'paused', updated_at = now()
                WHERE id = NEW.vehicle_id
                  AND status = 'available'
                  AND COALESCE(admin_moderated, false) = false;
            ELSIF OLD.status IN ('accepted', 'active') AND NEW.status = 'cancelled' THEN
                -- Cancellation retains the existing availability rules.
                UPDATE public.vehicles
                SET status = 'available', updated_at = now()
                WHERE id = NEW.vehicle_id
                  AND COALESCE(admin_moderated, false) = false
                  AND status NOT IN ('paused', 'archived')
                  AND NOT EXISTS (
                      SELECT 1 FROM public.rental_requests rr
                      WHERE rr.vehicle_id = NEW.vehicle_id
                        AND rr.id != NEW.id
                        AND rr.status IN ('accepted', 'active')
                  );
            END IF;
        END IF;
    END IF;

    RETURN NEW;
END;
$$;
