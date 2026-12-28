-- Migration: 20261228105501_final_functional_hardening.sql
-- Purpose:
--   1. Make log_exchange_cancellation() idempotent when cancel_transaction_with_reason()
--      has already written TRANSACTION_CANCELLED to public.audit_logs (eliminates HTTP 400
--      and prevents duplicate audit rows while preserving participant authorization).
--   2. Record immutable public.audit_logs entries for admin decisions in
--      review_student_verification(), review_vehicle_documents(), and review_renter_dl().

-- 1. Idempotent log_exchange_cancellation()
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
    v_clean_category text := left(trim(COALESCE(NULLIF(p_category, ''), 'other')), 120);
    v_clean_explanation text := left(trim(COALESCE(p_explanation, '')), 1000);
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('cancel_audit:' || v_service || ':' || p_request_id::text));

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

    SELECT al.id INTO v_log_id
    FROM public.audit_logs al
    WHERE al.target_entity = v_service
      AND al.target_id = p_request_id
      AND al.action = 'TRANSACTION_CANCELLED'
    ORDER BY al.created_at ASC
    LIMIT 1;

    IF v_log_id IS NOT NULL THEN
        -- Enrich existing cancellation audit row once without creating a duplicate.
        UPDATE public.audit_logs
        SET details = COALESCE(details, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
            'category', v_clean_category,
            'explanation', NULLIF(v_clean_explanation, ''),
            'service', v_service
        ))
        WHERE id = v_log_id
          AND (details IS NULL OR NOT (details ? 'category'));

        RETURN v_log_id;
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
        jsonb_strip_nulls(jsonb_build_object(
            'category', v_clean_category,
            'explanation', NULLIF(v_clean_explanation, ''),
            'service', v_service
        ))
    )
    RETURNING id INTO v_log_id;

    RETURN v_log_id;
END;
$$;

