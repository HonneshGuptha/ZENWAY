-- ============================================================================
-- ZENWAY Migration: 20261129000001_phase_b2_ride_mutual_completion_and_payment_flow.sql
-- Description: Phase B2 — Authoritative RIDE Mutual Completion & Payment Flow
--              1. Support 'completed' value in ride_request_status enum.
--              2. Authoritative two-step mutual completion RPC (confirm_mutual_completion) for RIDE
--                 with participant identity, state invariants, row locking, and idempotency.
--              3. Authoritative server-side payment reporting gate (report_payment_sent) for RIDE
--                 requiring full completion before accepting payment reports.
--              4. Driver payment receipt confirmation RPC (confirm_payment_received) for RIDE.
--              5. Preserve RENT and CARRY logic and Phase B1 rules intact.
-- Status: PENDING APPROVAL (Authored in migrations sequence; local use only)
-- ============================================================================

-- 1. Ensure 'completed' exists in ride_request_status enum
DO $$
BEGIN
    ALTER TYPE public.ride_request_status ADD VALUE IF NOT EXISTS 'completed';
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

-- Ensure notification types exist for settlement events
DO $$
BEGIN
    ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'payment_reported';
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

DO $$
BEGIN
    ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'payment_settled';
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;


-- ============================================================================
-- 2. Authoritative Two-Step Mutual Completion RPC: confirm_mutual_completion
-- ============================================================================
CREATE OR REPLACE FUNCTION public.confirm_mutual_completion(
    p_service text,
    p_request_id uuid
)
RETURNS jsonb AS $$
DECLARE
    v_caller_id uuid;
    v_is_fully_completed boolean := false;
    v_rec RECORD;
    v_ride_rec RECORD;
    v_new_passenger_confirmed_at timestamptz;
    v_new_driver_confirmed_at timestamptz;
