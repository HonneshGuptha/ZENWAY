-- ============================================================================
-- ZENWAY Migration: 20261206220001_phase_s2_hardening.sql
-- Description: Phase S2 — Security, Transaction Integrity & Abuse Hardening
--   S2-A: Enforce has_active_admin_session() on remaining policies/triggers/RPCs;
--         prevent ordinary owners or cancellations from reversing admin moderation.
--   S2-B: Atomic, concurrency-safe cancel_transaction_with_reason() with strict
--         auth, status guards, and accepted-only ride seat restoration; harden
--         accept_rental_request() (DL expiry >= rental end_time, vehicle active &
--         unmoderated), accept_ride_request(), and accept_carry_offer().
--   S2-C: Duplicate student_id_number safeguard & verification document path
--         ownership validation.
--   S2-E: Harden suggest_campus_locality() (revoke anon, require verified
--         student, length <= 80, prevent rejected->pending flip by non-admins).
-- ============================================================================

-- ============================================================================
-- S2-A: ADMIN MODERATION LOCK & COMPLETE has_active_admin_session() COVERAGE
-- ============================================================================

ALTER TABLE public.vehicles
    ADD COLUMN IF NOT EXISTS admin_moderated boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS moderated_at timestamptz NULL,
    ADD COLUMN IF NOT EXISTS moderated_by uuid NULL;

