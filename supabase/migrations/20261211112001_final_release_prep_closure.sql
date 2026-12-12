-- ============================================================================
-- ZENWAY Final Release Preparation — Narrow Integrity Closure (Migration 55)
-- 1. Prevent overwriting/uploading over approved student-ID storage objects
--    while preserving rejected/new resubmissions and elevated admin overrides.
-- 2. Serialize concurrent submit_transaction_dispute() & cancellation-audit
--    writes with transaction-scoped advisory locks + active-dispute index.
-- ============================================================================

-- 1. Student-ID Storage Immutability for Approved Verifications
CREATE OR REPLACE FUNCTION public.can_modify_student_id_storage(p_folder_uid text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT
        public.has_active_admin_session()
        OR (
            auth.uid() IS NOT NULL
            AND p_folder_uid = auth.uid()::text
            AND EXISTS (
                SELECT 1 FROM public.profiles p
                WHERE p.id = auth.uid()
                  AND p.registration_status = 'approved'
            )
            AND NOT EXISTS (
                SELECT 1 FROM public.student_verifications sv
                WHERE sv.user_id = auth.uid()
                  AND sv.status = 'approved'
            )
        );
$$;

REVOKE EXECUTE ON FUNCTION public.can_modify_student_id_storage(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_modify_student_id_storage(text) TO authenticated, service_role;

ALTER POLICY student_ids_upload_owner ON storage.objects
    WITH CHECK (
        bucket_id = 'student-ids'
        AND public.can_modify_student_id_storage((storage.foldername(name))[1])
    );

ALTER POLICY student_ids_update_owner ON storage.objects
    USING (
        bucket_id = 'student-ids'
        AND public.can_modify_student_id_storage((storage.foldername(name))[1])
    )
    WITH CHECK (
        bucket_id = 'student-ids'
        AND public.can_modify_student_id_storage((storage.foldername(name))[1])
    );

-- 2. Advisory Locks for Duplicate Dispute & Cancellation Audit Races
CREATE UNIQUE INDEX IF NOT EXISTS ux_disputes_active_tx
    ON public.disputes (transaction_type, transaction_id)
    WHERE status IN ('open', 'under_review');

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

    PERFORM pg_advisory_xact_lock(hashtext('dispute:' || v_tx_type || ':' || p_transaction_id::text));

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
