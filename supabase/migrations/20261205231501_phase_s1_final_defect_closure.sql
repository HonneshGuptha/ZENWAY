-- ============================================================================
-- ZENWAY Migration: 20261205231501_phase_s1_final_defect_closure.sql
-- Description: Phase S1 Final Material Defect Closure
--   1. Admin credential invalidation: detect historical/weak default hashes in
--      admin_access_config; rotate & revoke sessions when coordinated via
--      app.settings.force_admin_key_invalidation = 'true' (otherwise warn so
--      out-of-band provisioning happens before lockout).
--   2. Vehicle metadata privacy: revoke sensitive compliance/document columns
--      on public.vehicles from anon & authenticated while preserving
--      grandfather_expires_at for RentPage eligibility; scope
--      vehicle_compliance_details rows to owner or elevated admin; add
--      get_admin_vehicle_verifications() RPC.
--   3. Notification recovery: fenced claim_token ownership in
--      claim_notification_dispatch() and complete_notification_dispatch(),
--      bounded attempt_count < 3 across 'retryable' & stale 'sending', and
--      strict 'unknown' preservation on ambiguous external outcomes.
-- ============================================================================

-- ============================================================================
-- 1. COORDINATED HISTORICAL / WEAK ADMIN CREDENTIAL INVALIDATION
-- ============================================================================

DO $$
DECLARE
    v_current_hash text;
    v_weak text;
    v_rotated_key text;
    v_force text;
BEGIN
    SELECT access_key_hash INTO v_current_hash
    FROM public.admin_access_config
    WHERE id = true;

    v_force := lower(COALESCE(NULLIF(trim(current_setting('app.settings.force_admin_key_invalidation', true)), ''), 'false'));

    IF v_current_hash IS NOT NULL THEN
        FOREACH v_weak IN ARRAY ARRAY['2077', 'zenway-admin', 'admin123', 'admin1234', 'password', '12345678']
        LOOP
            IF v_current_hash = extensions.crypt(v_weak, v_current_hash) THEN
                IF v_force = 'true' THEN
                    v_rotated_key := encode(gen_random_bytes(32), 'hex');
                    UPDATE public.admin_access_config
                    SET access_key_hash = extensions.crypt(v_rotated_key, extensions.gen_salt('bf')),
                        updated_at = now()
                    WHERE id = true;

                    DELETE FROM public.admin_sessions;
                    RAISE NOTICE 'Invalidated compromised/default admin access key and revoked admin_sessions.';
                ELSE
                    RAISE WARNING 'Weak or default admin access key detected; coordinate out-of-band rotation via provision_admin_access_key() before enabling force_admin_key_invalidation.';
                END IF;
                EXIT;
            END IF;
        END LOOP;
    END IF;
END $$;


-- ============================================================================
-- 2. VEHICLE SENSITIVE METADATA PRIVACY (PRESERVE grandfather_expires_at)
-- ============================================================================

REVOKE SELECT ON public.vehicles FROM PUBLIC, anon, authenticated;
GRANT SELECT (
    id, owner_id, type, title, description, brand_model,
    hourly_rate, daily_rate, deposit_amount, pickup_location,
    latitude, longitude, status, document_verification_status,
    grandfather_expires_at, ev_speed_class, transmission_type,
    is_registered_owner, puc_exempt, ev_exemption_verified,
    rc_status, insurance_status, insurance_suitability_status,
    insurance_use_type, puc_status, authorization_status,
    created_at, updated_at
) ON public.vehicles TO anon, authenticated;
GRANT SELECT ON public.vehicles TO service_role;

CREATE OR REPLACE VIEW public.vehicle_compliance_details AS
SELECT
    v.id,
    v.owner_id,
    v.title,
    v.type,
    v.ev_speed_class,
    v.ev_exemption_verified,
    v.transmission_type,
    v.is_registered_owner,
    v.rc_status,
    v.insurance_use_type,
    v.insurance_suitability_status,
    v.insurance_status,
    v.puc_exempt,
    v.puc_status,
    v.authorization_status,
    v.document_verification_status,
    v.created_at,
    v.updated_at,
    v.registration_number,
    v.rc_document_path,
    v.insurance_policy_number,
    v.insurance_document_path,
    v.insurance_expiry_date,
    v.puc_document_path,
    v.puc_expiry_date,
    v.authorization_document_path,
    v.grandfather_expires_at,
    v.document_rejection_reason,
    v.verified_at,
    CASE WHEN public.has_active_admin_session() THEN v.verified_by ELSE NULL END AS verified_by