CREATE OR REPLACE FUNCTION public.admin_moderate_listing(
    p_entity_type text,
    p_entity_id uuid,
    p_action text,
    p_reason text DEFAULT NULL::text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
BEGIN
    IF auth.uid() IS NULL OR NOT public.is_admin() OR NOT public.has_active_admin_session() THEN
        RAISE EXCEPTION 'Access Denied: Valid verified administrator session required.';
    END IF;

    IF p_entity_id IS NULL THEN
        RAISE EXCEPTION 'Invalid input: entity ID is required.';
    END IF;

    IF p_entity_type = 'vehicle' THEN
        IF p_action IS NULL OR p_action NOT IN ('pause', 'archive') THEN
            RAISE EXCEPTION 'Invalid moderation action % for entity type vehicle.', COALESCE(p_action, '<null>');
        END IF;

        UPDATE public.vehicles
        SET status = CASE WHEN p_action = 'archive' THEN 'archived'::public.listing_status ELSE 'paused'::public.listing_status END,
            admin_moderated = true,
            moderated_at = now(),
            moderated_by = auth.uid(),
            updated_at = now()
        WHERE id = p_entity_id;

    ELSIF p_entity_type = 'ride' THEN
        IF p_action IS DISTINCT FROM 'cancel' THEN
            RAISE EXCEPTION 'Invalid moderation action % for entity type ride.', COALESCE(p_action, '<null>');
        END IF;

        UPDATE public.rides
        SET status = 'cancelled',
            updated_at = now()
        WHERE id = p_entity_id AND status = 'scheduled'
          AND NOT EXISTS (SELECT 1 FROM public.ride_requests WHERE ride_id = p_entity_id AND status = 'accepted');

    ELSIF p_entity_type = 'carry' THEN
        IF p_action IS DISTINCT FROM 'cancel' THEN
            RAISE EXCEPTION 'Invalid moderation action % for entity type carry.', COALESCE(p_action, '<null>');
        END IF;

        UPDATE public.carry_requests
        SET status = 'cancelled',
            updated_at = now()
        WHERE id = p_entity_id AND status = 'open' AND assigned_carrier_id IS NULL;

    ELSE
        RAISE EXCEPTION 'Invalid entity type for moderation: %', COALESCE(p_entity_type, '<null>');
    END IF;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Moderation target % (%) not found or ineligible for moderation.', p_entity_type, p_entity_id;
    END IF;

    PERFORM public.create_audit_log(
        auth.uid(),
        'LISTING_MODERATED',
        p_entity_type,
        p_entity_id,
        jsonb_build_object('action', p_action, 'reason', p_reason)
    );

    RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.trg_vehicles_verification_tamper_and_invalidation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_is_elevated_admin boolean;
    v_has_doc_path_changed boolean := false;
    v_has_spec_changed boolean := false;
BEGIN
    v_is_elevated_admin := (
        current_user = 'service_role'
        OR COALESCE(auth.role(), '') = 'service_role'
        OR public.has_active_admin_session()
    );

    IF NOT v_is_elevated_admin THEN
        IF (NEW.document_verification_status IS DISTINCT FROM OLD.document_verification_status) OR
           (NEW.rc_status IS DISTINCT FROM OLD.rc_status) OR
           (NEW.insurance_status IS DISTINCT FROM OLD.insurance_status) OR
           (NEW.insurance_suitability_status IS DISTINCT FROM OLD.insurance_suitability_status) OR
           (NEW.insurance_use_type IS DISTINCT FROM OLD.insurance_use_type) OR
           (NEW.puc_status IS DISTINCT FROM OLD.puc_status) OR
           (NEW.puc_exempt IS DISTINCT FROM OLD.puc_exempt) OR
           (NEW.authorization_status IS DISTINCT FROM OLD.authorization_status) OR
           (NEW.ev_exemption_verified IS DISTINCT FROM OLD.ev_exemption_verified) OR
           (NEW.grandfather_expires_at IS DISTINCT FROM OLD.grandfather_expires_at) OR
           (NEW.document_rejection_reason IS DISTINCT FROM OLD.document_rejection_reason) OR
           (NEW.verified_at IS DISTINCT FROM OLD.verified_at) OR
           (NEW.verified_by IS DISTINCT FROM OLD.verified_by) OR
           (NEW.admin_moderated IS DISTINCT FROM OLD.admin_moderated) OR
           (NEW.moderated_at IS DISTINCT FROM OLD.moderated_at) OR
           (NEW.moderated_by IS DISTINCT FROM OLD.moderated_by) THEN
            RAISE EXCEPTION 'Access Denied: Verification statuses and admin metadata cannot be modified by vehicle owners.';
        END IF;

        IF OLD.admin_moderated = true AND NEW.status IS DISTINCT FROM OLD.status THEN
            RAISE EXCEPTION 'Access Denied: This vehicle has been moderated by an administrator and cannot be reactivated by the owner.';
        END IF;
    END IF;

    IF (NEW.registration_number IS DISTINCT FROM OLD.registration_number) THEN
        NEW.rc_status := 'pending';
        v_has_doc_path_changed := true;
    END IF;

    IF (NEW.rc_document_path IS DISTINCT FROM OLD.rc_document_path) THEN
        NEW.rc_status := 'pending';
        v_has_doc_path_changed := true;
    END IF;

    IF (NEW.insurance_document_path IS DISTINCT FROM OLD.insurance_document_path) OR
       (NEW.insurance_policy_number IS DISTINCT FROM OLD.insurance_policy_number) OR
       (NEW.insurance_expiry_date IS DISTINCT FROM OLD.insurance_expiry_date) THEN
        NEW.insurance_status := 'pending';
        NEW.insurance_suitability_status := 'requires_review';
        v_has_doc_path_changed := true;
    END IF;

    IF (NEW.puc_document_path IS DISTINCT FROM OLD.puc_document_path) OR
       (NEW.puc_expiry_date IS DISTINCT FROM OLD.puc_expiry_date) THEN
        NEW.puc_status := 'pending';
        v_has_doc_path_changed := true;
    END IF;

    IF (NEW.authorization_document_path IS DISTINCT FROM OLD.authorization_document_path) THEN
        NEW.authorization_status := 'pending';
        v_has_doc_path_changed := true;
    END IF;

    IF (NEW.is_registered_owner IS DISTINCT FROM OLD.is_registered_owner) THEN
        IF NOT NEW.is_registered_owner THEN
            NEW.authorization_status := 'pending';
        ELSE
            NEW.authorization_status := 'not_required';
        END IF;
        v_has_spec_changed := true;
    END IF;

    IF (NEW.ev_speed_class IS DISTINCT FROM OLD.ev_speed_class) THEN
        NEW.ev_exemption_verified := false;
        v_has_spec_changed := true;
    END IF;

    IF (NEW.transmission_type IS DISTINCT FROM OLD.transmission_type) THEN
        v_has_spec_changed := true;
    END IF;

    IF (v_has_doc_path_changed OR v_has_spec_changed) AND NOT v_is_elevated_admin THEN
        NEW.document_verification_status := 'pending';
        NEW.verified_at := NULL;
        NEW.verified_by := NULL;
        NEW.document_rejection_reason := NULL;

        IF OLD.document_verification_status IN ('approved', 'legacy_grandfathered') THEN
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
                'vehicle',
                NEW.id,
                NEW.owner_id,
                NULL,
                'auto_invalidated',
                OLD.document_verification_status,
                'pending',
                'Owner modified vehicle compliance documents or classification details.',
                auth.uid()
            );
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.trg_renter_dl_tamper_protection()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NOT (
        current_user = 'service_role'
        OR COALESCE(auth.role(), '') = 'service_role'
        OR public.has_active_admin_session()
    ) THEN
        IF (NEW.reviewed_by IS DISTINCT FROM OLD.reviewed_by) OR
           (NEW.reviewed_at IS DISTINCT FROM OLD.reviewed_at) OR
           (NEW.rejection_reason IS DISTINCT FROM OLD.rejection_reason) THEN
            RAISE EXCEPTION 'Access Denied: Only administrators can modify driving licence review status and reasons.';
        END IF;

        IF (NEW.status IS DISTINCT FROM OLD.status) THEN
            IF NOT (
                (OLD.status = 'draft' AND NEW.status = 'pending') OR
                (OLD.status IN ('approved', 'pending') AND NEW.status = 'superseded')
            ) THEN
                RAISE EXCEPTION 'Access Denied: Only administrators can modify driving licence review status.';
            END IF;
        END IF;

        IF NEW.is_current = true AND OLD.is_current = false THEN
            IF OLD.status IN ('rejected', 'expired', 'superseded') THEN
                RAISE EXCEPTION 'Access Denied: Historical, rejected, or expired driving licences cannot be reactivated as current.';
            END IF;
            IF OLD.status = 'draft' AND NEW.status != 'pending' THEN
                RAISE EXCEPTION 'Access Denied: Draft driving licences can only become current upon pending finalization.';
            END IF;
        END IF;
    END IF;

    NEW.updated_at := now();
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.guard_maintenance_mode_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF public.is_maintenance_mode() THEN
        IF (auth.uid() IS NULL AND current_user IN ('postgres', 'supabase_admin'))
           OR current_user = 'service_role'
           OR COALESCE(auth.role(), '') = 'service_role'
           OR public.has_active_admin_session() THEN
            IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
        END IF;

        RAISE EXCEPTION 'Maintenance Mode: ZENWAY exchange operations are temporarily paused for scheduled maintenance.';
    END IF;

    IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END;
