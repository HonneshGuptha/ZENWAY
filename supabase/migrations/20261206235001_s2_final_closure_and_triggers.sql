-- ============================================================================
-- ZENWAY Migration: 20261206235001_s2_final_closure_and_triggers.sql
-- Description: Final S2 closure for F2, F3, F4, F5, and F6:
--   F2: Cancelling a pending rental (or any rental when another accepted/active
--       rental occupies the vehicle) must NOT release the vehicle to 'available'.
--   F3: Reconcile active rental cancellation rules between
--       cancel_transaction_with_reason() and protect_rental_request_owner()
--       (ordinary participants cancel pending/accepted; elevated admins can
--       also cancel active).
--   F4: Close direct-write bypass on rental_requests acceptance via
--       zenway.in_accept_rental_rpc GUC in accept_rental_request() and
--       protect_rental_request_owner().
--   F5: Enforce ux_student_verifications_active_id_number unconditionally
--       (fails loudly if duplicates exist rather than silent warning).
--   F6: Reject expired rental requests (end_time <= now()) in
--       accept_rental_request() while preserving future non-overlapping slots.
-- ============================================================================

-- F1/Privilege Symmetry: Lock trigger-only notification functions from direct EXECUTE
REVOKE ALL ON FUNCTION public.notify_exchange_on_insert() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notify_exchange_on_update() FROM PUBLIC, anon, authenticated;

-- F5: Unconditional enforcement of active student ID uniqueness index
CREATE UNIQUE INDEX IF NOT EXISTS ux_student_verifications_active_id_number
    ON public.student_verifications (upper(trim(student_id_number)))
    WHERE status IN ('pending', 'approved');

-- F2 + F3: Reconcile cancel_transaction_with_reason()
CREATE OR REPLACE FUNCTION public.cancel_transaction_with_reason(
    p_service text,
    p_request_id uuid,
    p_reason text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_caller_id uuid := auth.uid();
    v_is_elevated_admin boolean := public.has_active_admin_session();
    v_service text := lower(trim(COALESCE(p_service, '')));
    v_rent RECORD;
    v_ride RECORD;
    v_carry RECORD;
    v_veh RECORD;
BEGIN
    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF v_service = 'rent' THEN
        SELECT id, vehicle_id, renter_id, owner_id, status
        INTO v_rent
        FROM public.rental_requests
        WHERE id = p_request_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Rental request not found.';
        END IF;

        IF NOT v_is_elevated_admin AND v_caller_id NOT IN (v_rent.renter_id, v_rent.owner_id) THEN
            RAISE EXCEPTION 'Not authorized to cancel this rental.';
        END IF;

        IF v_rent.status = 'cancelled' THEN
            RAISE EXCEPTION 'Rental request is already cancelled.';
        END IF;

        IF v_is_elevated_admin THEN
            IF v_rent.status NOT IN ('pending', 'accepted', 'active') THEN
                RAISE EXCEPTION 'Cannot cancel rental request in % status.', v_rent.status;
            END IF;
        ELSE
            IF v_rent.status NOT IN ('pending', 'accepted') THEN
                RAISE EXCEPTION 'Cannot cancel rental request in % status. Active rentals must be completed or escalated to administration.', v_rent.status;
            END IF;
        END IF;

        UPDATE public.rental_requests
        SET status = 'cancelled',
            cancellation_reason = p_reason,
            updated_at = now()
        WHERE id = p_request_id;

        IF v_rent.status IN ('accepted', 'active') THEN
            SELECT id, status, admin_moderated INTO v_veh
            FROM public.vehicles
            WHERE id = v_rent.vehicle_id
            FOR UPDATE;

            IF FOUND
               AND v_veh.status NOT IN ('paused', 'archived')
               AND v_veh.admin_moderated = false
               AND NOT EXISTS (
                   SELECT 1 FROM public.rental_requests rr
                   WHERE rr.vehicle_id = v_rent.vehicle_id
                     AND rr.id != p_request_id
                     AND rr.status IN ('accepted', 'active')
               ) THEN
                UPDATE public.vehicles
                SET status = 'available', updated_at = now()
                WHERE id = v_veh.id;
            END IF;
        END IF;

    ELSIF v_service = 'ride' THEN
        SELECT rq.id, rq.ride_id, rq.passenger_id, rq.seats_requested, rq.status, r.driver_id
        INTO v_ride
        FROM public.ride_requests rq
        JOIN public.rides r ON r.id = rq.ride_id
        WHERE rq.id = p_request_id
        FOR UPDATE OF rq, r;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Ride request not found.';
        END IF;

        IF NOT v_is_elevated_admin AND v_caller_id NOT IN (v_ride.passenger_id, v_ride.driver_id) THEN
            RAISE EXCEPTION 'Not authorized to cancel this ride request.';
        END IF;

        IF v_ride.status = 'cancelled' THEN
            RAISE EXCEPTION 'Ride request is already cancelled.';
        END IF;

        IF v_ride.status NOT IN ('pending', 'accepted') THEN
            RAISE EXCEPTION 'Cannot cancel ride request in % status.', v_ride.status;
        END IF;

        UPDATE public.ride_requests
        SET status = 'cancelled',
            cancellation_reason = p_reason,
            updated_at = now()
        WHERE id = p_request_id;

        -- Seat restoration on accepted->cancelled is handled atomically by AFTER UPDATE trigger on_ride_request_cancelled().

    ELSIF v_service = 'carry' THEN
        SELECT id, requester_id, assigned_carrier_id, status
        INTO v_carry
        FROM public.carry_requests
        WHERE id = p_request_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Carry request not found.';
        END IF;

        IF NOT v_is_elevated_admin AND v_caller_id != v_carry.requester_id
           AND (v_carry.assigned_carrier_id IS NULL OR v_caller_id != v_carry.assigned_carrier_id) THEN
            RAISE EXCEPTION 'Not authorized to cancel this carry request.';
        END IF;

        IF v_carry.status = 'cancelled' THEN
            RAISE EXCEPTION 'Carry request is already cancelled.';
        END IF;

        IF v_carry.status NOT IN ('open', 'accepted', 'in_transit') THEN
            RAISE EXCEPTION 'Cannot cancel carry request in % status.', v_carry.status;
        END IF;

        PERFORM set_config('zenway.in_cancel_transaction_rpc', 'true', true);

        UPDATE public.carry_requests
        SET status = 'cancelled',
            cancellation_reason = p_reason,
            updated_at = now()
        WHERE id = p_request_id;

        UPDATE public.carry_offers
        SET status = 'cancelled',
            updated_at = now()
        WHERE request_id = p_request_id
          AND status IN ('pending', 'accepted');
    ELSE
        RAISE EXCEPTION 'Invalid service type: %', COALESCE(p_service, '<null>');
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.audit_logs
        WHERE target_entity = v_service
          AND target_id = p_request_id
          AND action = 'TRANSACTION_CANCELLED'
    ) THEN
        INSERT INTO public.audit_logs (
            actor_id,
            action,
            target_entity,
            target_id,
            details
        ) VALUES (
            v_caller_id,
            'TRANSACTION_CANCELLED',
            v_service,
            p_request_id,
            jsonb_build_object('reason', left(trim(COALESCE(p_reason, '')), 1000))
        );
    END IF;

    RETURN true;