FROM public.vehicles v
WHERE v.owner_id = auth.uid() OR public.has_active_admin_session();

REVOKE ALL ON public.vehicle_compliance_details FROM PUBLIC, anon;
GRANT SELECT ON public.vehicle_compliance_details TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_admin_vehicle_verifications()
RETURNS jsonb AS $$
BEGIN
    IF NOT public.has_active_admin_session() THEN
        RAISE EXCEPTION 'Access Denied: Valid verified administrator session required.';
    END IF;

    RETURN COALESCE((
        SELECT jsonb_agg(
            jsonb_build_object(
                'id', v.id,
                'owner_id', v.owner_id,
                'title', v.title,
                'type', v.type,
                'ev_speed_class', v.ev_speed_class,
                'ev_exemption_verified', v.ev_exemption_verified,
                'transmission_type', v.transmission_type,
                'registration_number', v.registration_number,
                'is_registered_owner', v.is_registered_owner,
                'rc_document_path', v.rc_document_path,
                'rc_status', v.rc_status,
                'insurance_policy_number', v.insurance_policy_number,
                'insurance_document_path', v.insurance_document_path,
                'insurance_expiry_date', v.insurance_expiry_date,
                'insurance_use_type', v.insurance_use_type,
                'insurance_suitability_status', v.insurance_suitability_status,
                'insurance_status', v.insurance_status,
                'puc_exempt', v.puc_exempt,
                'puc_document_path', v.puc_document_path,
                'puc_expiry_date', v.puc_expiry_date,
                'puc_status', v.puc_status,
                'authorization_document_path', v.authorization_document_path,
                'authorization_status', v.authorization_status,
                'document_verification_status', v.document_verification_status,
                'grandfather_expires_at', v.grandfather_expires_at,
                'document_rejection_reason', v.document_rejection_reason,
                'verified_at', v.verified_at,
                'owner', jsonb_build_object(
                    'id', p.id,
                    'full_name', p.full_name,
                    'university_name', p.university_name
                )
            )
            ORDER BY v.created_at DESC
        )
        FROM public.vehicles v
        LEFT JOIN public.profiles p ON p.id = v.owner_id
    ), '[]'::jsonb);
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public.get_admin_vehicle_verifications() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_admin_vehicle_verifications() TO authenticated, service_role;


-- ============================================================================
-- 3. FENCED ATOMIC NOTIFICATION RESERVATION & BOUNDED RECOVERY
-- ============================================================================

ALTER TABLE public.notification_dispatch_log
    DROP CONSTRAINT IF EXISTS notification_dispatch_log_delivery_state_check;

ALTER TABLE public.notification_dispatch_log
    ADD CONSTRAINT notification_dispatch_log_delivery_state_check
    CHECK (delivery_state IN ('sending', 'retryable', 'sent', 'unknown', 'rejected'));

ALTER TABLE public.notification_dispatch_log
    ADD COLUMN IF NOT EXISTS attempt_count integer NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS claimed_at timestamptz NOT NULL DEFAULT now(),
    ADD COLUMN IF NOT EXISTS claim_token uuid NULL;

CREATE OR REPLACE FUNCTION public.claim_notification_dispatch(
    p_dedup_key text,
    p_table_name text,
    p_event_type text,
    p_record_id uuid
)
RETURNS jsonb AS $$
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
        WHERE (
            public.notification_dispatch_log.delivery_state = 'retryable'
            OR (
                public.notification_dispatch_log.delivery_state = 'sending'
                AND public.notification_dispatch_log.claimed_at < now() - interval '5 minutes'
            )
        )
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
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public.claim_notification_dispatch(text, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_notification_dispatch(text, text, text, uuid) TO service_role;


CREATE OR REPLACE FUNCTION public.complete_notification_dispatch(
    p_dedup_key text,
    p_claim_token uuid,
    p_new_state text
)
RETURNS boolean AS $$
BEGIN
    IF current_user != 'service_role' AND COALESCE(auth.role(), '') != 'service_role' THEN
        RAISE EXCEPTION 'Access Denied: service_role required.';
    END IF;

    IF p_new_state NOT IN ('retryable', 'sent', 'unknown', 'rejected') THEN
        RAISE EXCEPTION 'Invalid notification delivery_state: %', p_new_state;
    END IF;

    UPDATE public.notification_dispatch_log
    SET delivery_state = p_new_state
    WHERE dedup_key = p_dedup_key
      AND claim_token = p_claim_token
      AND delivery_state = 'sending';

    RETURN FOUND;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public.complete_notification_dispatch(text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_notification_dispatch(text, uuid, text) TO service_role;