BEGIN
    v_caller_id := auth.uid();
    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    -- ==========================================
    -- RENT MODULE (PRESERVED INTACT)
    -- ==========================================
    IF p_service = 'rent' THEN
        SELECT renter_id, owner_id, renter_confirmed_at, owner_confirmed_at, vehicle_id
        INTO v_rec
        FROM public.rental_requests
        WHERE id = p_request_id;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Rental request not found.';
        END IF;

        IF v_caller_id != v_rec.renter_id AND v_caller_id != v_rec.owner_id AND NOT public.is_admin() THEN
            RAISE EXCEPTION 'Unauthorized: Only booking participants can confirm completion.';
        END IF;

        -- If caller is the owner (payee)
        IF v_caller_id = v_rec.owner_id OR public.is_admin() THEN
            UPDATE public.rental_requests
            SET owner_confirmed_at = COALESCE(owner_confirmed_at, now()),
                payment_status = 'settled',
                status = 'completed',
                updated_at = now()
            WHERE id = p_request_id;

            UPDATE public.vehicles
            SET status = 'available', updated_at = now()
            WHERE id = v_rec.vehicle_id;

            v_is_fully_completed := true;
        -- If caller is the renter (payer)
        ELSE
            UPDATE public.rental_requests
            SET renter_confirmed_at = COALESCE(renter_confirmed_at, now()),
                payment_status = CASE WHEN owner_confirmed_at IS NOT NULL THEN 'settled' ELSE 'reported_paid' END,
                status = CASE WHEN owner_confirmed_at IS NOT NULL THEN 'completed'::public.rental_request_status ELSE status END,
                updated_at = now()
            WHERE id = p_request_id;

            IF v_rec.owner_confirmed_at IS NOT NULL THEN
                UPDATE public.vehicles
                SET status = 'available', updated_at = now()
                WHERE id = v_rec.vehicle_id;
                v_is_fully_completed := true;
            END IF;
        END IF;

    -- ==========================================
    -- RIDE MODULE (PHASE B2 MUTUAL COMPLETION)
    -- ==========================================
    ELSIF p_service = 'ride' THEN
        -- 0. Set local transaction flag to permit status transition in trigger
        PERFORM set_config('zenway.in_mutual_completion_rpc', 'true', true);

        -- 1. Concurrency control: Lock ride_requests row for update
        SELECT rq.id, rq.ride_id, rq.passenger_id, rq.status, rq.seats_requested, rq.total_price,
               rq.passenger_confirmed_at, rq.driver_confirmed_at, rq.payment_status,
               r.driver_id, r.price_per_seat
        INTO v_ride_rec
        FROM public.ride_requests rq
        JOIN public.rides r ON r.id = rq.ride_id
        WHERE rq.id = p_request_id
        FOR UPDATE OF rq;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Ride request not found.';
        END IF;

        -- 2. Participant identity enforcement (strictly participants only; non-participant admins rejected)
        IF v_caller_id != v_ride_rec.passenger_id AND v_caller_id != v_ride_rec.driver_id THEN
            RAISE EXCEPTION 'Unauthorized: Only ride participants can confirm completion.';
        END IF;

        -- 3. Invariant: Cancelled bookings must remain cancelled
        IF v_ride_rec.status = 'cancelled' THEN
            RAISE EXCEPTION 'Cannot confirm completion: Ride booking has been cancelled.';
        END IF;

        -- 4. Invariant: Only accepted or already completed bookings can be confirmed
        IF v_ride_rec.status NOT IN ('accepted', 'completed') THEN
            RAISE EXCEPTION 'Cannot confirm completion: Ride booking is in % status.', v_ride_rec.status;
        END IF;

        -- 5. Derive caller role and assign confirmation timestamp idempotently
        -- A participant who is also an admin confirms only for their own role
        IF v_caller_id = v_ride_rec.passenger_id THEN
            v_new_passenger_confirmed_at := COALESCE(v_ride_rec.passenger_confirmed_at, now());
            v_new_driver_confirmed_at := v_ride_rec.driver_confirmed_at;
        ELSIF v_caller_id = v_ride_rec.driver_id THEN
            v_new_driver_confirmed_at := COALESCE(v_ride_rec.driver_confirmed_at, now());
            v_new_passenger_confirmed_at := v_ride_rec.passenger_confirmed_at;
        ELSE
            RAISE EXCEPTION 'Unauthorized: Only ride participants can confirm completion.';
        END IF;

        -- 6. Check if both participants have confirmed
        v_is_fully_completed := (v_new_passenger_confirmed_at IS NOT NULL AND v_new_driver_confirmed_at IS NOT NULL);

        IF v_is_fully_completed THEN
            -- Second confirmation completes the trip
            UPDATE public.ride_requests
            SET passenger_confirmed_at = v_new_passenger_confirmed_at,
                driver_confirmed_at = v_new_driver_confirmed_at,
                status = 'completed'::public.ride_request_status,
                payment_status = CASE 
                    WHEN COALESCE(v_ride_rec.total_price, 0) <= 0 THEN 'settled'
                    ELSE payment_status
                END,
                updated_at = now()
            WHERE id = p_request_id;

            -- In-app notifications for both participants on trip completion (deduplicated: only on initial transition)
            IF v_ride_rec.status IS DISTINCT FROM 'completed' THEN
                INSERT INTO public.notifications (user_id, type, title, message, data)
                VALUES 
                (
                    v_ride_rec.passenger_id,
                    'system_announcement',
                    'Ride Trip Completed!',
                    'Both driver and passenger have confirmed completion. Your trip is finalized.',
                    jsonb_build_object('ride_request_id', p_request_id)
                ),
                (
                    v_ride_rec.driver_id,
                    'system_announcement',
                    'Ride Trip Completed!',
                    'Both driver and passenger have confirmed completion. Your trip is finalized.',
                    jsonb_build_object('ride_request_id', p_request_id)
                );
            END IF;
        ELSE
            -- First confirmation: records role timestamp, booking remains 'accepted' awaiting peer
            UPDATE public.ride_requests
            SET passenger_confirmed_at = v_new_passenger_confirmed_at,
                driver_confirmed_at = v_new_driver_confirmed_at,
                updated_at = now()
            WHERE id = p_request_id;

            -- Notify peer awaiting confirmation (deduplicated: only on initial confirmation for caller's role)
            IF v_caller_id = v_ride_rec.passenger_id THEN
                IF v_ride_rec.passenger_confirmed_at IS NULL THEN
                    INSERT INTO public.notifications (user_id, type, title, message, data)
                    VALUES (
                        v_ride_rec.driver_id,
                        'system_announcement',
                        'Passenger Confirmed Completion',
                        'Your passenger confirmed drop-off. Please confirm completion to finalize the ride.',
                        jsonb_build_object('ride_request_id', p_request_id)
                    );
                END IF;
            ELSE
                IF v_ride_rec.driver_confirmed_at IS NULL THEN
                    INSERT INTO public.notifications (user_id, type, title, message, data)
                    VALUES (
                        v_ride_rec.passenger_id,
                        'system_announcement',
                        'Driver Confirmed Drop-off',
                        'Your driver confirmed drop-off. Please confirm completion to finalize the ride.',
                        jsonb_build_object('ride_request_id', p_request_id)
                    );
                END IF;
            END IF;
        END IF;

        RETURN jsonb_build_object(
            'success', true,
            'fully_completed', v_is_fully_completed,
            'service', p_service,
            'request_id', p_request_id,
            'passenger_confirmed', (v_new_passenger_confirmed_at IS NOT NULL),
            'driver_confirmed', (v_new_driver_confirmed_at IS NOT NULL),
            'status', CASE WHEN v_is_fully_completed THEN 'completed' ELSE v_ride_rec.status END
        );

    -- ==========================================
    -- CARRY MODULE (PRESERVED INTACT)
    -- ==========================================
    ELSIF p_service = 'carry' THEN
        SELECT requester_id, assigned_carrier_id, requester_confirmed_at, carrier_confirmed_at
        INTO v_rec
        FROM public.carry_requests
        WHERE id = p_request_id;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Carry request not found.';
        END IF;

        IF v_caller_id != v_rec.requester_id AND v_caller_id != v_rec.assigned_carrier_id AND NOT public.is_admin() THEN
            RAISE EXCEPTION 'Unauthorized: Only carry participants can confirm completion.';
        END IF;

        -- If caller is carrier (payee)
        IF v_caller_id = v_rec.assigned_carrier_id OR public.is_admin() THEN
            UPDATE public.carry_requests
            SET carrier_confirmed_at = COALESCE(carrier_confirmed_at, now()),
                payment_status = 'settled',
                status = 'delivered',
                updated_at = now()
            WHERE id = p_request_id;

            v_is_fully_completed := true;
        -- If caller is requester (payer)
        ELSE
            UPDATE public.carry_requests
            SET requester_confirmed_at = COALESCE(requester_confirmed_at, now()),
                payment_status = CASE WHEN carrier_confirmed_at IS NOT NULL THEN 'settled' ELSE 'reported_paid' END,
                status = CASE WHEN carrier_confirmed_at IS NOT NULL THEN 'delivered'::public.carry_request_status ELSE status END,
                updated_at = now()
            WHERE id = p_request_id;

            IF v_rec.carrier_confirmed_at IS NOT NULL THEN
                v_is_fully_completed := true;
            END IF;
        END IF;

    ELSE
        RAISE EXCEPTION 'Invalid service: %', p_service;
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'fully_completed', v_is_fully_completed,
        'service', p_service,
        'request_id', p_request_id
    );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE EXECUTE ON FUNCTION public.confirm_mutual_completion(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_mutual_completion(text, uuid) TO authenticated, service_role;


-- ============================================================================
-- 3. Authoritative Server-Side Payment Reporting Gate: report_payment_sent
-- ============================================================================
CREATE OR REPLACE FUNCTION public.report_payment_sent(
    p_service text,
    p_request_id uuid,
    p_utr_reference text DEFAULT NULL
)
RETURNS boolean AS $$
DECLARE
    v_caller_id uuid;
    v_clean_ref text;
    v_ride_rec RECORD;
BEGIN
    v_caller_id := auth.uid();
    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Authentication Required: Please sign in to report payment.';
    END IF;

    v_clean_ref := NULLIF(trim(p_utr_reference), '');

    -- ==========================================
    -- RENT MODULE (PRESERVED INTACT)
    -- ==========================================
    IF p_service = 'rent' THEN
        IF NOT EXISTS (SELECT 1 FROM public.rental_requests WHERE id = p_request_id AND renter_id = v_caller_id) THEN
            RAISE EXCEPTION 'Access Denied: Only the renter can report payment sent.';
        END IF;

        UPDATE public.rental_requests
        SET payment_status = 'reported_paid',
            renter_confirmed_at = now(),
            payment_arrangement = CASE WHEN v_clean_ref IS NOT NULL THEN 'UPI_REF:' || v_clean_ref ELSE payment_arrangement END,
            updated_at = now()
        WHERE id = p_request_id AND renter_id = v_caller_id;

        INSERT INTO public.notifications (user_id, type, title, message, data)
        SELECT 
            owner_id,
            'payment_reported',
            'Payment Reported by Renter',
            'Renter reported sending UPI payment for your rental. Please verify receipt upon handoff.',
            jsonb_build_object('rental_request_id', p_request_id, 'ref', v_clean_ref)
        FROM public.rental_requests WHERE id = p_request_id;

    -- ==========================================
    -- RIDE MODULE (PHASE B2 PAYMENT REPORTING GATE)
    -- ==========================================
    ELSIF p_service = 'ride' THEN
        SELECT rq.id, rq.passenger_id, rq.status, rq.passenger_confirmed_at, rq.driver_confirmed_at,
               rq.total_price, rq.seats_requested, rq.payment_status, r.driver_id, r.price_per_seat
        INTO v_ride_rec
        FROM public.ride_requests rq
        JOIN public.rides r ON r.id = rq.ride_id
        WHERE rq.id = p_request_id;

        IF NOT FOUND OR v_ride_rec.passenger_id != v_caller_id THEN
            RAISE EXCEPTION 'Access Denied: Only the passenger can report payment sent.';
        END IF;

        -- Server-side rule: Payment reporting is strictly rejected before completion
        IF v_ride_rec.status != 'completed' OR v_ride_rec.passenger_confirmed_at IS NULL OR v_ride_rec.driver_confirmed_at IS NULL THEN
            RAISE EXCEPTION 'Invalid State: Payment can only be reported after ride completion is confirmed by both participants.';
        END IF;

        -- Rejects payment report if ride requires no payment (free ride)
        IF COALESCE(v_ride_rec.total_price, 0) <= 0 THEN
            RAISE EXCEPTION 'Invalid Request: This ride is free and requires no payment.';
        END IF;

        -- Rejects duplicate reporting if already settled
        IF v_ride_rec.payment_status = 'settled' THEN
            RAISE EXCEPTION 'Payment is already settled for this ride.';
        END IF;

        -- Update payment status without overwriting completion timestamps
        UPDATE public.ride_requests
        SET payment_status = 'reported_paid',
            payment_arrangement = CASE WHEN v_clean_ref IS NOT NULL THEN 'UPI_REF:' || v_clean_ref ELSE payment_arrangement END,
            updated_at = now()
        WHERE id = p_request_id AND passenger_id = v_caller_id;

        -- Notify ride driver (deduplicated: only on initial payment report transition)
        IF v_ride_rec.payment_status IS DISTINCT FROM 'reported_paid' THEN
            INSERT INTO public.notifications (user_id, type, title, message, data)
            VALUES (
                v_ride_rec.driver_id,
                'payment_reported',
                'Payment Reported by Passenger',
                'A passenger reported sending UPI payment for their seat. Please verify receipt.',
                jsonb_build_object('ride_request_id', p_request_id, 'ref', v_clean_ref)
            );
        END IF;

    -- ==========================================
    -- CARRY MODULE (PRESERVED INTACT)
    -- ==========================================
    ELSIF p_service = 'carry' THEN
        IF NOT EXISTS (SELECT 1 FROM public.carry_requests WHERE id = p_request_id AND requester_id = v_caller_id) THEN
            RAISE EXCEPTION 'Access Denied: Only the package requester can report payment sent.';
        END IF;

        UPDATE public.carry_requests
        SET payment_status = 'reported_paid',
            requester_confirmed_at = now(),
            payment_arrangement = CASE WHEN v_clean_ref IS NOT NULL THEN 'UPI_REF:' || v_clean_ref ELSE payment_arrangement END,
            updated_at = now()
        WHERE id = p_request_id AND requester_id = v_caller_id;

        INSERT INTO public.notifications (user_id, type, title, message, data)
        SELECT 
            assigned_carrier_id,
            'payment_reported',
            'Delivery Payment Reported',
            'Package sender reported sending UPI payment. Please verify receipt upon handoff.',
            jsonb_build_object('carry_request_id', p_request_id, 'ref', v_clean_ref)
        FROM public.carry_requests WHERE id = p_request_id AND assigned_carrier_id IS NOT NULL;

    ELSE
        RAISE EXCEPTION 'Invalid Service: %', p_service;
    END IF;

    RETURN true;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE EXECUTE ON FUNCTION public.report_payment_sent(text, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.report_payment_sent(text, uuid, text) TO authenticated, service_role;


-- ============================================================================
-- 4. Driver Payment Receipt Confirmation RPC: confirm_payment_received
-- ============================================================================
CREATE OR REPLACE FUNCTION public.confirm_payment_received(
    p_request_id uuid,
    p_service text DEFAULT 'ride'
)
RETURNS boolean AS $$
DECLARE
    v_caller_id uuid;
    v_driver_id uuid;
    v_passenger_id uuid;
    v_ride_status public.ride_request_status;
    v_total_price numeric;
    v_price_per_seat numeric;
    v_seats_requested integer;
    v_current_payment_status text;
BEGIN
    v_caller_id := auth.uid();
    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF p_service = 'ride' THEN
        -- Concurrency control: Lock ride_requests row for update
        SELECT r.driver_id, r.price_per_seat, rq.passenger_id, rq.status, rq.total_price, rq.seats_requested, rq.payment_status
        INTO v_driver_id, v_price_per_seat, v_passenger_id, v_ride_status, v_total_price, v_seats_requested, v_current_payment_status
        FROM public.ride_requests rq
        JOIN public.rides r ON r.id = rq.ride_id
        WHERE rq.id = p_request_id
        FOR UPDATE OF rq;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Ride request not found.';
        END IF;

        -- Strictly the driver can confirm receipt (non-participant admin rejected)
        IF v_caller_id != v_driver_id THEN
            RAISE EXCEPTION 'Access Denied: Only the ride driver can confirm payment receipt.';
        END IF;

        -- Gated on persisted completed status
        IF v_ride_status != 'completed' THEN
            RAISE EXCEPTION 'Invalid State: Payment receipt can only be confirmed for completed rides.';
        END IF;

        -- Free rides do not require payment receipt
        IF COALESCE(v_total_price, 0) <= 0 THEN
            RAISE EXCEPTION 'Invalid Request: This ride is free and requires no payment receipt.';
        END IF;

        -- Existing receipt policy: driver confirms receipt after passenger reports payment sent
        IF v_current_payment_status NOT IN ('reported_paid', 'settled') THEN
            RAISE EXCEPTION 'Invalid State: Payment receipt can only be confirmed after passenger reports payment sent.';
        END IF;

        -- Idempotent check: if already settled, return true without emitting duplicate notifications
        IF v_current_payment_status = 'settled' THEN
            RETURN true;
        END IF;

        UPDATE public.ride_requests
        SET payment_status = 'settled',
            updated_at = now()
        WHERE id = p_request_id;

        -- Notify passenger that driver confirmed payment receipt (emitted only on actual state transition)
        INSERT INTO public.notifications (user_id, type, title, message, data)
        VALUES (
            v_passenger_id,
            'payment_settled',
            'Payment Confirmed by Driver',
            'Your driver has confirmed receipt of your payment. Transaction complete!',
            jsonb_build_object('ride_request_id', p_request_id)
        );

        RETURN true;
    ELSE
        RAISE EXCEPTION 'Invalid service: %', p_service;
    END IF;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE EXECUTE ON FUNCTION public.confirm_payment_received(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_payment_received(uuid, text) TO authenticated, service_role;


-- ============================================================================
-- 5. Trigger Update: Permit Mutual Completion in protect_ride_request_submission
-- ============================================================================
CREATE OR REPLACE FUNCTION public.protect_ride_request_submission()
RETURNS trigger AS $$
DECLARE
    v_driver_id uuid;
    v_ride_status public.ride_status;
    v_available_seats integer;
    v_price_per_seat numeric(10,2);
BEGIN
    IF TG_OP = 'INSERT' THEN
        SELECT driver_id, status, available_seats, price_per_seat 
        INTO v_driver_id, v_ride_status, v_available_seats, v_price_per_seat
        FROM public.rides
        WHERE id = NEW.ride_id;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Invalid Ride: Referenced carpool ride does not exist.';
        END IF;

        IF v_ride_status != 'scheduled' THEN
            RAISE EXCEPTION 'Ride Closed: Cannot request seats on a ride that is not scheduled.';
        END IF;

        IF auth.uid() IS NOT NULL AND NOT public.is_admin() THEN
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
                    -- Enforce that acceptance must be executed via the atomic accept_ride_request RPC
                    IF current_setting('zenway.in_accept_ride_rpc', true) IS DISTINCT FROM 'true' THEN
                        RAISE EXCEPTION 'Direct acceptance not allowed: Ride requests must be accepted via accept_ride_request() to guarantee atomic seat reduction.';
                    END IF;
                ELSIF NEW.status = 'rejected' THEN
                    IF auth.uid() != v_driver_id AND NOT public.is_admin() THEN
                        RAISE EXCEPTION 'Access Denied: Only the driver can decline ride requests.';
                    END IF;
                ELSIF NEW.status = 'cancelled' THEN
                    IF auth.uid() != OLD.passenger_id AND NOT public.is_admin() THEN
                        RAISE EXCEPTION 'Access Denied: Only the passenger can cancel a pending request.';
                    END IF;
                ELSE
                    RAISE EXCEPTION 'Invalid Transition: Pending requests can only transition to accepted, rejected, or cancelled.';
                END IF;
            ELSIF OLD.status = 'accepted' THEN
                IF NEW.status = 'cancelled' THEN
                    IF auth.uid() != OLD.passenger_id AND auth.uid() != v_driver_id AND NOT public.is_admin() THEN
                        RAISE EXCEPTION 'Access Denied: Only passenger or driver can cancel an accepted seat booking.';
                    END IF;
                ELSIF NEW.status = 'completed' THEN
                    IF current_setting('zenway.in_mutual_completion_rpc', true) = 'true' THEN
                        -- Phase B2: Mutual completion RPC validates both passenger and driver confirmations
                        NULL;
                    ELSIF auth.uid() != v_driver_id AND NOT public.is_admin() THEN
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
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;