END;
$$;

-- F4 + F6: Harden accept_rental_request() with GUC + expired schedule rejection
CREATE OR REPLACE FUNCTION public.accept_rental_request(p_request_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_vehicle_id uuid;
    v_renter_id uuid;
    v_start_time timestamptz;
    v_end_time timestamptz;
    v_owner_id uuid;
    v_veh RECORD;
    v_renter_dl RECORD;
    v_conflicting_rec RECORD;
    v_end_ist_date date;
BEGIN
    PERFORM set_config('zenway.in_accept_rental_rpc', 'true', true);

    IF NOT public.has_active_admin_session() AND NOT public.is_profile_complete(auth.uid()) THEN
        RAISE EXCEPTION 'Incomplete profile: You must complete your university and phone number before accepting rentals.';
    END IF;

    SELECT vehicle_id, renter_id, start_time, end_time, owner_id
    INTO v_vehicle_id, v_renter_id, v_start_time, v_end_time, v_owner_id
    FROM public.rental_requests
    WHERE id = p_request_id AND status = 'pending'
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Rental request not found or not in pending state.';
    END IF;

    IF v_owner_id != auth.uid() AND NOT public.has_active_admin_session() THEN
        RAISE EXCEPTION 'Unauthorized: Only the vehicle owner can accept rental requests.';
    END IF;

    IF v_renter_id = v_owner_id THEN
        RAISE EXCEPTION 'Invalid Booking: Self-rental is prohibited.';
    END IF;

    IF v_start_time IS NULL OR v_end_time IS NULL OR v_end_time <= v_start_time THEN
        RAISE EXCEPTION 'Invalid Schedule: Rental end time must be after start time.';
    END IF;

    IF v_end_time <= now() THEN
        RAISE EXCEPTION 'Schedule Expired: Cannot accept a rental request whose end time has already passed.';
    END IF;

    SELECT id, title, status, admin_moderated, type, document_verification_status, grandfather_expires_at, ev_speed_class, ev_exemption_verified, transmission_type
    INTO v_veh
    FROM public.vehicles
    WHERE id = v_vehicle_id
    FOR UPDATE;

    IF NOT FOUND OR v_veh.status != 'available' OR v_veh.admin_moderated = true THEN
        RAISE EXCEPTION 'Cannot accept: Vehicle is no longer available or has been moderated.';
    END IF;

    IF v_veh.type = 'bicycle' THEN
        IF v_veh.document_verification_status IS DISTINCT FROM 'approved' THEN
            RAISE EXCEPTION 'Vehicle Verification Required: Bicycle classification must be approved.';
        END IF;
    ELSIF v_veh.document_verification_status IS DISTINCT FROM 'approved'
       AND NOT COALESCE(v_veh.document_verification_status = 'legacy_grandfathered' AND v_veh.grandfather_expires_at > v_end_time, false) THEN
        RAISE EXCEPTION 'Vehicle Verification Required: Vehicle documents or grandfather grace period do not cover this rental.';
    END IF;

    v_end_ist_date := (v_end_time AT TIME ZONE 'Asia/Kolkata')::date;
    IF v_veh.type = 'bicycle' THEN
        NULL;
    ELSIF v_veh.type = 'e_scooter' AND v_veh.ev_speed_class = 'low_speed_exempt' AND v_veh.ev_exemption_verified = true THEN
        NULL;
    ELSIF v_veh.type = 'e_scooter' AND v_veh.ev_speed_class = 'high_speed_registered' THEN
        RAISE EXCEPTION 'Policy Blocked: High-speed registered e-scooter rentals are temporarily blocked pending institutional licence category policy approval.';
    ELSIF v_veh.type = 'e_scooter' THEN
        RAISE EXCEPTION 'Eligibility Blocked: E-scooter speed classification is unverified or non-exempt.';
    ELSIF v_veh.type IN ('car', 'motorcycle') THEN
        SELECT * INTO v_renter_dl
        FROM public.renter_driving_licences
        WHERE user_id = v_renter_id AND is_current = true
        FOR SHARE;

        IF NOT FOUND OR v_renter_dl.status IS DISTINCT FROM 'approved' THEN
            RAISE EXCEPTION 'Licence Required: Renter does not hold an approved driving licence.';
        END IF;

        IF v_renter_dl.expiry_date IS NULL OR v_renter_dl.expiry_date < v_end_ist_date THEN
            RAISE EXCEPTION 'Licence Expired: Renter driving licence expires before the rental end date (%).', v_end_ist_date;
        END IF;

        IF v_veh.type = 'car' THEN
            IF ('LMV' = ANY(v_renter_dl.licence_categories)) IS NOT TRUE THEN
                RAISE EXCEPTION 'Category Mismatch: Car rental requires an LMV driving licence endorsement.';
            END IF;
        ELSIF v_veh.type = 'motorcycle' AND v_veh.transmission_type = 'gearless' THEN
            IF ('MCWOG' = ANY(v_renter_dl.licence_categories) OR 'MCWG' = ANY(v_renter_dl.licence_categories)) IS NOT TRUE THEN
                RAISE EXCEPTION 'Category Mismatch: Gearless motorcycle requires MCWOG or MCWG endorsement.';
            END IF;
        ELSIF v_veh.type = 'motorcycle' THEN
            IF ('MCWG' = ANY(v_renter_dl.licence_categories)) IS NOT TRUE THEN
                RAISE EXCEPTION 'Category Mismatch: Geared motorcycle requires MCWG endorsement (MCWOG does not cover geared motorcycles).';
            END IF;
        END IF;
    ELSE
        RAISE EXCEPTION 'Eligibility Blocked: Unknown or unverified vehicle classification: %', v_veh.type;
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.rental_requests
        WHERE vehicle_id = v_vehicle_id
          AND status IN ('accepted', 'active')
          AND tstzrange(start_time, end_time, '[)') && tstzrange(v_start_time, v_end_time, '[)')
          AND id != p_request_id
    ) THEN
        RAISE EXCEPTION 'Cannot accept: An accepted or active rental already occupies this time window.';
    END IF;

    UPDATE public.rental_requests
    SET status = 'accepted',
        updated_at = now()
    WHERE id = p_request_id;

    FOR v_conflicting_rec IN
        SELECT id, renter_id
        FROM public.rental_requests
        WHERE vehicle_id = v_vehicle_id
          AND status = 'pending'
          AND id != p_request_id
          AND tstzrange(start_time, end_time, '[)') && tstzrange(v_start_time, v_end_time, '[)')
        FOR UPDATE
    LOOP
        UPDATE public.rental_requests
        SET status = 'rejected',
            owner_notes = 'Automatically rejected: Vehicle booked by another student for overlapping time.',
            updated_at = now()
        WHERE id = v_conflicting_rec.id;

        INSERT INTO public.notifications (user_id, actor_id, type, title, message, data)
        VALUES (
            v_conflicting_rec.renter_id,
            auth.uid(),
            'rental_request_rejected',
            'Rental Request Unavailable',
            'Your rental request for "' || v_veh.title || '" was declined because another reservation was approved.',
            jsonb_build_object('rental_request_id', v_conflicting_rec.id, 'vehicle_id', v_vehicle_id)
        );
    END LOOP;

    INSERT INTO public.notifications (user_id, actor_id, type, title, message, data)
    VALUES (
        v_renter_id,
        auth.uid(),
        'rental_request_accepted',
        'Rental Request Approved!',
        'Your booking for "' || v_veh.title || '" has been accepted! Coordinate handoff via confirmed contact details.',
        jsonb_build_object('rental_request_id', p_request_id, 'vehicle_id', v_vehicle_id)
    );
END;
$$;

-- F2 + F3 + F4: Harden protect_rental_request_owner()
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

            -- Free vehicle only when an accepted/active booking ends AND no other accepted/active booking occupies the vehicle
            IF OLD.status IN ('accepted', 'active') AND NEW.status IN ('completed', 'cancelled') THEN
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
