-- ============================================================================
-- ZENWAY Migration: 20261201000001_phase_b3_rent_carry_mutual_completion_and_payment_flow.sql
-- Description: Phase B3 — Authoritative RENT & CARRY Mutual Completion & Payment Flow
--              1. Protect direct 'completed' (Rent) and 'delivered' (Carry) table
--                 updates via zenway.in_mutual_completion_rpc GUC in triggers and RLS.
--              2. Upgrade confirm_mutual_completion for 'rent' and 'carry' with row
--                 locking (FOR UPDATE), strict participant identity (no non-participant
--                 admin override), two-step mutual confirmation in either order,
--                 idempotency, deduplicated notifications, and ZERO inferred payment
--                 settlement for positive-amount bookings.
--              3. Gate report_payment_sent for 'rent' and 'carry' strictly on
--                 completed/delivered status, positive amount, non-settled status,
--                 row locking, and deduplicated notifications without clobbering
--                 completion timestamps.
--              4. Support 'rent' and 'carry' in confirm_payment_received with strict
--                 payee-only checks, row locking, and idempotent settlement.
--              5. Preserve Phase B1 renter licence enforcement, Phase B2 RIDE logic,
--                 and existing settled/historical records intact.
-- ============================================================================


-- ============================================================================
-- 1. Trigger Update: Gate Rent completion via mutual-completion RPC GUC
-- ============================================================================
CREATE OR REPLACE FUNCTION public.protect_rental_request_owner()
RETURNS trigger AS $$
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

        IF auth.uid() IS NOT NULL AND NOT public.is_admin() THEN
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
            IF NOT public.is_admin() THEN
                IF OLD.status = 'pending' THEN
                    IF NEW.status = 'accepted' THEN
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

            -- Free vehicle upon completion or cancellation
            IF NEW.status IN ('completed', 'cancelled') THEN
                UPDATE public.vehicles
                SET status = 'available', updated_at = now()
                WHERE id = NEW.vehicle_id;
            END IF;
        END IF;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;