$$;

ALTER POLICY "Allow read campus localities" ON public.campus_localities
    USING (status = 'approved' OR public.has_active_admin_session());

ALTER POLICY "Allow admin manage campus localities" ON public.campus_localities
    USING (public.has_active_admin_session())
    WITH CHECK (public.has_active_admin_session());

ALTER POLICY "vehicle_images_insert_owner" ON public.vehicle_images
    WITH CHECK (EXISTS (SELECT 1 FROM public.vehicles WHERE vehicles.id = vehicle_images.vehicle_id AND (vehicles.owner_id = auth.uid() OR public.has_active_admin_session())));

ALTER POLICY "vehicle_images_update_owner" ON public.vehicle_images
    USING (EXISTS (SELECT 1 FROM public.vehicles WHERE vehicles.id = vehicle_images.vehicle_id AND (vehicles.owner_id = auth.uid() OR public.has_active_admin_session())));

ALTER POLICY "vehicle_images_delete_owner" ON public.vehicle_images
    USING (EXISTS (SELECT 1 FROM public.vehicles WHERE vehicles.id = vehicle_images.vehicle_id AND (vehicles.owner_id = auth.uid() OR public.has_active_admin_session())));

DO $$
DECLARE
    v_tbl text;
BEGIN
    FOREACH v_tbl IN ARRAY ARRAY['vehicles', 'rental_requests', 'rides', 'ride_requests', 'carry_requests', 'carry_offers']
    LOOP
        EXECUTE format('ALTER POLICY maintenance_block_insert ON public.%I WITH CHECK ((NOT public.is_maintenance_mode()) OR public.has_active_admin_session())', v_tbl);
        EXECUTE format('ALTER POLICY maintenance_block_update ON public.%I USING ((NOT public.is_maintenance_mode()) OR public.has_active_admin_session()) WITH CHECK ((NOT public.is_maintenance_mode()) OR public.has_active_admin_session())', v_tbl);
        EXECUTE format('ALTER POLICY maintenance_block_delete ON public.%I USING ((NOT public.is_maintenance_mode()) OR public.has_active_admin_session())', v_tbl);
    END LOOP;
