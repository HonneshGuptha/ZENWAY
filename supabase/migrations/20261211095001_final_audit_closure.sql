-- ============================================================================
-- ZENWAY Final Independent Audit Closure (N1-N6, R2, O1, Audit & ID Hardening)
-- Forward-only migration 53 on feat/phase-s2-hardening.
-- ============================================================================

-- ============================================================================
-- 1. N1: Strict Mutual Completion Review Eligibility
--    Remove legacy (ride_status = 'completed' AND request_status = 'accepted')
--    bypass so ride reviews require ride_requests.status = 'completed'.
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

    -- 2. RIDE Exchange Validation (strictly requires mutually completed request)
    ELSIF NEW.exchange_type = 'ride' THEN
        SELECT rr.passenger_id, rr.status AS request_status, r.driver_id, r.status AS ride_status
        INTO v_ride
        FROM public.ride_requests rr
        JOIN public.rides r ON r.id = rr.ride_id
        WHERE rr.id = NEW.ride_request_id;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Invalid Review: Referenced ride request does not exist.';
        END IF;

        IF v_ride.request_status IS DISTINCT FROM 'completed' THEN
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
    ELSE
        RAISE EXCEPTION 'Invalid Exchange Type: %', NEW.exchange_type;
    END IF;

    RETURN NEW;
END;
$$;