REVOKE ALL ON FUNCTION public.log_exchange_cancellation(text, uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.log_exchange_cancellation(text, uuid, text, text) TO authenticated, service_role;

-- 2. Admin student verification review with audit_logs entry
CREATE OR REPLACE FUNCTION public.review_student_verification(
    p_verification_id uuid,
    p_decision text,
    p_reason text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_admin_id uuid := auth.uid();
    v_clean_reason text;
    v_user_id uuid;
    v_prev_status text;
    v_doc_type text;
BEGIN
    IF v_admin_id IS NULL OR NOT public.is_admin() OR NOT public.has_active_admin_session() THEN
        RAISE EXCEPTION 'Access Denied: Valid verified administrator session required.';
    END IF;

    IF p_decision NOT IN ('approved', 'rejected') THEN
        RAISE EXCEPTION 'Invalid Decision: Decision must be approved or rejected.';
    END IF;

    SELECT user_id, status::text, document_type::text
    INTO v_user_id, v_prev_status, v_doc_type
    FROM public.student_verifications
    WHERE id = p_verification_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Verification record not found.';
    END IF;

    IF p_decision = 'rejected' THEN
        v_clean_reason := NULLIF(trim(p_reason), '');
        IF v_clean_reason IS NULL THEN
            RAISE EXCEPTION 'A rejection reason is required when rejecting verification.';
        END IF;
    END IF;

    UPDATE public.student_verifications
    SET status = p_decision::public.verification_submission_status,
        rejection_reason = CASE WHEN p_decision = 'rejected' THEN v_clean_reason ELSE NULL END,
        reviewed_by = v_admin_id,
        reviewed_at = now()
    WHERE id = p_verification_id;

    INSERT INTO public.audit_logs (
        actor_id,
        action,
        target_entity,
        target_id,
        details
    ) VALUES (
        v_admin_id,
        CASE WHEN p_decision = 'approved' THEN 'STUDENT_VERIFICATION_APPROVED' ELSE 'STUDENT_VERIFICATION_REJECTED' END,
        'student_verification',
        p_verification_id,
        jsonb_strip_nulls(jsonb_build_object(
            'decision', p_decision,
            'previous_status', v_prev_status,
            'status', p_decision,
            'user_id', v_user_id,
            'document_type', v_doc_type,
            'reason', v_clean_reason
        ))
    );

    RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.review_student_verification(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_student_verification(uuid, text, text) TO authenticated, service_role;

-- 3. Admin vehicle document review with audit_logs + verification_audit_logs entries
CREATE OR REPLACE FUNCTION public.review_vehicle_documents(
    p_vehicle_id uuid,
    p_overall_status text,
    p_rejection_reason text DEFAULT NULL,
    p_rc_status text DEFAULT NULL,
    p_insurance_status text DEFAULT NULL,
    p_insurance_suitability_status text DEFAULT NULL,
    p_insurance_use_type text DEFAULT NULL,
    p_puc_status text DEFAULT NULL,
    p_puc_exempt boolean DEFAULT NULL,
    p_authorization_status text DEFAULT NULL,
    p_ev_exemption_verified boolean DEFAULT NULL,
    p_notes text DEFAULT NULL,
    p_expected_status text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_admin_id uuid;
    v_owner_id uuid;
    v_prev_status text;
    v_type text;
    v_curr_rc_status text;
    v_curr_ins_status text;
    v_curr_ins_suit text;
    v_curr_puc_status text;
    v_curr_puc_exempt boolean;
    v_curr_auth_status text;
    v_curr_is_reg_owner boolean;
    v_curr_ev_class text;
    v_curr_ev_exempt boolean;
    v_final_rc_status text;
    v_final_ins_status text;
    v_final_ins_suit text;
    v_final_puc_status text;
    v_final_puc_exempt boolean;
    v_final_auth_status text;
    v_final_ev_exempt boolean;
BEGIN
    v_admin_id := auth.uid();
    IF v_admin_id IS NULL OR NOT public.is_admin() OR NOT public.has_active_admin_session() THEN
        RAISE EXCEPTION 'Access Denied: Valid verified administrator session required.';
    END IF;

    IF p_overall_status NOT IN ('approved', 'rejected', 'pending') THEN
        RAISE EXCEPTION 'Invalid Status: Overall status must be approved, rejected, or pending.';
    END IF;

    SELECT
        owner_id,
        document_verification_status,
        type::text,
        rc_status,
        insurance_status,
        insurance_suitability_status,
        puc_status,
        puc_exempt,
        authorization_status,
        is_registered_owner,
        ev_speed_class,
        ev_exemption_verified
    INTO
        v_owner_id,
        v_prev_status,
        v_type,
        v_curr_rc_status,
        v_curr_ins_status,
        v_curr_ins_suit,
        v_curr_puc_status,
        v_curr_puc_exempt,
        v_curr_auth_status,
        v_curr_is_reg_owner,
        v_curr_ev_class,
        v_curr_ev_exempt
    FROM public.vehicles
    WHERE id = p_vehicle_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Vehicle not found.';
    END IF;

    IF p_expected_status IS NOT NULL AND v_prev_status IS DISTINCT FROM p_expected_status THEN
        RAISE EXCEPTION 'Stale Review Conflict: Vehicle document verification status was changed from % to % by another session.', p_expected_status, v_prev_status;
    END IF;

    v_final_rc_status := COALESCE(p_rc_status, v_curr_rc_status);
    v_final_ins_status := COALESCE(p_insurance_status, v_curr_ins_status);
    v_final_ins_suit := COALESCE(p_insurance_suitability_status, v_curr_ins_suit);
    v_final_puc_status := COALESCE(p_puc_status, v_curr_puc_status);
    v_final_puc_exempt := COALESCE(p_puc_exempt, v_curr_puc_exempt, false);
    v_final_auth_status := COALESCE(p_authorization_status, v_curr_auth_status);
    v_final_ev_exempt := COALESCE(p_ev_exemption_verified, v_curr_ev_exempt, false);

    IF p_overall_status = 'approved' THEN
        IF v_type != 'bicycle' THEN
            IF v_type = 'e_scooter' AND v_curr_ev_class = 'low_speed_exempt' AND v_final_ev_exempt = true THEN
                NULL;
            ELSE
                IF v_final_rc_status != 'approved' THEN
                    RAISE EXCEPTION 'Cannot approve vehicle: Registration Certificate (RC) is not approved.';
                END IF;
            END IF;

            IF v_final_ins_status != 'approved' THEN
                RAISE EXCEPTION 'Cannot approve vehicle: Insurance policy is not approved.';
            END IF;
            IF v_final_ins_suit != 'suitable' THEN
                RAISE EXCEPTION 'Cannot approve vehicle: Insurance suitability must be marked suitable.';
            END IF;

            IF NOT v_final_puc_exempt THEN
                IF v_final_puc_status != 'approved' THEN
                    RAISE EXCEPTION 'Cannot approve vehicle: PUC certificate is not approved.';
                END IF;
            END IF;

            IF NOT v_curr_is_reg_owner THEN
                IF v_final_auth_status != 'approved' THEN
                    RAISE EXCEPTION 'Cannot approve vehicle: Owner authorization letter is not approved.';
                END IF;
            END IF;
        END IF;
    END IF;

    UPDATE public.vehicles
    SET
        document_verification_status = p_overall_status,
        document_rejection_reason = CASE WHEN p_overall_status = 'rejected' THEN p_rejection_reason ELSE NULL END,
        rc_status = v_final_rc_status,
        insurance_status = v_final_ins_status,
        insurance_suitability_status = v_final_ins_suit,
        insurance_use_type = COALESCE(p_insurance_use_type, insurance_use_type),
        puc_status = v_final_puc_status,
        puc_exempt = v_final_puc_exempt,
        authorization_status = v_final_auth_status,
        ev_exemption_verified = v_final_ev_exempt,
        verified_at = CASE WHEN p_overall_status = 'pending' THEN NULL ELSE now() END,
        verified_by = CASE WHEN p_overall_status = 'pending' THEN NULL ELSE v_admin_id END,
        updated_at = now()
    WHERE id = p_vehicle_id;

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
        p_vehicle_id,
        v_owner_id,
        'vehicle_papers',
        CASE
            WHEN p_overall_status = 'approved' THEN 'approved'
            WHEN p_overall_status = 'rejected' THEN 'rejected'
            ELSE 'pending_review'
        END,
        v_prev_status,
        p_overall_status,
        COALESCE(p_rejection_reason, p_notes),
        v_admin_id
    );

    INSERT INTO public.audit_logs (
        actor_id,
        action,
        target_entity,
        target_id,
        details
    ) VALUES (
        v_admin_id,
        CASE
            WHEN p_overall_status = 'approved' THEN 'VEHICLE_VERIFICATION_APPROVED'
            WHEN p_overall_status = 'rejected' THEN 'VEHICLE_VERIFICATION_REJECTED'
            ELSE 'VEHICLE_VERIFICATION_PENDING'
        END,
        'vehicle',
        p_vehicle_id,
        jsonb_strip_nulls(jsonb_build_object(
            'decision', p_overall_status,
            'previous_status', v_prev_status,
            'status', p_overall_status,
            'owner_id', v_owner_id,
            'vehicle_type', v_type,
            'reason', COALESCE(NULLIF(trim(p_rejection_reason), ''), NULLIF(trim(p_notes), ''))
        ))
    );

    RETURN jsonb_build_object(
        'success', true,
        'vehicle_id', p_vehicle_id,
        'document_verification_status', p_overall_status
    );
END;
$$;

REVOKE ALL ON FUNCTION public.review_vehicle_documents(uuid, text, text, text, text, text, text, text, boolean, text, boolean, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_vehicle_documents(uuid, text, text, text, text, text, text, text, boolean, text, boolean, text, text) TO authenticated, service_role;

-- 4. Admin renter driving licence review with audit_logs + verification_audit_logs entries
CREATE OR REPLACE FUNCTION public.review_renter_dl(
    p_licence_id uuid,
    p_decision text,
    p_rejection_reason text DEFAULT NULL,
    p_notes text DEFAULT NULL,
    p_expected_status text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_admin_id uuid;
    v_user_id uuid;
    v_prev_status text;
    v_is_current boolean;
BEGIN
    v_admin_id := auth.uid();
    IF v_admin_id IS NULL OR NOT public.is_admin() OR NOT public.has_active_admin_session() THEN
        RAISE EXCEPTION 'Access Denied: Valid verified administrator session required.';
    END IF;

    IF p_decision NOT IN ('approved', 'rejected') THEN
        RAISE EXCEPTION 'Invalid Decision: Decision must be approved or rejected.';
    END IF;

    SELECT user_id, status, is_current
    INTO v_user_id, v_prev_status, v_is_current
    FROM public.renter_driving_licences
    WHERE id = p_licence_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Driving licence record not found.';
    END IF;

    IF NOT v_is_current OR v_prev_status = 'superseded' THEN
        RAISE EXCEPTION 'Stale Review Conflict: This driving licence submission is no longer current or has been superseded.';
    END IF;

    IF p_expected_status IS NOT NULL AND v_prev_status IS DISTINCT FROM p_expected_status THEN
        RAISE EXCEPTION 'Stale Review Conflict: Driving licence status was changed from % to % by another session.', p_expected_status, v_prev_status;
    END IF;

    UPDATE public.renter_driving_licences
    SET
        status = p_decision,
        rejection_reason = CASE WHEN p_decision = 'rejected' THEN p_rejection_reason ELSE NULL END,
        reviewed_at = now(),
        reviewed_by = v_admin_id,
        updated_at = now()
    WHERE id = p_licence_id;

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
        'renter_dl',
        p_licence_id,
        v_user_id,
        'driving_licence',
        p_decision,
        v_prev_status,
        p_decision,
        COALESCE(p_rejection_reason, p_notes),
        v_admin_id
    );

    INSERT INTO public.audit_logs (
        actor_id,
        action,
        target_entity,
        target_id,
        details
    ) VALUES (
        v_admin_id,
        CASE WHEN p_decision = 'approved' THEN 'DL_VERIFICATION_APPROVED' ELSE 'DL_VERIFICATION_REJECTED' END,
        'renter_dl',
        p_licence_id,
        jsonb_strip_nulls(jsonb_build_object(
            'decision', p_decision,
            'previous_status', v_prev_status,
            'status', p_decision,
            'user_id', v_user_id,
            'reason', COALESCE(NULLIF(trim(p_rejection_reason), ''), NULLIF(trim(p_notes), ''))
        ))
    );

    RETURN jsonb_build_object(
        'success', true,
        'licence_id', p_licence_id,
        'status', p_decision
    );
END;
$$;

REVOKE ALL ON FUNCTION public.review_renter_dl(uuid, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_renter_dl(uuid, text, text, text, text) TO authenticated, service_role;