END $$;


-- ============================================================================
-- S2-B: LIFECYCLE INTEGRITY, ATOMIC CANCELLATION & SEAT/DL VALIDATION
-- ============================================================================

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

        IF v_rent.status NOT IN ('pending', 'accepted', 'active') THEN
            RAISE EXCEPTION 'Cannot cancel rental in % status.', v_rent.status;
        END IF;

        UPDATE public.rental_requests
        SET status = 'cancelled',
            cancellation_reason = p_reason,
            updated_at = now()
        WHERE id = p_request_id;

        SELECT id, status, admin_moderated INTO v_veh
        FROM public.vehicles
        WHERE id = v_rent.vehicle_id
        FOR UPDATE;

        IF FOUND AND v_veh.status NOT IN ('paused', 'archived') AND v_veh.admin_moderated = false THEN
            UPDATE public.vehicles
            SET status = 'available', updated_at = now()
            WHERE id = v_veh.id;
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

        IF v_ride.status NOT IN ('pending', 'accepted') THEN
            RAISE EXCEPTION 'Cannot cancel ride request in % status.', v_ride.status;
        END IF;

        UPDATE public.ride_requests
        SET status = 'cancelled',
            cancellation_reason = p_reason,
            updated_at = now()
        WHERE id = p_request_id;

        -- Seat restoration on accepted->cancelled is handled atomically by AFTER UPDATE trigger on_ride_request_cancelled().
        -- Do NOT increment available_seats again here (avoids double-counting).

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

        IF v_carry.status NOT IN ('open', 'accepted') THEN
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

    -- Verify renter driving licence covers the full rental period (for motorized vehicles)
    v_end_ist_date := (v_end_time AT TIME ZONE 'Asia/Kolkata')::date;
    IF v_veh.type IN ('car', 'motorcycle') OR (v_veh.type = 'e_scooter' AND NOT (v_veh.ev_speed_class = 'low_speed_exempt' AND v_veh.ev_exemption_verified = true)) THEN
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
BEGIN
    PERFORM set_config('zenway.in_accept_ride_rpc', 'true', true);

    IF NOT public.has_active_admin_session() AND NOT public.is_profile_complete(auth.uid()) THEN
        RAISE EXCEPTION 'Incomplete profile: You must complete your university and phone number before accepting ride requests.';
    END IF;

    SELECT ride_id, passenger_id, seats_requested
    INTO v_ride_id, v_passenger_id, v_seats_requested
    FROM public.ride_requests
    WHERE id = p_request_id AND status = 'pending'
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Ride request not found or not in pending state.';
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
BEGIN
    PERFORM set_config('zenway.in_accept_carry_rpc', 'true', true);

    IF NOT public.has_active_admin_session() AND NOT public.is_profile_complete(auth.uid()) THEN
        RAISE EXCEPTION 'Incomplete profile: You must complete your university and phone number before accepting carry offers.';
    END IF;

    SELECT request_id, carrier_id
    INTO v_request_id, v_carrier_id
    FROM public.carry_offers
    WHERE id = p_offer_id AND status = 'pending'
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Carry offer not found or not in pending state.';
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
-- S2-C: DUPLICATE STUDENT IDENTITY SAFEGUARD
-- ============================================================================

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM public.student_verifications
        WHERE status IN ('pending', 'approved')
        GROUP BY upper(trim(student_id_number))
        HAVING count(*) > 1
    ) THEN
        CREATE UNIQUE INDEX IF NOT EXISTS ux_student_verifications_active_id_number
            ON public.student_verifications (upper(trim(student_id_number)))
            WHERE status IN ('pending', 'approved');
    ELSE
        RAISE WARNING 'Duplicate active student_id_number rows already exist; resolve before enforcing unique index.';
    END IF;