-- ============================================================================
-- 2. Trigger Update: Gate Carry delivery completion via mutual-completion RPC GUC
-- ============================================================================
CREATE OR REPLACE FUNCTION public.protect_carry_request_integrity()
RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF auth.uid() IS NOT NULL AND NOT public.is_admin() THEN
            NEW.requester_id := auth.uid();
        END IF;
        NEW.assigned_carrier_id := NULL;
        NEW.accepted_offer_id := NULL;
        NEW.status := 'open';
    END IF;

    IF TG_OP = 'UPDATE' THEN
        -- Immutable requester_id
        IF NEW.requester_id IS DISTINCT FROM OLD.requester_id AND NOT public.is_admin() THEN
            RAISE EXCEPTION 'Immutable Field: Requester cannot be modified.';
        END IF;

        -- Direct client tampering with assignment fields is forbidden (must use accept_carry_offer)
        IF (NEW.assigned_carrier_id IS DISTINCT FROM OLD.assigned_carrier_id OR 
            NEW.accepted_offer_id IS DISTINCT FROM OLD.accepted_offer_id) THEN
            IF NOT public.is_admin() AND (OLD.status != 'open' OR NEW.status != 'accepted') THEN
                RAISE EXCEPTION 'Access Denied: Carrier assignment can only be modified by accepting an offer.';
            END IF;
        END IF;

        -- Prevent modifying package parameters once confirmed/accepted
        IF OLD.status IN ('accepted', 'in_transit', 'delivered', 'cancelled') AND
           (NEW.item_title IS DISTINCT FROM OLD.item_title OR
            NEW.item_description IS DISTINCT FROM OLD.item_description OR
            NEW.item_size IS DISTINCT FROM OLD.item_size OR
            NEW.weight_kg IS DISTINCT FROM OLD.weight_kg OR
            NEW.pickup_location IS DISTINCT FROM OLD.pickup_location OR
            NEW.delivery_location IS DISTINCT FROM OLD.delivery_location OR
            NEW.reward_amount IS DISTINCT FROM OLD.reward_amount) THEN
            RAISE EXCEPTION 'Immutable Fields: Package specifications and reward cannot be altered once accepted.';
        END IF;

        -- Enforce strict lifecycle transitions (prohibits reopening an accepted request)
        IF NEW.status IS DISTINCT FROM OLD.status THEN
            IF NOT public.is_admin() THEN
                IF OLD.status = 'open' THEN
                    IF NEW.status = 'cancelled' THEN
                        IF auth.uid() != OLD.requester_id THEN
                            RAISE EXCEPTION 'Access Denied: Only the requester can cancel an open carry request.';
                        END IF;
                    ELSIF NEW.status = 'accepted' THEN
                        IF NEW.assigned_carrier_id IS NULL OR NEW.accepted_offer_id IS NULL THEN
                            RAISE EXCEPTION 'Invalid Transition: Cannot transition to accepted without an offer acceptance.';
                        END IF;
                    ELSE
                        RAISE EXCEPTION 'Invalid Transition: Open carry requests can only transition to accepted or cancelled.';
                    END IF;
                ELSIF OLD.status = 'accepted' THEN
                    IF NEW.status = 'open' THEN
                        RAISE EXCEPTION 'Invalid Transition: An accepted carry request cannot be reopened.';
                    ELSIF NEW.status = 'in_transit' THEN
                        IF auth.uid() != OLD.assigned_carrier_id THEN
                            RAISE EXCEPTION 'Access Denied: Only the assigned carrier can mark package in transit.';
                        END IF;
                    ELSIF NEW.status = 'cancelled' THEN
                        IF auth.uid() != OLD.requester_id AND auth.uid() != OLD.assigned_carrier_id THEN
                            RAISE EXCEPTION 'Access Denied: Only participants can cancel an accepted carry request.';
                        END IF;
                    ELSE
                        RAISE EXCEPTION 'Invalid Transition: Accepted requests can only transition to in_transit or cancelled.';
                    END IF;
                ELSIF OLD.status = 'in_transit' THEN
                    IF NEW.status = 'delivered' THEN
                        IF current_setting('zenway.in_mutual_completion_rpc', true) IS DISTINCT FROM 'true' THEN
                            RAISE EXCEPTION 'Direct delivery completion not allowed: Package deliveries must be mutually confirmed via confirm_mutual_completion().';
                        END IF;
                    ELSE
                        RAISE EXCEPTION 'Invalid Transition: In-transit packages can only transition to delivered.';
                    END IF;
                ELSIF OLD.status IN ('delivered', 'cancelled') THEN
                    RAISE EXCEPTION 'Terminal State: Cannot modify status of a delivered or cancelled carry request.';
                END IF;
            END IF;
        END IF;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;


-- ============================================================================
-- 3. Harden RLS Update Policies (Block direct client completion/delivered)
-- ============================================================================
DROP POLICY IF EXISTS "rental_requests_update_lifecycle" ON public.rental_requests;
CREATE POLICY "rental_requests_update_lifecycle" ON public.rental_requests
    FOR UPDATE TO authenticated
    USING (
        renter_id = auth.uid()
        OR owner_id = auth.uid()
        OR public.is_admin()
    )
    WITH CHECK (
        (status IN ('cancelled', 'rejected') AND (renter_id = auth.uid() OR owner_id = auth.uid()))
        OR (status = 'active' AND (owner_id = auth.uid() OR public.is_admin()))
        OR public.is_admin()
    );

DROP POLICY IF EXISTS "carry_requests_update_parties" ON public.carry_requests;
CREATE POLICY "carry_requests_update_parties" ON public.carry_requests
    FOR UPDATE TO authenticated
    USING (
        requester_id = auth.uid()
        OR assigned_carrier_id = auth.uid()
        OR public.is_admin()
    )
    WITH CHECK (
        (requester_id = auth.uid() AND status IN ('open', 'cancelled'))
        OR (assigned_carrier_id = auth.uid() AND status IN ('in_transit', 'cancelled'))
        OR public.is_admin()
    );


