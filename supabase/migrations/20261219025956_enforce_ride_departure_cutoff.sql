-- Enforce the same departure cutoff on direct inserts that the booking RPC already enforces.

CREATE OR REPLACE FUNCTION public.protect_ride_request_submission()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_driver_id uuid;
    v_ride_status public.ride_status;
    v_available_seats integer;
    v_departure_time timestamptz;
    v_price_per_seat numeric(10,2);
BEGIN
    IF TG_OP = 'INSERT' THEN
        SELECT driver_id, status, available_seats, price_per_seat, departure_time
        INTO v_driver_id, v_ride_status, v_available_seats, v_price_per_seat, v_departure_time
        FROM public.rides
        WHERE id = NEW.ride_id
        FOR SHARE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Invalid Ride: Referenced carpool ride does not exist.';
        END IF;

        IF v_ride_status != 'scheduled' THEN
            RAISE EXCEPTION 'Ride Closed: Cannot request seats on a ride that is not scheduled.';
        END IF;

        IF v_departure_time <= clock_timestamp() THEN
            RAISE EXCEPTION 'Ride Departed: Cannot book seats on a ride that has already departed.';
        END IF;

        IF auth.uid() IS NOT NULL AND NOT public.has_active_admin_session() THEN
            NEW.passenger_id := auth.uid();
        END IF;

        IF NEW.passenger_id = v_driver_id THEN
            RAISE EXCEPTION 'Invalid Request: Drivers cannot reserve seats on their own carpool rides.';
        END IF;

        IF NEW.seats_requested IS NULL OR NEW.seats_requested < 1 OR NEW.seats_requested > 8 THEN
            RAISE EXCEPTION 'Invalid Seats: Requested seats must be between 1 and 8.';
        END IF;

        IF NEW.seats_requested > v_available_seats THEN
            RAISE EXCEPTION 'Insufficient Seats: Only % seat(s) available on this ride.', v_available_seats;
        END IF;

        NEW.total_price := round(NEW.seats_requested * COALESCE(v_price_per_seat, 0.00), 2);
        NEW.status := 'pending';
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF (NEW.ride_id IS DISTINCT FROM OLD.ride_id) OR
           (NEW.passenger_id IS DISTINCT FROM OLD.passenger_id) OR
           (NEW.seats_requested IS DISTINCT FROM OLD.seats_requested) OR
           (NEW.total_price IS DISTINCT FROM OLD.total_price) THEN
            RAISE EXCEPTION 'Immutable Fields: Ride booking core parameters cannot be altered.';
        END IF;

        IF NEW.status IS DISTINCT FROM OLD.status THEN
            SELECT driver_id INTO v_driver_id
            FROM public.rides
            WHERE id = OLD.ride_id;

            IF OLD.status = 'pending' THEN
                IF NEW.status = 'accepted' THEN
                    IF current_setting('zenway.in_accept_ride_rpc', true) IS DISTINCT FROM 'true' THEN
                        RAISE EXCEPTION 'Direct acceptance not allowed: Ride requests must be accepted via accept_ride_request() to guarantee atomic seat reduction.';
                    END IF;
                ELSIF NEW.status = 'rejected' THEN
                    IF auth.uid() != v_driver_id AND NOT public.has_active_admin_session() THEN
                        RAISE EXCEPTION 'Access Denied: Only the driver can decline ride requests.';
                    END IF;
                ELSIF NEW.status = 'cancelled' THEN
                    IF current_setting('zenway.in_ride_cancel_trigger', true) IS DISTINCT FROM 'true'
                       AND auth.uid() != OLD.passenger_id
                       AND NOT public.has_active_admin_session() THEN
                        RAISE EXCEPTION 'Access Denied: Only the passenger can cancel a pending request.';
                    END IF;
                ELSE
                    RAISE EXCEPTION 'Invalid Transition: Pending requests can only transition to accepted, rejected, or cancelled.';
                END IF;
            ELSIF OLD.status = 'accepted' THEN
                IF NEW.status = 'cancelled' THEN
                    IF current_setting('zenway.in_ride_cancel_trigger', true) IS DISTINCT FROM 'true'
                       AND auth.uid() != OLD.passenger_id
                       AND auth.uid() != v_driver_id
                       AND NOT public.has_active_admin_session() THEN
                        RAISE EXCEPTION 'Access Denied: Only passenger or driver can cancel an accepted seat booking.';
                    END IF;
                ELSIF NEW.status = 'completed' THEN
                    IF current_setting('zenway.in_mutual_completion_rpc', true) = 'true' THEN
                        NULL;
                    ELSIF auth.uid() != v_driver_id AND NOT public.has_active_admin_session() THEN
                        RAISE EXCEPTION 'Access Denied: Only the driver can mark seat booking completed.';
                    END IF;
                ELSE
                    RAISE EXCEPTION 'Invalid Transition: Accepted seat bookings can only transition to completed or cancelled.';
                END IF;
            ELSIF OLD.status IN ('rejected', 'cancelled', 'completed') THEN
                RAISE EXCEPTION 'Terminal State: Cannot modify status of a completed, rejected, or cancelled seat request.';
            END IF;
        END IF;
    END IF;

    RETURN NEW;
END;
$$;
