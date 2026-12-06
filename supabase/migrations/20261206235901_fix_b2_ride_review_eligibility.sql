-- ============================================================================
-- ZENWAY Migration: 20261206235901_fix_b2_ride_review_eligibility.sql
-- Description: Align validate_review_eligibility() with B2 ride mutual
--   completion (where ride_requests.status = 'completed' while parent
--   rides.status may remain 'scheduled'), and enforce has_active_admin_session().
-- ============================================================================

CREATE OR REPLACE FUNCTION public.validate_review_eligibility()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_rent RECORD;
    v_ride RECORD;
    v_carry RECORD;
BEGIN
    IF NEW.reviewer_id = NEW.reviewee_id THEN
        RAISE EXCEPTION 'Invalid Review: Reviewer and reviewee cannot be the same user.';
    END IF;

    IF NOT public.is_verified_student() AND NOT public.has_active_admin_session() THEN
        RAISE EXCEPTION 'Access Denied: Only verified students can submit reviews.';
    END IF;

    -- 1. RENT Exchange Validation
    IF NEW.exchange_type = 'rent' THEN
        SELECT renter_id, owner_id, status
        INTO v_rent
        FROM public.rental_requests
        WHERE id = NEW.rental_request_id;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Invalid Review: Referenced rental booking does not exist.';
        END IF;

        IF v_rent.status != 'completed' THEN
            RAISE EXCEPTION 'Invalid Review: Reviews can only be submitted for completed rentals (Current status: %).', v_rent.status;
        END IF;

        IF NEW.reviewer_id = v_rent.renter_id THEN
            IF NEW.reviewee_id != v_rent.owner_id THEN
                RAISE EXCEPTION 'Invalid Review: Renter can only review the vehicle owner.';
            END IF;
        ELSIF NEW.reviewer_id = v_rent.owner_id THEN
            IF NEW.reviewee_id != v_rent.renter_id THEN
                RAISE EXCEPTION 'Invalid Review: Vehicle owner can only review the renter.';
            END IF;
        ELSE
            RAISE EXCEPTION 'Invalid Review: Reviewer was not a participant in this rental exchange.';
        END IF;

    -- 2. RIDE Exchange Validation (B2: ride_requests.status = 'completed', or legacy completed ride + accepted request)
    ELSIF NEW.exchange_type = 'ride' THEN
        SELECT rr.passenger_id, rr.status AS request_status, r.driver_id, r.status AS ride_status
        INTO v_ride
        FROM public.ride_requests rr
        JOIN public.rides r ON r.id = rr.ride_id
        WHERE rr.id = NEW.ride_request_id;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Invalid Review: Referenced ride request does not exist.';
        END IF;

        IF NOT (
            v_ride.request_status = 'completed'
            OR (v_ride.ride_status = 'completed' AND v_ride.request_status = 'accepted')
        ) THEN
            RAISE EXCEPTION 'Invalid Review: Reviews can only be submitted when the ride trip is mutually completed (Ride: %, Request: %).',
                v_ride.ride_status, v_ride.request_status;
        END IF;

        IF NEW.reviewer_id = v_ride.passenger_id THEN
            IF NEW.reviewee_id != v_ride.driver_id THEN
                RAISE EXCEPTION 'Invalid Review: Passenger can only review the ride driver.';
            END IF;
        ELSIF NEW.reviewer_id = v_ride.driver_id THEN
            IF NEW.reviewee_id != v_ride.passenger_id THEN
                RAISE EXCEPTION 'Invalid Review: Driver can only review the confirmed passenger.';
            END IF;
        ELSE
            RAISE EXCEPTION 'Invalid Review: Reviewer was not a participant in this ride exchange.';
        END IF;

    -- 3. CARRY Exchange Validation
    ELSIF NEW.exchange_type = 'carry' THEN
        SELECT requester_id, assigned_carrier_id, status
        INTO v_carry
        FROM public.carry_requests
        WHERE id = NEW.carry_request_id;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Invalid Review: Referenced carry request does not exist.';
        END IF;

        IF v_carry.status != 'delivered' THEN
            RAISE EXCEPTION 'Invalid Review: Reviews can only be submitted after the item is confirmed delivered (Current status: %).', v_carry.status;
        END IF;

        IF NEW.reviewer_id = v_carry.requester_id THEN
            IF NEW.reviewee_id != v_carry.assigned_carrier_id THEN
                RAISE EXCEPTION 'Invalid Review: Requester can only review the assigned carrier.';
            END IF;
        ELSIF NEW.reviewer_id = v_carry.assigned_carrier_id THEN
            IF NEW.reviewee_id != v_carry.requester_id THEN
                RAISE EXCEPTION 'Invalid Review: Carrier can only review the package requester.';
            END IF;
        ELSE
            RAISE EXCEPTION 'Invalid Review: Reviewer was not a participant in this carry exchange.';
        END IF;
    END IF;

    INSERT INTO public.notifications (user_id, type, title, message, data)
    VALUES (
        NEW.reviewee_id,
        'review_received',
        'New Peer Review Received',
        'A campus peer just left a ' || NEW.rating || '-star review on your ' || NEW.exchange_type || ' exchange.',
        jsonb_build_object(
            'review_id', NEW.id,
            'exchange_type', NEW.exchange_type,
            'rating', NEW.rating
        )
    );

    RETURN NEW;
END;
$$;