END $$;


-- ============================================================================
-- S2-E: LOCALITY SUGGESTION AUTHORIZATION & ABUSE PREVENTION
-- ============================================================================

CREATE OR REPLACE FUNCTION public.suggest_campus_locality(p_name text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_trimmed text;
    v_normalized text;
    v_id uuid;
    v_status text;
    v_count integer;
    v_pending_total integer;
BEGIN
    IF auth.uid() IS NULL OR NOT public.is_verified_student() THEN
        RAISE EXCEPTION 'Access Denied: Only verified students can suggest campus hubs.';
    END IF;

    v_trimmed := regexp_replace(trim(COALESCE(p_name, '')), '\s+', ' ', 'g');

    IF length(v_trimmed) < 2 OR length(v_trimmed) > 80 THEN
        RAISE EXCEPTION 'Hub name must be between 2 and 80 characters long.';
    END IF;

    v_normalized := lower(v_trimmed);

    SELECT id, status, suggestion_count
    INTO v_id, v_status, v_count
    FROM public.campus_localities
    WHERE normalized_name = v_normalized;

    IF FOUND THEN
        IF v_status = 'approved' THEN
            RETURN jsonb_build_object('status', 'already_approved', 'name', v_trimmed, 'suggestion_count', v_count);
        ELSIF v_status = 'pending' THEN
            UPDATE public.campus_localities
            SET suggestion_count = suggestion_count + 1,
                updated_at = now()
            WHERE id = v_id
            RETURNING suggestion_count INTO v_count;
            RETURN jsonb_build_object('status', 'incremented', 'suggestion_count', v_count, 'name', v_trimmed);
        ELSIF v_status = 'rejected' THEN
            IF NOT public.has_active_admin_session() THEN
                RAISE EXCEPTION 'Hub suggestion was previously rejected by administration.';
            END IF;
            UPDATE public.campus_localities
            SET status = 'pending',
                suggestion_count = suggestion_count + 1,
                updated_at = now()
            WHERE id = v_id
            RETURNING suggestion_count INTO v_count;
            RETURN jsonb_build_object('status', 'resuggested', 'suggestion_count', v_count, 'name', v_trimmed);
        END IF;
    ELSE
        SELECT count(*) INTO v_pending_total FROM public.campus_localities WHERE status = 'pending';
        IF v_pending_total >= 50 AND NOT public.has_active_admin_session() THEN
            RAISE EXCEPTION 'Rate Limit: Too many pending hub suggestions awaiting review.';
        END IF;

        INSERT INTO public.campus_localities (name, normalized_name, status, suggestion_count)
        VALUES (v_trimmed, v_normalized, 'pending', 1)
        RETURNING suggestion_count INTO v_count;

        RETURN jsonb_build_object('status', 'created', 'suggestion_count', 1, 'name', v_trimmed);
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.suggest_campus_locality(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.suggest_campus_locality(text) TO authenticated, service_role;


-- ============================================================================
-- S2-A/S2-B: HARDEN protect_rental_request_owner() (ADMIN SESSION + MODERATION)
-- ============================================================================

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

            -- Free vehicle upon completion or cancellation only if it is booked and not admin-moderated
            IF NEW.status IN ('completed', 'cancelled') THEN
                UPDATE public.vehicles
                SET status = 'available', updated_at = now()
                WHERE id = NEW.vehicle_id
                  AND COALESCE(admin_moderated, false) = false
                  AND status NOT IN ('paused', 'archived');
            END IF;
        END IF;
    END IF;

    RETURN NEW;
END;
$$;