-- ============================================================================
-- 2. N2: Suspension Enforcement & Moderation Preservation
-- ============================================================================
CREATE OR REPLACE FUNCTION public.toggle_user_suspension(
    p_user_id uuid,
    p_suspend boolean,
    p_reason text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_restore_status public.account_verification_status;
BEGIN
    IF NOT public.is_admin() OR NOT public.has_active_admin_session() THEN
        RAISE EXCEPTION 'Access Denied: Valid verified administrator session required.';
    END IF;

    IF p_suspend THEN
        v_restore_status := 'suspended'::public.account_verification_status;
    ELSE
        IF EXISTS (
            SELECT 1 FROM public.student_verifications sv
            WHERE sv.user_id = p_user_id AND sv.status = 'approved'
        ) THEN
            v_restore_status := 'verified'::public.account_verification_status;
        ELSE
            v_restore_status := 'unverified'::public.account_verification_status;
        END IF;
    END IF;

    -- Reinstatement updates only profiles.verification_status; admin_moderated listings remain locked.
    UPDATE public.profiles
    SET verification_status = v_restore_status,
        updated_at = now()
    WHERE id = p_user_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Target user profile not found.';
    END IF;

    PERFORM public.create_audit_log(
        auth.uid(),
        CASE WHEN p_suspend THEN 'USER_SUSPENDED' ELSE 'USER_UNSUSPENDED' END,
        'profiles',
        p_user_id,
        jsonb_build_object('suspended', p_suspend, 'reason', p_reason)
    );

    RETURN true;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.toggle_user_suspension(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.toggle_user_suspension(uuid, boolean, text) TO authenticated, service_role;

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
    v_renter_active boolean;
BEGIN
    PERFORM set_config('zenway.in_accept_rental_rpc', 'true', true);

    IF NOT public.has_active_admin_session() THEN
        IF NOT public.is_verified_student() THEN
            RAISE EXCEPTION 'Account Restricted: Your account must be verified and active to accept rental requests.';
        END IF;
        IF NOT public.is_profile_complete(auth.uid()) THEN
            RAISE EXCEPTION 'Incomplete profile: You must complete your university and phone number before accepting rentals.';
        END IF;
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

    SELECT EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = v_renter_id
          AND p.verification_status = 'verified'
          AND p.registration_status = 'approved'
    ) INTO v_renter_active;

    IF NOT v_renter_active THEN
        RAISE EXCEPTION 'Renter Ineligible: Renter account is suspended or not verified.';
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

CREATE OR REPLACE FUNCTION public.accept_ride_request(p_request_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_ride_id uuid;
    v_passenger_id uuid;
    v_seats_requested integer;
    v_driver_id uuid;
    v_available_seats integer;
    v_ride_status text;
    v_departure_time timestamptz;
    v_origin_name text;
    v_destination_name text;
    v_passenger_active boolean;
BEGIN
    PERFORM set_config('zenway.in_accept_ride_rpc', 'true', true);

    IF NOT public.has_active_admin_session() THEN
        IF NOT public.is_verified_student() THEN
            RAISE EXCEPTION 'Account Restricted: Your account must be verified and active to accept ride requests.';
        END IF;
        IF NOT public.is_profile_complete(auth.uid()) THEN
            RAISE EXCEPTION 'Incomplete profile: You must complete your university and phone number before accepting ride requests.';
        END IF;
    END IF;

    SELECT ride_id, passenger_id, seats_requested
    INTO v_ride_id, v_passenger_id, v_seats_requested
    FROM public.ride_requests
    WHERE id = p_request_id AND status = 'pending'
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Ride request not found or not in pending state.';
    END IF;

    SELECT EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = v_passenger_id
          AND p.verification_status = 'verified'
          AND p.registration_status = 'approved'
    ) INTO v_passenger_active;

    IF NOT v_passenger_active THEN
        RAISE EXCEPTION 'Passenger Ineligible: Passenger account is suspended or not verified.';
    END IF;

    SELECT driver_id, available_seats, status::text, departure_time, origin_name, destination_name
    INTO v_driver_id, v_available_seats, v_ride_status, v_departure_time, v_origin_name, v_destination_name
    FROM public.rides
    WHERE id = v_ride_id
    FOR UPDATE;

    IF NOT FOUND OR v_ride_status != 'scheduled' OR v_departure_time <= now() THEN
        RAISE EXCEPTION 'Associated ride is not scheduled or has already departed.';
    END IF;

    IF v_driver_id != auth.uid() AND NOT public.has_active_admin_session() THEN
        RAISE EXCEPTION 'Unauthorized: Only the ride driver can accept passenger requests.';
    END IF;

    IF v_passenger_id = v_driver_id THEN
        RAISE EXCEPTION 'Invalid Request: Driver cannot accept their own ride request.';
    END IF;

    IF v_available_seats < v_seats_requested THEN
        RAISE EXCEPTION 'Insufficient seats available (Requested: %, Remaining: %).', v_seats_requested, v_available_seats;
    END IF;

    UPDATE public.ride_requests
    SET status = 'accepted',
        updated_at = now()
    WHERE id = p_request_id;

    UPDATE public.rides
    SET available_seats = available_seats - v_seats_requested,
        updated_at = now()
    WHERE id = v_ride_id;

    INSERT INTO public.notifications (user_id, actor_id, type, title, message, data)
    VALUES (
        v_passenger_id,
        auth.uid(),
        'ride_request_accepted',
        'Carpool Seat Confirmed!',
        'Your ride request from ' || v_origin_name || ' to ' || v_destination_name || ' was accepted.',
        jsonb_build_object('ride_request_id', p_request_id, 'ride_id', v_ride_id, 'seats', v_seats_requested)
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.accept_carry_offer(p_offer_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_request_id uuid;
    v_carrier_id uuid;
    v_requester_id uuid;
    v_item_title text;
    v_needed_by timestamptz;
    v_conflicting_offer RECORD;
    v_carrier_active boolean;
BEGIN
    PERFORM set_config('zenway.in_accept_carry_rpc', 'true', true);

    IF NOT public.has_active_admin_session() THEN
        IF NOT public.is_verified_student() THEN
            RAISE EXCEPTION 'Account Restricted: Your account must be verified and active to accept carry offers.';
        END IF;
        IF NOT public.is_profile_complete(auth.uid()) THEN
            RAISE EXCEPTION 'Incomplete profile: You must complete your university and phone number before accepting carry offers.';
        END IF;
    END IF;

    SELECT request_id, carrier_id
    INTO v_request_id, v_carrier_id
    FROM public.carry_offers
    WHERE id = p_offer_id AND status = 'pending'
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Carry offer not found or not in pending state.';
    END IF;

    SELECT EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = v_carrier_id
          AND p.verification_status = 'verified'
          AND p.registration_status = 'approved'
    ) INTO v_carrier_active;

    IF NOT v_carrier_active THEN
        RAISE EXCEPTION 'Carrier Ineligible: Carrier account is suspended or not verified.';
    END IF;

    SELECT requester_id, item_title, needed_by
    INTO v_requester_id, v_item_title, v_needed_by
    FROM public.carry_requests
    WHERE id = v_request_id AND status = 'open'
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Carry request not found or no longer open.';
    END IF;

    IF v_needed_by IS NOT NULL AND v_needed_by <= now() THEN
        RAISE EXCEPTION 'Carry request deadline has expired.';
    END IF;

    IF v_requester_id != auth.uid() AND NOT public.has_active_admin_session() THEN
        RAISE EXCEPTION 'Unauthorized: Only the package requester can accept delivery offers.';
    END IF;

    IF v_carrier_id = v_requester_id THEN
        RAISE EXCEPTION 'Invalid Offer: Requester cannot accept their own carry offer.';
    END IF;

    UPDATE public.carry_offers
    SET status = 'accepted',
        updated_at = now()
    WHERE id = p_offer_id;

    UPDATE public.carry_requests
    SET status = 'accepted',
        assigned_carrier_id = v_carrier_id,
        accepted_offer_id = p_offer_id,
        updated_at = now()
    WHERE id = v_request_id;

    FOR v_conflicting_offer IN
        SELECT id, carrier_id
        FROM public.carry_offers
        WHERE request_id = v_request_id
          AND status = 'pending'
          AND id != p_offer_id
        FOR UPDATE
    LOOP
        UPDATE public.carry_offers
        SET status = 'rejected',
            updated_at = now()
        WHERE id = v_conflicting_offer.id;

        INSERT INTO public.notifications (user_id, actor_id, type, title, message, data)
        VALUES (
            v_conflicting_offer.carrier_id,
            auth.uid(),
            'carry_offer_rejected',
            'Delivery Offer Declined',
            'Another carrier was selected for "' || v_item_title || '". Thank you for offering!',
            jsonb_build_object('carry_offer_id', v_conflicting_offer.id, 'request_id', v_request_id)
        );
    END LOOP;

    INSERT INTO public.notifications (user_id, actor_id, type, title, message, data)
    VALUES (
        v_carrier_id,
        auth.uid(),
        'carry_offer_accepted',
        'Carry Offer Accepted!',
        'Your offer to deliver "' || v_item_title || '" has been accepted! Coordinate package pickup via confirmed details.',
        jsonb_build_object('carry_offer_id', p_offer_id, 'request_id', v_request_id)
    );
END;
$$;

-- ============================================================================
-- 3. N3: Disputes & Payment Integrity
--    - Allow post-completion ride disputes (rq.status IN ('accepted', 'completed'))
--    - Prevent duplicate unresolved disputes for the same transaction
--    - Block report_payment_sent & confirm_payment_received while 'disputed'
--    - Enforce server-side UTR/reference bound (<= 64 chars)
--    - Validate admin_resolve_dispute resolution & unblock resolved/dismissed payment_status
-- ============================================================================
CREATE OR REPLACE FUNCTION public.submit_transaction_dispute(
    p_transaction_type text,
    p_transaction_id uuid,
    p_respondent_id uuid,
    p_dispute_reason text,
    p_dispute_details text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_caller_id uuid := auth.uid();
    v_tx_type text := lower(trim(COALESCE(p_transaction_type, '')));
    v_valid_parties boolean := false;
    v_dispute_id uuid;
BEGIN
    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF p_respondent_id IS NULL OR p_respondent_id = v_caller_id THEN
        RAISE EXCEPTION 'Invalid dispute respondent.';
    END IF;

    IF length(trim(COALESCE(p_dispute_reason, ''))) = 0
       OR length(trim(COALESCE(p_dispute_details, ''))) < 10 THEN
        RAISE EXCEPTION 'Dispute reason and details (min 10 chars) are required.';
    END IF;

    IF v_tx_type = 'rent' THEN
        SELECT EXISTS (
            SELECT 1 FROM public.rental_requests rr
            WHERE rr.id = p_transaction_id
              AND rr.status IN ('accepted', 'active', 'completed')
              AND (
                  (rr.renter_id = v_caller_id AND rr.owner_id = p_respondent_id)
                  OR (rr.owner_id = v_caller_id AND rr.renter_id = p_respondent_id)
              )
        ) INTO v_valid_parties;
    ELSIF v_tx_type = 'ride' THEN
        SELECT EXISTS (
            SELECT 1 FROM public.ride_requests rq
            JOIN public.rides r ON r.id = rq.ride_id
            WHERE rq.id = p_transaction_id
              AND rq.status IN ('accepted', 'completed')
              AND (
                  (rq.passenger_id = v_caller_id AND r.driver_id = p_respondent_id)
                  OR (r.driver_id = v_caller_id AND rq.passenger_id = p_respondent_id)
              )
        ) INTO v_valid_parties;
    ELSIF v_tx_type = 'carry' THEN
        SELECT EXISTS (
            SELECT 1 FROM public.carry_requests cr
            WHERE cr.id = p_transaction_id
              AND cr.status IN ('accepted', 'in_transit', 'delivered')
              AND (
                  (cr.requester_id = v_caller_id AND cr.assigned_carrier_id = p_respondent_id)
                  OR (cr.assigned_carrier_id = v_caller_id AND cr.requester_id = p_respondent_id)
              )
        ) INTO v_valid_parties;
    ELSE
        RAISE EXCEPTION 'Invalid transaction type.';
    END IF;

    IF NOT v_valid_parties THEN
        RAISE EXCEPTION 'Forbidden: Only participants of an eligible transaction can file a dispute.';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.disputes d
        WHERE d.transaction_type = v_tx_type
          AND d.transaction_id = p_transaction_id
          AND d.status IN ('open', 'under_review')
    ) THEN
        RAISE EXCEPTION 'Duplicate Dispute: An unresolved dispute already exists for this transaction.';
    END IF;

    INSERT INTO public.disputes (
        transaction_type,
        transaction_id,
        reporter_id,
        respondent_id,
        dispute_reason,
        dispute_details,
        status
    ) VALUES (
        v_tx_type,
        p_transaction_id,
        v_caller_id,
        p_respondent_id,
        left(trim(p_dispute_reason), 200),
        left(trim(p_dispute_details), 2000),
        'open'
    )
    RETURNING id INTO v_dispute_id;

    IF v_tx_type = 'rent' THEN
        UPDATE public.rental_requests SET payment_status = 'disputed' WHERE id = p_transaction_id;
    ELSIF v_tx_type = 'ride' THEN
        UPDATE public.ride_requests SET payment_status = 'disputed' WHERE id = p_transaction_id;
    ELSIF v_tx_type = 'carry' THEN
        UPDATE public.carry_requests SET payment_status = 'disputed' WHERE id = p_transaction_id;
    END IF;

    INSERT INTO public.audit_logs (
        actor_id,
        action,
        target_entity,
        target_id,
        details
    ) VALUES (
        v_caller_id,
        'DISPUTE_FILED',
        'disputes',
        v_dispute_id,
        jsonb_build_object(
            'transaction_type', v_tx_type,
            'transaction_id', p_transaction_id,
            'respondent_id', p_respondent_id,
            'reason', left(trim(p_dispute_reason), 200)
        )
    );

    RETURN v_dispute_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.report_payment_sent(
    p_service text,
    p_request_id uuid,
    p_utr_reference text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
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
    IF v_clean_ref IS NOT NULL AND char_length(v_clean_ref) > 64 THEN
        RAISE EXCEPTION 'Invalid Payment Reference: Must be 64 characters or fewer.';
    END IF;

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

        IF v_rent_rec.payment_status = 'disputed' THEN
            RAISE EXCEPTION 'Payment Disputed: Cannot report payment while a dispute is unresolved.';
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

        IF v_ride_rec.payment_status = 'disputed' THEN
            RAISE EXCEPTION 'Payment Disputed: Cannot report payment while a dispute is unresolved.';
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

        IF v_carry_rec.payment_status = 'disputed' THEN
            RAISE EXCEPTION 'Payment Disputed: Cannot report payment while a dispute is unresolved.';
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
$$;

CREATE OR REPLACE FUNCTION public.admin_resolve_dispute(
    p_dispute_id uuid,
    p_resolution text,
    p_notes text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_dispute RECORD;
BEGIN
    IF NOT public.is_admin() OR NOT public.has_active_admin_session() THEN
        RAISE EXCEPTION 'Access Denied: Valid verified administrator session required.';
    END IF;

    IF p_resolution NOT IN ('under_review', 'resolved', 'dismissed') THEN
        RAISE EXCEPTION 'Invalid Dispute Resolution: %', COALESCE(p_resolution, '<null>');
    END IF;

    SELECT id, transaction_type, transaction_id
    INTO v_dispute
    FROM public.disputes
    WHERE id = p_dispute_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Dispute not found.';
    END IF;

    UPDATE public.disputes
    SET status = p_resolution,
        resolution_notes = p_notes,
        resolved_by = CASE WHEN p_resolution IN ('resolved', 'dismissed') THEN auth.uid() ELSE resolved_by END,
        resolved_at = CASE WHEN p_resolution IN ('resolved', 'dismissed') THEN now() ELSE resolved_at END
    WHERE id = p_dispute_id;

    -- Unblock disputed payment_status once no open/under_review disputes remain for this transaction
    IF p_resolution IN ('resolved', 'dismissed') AND NOT EXISTS (
        SELECT 1 FROM public.disputes d
        WHERE d.transaction_type = v_dispute.transaction_type
          AND d.transaction_id = v_dispute.transaction_id
          AND d.status IN ('open', 'under_review')
    ) THEN
        IF v_dispute.transaction_type = 'rent' THEN
            UPDATE public.rental_requests
            SET payment_status = CASE WHEN payment_arrangement LIKE 'UPI_REF:%' THEN 'reported_paid' ELSE 'pending' END,
                updated_at = now()
            WHERE id = v_dispute.transaction_id AND payment_status = 'disputed';
        ELSIF v_dispute.transaction_type = 'ride' THEN
            UPDATE public.ride_requests
            SET payment_status = CASE WHEN payment_arrangement LIKE 'UPI_REF:%' THEN 'reported_paid' ELSE 'pending' END,
                updated_at = now()
            WHERE id = v_dispute.transaction_id AND payment_status = 'disputed';
        ELSIF v_dispute.transaction_type = 'carry' THEN
            UPDATE public.carry_requests
            SET payment_status = CASE WHEN payment_arrangement LIKE 'UPI_REF:%' THEN 'reported_paid' ELSE 'pending' END,
                updated_at = now()
            WHERE id = v_dispute.transaction_id AND payment_status = 'disputed';
        END IF;
    END IF;

    PERFORM public.create_audit_log(
        auth.uid(),
        'DISPUTE_RESOLVED',
        'disputes',
        p_dispute_id,
        jsonb_build_object('resolution', p_resolution, 'notes', p_notes)
    );

    RETURN true;
END;
$$;

-- ============================================================================
-- 4. N4 & N6: Agreed Ride Terms Immutability + Admin Elevation on protect_ride_driver
-- ============================================================================
CREATE OR REPLACE FUNCTION public.protect_ride_driver()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_booked_seats integer;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF auth.uid() IS NOT NULL AND NOT public.has_active_admin_session() THEN
            NEW.driver_id := auth.uid();
        END IF;
        IF NEW.available_seats IS NULL THEN
            NEW.available_seats := NEW.total_seats;
        END IF;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF NEW.driver_id IS DISTINCT FROM OLD.driver_id AND NOT public.has_active_admin_session() THEN
            RAISE EXCEPTION 'Immutable Field: Ride driver cannot be transferred.';
        END IF;

        -- N4: Lock agreed ride terms once at least one passenger request is accepted or completed
        IF NOT public.has_active_admin_session() AND EXISTS (
            SELECT 1 FROM public.ride_requests rq
            WHERE rq.ride_id = OLD.id AND rq.status IN ('accepted', 'completed')
        ) THEN
            IF (NEW.origin_name IS DISTINCT FROM OLD.origin_name)
               OR (NEW.origin_lat IS DISTINCT FROM OLD.origin_lat)
               OR (NEW.origin_lng IS DISTINCT FROM OLD.origin_lng)
               OR (NEW.destination_name IS DISTINCT FROM OLD.destination_name)
               OR (NEW.destination_lat IS DISTINCT FROM OLD.destination_lat)
               OR (NEW.destination_lng IS DISTINCT FROM OLD.destination_lng)
               OR (NEW.departure_time IS DISTINCT FROM OLD.departure_time)
               OR (NEW.price_per_seat IS DISTINCT FROM OLD.price_per_seat)
               OR (NEW.notes IS DISTINCT FROM OLD.notes) THEN
                RAISE EXCEPTION 'Immutable Terms: Ride route, schedule, pickup details, and seat price cannot be changed after a passenger request has been accepted.';
            END IF;
        END IF;

        IF NEW.total_seats IS DISTINCT FROM OLD.total_seats THEN
            v_booked_seats := OLD.total_seats - OLD.available_seats;
            IF NEW.total_seats < v_booked_seats THEN
                RAISE EXCEPTION 'Integrity Error: Cannot reduce total seats below currently booked seat count (Booked: %).', v_booked_seats;
            END IF;
            NEW.available_seats := OLD.available_seats + (NEW.total_seats - OLD.total_seats);
        END IF;

        IF NEW.status IS DISTINCT FROM OLD.status THEN
            IF NOT public.has_active_admin_session() THEN
                IF OLD.status = 'scheduled' THEN
                    IF NEW.status NOT IN ('in_progress', 'completed', 'cancelled') THEN
                        RAISE EXCEPTION 'Invalid Transition: Scheduled rides can only move to in_progress, completed, or cancelled.';
                    END IF;
                ELSIF OLD.status = 'in_progress' THEN
                    IF NEW.status NOT IN ('completed', 'cancelled') THEN
                        RAISE EXCEPTION 'Invalid Transition: In-progress rides can only move to completed or cancelled.';
                    END IF;
                ELSIF OLD.status IN ('completed', 'cancelled') THEN
                    RAISE EXCEPTION 'Terminal State: Cannot modify status of a completed or cancelled ride.';
                END IF;
            END IF;
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

-- ============================================================================
-- 5. N5: Location & Exchange Privacy (Remove anon access to rides, carry_requests, vehicles)
-- ============================================================================
REVOKE SELECT ON public.rides, public.carry_requests, public.vehicles FROM anon;

CREATE OR REPLACE FUNCTION public.is_ride_participant(p_ride_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.ride_requests rq
        WHERE rq.ride_id = p_ride_id
          AND rq.passenger_id = auth.uid()
    );
$$;

REVOKE EXECUTE ON FUNCTION public.is_ride_participant(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_ride_participant(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.is_rental_participant(p_vehicle_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.rental_requests rr
        WHERE rr.vehicle_id = p_vehicle_id
          AND rr.renter_id = auth.uid()
    );
$$;

REVOKE EXECUTE ON FUNCTION public.is_rental_participant(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_rental_participant(uuid) TO authenticated, service_role;

DROP POLICY IF EXISTS "rides_select_feed" ON public.rides;
CREATE POLICY "rides_select_feed" ON public.rides
    FOR SELECT TO authenticated
    USING (
        (
            status = 'scheduled'
            AND public.is_verified_student()
            AND EXISTS (
                SELECT 1 FROM public.profiles p
                WHERE p.id = rides.driver_id
                  AND p.verification_status = 'verified'
                  AND p.registration_status = 'approved'
            )
        )
        OR driver_id = auth.uid()
        OR public.is_ride_participant(rides.id)
        OR public.has_active_admin_session()
    );

DROP POLICY IF EXISTS "carry_requests_select_feed" ON public.carry_requests;
CREATE POLICY "carry_requests_select_feed" ON public.carry_requests
    FOR SELECT TO authenticated
    USING (
        (
            status = 'open'
            AND public.is_verified_student()
            AND EXISTS (
                SELECT 1 FROM public.profiles p
                WHERE p.id = carry_requests.requester_id
                  AND p.verification_status = 'verified'
                  AND p.registration_status = 'approved'
            )
        )
        OR requester_id = auth.uid()
        OR assigned_carrier_id = auth.uid()
        OR public.has_active_admin_session()
    );

DROP POLICY IF EXISTS "vehicles_select_browse" ON public.vehicles;
CREATE POLICY "vehicles_select_browse" ON public.vehicles
    FOR SELECT TO authenticated
    USING (
        (
            status = 'available'
            AND admin_moderated = false
            AND public.is_verified_student()
            AND EXISTS (
                SELECT 1 FROM public.profiles p
                WHERE p.id = vehicles.owner_id
                  AND p.verification_status = 'verified'
                  AND p.registration_status = 'approved'
            )
        )
        OR owner_id = auth.uid()
        OR public.is_rental_participant(vehicles.id)
        OR public.has_active_admin_session()
    );

-- ============================================================================
-- 6. N6: Close Remaining is_admin() Gaps in Public Policies, Storage Policies & Functions
-- ============================================================================
DROP POLICY IF EXISTS "carry_offers_insert_carrier" ON public.carry_offers;
CREATE POLICY "carry_offers_insert_carrier" ON public.carry_offers
    FOR INSERT TO authenticated
    WITH CHECK (
        carrier_id = auth.uid()
        AND (
            public.has_active_admin_session()
            OR (public.is_verified_student() AND public.is_profile_complete(auth.uid()))
        )
    );

DROP POLICY IF EXISTS "carry_requests_insert_requester" ON public.carry_requests;
CREATE POLICY "carry_requests_insert_requester" ON public.carry_requests
    FOR INSERT TO authenticated
    WITH CHECK (
        requester_id = auth.uid()
        AND (
            public.has_active_admin_session()
            OR (public.is_verified_student() AND public.is_profile_complete(auth.uid()))
        )
    );

DROP POLICY IF EXISTS "ride_requests_insert_passenger" ON public.ride_requests;
CREATE POLICY "ride_requests_insert_passenger" ON public.ride_requests
    FOR INSERT TO authenticated
    WITH CHECK (
        passenger_id = auth.uid()
        AND (
            public.has_active_admin_session()
            OR (public.is_verified_student() AND public.is_profile_complete(auth.uid()))
        )
    );

DROP POLICY IF EXISTS "rides_insert_driver" ON public.rides;
CREATE POLICY "rides_insert_driver" ON public.rides
    FOR INSERT TO authenticated
    WITH CHECK (
        driver_id = auth.uid()
        AND (
            public.has_active_admin_session()
            OR (public.is_verified_student() AND public.is_profile_complete(auth.uid()))
        )
    );

DROP POLICY IF EXISTS "vehicles_insert_verified" ON public.vehicles;
CREATE POLICY "vehicles_insert_verified" ON public.vehicles
    FOR INSERT TO authenticated
    WITH CHECK (
        owner_id = auth.uid()
        AND (
            public.has_active_admin_session()
            OR (public.is_verified_student() AND public.is_profile_complete(auth.uid()))
        )
    );

-- Storage policies (8 policies)
DROP POLICY IF EXISTS "avatars_update_owner" ON storage.objects;
CREATE POLICY "avatars_update_owner" ON storage.objects
    FOR UPDATE TO authenticated
    USING (
        bucket_id = 'avatars'
        AND ((storage.foldername(name))[1] = auth.uid()::text OR public.has_active_admin_session())
    )
    WITH CHECK (
        bucket_id = 'avatars'
        AND ((storage.foldername(name))[1] = auth.uid()::text OR public.has_active_admin_session())
    );

DROP POLICY IF EXISTS "avatars_delete_owner" ON storage.objects;
CREATE POLICY "avatars_delete_owner" ON storage.objects
    FOR DELETE TO authenticated
    USING (
        bucket_id = 'avatars'
        AND ((storage.foldername(name))[1] = auth.uid()::text OR public.has_active_admin_session())
    );

DROP POLICY IF EXISTS "carry_photos_upload_parties" ON storage.objects;
CREATE POLICY "carry_photos_upload_parties" ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (
        bucket_id = 'carry-photos'
        AND EXISTS (
            SELECT 1 FROM public.carry_requests cr
            WHERE cr.id::text = (storage.foldername(name))[1]
              AND (cr.requester_id = auth.uid() OR cr.assigned_carrier_id = auth.uid() OR public.has_active_admin_session())
        )
    );

DROP POLICY IF EXISTS "carry_photos_update_parties" ON storage.objects;
CREATE POLICY "carry_photos_update_parties" ON storage.objects
    FOR UPDATE TO authenticated
    USING (
        bucket_id = 'carry-photos'
        AND EXISTS (
            SELECT 1 FROM public.carry_requests cr
            WHERE cr.id::text = (storage.foldername(name))[1]
              AND (cr.requester_id = auth.uid() OR cr.assigned_carrier_id = auth.uid() OR public.has_active_admin_session())
        )
    )
    WITH CHECK (
        bucket_id = 'carry-photos'
        AND EXISTS (
            SELECT 1 FROM public.carry_requests cr
            WHERE cr.id::text = (storage.foldername(name))[1]
              AND (cr.requester_id = auth.uid() OR cr.assigned_carrier_id = auth.uid() OR public.has_active_admin_session())
        )
    );

DROP POLICY IF EXISTS "carry_photos_select_parties" ON storage.objects;
CREATE POLICY "carry_photos_select_parties" ON storage.objects
    FOR SELECT TO authenticated
    USING (
        bucket_id = 'carry-photos'
        AND EXISTS (
            SELECT 1 FROM public.carry_requests cr
            WHERE cr.id::text = (storage.foldername(name))[1]
              AND (cr.requester_id = auth.uid() OR cr.assigned_carrier_id = auth.uid() OR public.has_active_admin_session())
        )
    );

DROP POLICY IF EXISTS "vehicle_images_upload_owner" ON storage.objects;
CREATE POLICY "vehicle_images_upload_owner" ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (
        bucket_id = 'vehicle-images'
        AND EXISTS (
            SELECT 1 FROM public.vehicles v
            WHERE v.id::text = (storage.foldername(name))[1]
              AND (v.owner_id = auth.uid() OR public.has_active_admin_session())
        )
    );

DROP POLICY IF EXISTS "vehicle_images_update_owner" ON storage.objects;
CREATE POLICY "vehicle_images_update_owner" ON storage.objects
    FOR UPDATE TO authenticated
    USING (
        bucket_id = 'vehicle-images'
        AND EXISTS (
            SELECT 1 FROM public.vehicles v
            WHERE v.id::text = (storage.foldername(name))[1]
              AND (v.owner_id = auth.uid() OR public.has_active_admin_session())
        )
    )
    WITH CHECK (
        bucket_id = 'vehicle-images'
        AND EXISTS (
            SELECT 1 FROM public.vehicles v
            WHERE v.id::text = (storage.foldername(name))[1]
              AND (v.owner_id = auth.uid() OR public.has_active_admin_session())
        )
    );

DROP POLICY IF EXISTS "vehicle_images_delete_owner" ON storage.objects;
CREATE POLICY "vehicle_images_delete_owner" ON storage.objects
    FOR DELETE TO authenticated
    USING (
        bucket_id = 'vehicle-images'
        AND EXISTS (
            SELECT 1 FROM public.vehicles v
            WHERE v.id::text = (storage.foldername(name))[1]
              AND (v.owner_id = auth.uid() OR public.has_active_admin_session())
        )
    );

-- Remaining N6 trigger & helper functions
CREATE OR REPLACE FUNCTION public.check_profile_completeness()
RETURNS TABLE(is_complete boolean, missing_fields text[], university_name text, phone_number text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid uuid;
    v_role public.user_role;
    v_univ text;
    v_phone text;
    v_missing text[] := ARRAY[]::text[];
BEGIN
    v_uid := auth.uid();
    IF v_uid IS NULL THEN
        RETURN QUERY SELECT false, ARRAY['auth']::text[], NULL::text, NULL::text;
        RETURN;
    END IF;

    IF public.has_active_admin_session() THEN
        RETURN QUERY SELECT true, ARRAY[]::text[], 'MS Ramaiah University of Applied Sciences'::text, '+919999999999'::text;
        RETURN;
    END IF;

    SELECT role, p.university_name, COALESCE(p.phone, p.phone_number)
    INTO v_role, v_univ, v_phone
    FROM public.profiles p
    WHERE p.id = v_uid;

    IF v_univ IS NULL OR NOT public.is_valid_university(v_univ) THEN
        v_missing := array_append(v_missing, 'university');
    END IF;

    IF v_phone IS NULL OR v_phone !~ '^\+91[6-9][0-9]{9}$' THEN
        v_missing := array_append(v_missing, 'phone');
    END IF;

    RETURN QUERY SELECT (cardinality(v_missing) = 0), v_missing, v_univ, v_phone;
END;
$$;

CREATE OR REPLACE FUNCTION public.is_profile_complete(p_user_id uuid DEFAULT auth.uid())
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_role public.user_role;
    v_univ text;
    v_phone text;
BEGIN
    IF p_user_id IS NULL THEN
        RETURN false;
    END IF;

    IF public.has_active_admin_session() THEN
        RETURN true;
    END IF;

    SELECT role, university_name, COALESCE(phone, phone_number)
    INTO v_role, v_univ, v_phone
    FROM public.profiles
    WHERE id = p_user_id;

    IF v_role = 'admin' THEN
        RETURN true;
    END IF;

    IF v_univ IS NULL OR NOT public.is_valid_university(v_univ) THEN
        RETURN false;
    END IF;

    IF v_phone IS NULL OR v_phone !~ '^\+91[6-9][0-9]{9}$' THEN
        RETURN false;
    END IF;

    RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.protect_carry_offer_submission()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_requester_id uuid;
    v_request_status public.carry_request_status;
BEGIN
    IF TG_OP = 'INSERT' THEN
        SELECT requester_id, status
        INTO v_requester_id, v_request_status
        FROM public.carry_requests
        WHERE id = NEW.request_id;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Invalid Request: Referenced carry request does not exist.';
        END IF;

        IF v_request_status != 'open' THEN
            RAISE EXCEPTION 'Carry Closed: Cannot offer to carry packages for requests that are not open.';
        END IF;

        IF auth.uid() IS NOT NULL AND NOT public.has_active_admin_session() THEN
            NEW.carrier_id := auth.uid();
        END IF;

        IF NEW.carrier_id = v_requester_id THEN
            RAISE EXCEPTION 'Invalid Offer: Requesters cannot offer to carry their own package.';
        END IF;

        NEW.status := 'pending';
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF (NEW.request_id IS DISTINCT FROM OLD.request_id) OR
           (NEW.carrier_id IS DISTINCT FROM OLD.carrier_id) THEN
            RAISE EXCEPTION 'Immutable Fields: Offer request and carrier associations cannot be modified.';
        END IF;

        IF NEW.status IS DISTINCT FROM OLD.status AND NOT public.has_active_admin_session() THEN
            IF current_setting('zenway.in_accept_carry_rpc', true) = 'true' THEN
                NULL;
            ELSIF current_setting('zenway.in_cancel_transaction_rpc', true) = 'true' THEN
                NULL;
            ELSIF OLD.status = 'pending' AND NEW.status = 'cancelled' THEN
                IF auth.uid() != OLD.carrier_id
                   AND auth.uid() != (SELECT requester_id FROM public.carry_requests WHERE id = OLD.request_id) THEN
                    RAISE EXCEPTION 'Access Denied: Only the carrier or requester can cancel their pending offer.';
                END IF;
            ELSE
                RAISE EXCEPTION 'Invalid Transition: Direct client updates on carry offers are restricted to cancellation. Offer acceptances must be routed through accept_carry_offer().';
            END IF;
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.protect_carry_request_integrity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF auth.uid() IS NOT NULL AND NOT public.has_active_admin_session() THEN
            NEW.requester_id := auth.uid();
        END IF;
        NEW.assigned_carrier_id := NULL;
        NEW.accepted_offer_id := NULL;
        NEW.status := 'open';
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF NEW.requester_id IS DISTINCT FROM OLD.requester_id AND NOT public.has_active_admin_session() THEN
            RAISE EXCEPTION 'Immutable Field: Requester cannot be modified.';
        END IF;

        IF (NEW.assigned_carrier_id IS DISTINCT FROM OLD.assigned_carrier_id OR
            NEW.accepted_offer_id IS DISTINCT FROM OLD.accepted_offer_id) THEN
            IF NOT public.has_active_admin_session() AND (OLD.status != 'open' OR NEW.status != 'accepted') THEN
                RAISE EXCEPTION 'Access Denied: Carrier assignment can only be modified by accepting an offer.';
            END IF;
        END IF;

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

        IF NEW.status IS DISTINCT FROM OLD.status THEN
            IF NOT public.has_active_admin_session() THEN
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
$$;

CREATE OR REPLACE FUNCTION public.protect_profile_sensitive_columns()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF current_setting('zenway.trusted_provisioning', true) = 'true' THEN
        RETURN NEW;
    END IF;

    IF (NEW.role IS DISTINCT FROM OLD.role) THEN
        IF NOT public.has_active_admin_session() THEN
            RAISE EXCEPTION 'Access Denied: Only administrators can modify user roles.';
        END IF;
    END IF;

    IF (NEW.verification_status IS DISTINCT FROM OLD.verification_status) THEN
        IF NOT public.has_active_admin_session() THEN
            IF NOT (OLD.verification_status = 'unverified' AND NEW.verification_status = 'pending') THEN
                RAISE EXCEPTION 'Access Denied: Only administrators or verification workflows can modify account verification status.';
            END IF;
        END IF;
    END IF;

    IF (NEW.registration_status IS DISTINCT FROM OLD.registration_status) OR
       (NEW.registration_rejection_reason IS DISTINCT FROM OLD.registration_rejection_reason) OR
       (NEW.registration_reviewed_at IS DISTINCT FROM OLD.registration_reviewed_at) OR
       (NEW.registration_reviewed_by IS DISTINCT FROM OLD.registration_reviewed_by) THEN
        IF NOT public.has_active_admin_session() THEN
            RAISE EXCEPTION 'Access Denied: Only administrators can modify registration approval status.';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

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

CREATE OR REPLACE FUNCTION public.protect_vehicle_owner()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF auth.uid() IS NOT NULL AND NOT public.has_active_admin_session() THEN
            NEW.owner_id := auth.uid();
        END IF;
    END IF;
    IF TG_OP = 'UPDATE' THEN
        IF NEW.owner_id IS DISTINCT FROM OLD.owner_id AND NOT public.has_active_admin_session() THEN
            RAISE EXCEPTION 'Immutable Field: Vehicle owner cannot be transferred.';
        END IF;

        IF NOT public.has_active_admin_session() AND NEW.status = 'available' AND OLD.status IS DISTINCT FROM 'available' THEN
            IF OLD.admin_moderated = true THEN
                RAISE EXCEPTION 'Moderation Lock: Moderated vehicles can only be reactivated by an elevated administrator.';
            END IF;
            IF NOT public.is_verified_student() THEN
                RAISE EXCEPTION 'Account Restricted: Suspended or unverified owners cannot reactivate vehicle listings.';
            END IF;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.protect_verification_submission()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_reg_status public.registration_approval_status;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NOT public.has_active_admin_session() THEN
            SELECT registration_status INTO v_reg_status
            FROM public.profiles
            WHERE id = NEW.user_id;

            IF v_reg_status IS DISTINCT FROM 'approved' THEN
                RAISE EXCEPTION 'Access Denied: Account registration must be approved by campus administration before submitting student ID verification.';
            END IF;

            IF EXISTS (
                SELECT 1 FROM public.student_verifications sv
                WHERE sv.user_id = NEW.user_id AND sv.status = 'approved'
            ) THEN
                RAISE EXCEPTION 'Immutable Verification: An approved student verification already exists and cannot be replaced.';
            END IF;

            NEW.status := 'pending';
            NEW.reviewed_by := NULL;
            NEW.reviewed_at := NULL;
            NEW.rejection_reason := NULL;
        END IF;

        UPDATE public.profiles
        SET verification_status = 'pending'
        WHERE id = NEW.user_id AND verification_status NOT IN ('verified', 'suspended');

        INSERT INTO public.notifications (user_id, type, title, message, data)
        VALUES (
            NEW.user_id,
            'verification_submitted',
            'Verification Submitted',
            'Your student credentials have been received and are pending campus administrator review.',
            jsonb_build_object('verification_id', NEW.id)
        );
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF OLD.status = 'approved' AND NOT public.has_active_admin_session() THEN
            RAISE EXCEPTION 'Immutable Verification: Approved student verification documents cannot be altered.';
        END IF;

        IF (NEW.status IS DISTINCT FROM OLD.status) OR
           (NEW.reviewed_by IS DISTINCT FROM OLD.reviewed_by) OR
           (NEW.reviewed_at IS DISTINCT FROM OLD.reviewed_at) OR
           (NEW.rejection_reason IS DISTINCT FROM OLD.rejection_reason) THEN
            IF NOT public.has_active_admin_session() THEN
                RAISE EXCEPTION 'Access Denied: Only administrators can review or update verification submissions.';
            END IF;
        END IF;

        IF NEW.status = 'approved' AND OLD.status != 'approved' THEN
            NEW.reviewed_by := auth.uid();
            NEW.reviewed_at := now();

            UPDATE public.profiles
            SET verification_status = 'verified'
            WHERE id = NEW.user_id;

            INSERT INTO public.notifications (user_id, type, title, message, data)
            VALUES (
                NEW.user_id,
                'verification_approved',
                'Student Verification Approved!',
                'Your student ID has been approved. You now have full access to RENT, RIDE, and CARRY on ZENWAY.',
                jsonb_build_object('verification_id', NEW.id)
            );

            PERFORM public.create_audit_log(
                auth.uid(),
                'VERIFICATION_APPROVED',
                'student_verifications',
                NEW.id,
                jsonb_build_object('user_id', NEW.user_id, 'student_id_number', NEW.student_id_number)
            );

        ELSIF NEW.status = 'rejected' AND OLD.status != 'rejected' THEN
            NEW.reviewed_by := auth.uid();
            NEW.reviewed_at := now();

            UPDATE public.profiles
            SET verification_status = 'unverified'
            WHERE id = NEW.user_id;

            INSERT INTO public.notifications (user_id, type, title, message, data)
            VALUES (
                NEW.user_id,
                'verification_rejected',
                'Verification Needs Attention',
                COALESCE(NEW.rejection_reason, 'Your verification could not be approved. Please review requirements and resubmit.'),
                jsonb_build_object('verification_id', NEW.id, 'reason', NEW.rejection_reason)
            );

            PERFORM public.create_audit_log(
                auth.uid(),
                'VERIFICATION_REJECTED',
                'student_verifications',
                NEW.id,
                jsonb_build_object('user_id', NEW.user_id, 'reason', NEW.rejection_reason)
            );
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.trg_guard_vehicle_verification_on_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NOT public.has_active_admin_session() AND (
        NEW.document_verification_status IS DISTINCT FROM 'pending'
        OR NEW.rc_status IS DISTINCT FROM 'pending'
        OR NEW.insurance_status IS DISTINCT FROM 'pending'
        OR NEW.insurance_suitability_status IS DISTINCT FROM 'requires_review'
        OR NEW.puc_status IS DISTINCT FROM 'pending'
        OR NEW.puc_exempt IS DISTINCT FROM false
        OR NEW.authorization_status IS DISTINCT FROM 'not_required'
        OR NEW.ev_exemption_verified IS DISTINCT FROM false
        OR NEW.grandfather_expires_at IS NOT NULL
        OR NEW.document_rejection_reason IS NOT NULL
        OR NEW.verified_at IS NOT NULL
        OR NEW.verified_by IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'Access Denied: Vehicle verification fields are assigned by the review process.';
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.trg_zz_vehicle_type_change_invalidation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF auth.uid() IS NULL
       AND current_user != 'service_role'
       AND COALESCE(auth.role(), '') != 'service_role' THEN
        RAISE EXCEPTION 'Authentication Required: Vehicle classification changes require an authenticated actor.';
    END IF;

    IF NEW.type IS DISTINCT FROM OLD.type AND NOT public.has_active_admin_session() THEN
        IF OLD.document_verification_status IN ('approved', 'legacy_grandfathered')
           AND NEW.document_verification_status IS DISTINCT FROM 'pending' THEN
            INSERT INTO public.verification_audit_logs (
                entity_type,
                entity_id,
                subject_user_id,
                document_type,
                action,
                previous_status,
                new_status,
                reason,
                actor_id
            ) VALUES (
                'vehicle_document',
                NEW.id,
                NEW.owner_id,
                'vehicle_profile',
                'invalidated_on_edit',
                OLD.document_verification_status,
                'pending',
                'Vehicle type changed by owner.',
                auth.uid()
            );
        END IF;

        NEW.document_verification_status := 'pending';
        NEW.verified_at := NULL;
        NEW.verified_by := NULL;
        NEW.document_rejection_reason := NULL;
    END IF;
    RETURN NEW;
END;
$$;

-- ============================================================================
-- 7. O1: Prevent Automatic Resend of Ambiguous 'sending' Notification Dispatches
-- ============================================================================
DROP FUNCTION IF EXISTS public.claim_notification_dispatch(uuid, text);

CREATE OR REPLACE FUNCTION public.claim_notification_dispatch(
    p_dedup_key text,
    p_table_name text,
    p_event_type text,
    p_record_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_attempt integer;
    v_claim_token uuid;
    v_existing RECORD;
BEGIN
    IF current_user != 'service_role' AND COALESCE(auth.role(), '') != 'service_role' THEN
        RAISE EXCEPTION 'Access Denied: service_role required.';
    END IF;

    v_claim_token := gen_random_uuid();

    INSERT INTO public.notification_dispatch_log (
        dedup_key, table_name, event_type, record_id, delivery_state, attempt_count, claimed_at, claim_token
    ) VALUES (
        p_dedup_key, p_table_name, p_event_type, p_record_id, 'sending', 1, now(), v_claim_token
    )
    ON CONFLICT (dedup_key) DO UPDATE
        SET delivery_state = 'sending',
            attempt_count = public.notification_dispatch_log.attempt_count + 1,
            claimed_at = now(),
            claim_token = v_claim_token,
            created_at = now()
        WHERE public.notification_dispatch_log.delivery_state = 'retryable'
          AND public.notification_dispatch_log.attempt_count < 3
    RETURNING attempt_count INTO v_attempt;

    IF v_attempt IS NOT NULL THEN
        RETURN jsonb_build_object(
            'claimed', true,
            'claim_token', v_claim_token,
            'delivery_state', 'sending',
            'attempt_count', v_attempt
        );
    END IF;

    SELECT delivery_state, attempt_count
    INTO v_existing
    FROM public.notification_dispatch_log
    WHERE dedup_key = p_dedup_key;

    RETURN jsonb_build_object(
        'claimed', false,
        'claim_token', NULL,
        'delivery_state', COALESCE(v_existing.delivery_state, 'unknown'),
        'attempt_count', COALESCE(v_existing.attempt_count, 0)
    );
END;
$$;

REVOKE ALL ON FUNCTION public.claim_notification_dispatch(text, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_notification_dispatch(text, text, text, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.reconcile_stale_notification_dispatches(
    p_stale_minutes integer DEFAULT 5
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_count integer;
BEGIN
    IF current_user != 'service_role'
       AND COALESCE(auth.role(), '') != 'service_role'
       AND NOT public.has_active_admin_session() THEN
        RAISE EXCEPTION 'Forbidden: Only service_role or elevated administrators may reconcile stale notification dispatches.';
    END IF;

    UPDATE public.notification_dispatch_log
    SET delivery_state = 'unknown'
    WHERE delivery_state = 'sending'
      AND claimed_at < now() - make_interval(mins => GREATEST(1, COALESCE(p_stale_minutes, 5)));

    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN v_count;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.reconcile_stale_notification_dispatches(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_stale_notification_dispatches(integer) TO service_role;

-- ============================================================================
-- 8. Unify Cancellation Audit Action ('TRANSACTION_CANCELLED')
-- ============================================================================
CREATE OR REPLACE FUNCTION public.log_exchange_cancellation(
    p_service text,
    p_request_id uuid,
    p_category text,
    p_explanation text DEFAULT ''
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid uuid := auth.uid();
    v_service text := lower(trim(COALESCE(p_service, '')));
    v_is_cancelled_participant boolean := false;
    v_log_id uuid;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF v_service = 'rent' THEN
        SELECT EXISTS (
            SELECT 1 FROM public.rental_requests rr
            WHERE rr.id = p_request_id
              AND rr.status = 'cancelled'
              AND (rr.renter_id = v_uid OR rr.owner_id = v_uid)
        ) INTO v_is_cancelled_participant;
    ELSIF v_service = 'ride' THEN
        SELECT EXISTS (
            SELECT 1 FROM public.ride_requests rq
            JOIN public.rides r ON r.id = rq.ride_id
            WHERE rq.id = p_request_id
              AND rq.status = 'cancelled'
              AND (rq.passenger_id = v_uid OR r.driver_id = v_uid)
        ) INTO v_is_cancelled_participant;
    ELSIF v_service = 'carry' THEN
        SELECT EXISTS (
            SELECT 1 FROM public.carry_requests cr
            WHERE cr.id = p_request_id
              AND cr.status = 'cancelled'
              AND (cr.requester_id = v_uid OR cr.assigned_carrier_id = v_uid)
        ) INTO v_is_cancelled_participant;
    ELSE
        RAISE EXCEPTION 'Invalid service type: %', COALESCE(p_service, '<null>');
    END IF;

    IF NOT v_is_cancelled_participant THEN
        RAISE EXCEPTION 'Forbidden: Only participants of a genuinely cancelled transaction can log a cancellation.';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.audit_logs al
        WHERE al.target_entity = v_service
          AND al.target_id = p_request_id
          AND al.action = 'TRANSACTION_CANCELLED'
    ) THEN
        RAISE EXCEPTION 'Duplicate: Cancellation already logged for this transaction.';
    END IF;

    INSERT INTO public.audit_logs (
        actor_id,
        action,
        target_entity,
        target_id,
        details
    ) VALUES (
        v_uid,
        'TRANSACTION_CANCELLED',
        v_service,
        p_request_id,
        jsonb_build_object(
            'category', left(trim(COALESCE(p_category, 'other')), 120),
            'explanation', left(trim(COALESCE(p_explanation, '')), 1000),
            'service', v_service
        )
    )
    RETURNING id INTO v_log_id;

    RETURN v_log_id;
END;
$$;

-- Also enforce owner active standing & non-moderated status inside create_rental_booking()
CREATE OR REPLACE FUNCTION public.create_rental_booking(
    p_vehicle_id uuid,
    p_start_time timestamp with time zone,
    p_end_time timestamp with time zone,
    p_renter_notes text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_owner_id uuid;
    v_vehicle_status public.listing_status;
    v_admin_moderated boolean;
    v_owner_active boolean;
    v_vehicle_type public.vehicle_type;
    v_document_verification_status text;
    v_grandfather_expires_at timestamptz;
    v_ev_speed_class text;
    v_ev_exemption_verified boolean;
    v_transmission_type text;
    v_hourly_rate numeric(10,2);
    v_daily_rate numeric(10,2);
    v_deposit_amount numeric(10,2);
    v_rate numeric(10,2);
    v_duration_hours integer;
    v_total_price numeric(10,2);
    v_new_request_id uuid;
    v_renter_dl record;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Authentication Required: Please sign in to book a vehicle.';
    END IF;

    IF NOT public.is_verified_student() THEN
        RAISE EXCEPTION 'Verification Required: Only verified students can submit rental bookings.';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('rental_booking:' || auth.uid()::text || ':' || p_vehicle_id::text));

    IF p_start_time IS NULL OR p_end_time IS NULL THEN
        RAISE EXCEPTION 'Invalid Schedule: Start and end times must be specified.';
    END IF;

    IF p_start_time < (now() - interval '5 minutes') THEN
        RAISE EXCEPTION 'Invalid Schedule: Rental start time cannot be in the past.';
    END IF;

    IF p_end_time <= p_start_time THEN
        RAISE EXCEPTION 'Invalid Schedule: Rental end time must be after the start time.';
    END IF;

    v_duration_hours := ceil(extract(epoch from (p_end_time - p_start_time)) / 3600.0)::integer;
    IF v_duration_hours < 1 THEN
        v_duration_hours := 1;
    END IF;

    IF v_duration_hours > 720 THEN
        RAISE EXCEPTION 'Invalid Duration: Maximum rental booking duration is 30 days.';
    END IF;

    SELECT
        owner_id,
        status,
        admin_moderated,
        hourly_rate,
        daily_rate,
        deposit_amount,
        type,
        document_verification_status,
        grandfather_expires_at,
        ev_speed_class,
        ev_exemption_verified,
        transmission_type
    INTO
        v_owner_id,
        v_vehicle_status,
        v_admin_moderated,
        v_hourly_rate,
        v_daily_rate,
        v_deposit_amount,
        v_vehicle_type,
        v_document_verification_status,
        v_grandfather_expires_at,
        v_ev_speed_class,
        v_ev_exemption_verified,
        v_transmission_type
    FROM public.vehicles
    WHERE id = p_vehicle_id
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Invalid Vehicle: The requested vehicle does not exist.';
    END IF;

    IF v_vehicle_status != 'available' OR v_admin_moderated = true THEN
        RAISE EXCEPTION 'Vehicle Unavailable: Vehicle is not currently listed as available.';
    END IF;

    SELECT EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = v_owner_id
          AND p.verification_status = 'verified'
          AND p.registration_status = 'approved'
    ) INTO v_owner_active;

    IF NOT v_owner_active THEN
        RAISE EXCEPTION 'Vehicle Unavailable: Vehicle owner account is suspended or not verified.';
    END IF;

    IF v_owner_id = auth.uid() THEN
        RAISE EXCEPTION 'Invalid Booking: You cannot rent your own vehicle.';
    END IF;

    IF v_vehicle_type = 'bicycle' THEN
        IF v_document_verification_status IS DISTINCT FROM 'approved' THEN
            RAISE EXCEPTION 'Vehicle Verification Required: Bicycle classification must be reviewed before booking.';
        END IF;
    ELSIF v_document_verification_status IS DISTINCT FROM 'approved'
       AND NOT COALESCE(
           v_document_verification_status = 'legacy_grandfathered'
           AND v_grandfather_expires_at > now(),
           false
       ) THEN
        RAISE EXCEPTION 'Vehicle Verification Required: Vehicle documents or classification are pending, expired, or unverified.';
    END IF;

    IF v_vehicle_type = 'bicycle' THEN
        NULL;
    ELSIF v_vehicle_type = 'e_scooter' AND v_ev_speed_class = 'low_speed_exempt' AND v_ev_exemption_verified = true THEN
        NULL;
    ELSIF v_vehicle_type = 'e_scooter' AND v_ev_speed_class = 'high_speed_registered' THEN
        RAISE EXCEPTION 'Policy Blocked: High-speed registered e-scooter rentals are temporarily blocked pending institutional licence category policy approval.';
    ELSIF v_vehicle_type = 'e_scooter' THEN
        RAISE EXCEPTION 'Eligibility Blocked: E-scooter speed classification is unverified or non-exempt.';
    ELSIF v_vehicle_type IN ('car', 'motorcycle') THEN
        SELECT * INTO v_renter_dl
        FROM public.renter_driving_licences
        WHERE user_id = auth.uid()
          AND is_current = true
        FOR SHARE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Licence Required: A verified driving licence is required to reserve this vehicle.';
        END IF;

        IF v_renter_dl.status IS NULL OR v_renter_dl.status != 'approved' THEN
            RAISE EXCEPTION 'Licence Not Approved: Your driving licence status is %; an approved licence is required.', COALESCE(v_renter_dl.status, 'missing');
        END IF;

        IF v_renter_dl.expiry_date IS NULL OR v_renter_dl.expiry_date < (now() AT TIME ZONE 'Asia/Kolkata')::date THEN
            RAISE EXCEPTION 'Licence Expired: Your driving licence expired on %; please renew before booking.', COALESCE(v_renter_dl.expiry_date::text, 'unknown');
        END IF;

        IF v_vehicle_type = 'car' THEN
            IF ('LMV' = ANY(v_renter_dl.licence_categories)) IS NOT TRUE THEN
                RAISE EXCEPTION 'Category Mismatch: Car rental requires an LMV driving licence endorsement.';
            END IF;
        ELSIF v_vehicle_type = 'motorcycle' AND v_transmission_type = 'gearless' THEN
            IF ('MCWOG' = ANY(v_renter_dl.licence_categories) OR 'MCWG' = ANY(v_renter_dl.licence_categories)) IS NOT TRUE THEN
                RAISE EXCEPTION 'Category Mismatch: Gearless motorcycle requires MCWOG or MCWG endorsement.';
            END IF;
        ELSIF v_vehicle_type = 'motorcycle' THEN
            IF ('MCWG' = ANY(v_renter_dl.licence_categories)) IS NOT TRUE THEN
                RAISE EXCEPTION 'Category Mismatch: Geared motorcycle requires MCWG endorsement (MCWOG does not cover geared motorcycles).';
            END IF;
        END IF;
    ELSE
        RAISE EXCEPTION 'Eligibility Blocked: Unknown or unverified vehicle classification: %', v_vehicle_type;
    END IF;

    IF v_hourly_rate IS NOT NULL AND v_hourly_rate > 0 THEN
        v_rate := v_hourly_rate;
    ELSIF v_daily_rate IS NOT NULL AND v_daily_rate > 0 THEN
        v_rate := round(v_daily_rate / 24.0, 2);
    ELSE
        v_rate := 100.00;
    END IF;

    v_total_price := round(v_duration_hours * v_rate, 2);

    IF EXISTS (
        SELECT 1 FROM public.rental_requests
        WHERE vehicle_id = p_vehicle_id
          AND status IN ('accepted', 'active')
          AND tstzrange(start_time, end_time, '[)') && tstzrange(p_start_time, p_end_time, '[)')
    ) THEN
        RAISE EXCEPTION 'Schedule Conflict: This vehicle is already reserved for the selected period.';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.rental_requests
        WHERE vehicle_id = p_vehicle_id
          AND renter_id = auth.uid()
          AND status = 'pending'
          AND tstzrange(start_time, end_time, '[)') && tstzrange(p_start_time, p_end_time, '[)')
    ) THEN
        RAISE EXCEPTION 'Duplicate Request: You already have a pending booking request for this vehicle during this period.';
    END IF;

    INSERT INTO public.rental_requests (
        vehicle_id,
        renter_id,
        owner_id,
        start_time,
        end_time,
        total_price,
        deposit_amount,
        status,
        renter_notes
    ) VALUES (
        p_vehicle_id,
        auth.uid(),
        v_owner_id,
        p_start_time,
        p_end_time,
        v_total_price,
        COALESCE(v_deposit_amount, 0.00),
        'pending',
        NULLIF(trim(p_renter_notes), '')
    )
    RETURNING id INTO v_new_request_id;

    RETURN v_new_request_id;
END;
$$;

-- ============================================================================
-- 9. R2: Allow on_ride_cancelled() trigger to cancel pending & accepted requests
-- ============================================================================
CREATE OR REPLACE FUNCTION public.on_ride_cancelled()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF OLD.status != 'cancelled' AND NEW.status = 'cancelled' THEN
        PERFORM set_config('zenway.in_ride_cancel_trigger', 'true', true);

        INSERT INTO public.notifications (user_id, type, title, message, data)
        SELECT
            rr.passenger_id,
            'ride_cancelled',
            'Ride Cancelled by Driver',
            format('The ride to "%s" scheduled for %s has been cancelled by the driver.',
                   NEW.destination_name,
                   to_char(NEW.departure_time, 'Mon DD, HH24:MI')),
            jsonb_build_object('ride_id', NEW.id)
        FROM public.ride_requests rr
        WHERE rr.ride_id = NEW.id AND rr.status IN ('pending', 'accepted');

        UPDATE public.ride_requests
        SET status = 'cancelled',
            updated_at = now()
        WHERE ride_id = NEW.id AND status IN ('pending', 'accepted');
    END IF;

    RETURN NEW;
END;
$$;