-- ============================================================================
-- 4. Authoritative Mutual Completion RPC: confirm_mutual_completion
--    (True two-step completion for RENT, RIDE, and CARRY; no inferred payment)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.confirm_mutual_completion(
    p_service text,
    p_request_id uuid
)
RETURNS jsonb AS $$
DECLARE
    v_caller_id uuid;
    v_is_fully_completed boolean := false;
    v_rent_rec RECORD;
    v_ride_rec RECORD;
    v_carry_rec RECORD;
    v_new_renter_confirmed_at timestamptz;
    v_new_owner_confirmed_at timestamptz;
    v_new_passenger_confirmed_at timestamptz;
    v_new_driver_confirmed_at timestamptz;
    v_new_requester_confirmed_at timestamptz;
    v_new_carrier_confirmed_at timestamptz;
BEGIN
    v_caller_id := auth.uid();
    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    -- ==========================================
    -- RENT MODULE (PHASE B3 TWO-STEP MUTUAL COMPLETION)
    -- ==========================================
    IF p_service = 'rent' THEN
        PERFORM set_config('zenway.in_mutual_completion_rpc', 'true', true);

        SELECT id, vehicle_id, renter_id, owner_id, status, total_price,
               renter_confirmed_at, owner_confirmed_at, payment_status
        INTO v_rent_rec
        FROM public.rental_requests
        WHERE id = p_request_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Rental request not found.';
        END IF;

        IF v_caller_id != v_rent_rec.renter_id AND v_caller_id != v_rent_rec.owner_id THEN
            RAISE EXCEPTION 'Unauthorized: Only booking participants can confirm completion.';
        END IF;

        IF v_rent_rec.status = 'cancelled' THEN
            RAISE EXCEPTION 'Cannot confirm completion: Rental booking has been cancelled.';
        END IF;

        IF v_rent_rec.status = 'rejected' THEN
            RAISE EXCEPTION 'Cannot confirm completion: Rental booking has been rejected.';
        END IF;

        IF v_rent_rec.status NOT IN ('accepted', 'active', 'completed') THEN
            RAISE EXCEPTION 'Cannot confirm completion: Rental booking is in % status.', v_rent_rec.status;
        END IF;

        -- Participant who is also an admin confirms only for their own role
        IF v_caller_id = v_rent_rec.renter_id THEN
            v_new_renter_confirmed_at := COALESCE(v_rent_rec.renter_confirmed_at, now());
            v_new_owner_confirmed_at := v_rent_rec.owner_confirmed_at;
        ELSIF v_caller_id = v_rent_rec.owner_id THEN
            v_new_owner_confirmed_at := COALESCE(v_rent_rec.owner_confirmed_at, now());
            v_new_renter_confirmed_at := v_rent_rec.renter_confirmed_at;
        ELSE
            RAISE EXCEPTION 'Unauthorized: Only booking participants can confirm completion.';
        END IF;

        v_is_fully_completed := (v_rent_rec.status = 'completed')
            OR (v_new_renter_confirmed_at IS NOT NULL AND v_new_owner_confirmed_at IS NOT NULL);

        IF v_is_fully_completed THEN
            UPDATE public.rental_requests
            SET renter_confirmed_at = v_new_renter_confirmed_at,
                owner_confirmed_at = v_new_owner_confirmed_at,
                status = 'completed'::public.rental_request_status,
                payment_status = CASE
                    WHEN v_rent_rec.payment_status = 'settled' THEN 'settled'
                    WHEN COALESCE(v_rent_rec.total_price, 0) <= 0 THEN 'settled'
                    ELSE payment_status
                END,
                updated_at = now()
            WHERE id = p_request_id;

            IF v_rent_rec.status IS DISTINCT FROM 'completed' THEN
                INSERT INTO public.notifications (user_id, type, title, message, data)
                VALUES
                (
                    v_rent_rec.renter_id,
                    'rental_completed',
                    'Rental Completed!',
                    'Both owner and renter confirmed completion. Your vehicle rental is finalized.',
                    jsonb_build_object('rental_request_id', p_request_id)
                ),
                (
                    v_rent_rec.owner_id,
                    'rental_completed',
                    'Rental Completed!',
                    'Both owner and renter confirmed completion. Your vehicle rental is finalized.',
                    jsonb_build_object('rental_request_id', p_request_id)
                );
            END IF;
        ELSE
            -- First confirmation: persist caller timestamp only; keep status 'accepted'/'active' & payment unchanged
            UPDATE public.rental_requests
            SET renter_confirmed_at = v_new_renter_confirmed_at,
                owner_confirmed_at = v_new_owner_confirmed_at,
                updated_at = now()
            WHERE id = p_request_id;

            IF v_caller_id = v_rent_rec.renter_id THEN
                IF v_rent_rec.renter_confirmed_at IS NULL THEN
                    INSERT INTO public.notifications (user_id, type, title, message, data)
                    VALUES (
                        v_rent_rec.owner_id,
                        'system_announcement',
                        'Renter Confirmed Completion',
                        'Your renter confirmed vehicle return. Please confirm completion to finalize the rental.',
                        jsonb_build_object('rental_request_id', p_request_id)
                    );
                END IF;
            ELSE
                IF v_rent_rec.owner_confirmed_at IS NULL THEN
                    INSERT INTO public.notifications (user_id, type, title, message, data)
                    VALUES (
                        v_rent_rec.renter_id,
                        'system_announcement',
                        'Owner Confirmed Return',
                        'The vehicle owner confirmed return. Please confirm completion to finalize the rental.',
                        jsonb_build_object('rental_request_id', p_request_id)
                    );
                END IF;
            END IF;
        END IF;

        RETURN jsonb_build_object(
            'success', true,
            'fully_completed', v_is_fully_completed,
            'service', p_service,
            'request_id', p_request_id,
            'renter_confirmed', (v_new_renter_confirmed_at IS NOT NULL),
            'owner_confirmed', (v_new_owner_confirmed_at IS NOT NULL),
            'status', CASE WHEN v_is_fully_completed THEN 'completed' ELSE v_rent_rec.status::text END
        );

    -- ==========================================
    -- RIDE MODULE (PHASE B2 PRESERVED INTACT)
    -- ==========================================
    ELSIF p_service = 'ride' THEN
        PERFORM set_config('zenway.in_mutual_completion_rpc', 'true', true);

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

        IF v_caller_id != v_ride_rec.passenger_id AND v_caller_id != v_ride_rec.driver_id THEN
            RAISE EXCEPTION 'Unauthorized: Only ride participants can confirm completion.';
        END IF;

        IF v_ride_rec.status = 'cancelled' THEN
            RAISE EXCEPTION 'Cannot confirm completion: Ride booking has been cancelled.';
        END IF;

        IF v_ride_rec.status NOT IN ('accepted', 'completed') THEN
            RAISE EXCEPTION 'Cannot confirm completion: Ride booking is in % status.', v_ride_rec.status;
        END IF;

        IF v_caller_id = v_ride_rec.passenger_id THEN
            v_new_passenger_confirmed_at := COALESCE(v_ride_rec.passenger_confirmed_at, now());
            v_new_driver_confirmed_at := v_ride_rec.driver_confirmed_at;
        ELSIF v_caller_id = v_ride_rec.driver_id THEN
            v_new_driver_confirmed_at := COALESCE(v_ride_rec.driver_confirmed_at, now());
            v_new_passenger_confirmed_at := v_ride_rec.passenger_confirmed_at;
        ELSE
            RAISE EXCEPTION 'Unauthorized: Only ride participants can confirm completion.';
        END IF;

        v_is_fully_completed := (v_new_passenger_confirmed_at IS NOT NULL AND v_new_driver_confirmed_at IS NOT NULL);

        IF v_is_fully_completed THEN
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
            UPDATE public.ride_requests
            SET passenger_confirmed_at = v_new_passenger_confirmed_at,
                driver_confirmed_at = v_new_driver_confirmed_at,
                updated_at = now()
            WHERE id = p_request_id;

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
            'status', CASE WHEN v_is_fully_completed THEN 'completed' ELSE v_ride_rec.status::text END
        );

    -- ==========================================
    -- CARRY MODULE (PHASE B3 TWO-STEP MUTUAL COMPLETION)
    -- ==========================================
    ELSIF p_service = 'carry' THEN
        PERFORM set_config('zenway.in_mutual_completion_rpc', 'true', true);

        SELECT id, requester_id, assigned_carrier_id, status, reward_amount,
               requester_confirmed_at, carrier_confirmed_at, payment_status
        INTO v_carry_rec
        FROM public.carry_requests
        WHERE id = p_request_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Carry request not found.';
        END IF;

        IF v_carry_rec.assigned_carrier_id IS NULL
           OR (v_caller_id != v_carry_rec.requester_id AND v_caller_id != v_carry_rec.assigned_carrier_id) THEN
            RAISE EXCEPTION 'Unauthorized: Only carry participants can confirm completion.';
        END IF;

        IF v_carry_rec.status = 'cancelled' THEN
            RAISE EXCEPTION 'Cannot confirm delivery: Carry request has been cancelled.';
        END IF;

        IF v_carry_rec.status NOT IN ('in_transit', 'delivered') THEN
            RAISE EXCEPTION 'Cannot confirm delivery: Package must be in transit first (current status: %).', v_carry_rec.status;
        END IF;

        IF v_caller_id = v_carry_rec.requester_id THEN
            v_new_requester_confirmed_at := COALESCE(v_carry_rec.requester_confirmed_at, now());
            v_new_carrier_confirmed_at := v_carry_rec.carrier_confirmed_at;
        ELSIF v_caller_id = v_carry_rec.assigned_carrier_id THEN
            v_new_carrier_confirmed_at := COALESCE(v_carry_rec.carrier_confirmed_at, now());
            v_new_requester_confirmed_at := v_carry_rec.requester_confirmed_at;
        ELSE
            RAISE EXCEPTION 'Unauthorized: Only carry participants can confirm completion.';
        END IF;

        v_is_fully_completed := (v_carry_rec.status = 'delivered')
            OR (v_new_requester_confirmed_at IS NOT NULL AND v_new_carrier_confirmed_at IS NOT NULL);

        IF v_is_fully_completed THEN
            UPDATE public.carry_requests
            SET requester_confirmed_at = v_new_requester_confirmed_at,
                carrier_confirmed_at = v_new_carrier_confirmed_at,
                status = 'delivered'::public.carry_request_status,
                payment_status = CASE
                    WHEN v_carry_rec.payment_status = 'settled' THEN 'settled'
                    WHEN COALESCE(v_carry_rec.reward_amount, 0) <= 0 THEN 'settled'
                    ELSE payment_status
                END,
                updated_at = now()
            WHERE id = p_request_id;

            IF v_carry_rec.status IS DISTINCT FROM 'delivered' THEN
                INSERT INTO public.notifications (user_id, type, title, message, data)
                VALUES
                (
                    v_carry_rec.requester_id,
                    'carry_delivered',
                    'Delivery Completed!',
                    'Both requester and carrier confirmed delivery handoff.',
                    jsonb_build_object('carry_request_id', p_request_id)
                ),
                (
                    v_carry_rec.assigned_carrier_id,
                    'carry_delivered',
                    'Delivery Completed!',
                    'Both requester and carrier confirmed delivery handoff.',
                    jsonb_build_object('carry_request_id', p_request_id)
                );
            END IF;
        ELSE
            -- First confirmation: persist caller timestamp only; keep status 'in_transit' & payment unchanged
            UPDATE public.carry_requests
            SET requester_confirmed_at = v_new_requester_confirmed_at,
                carrier_confirmed_at = v_new_carrier_confirmed_at,
                updated_at = now()
            WHERE id = p_request_id;

            IF v_caller_id = v_carry_rec.requester_id THEN
                IF v_carry_rec.requester_confirmed_at IS NULL THEN
                    INSERT INTO public.notifications (user_id, type, title, message, data)
                    VALUES (
                        v_carry_rec.assigned_carrier_id,
                        'system_announcement',
                        'Requester Confirmed Delivery',
                        'The package requester confirmed delivery. Please confirm handoff to complete.',
                        jsonb_build_object('carry_request_id', p_request_id)
                    );
                END IF;
            ELSE
                IF v_carry_rec.carrier_confirmed_at IS NULL THEN
                    INSERT INTO public.notifications (user_id, type, title, message, data)
                    VALUES (
                        v_carry_rec.requester_id,
                        'system_announcement',
                        'Carrier Confirmed Delivery',
                        'Your carrier confirmed delivery handoff. Please confirm receipt to complete.',
                        jsonb_build_object('carry_request_id', p_request_id)
                    );
                END IF;
            END IF;
        END IF;

        RETURN jsonb_build_object(
            'success', true,
            'fully_completed', v_is_fully_completed,
            'service', p_service,
            'request_id', p_request_id,
            'requester_confirmed', (v_new_requester_confirmed_at IS NOT NULL),
            'carrier_confirmed', (v_new_carrier_confirmed_at IS NOT NULL),
            'status', CASE WHEN v_is_fully_completed THEN 'delivered' ELSE v_carry_rec.status::text END
        );

    ELSE
        RAISE EXCEPTION 'Invalid service: %', p_service;
    END IF;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE EXECUTE ON FUNCTION public.confirm_mutual_completion(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_mutual_completion(text, uuid) TO authenticated, service_role;


-- ============================================================================
-- 5. Authoritative Payment Reporting Gate: report_payment_sent
--    (Gated on completion/delivered for RENT, RIDE, CARRY; FOR UPDATE locked)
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
    v_rent_rec RECORD;
    v_ride_rec RECORD;
    v_carry_rec RECORD;
BEGIN
    v_caller_id := auth.uid();
    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Authentication Required: Please sign in to report payment.';
    END IF;

    v_clean_ref := NULLIF(trim(p_utr_reference), '');

    -- ==========================================
    -- RENT MODULE (PHASE B3 PAYMENT GATE)
    -- ==========================================
    IF p_service = 'rent' THEN
        SELECT id, renter_id, owner_id, status, total_price, payment_status
        INTO v_rent_rec
        FROM public.rental_requests
        WHERE id = p_request_id
        FOR UPDATE;

        IF NOT FOUND OR v_rent_rec.renter_id != v_caller_id THEN
            RAISE EXCEPTION 'Access Denied: Only the renter can report payment sent.';
        END IF;

        IF v_rent_rec.status != 'completed' THEN
            RAISE EXCEPTION 'Invalid State: Payment can only be reported after rental completion is confirmed by both participants.';
        END IF;

        IF COALESCE(v_rent_rec.total_price, 0) <= 0 THEN
            RAISE EXCEPTION 'Invalid Request: This rental is free and requires no payment.';
        END IF;

        IF v_rent_rec.payment_status = 'settled' THEN
            RAISE EXCEPTION 'Payment is already settled for this rental.';
        END IF;

        UPDATE public.rental_requests
        SET payment_status = 'reported_paid',
            payment_arrangement = CASE WHEN v_clean_ref IS NOT NULL THEN 'UPI_REF:' || v_clean_ref ELSE payment_arrangement END,
            updated_at = now()
        WHERE id = p_request_id AND renter_id = v_caller_id;

        IF v_rent_rec.payment_status IS DISTINCT FROM 'reported_paid' THEN
            INSERT INTO public.notifications (user_id, type, title, message, data)
            VALUES (
                v_rent_rec.owner_id,
                'payment_reported',
                'Payment Reported by Renter',
                'Renter reported sending UPI payment for your rental. Please verify receipt.',
                jsonb_build_object('rental_request_id', p_request_id, 'ref', v_clean_ref)
            );
        END IF;

    -- ==========================================
    -- RIDE MODULE (PHASE B2 WITH ROW LOCK)
    -- ==========================================
    ELSIF p_service = 'ride' THEN
        SELECT rq.id, rq.passenger_id, rq.status, rq.passenger_confirmed_at, rq.driver_confirmed_at,
               rq.total_price, rq.seats_requested, rq.payment_status, r.driver_id, r.price_per_seat
        INTO v_ride_rec
        FROM public.ride_requests rq
        JOIN public.rides r ON r.id = rq.ride_id
        WHERE rq.id = p_request_id
        FOR UPDATE OF rq;

        IF NOT FOUND OR v_ride_rec.passenger_id != v_caller_id THEN
            RAISE EXCEPTION 'Access Denied: Only the passenger can report payment sent.';
        END IF;

        IF v_ride_rec.status != 'completed' OR v_ride_rec.passenger_confirmed_at IS NULL OR v_ride_rec.driver_confirmed_at IS NULL THEN
            RAISE EXCEPTION 'Invalid State: Payment can only be reported after ride completion is confirmed by both participants.';
        END IF;

        IF COALESCE(v_ride_rec.total_price, 0) <= 0 THEN
            RAISE EXCEPTION 'Invalid Request: This ride is free and requires no payment.';
        END IF;

        IF v_ride_rec.payment_status = 'settled' THEN
            RAISE EXCEPTION 'Payment is already settled for this ride.';
        END IF;

        UPDATE public.ride_requests
        SET payment_status = 'reported_paid',
            payment_arrangement = CASE WHEN v_clean_ref IS NOT NULL THEN 'UPI_REF:' || v_clean_ref ELSE payment_arrangement END,
            updated_at = now()
        WHERE id = p_request_id AND passenger_id = v_caller_id;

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
    -- CARRY MODULE (PHASE B3 PAYMENT GATE)
    -- ==========================================
    ELSIF p_service = 'carry' THEN
        SELECT id, requester_id, assigned_carrier_id, status, reward_amount, payment_status
        INTO v_carry_rec
        FROM public.carry_requests
        WHERE id = p_request_id
        FOR UPDATE;

        IF NOT FOUND OR v_carry_rec.requester_id != v_caller_id THEN
            RAISE EXCEPTION 'Access Denied: Only the package requester can report payment sent.';
        END IF;

        IF v_carry_rec.status != 'delivered' THEN
            RAISE EXCEPTION 'Invalid State: Payment can only be reported after delivery is confirmed by both participants.';
        END IF;

        IF COALESCE(v_carry_rec.reward_amount, 0) <= 0 THEN
            RAISE EXCEPTION 'Invalid Request: This delivery has no reward fee and requires no payment.';
        END IF;

        IF v_carry_rec.payment_status = 'settled' THEN
            RAISE EXCEPTION 'Payment is already settled for this delivery.';
        END IF;

        UPDATE public.carry_requests
        SET payment_status = 'reported_paid',
            payment_arrangement = CASE WHEN v_clean_ref IS NOT NULL THEN 'UPI_REF:' || v_clean_ref ELSE payment_arrangement END,
            updated_at = now()
        WHERE id = p_request_id AND requester_id = v_caller_id;

        IF v_carry_rec.assigned_carrier_id IS NOT NULL AND v_carry_rec.payment_status IS DISTINCT FROM 'reported_paid' THEN
            INSERT INTO public.notifications (user_id, type, title, message, data)
            VALUES (
                v_carry_rec.assigned_carrier_id,
                'payment_reported',
                'Delivery Payment Reported',
                'Package sender reported sending UPI payment. Please verify receipt.',
                jsonb_build_object('carry_request_id', p_request_id, 'ref', v_clean_ref)
            );
        END IF;

    ELSE
        RAISE EXCEPTION 'Invalid Service: %', p_service;
    END IF;

    RETURN true;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE EXECUTE ON FUNCTION public.report_payment_sent(text, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.report_payment_sent(text, uuid, text) TO authenticated, service_role;


-- ============================================================================
-- 6. Authoritative Payment Receipt Confirmation RPC: confirm_payment_received
--    (Supports RIDE, RENT, and CARRY with strict payee check & idempotency)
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
    v_rent_rec RECORD;
    v_carry_rec RECORD;
BEGIN
    v_caller_id := auth.uid();
    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF p_service = 'ride' THEN
        SELECT r.driver_id, r.price_per_seat, rq.passenger_id, rq.status, rq.total_price, rq.seats_requested, rq.payment_status
        INTO v_driver_id, v_price_per_seat, v_passenger_id, v_ride_status, v_total_price, v_seats_requested, v_current_payment_status
        FROM public.ride_requests rq
        JOIN public.rides r ON r.id = rq.ride_id
        WHERE rq.id = p_request_id
        FOR UPDATE OF rq;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Ride request not found.';
        END IF;

        IF v_caller_id != v_driver_id THEN
            RAISE EXCEPTION 'Access Denied: Only the ride driver can confirm payment receipt.';
        END IF;

        IF v_ride_status != 'completed' THEN
            RAISE EXCEPTION 'Invalid State: Payment receipt can only be confirmed for completed rides.';
        END IF;

        IF COALESCE(v_total_price, 0) <= 0 THEN
            RAISE EXCEPTION 'Invalid Request: This ride is free and requires no payment receipt.';
        END IF;

        IF v_current_payment_status NOT IN ('reported_paid', 'settled') THEN
            RAISE EXCEPTION 'Invalid State: Payment receipt can only be confirmed after passenger reports payment sent.';
        END IF;

        IF v_current_payment_status = 'settled' THEN
            RETURN true;
        END IF;

        UPDATE public.ride_requests
        SET payment_status = 'settled',
            updated_at = now()
        WHERE id = p_request_id;

        INSERT INTO public.notifications (user_id, type, title, message, data)
        VALUES (
            v_passenger_id,
            'payment_settled',
            'Payment Confirmed by Driver',
            'Your driver has confirmed receipt of your payment. Transaction complete!',
            jsonb_build_object('ride_request_id', p_request_id)
        );

        RETURN true;

    ELSIF p_service = 'rent' THEN
        SELECT id, owner_id, renter_id, status, total_price, payment_status
        INTO v_rent_rec
        FROM public.rental_requests
        WHERE id = p_request_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Rental request not found.';
        END IF;

        IF v_caller_id != v_rent_rec.owner_id THEN
            RAISE EXCEPTION 'Access Denied: Only the vehicle owner can confirm payment receipt.';
        END IF;

        IF v_rent_rec.status != 'completed' THEN
            RAISE EXCEPTION 'Invalid State: Payment receipt can only be confirmed for completed rentals.';
        END IF;

        IF COALESCE(v_rent_rec.total_price, 0) <= 0 THEN
            RAISE EXCEPTION 'Invalid Request: This rental is free and requires no payment receipt.';
        END IF;

        IF v_rent_rec.payment_status NOT IN ('reported_paid', 'settled') THEN
            RAISE EXCEPTION 'Invalid State: Payment receipt can only be confirmed after renter reports payment sent.';
        END IF;

        IF v_rent_rec.payment_status = 'settled' THEN
            RETURN true;
        END IF;

        UPDATE public.rental_requests
        SET payment_status = 'settled',
            updated_at = now()
        WHERE id = p_request_id;

        INSERT INTO public.notifications (user_id, type, title, message, data)
        VALUES (
            v_rent_rec.renter_id,
            'payment_settled',
            'Payment Confirmed by Owner',
            'The vehicle owner has confirmed receipt of your payment. Transaction complete!',
            jsonb_build_object('rental_request_id', p_request_id)
        );

        RETURN true;

    ELSIF p_service = 'carry' THEN
        SELECT id, requester_id, assigned_carrier_id, status, reward_amount, payment_status
        INTO v_carry_rec
        FROM public.carry_requests
        WHERE id = p_request_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Carry request not found.';
        END IF;

        IF v_carry_rec.assigned_carrier_id IS NULL OR v_caller_id != v_carry_rec.assigned_carrier_id THEN
            RAISE EXCEPTION 'Access Denied: Only the assigned carrier can confirm payment receipt.';
        END IF;

        IF v_carry_rec.status != 'delivered' THEN
            RAISE EXCEPTION 'Invalid State: Payment receipt can only be confirmed for delivered packages.';
        END IF;

        IF COALESCE(v_carry_rec.reward_amount, 0) <= 0 THEN
            RAISE EXCEPTION 'Invalid Request: This delivery has no reward fee and requires no payment receipt.';
        END IF;

        IF v_carry_rec.payment_status NOT IN ('reported_paid', 'settled') THEN
            RAISE EXCEPTION 'Invalid State: Payment receipt can only be confirmed after requester reports payment sent.';
        END IF;

        IF v_carry_rec.payment_status = 'settled' THEN
            RETURN true;
        END IF;

        UPDATE public.carry_requests
        SET payment_status = 'settled',
            updated_at = now()
        WHERE id = p_request_id;

        INSERT INTO public.notifications (user_id, type, title, message, data)
        VALUES (
            v_carry_rec.requester_id,
            'payment_settled',
            'Payment Confirmed by Carrier',
            'Your carrier has confirmed receipt of your delivery payment. Transaction complete!',
            jsonb_build_object('carry_request_id', p_request_id)
        );

        RETURN true;

    ELSE
        RAISE EXCEPTION 'Invalid service: %', p_service;
    END IF;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE EXECUTE ON FUNCTION public.confirm_payment_received(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_payment_received(uuid, text) TO authenticated, service_role;
