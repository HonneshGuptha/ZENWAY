-- ============================================================================
-- ZENWAY Migration: 20261128000001_p0_emergency_prod_containment.sql
-- Description: P0 Emergency Production Containment (B1-compatible, forward-only)
--   1. Revoke PUBLIC/anon/authenticated access to backup, reset & test RPCs.
--   2. Close anon & unauthorized authenticated profiles.email, upi_id, and
--      registration_rejection_reason exposure; add get_admin_verifications().
--   3. Revoke table-level SELECT on public.vehicles and grant only safe public
--      columns (preserving grandfather_expires_at); add get_admin_vehicle_verifications().
--   4. Revoke send_inapp_notification & create_audit_log; drop permissive
--      authenticated_insert_audit_logs policy; add authorized server-side
--      log_exchange_cancellation() and submit_safety_report() RPCs.
--   5. Harden notify_exchange_on_insert() / notify_exchange_on_update() to use
--      Vault-backed X-Zenway-Webhook-Secret & URL without service_role_key.
-- ============================================================================

-- ============================================================================
-- 1. BACKUP, DESTRUCTIVE RESET & TEST-ONLY RPC CONTAINMENT
-- ============================================================================

CREATE OR REPLACE FUNCTION public.get_presentation_backup_data()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_env text;
BEGIN
    v_env := lower(COALESCE(NULLIF(trim(current_setting('app.settings.environment', true)), ''), 'production'));
    IF v_env IN ('production', 'prod') THEN
        RAISE EXCEPTION 'Forbidden: Backup export RPC is disabled in production.';
    END IF;

    IF COALESCE(auth.jwt()->>'role', '') <> 'service_role'
       AND current_user <> 'service_role'
       AND session_user <> 'service_role' THEN
        RAISE EXCEPTION 'Forbidden: service_role required.';
    END IF;

    RETURN jsonb_build_object(
        'exported_at', now(),
        'records_to_delete', jsonb_build_object(
            'reviews', COALESCE((SELECT jsonb_agg(to_jsonb(r)) FROM public.reviews r), '[]'::jsonb),
            'disputes', COALESCE((SELECT jsonb_agg(to_jsonb(d)) FROM public.disputes d), '[]'::jsonb),
            'carry_offers', COALESCE((SELECT jsonb_agg(to_jsonb(co)) FROM public.carry_offers co), '[]'::jsonb),
            'ride_requests', COALESCE((SELECT jsonb_agg(to_jsonb(rq)) FROM public.ride_requests rq), '[]'::jsonb),
            'rental_requests', COALESCE((SELECT jsonb_agg(to_jsonb(rr)) FROM public.rental_requests rr), '[]'::jsonb),
            'vehicle_images', COALESCE((SELECT jsonb_agg(to_jsonb(vi)) FROM public.vehicle_images vi), '[]'::jsonb),
            'notifications', COALESCE((SELECT jsonb_agg(to_jsonb(n)) FROM public.notifications n), '[]'::jsonb),
            'carry_requests', COALESCE((SELECT jsonb_agg(to_jsonb(cr)) FROM public.carry_requests cr), '[]'::jsonb),
            'rides', COALESCE((SELECT jsonb_agg(to_jsonb(ri)) FROM public.rides ri), '[]'::jsonb),
            'vehicles', COALESCE((SELECT jsonb_agg(to_jsonb(v)) FROM public.vehicles v), '[]'::jsonb)
        )
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.confirm_test_user_email(p_email text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
    v_env text;
BEGIN
    v_env := lower(COALESCE(NULLIF(trim(current_setting('app.settings.environment', true)), ''), 'production'));
    IF v_env IN ('production', 'prod') THEN
        RAISE EXCEPTION 'Forbidden: confirm_test_user_email is disabled in production.';
    END IF;

    IF COALESCE(auth.jwt()->>'role', '') <> 'service_role'
       AND current_user <> 'service_role'
       AND session_user <> 'service_role' THEN
        RAISE EXCEPTION 'Forbidden: service_role required.';
    END IF;

    UPDATE auth.users
    SET email_confirmed_at = COALESCE(email_confirmed_at, now())
    WHERE email = p_email;

    RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.get_presentation_backup_data() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_presentation_backup_data() TO service_role;

REVOKE ALL ON FUNCTION public.execute_presentation_clean_slate_reset(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.execute_presentation_clean_slate_reset(text) TO service_role;

REVOKE ALL ON FUNCTION public.clean_slate_demo_reset(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.clean_slate_demo_reset(text) TO service_role;

REVOKE ALL ON FUNCTION public.confirm_test_user_email(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_test_user_email(text) TO service_role;


-- ============================================================================
-- 2. PROFILES EMAIL, UPI & REGISTRATION REJECTION METADATA CONTAINMENT
-- ============================================================================

DROP POLICY IF EXISTS "profiles_select_public" ON public.profiles;
DROP POLICY IF EXISTS "profiles_select_own_or_admin" ON public.profiles;
CREATE POLICY "profiles_select_own_or_admin"
    ON public.profiles
    FOR SELECT
    TO authenticated
    USING (id = auth.uid() OR public.has_active_admin_session());

REVOKE SELECT (email, upi_id) ON public.profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT (email, upi_id) ON public.profiles TO service_role;

CREATE OR REPLACE VIEW public.public_profiles AS
SELECT
    p.id,
    p.full_name,
    p.university_name,
    p.avatar_url,
    p.bio,
    p.role,
    p.verification_status,
    p.created_at,
    CASE
        WHEN auth.uid() = p.id THEN COALESCE(p.phone, p.phone_number)
        WHEN public.has_active_admin_session() THEN COALESCE(p.phone, p.phone_number)
        WHEN EXISTS (
            SELECT 1 FROM public.rental_requests rr
            WHERE ((rr.renter_id = auth.uid() AND rr.owner_id = p.id)
                OR (rr.owner_id = auth.uid() AND rr.renter_id = p.id))
              AND rr.status IN ('accepted', 'active')
        ) THEN COALESCE(p.phone, p.phone_number)
        WHEN EXISTS (
            SELECT 1 FROM public.ride_requests rq
            JOIN public.rides r ON r.id = rq.ride_id
            WHERE ((rq.passenger_id = auth.uid() AND r.driver_id = p.id)
                OR (r.driver_id = auth.uid() AND rq.passenger_id = p.id))
              AND rq.status = 'accepted'
        ) THEN COALESCE(p.phone, p.phone_number)
        WHEN EXISTS (
            SELECT 1 FROM public.carry_requests cr
            WHERE ((cr.requester_id = auth.uid() AND cr.assigned_carrier_id = p.id)
                OR (cr.assigned_carrier_id = auth.uid() AND cr.requester_id = p.id))
              AND cr.status IN ('accepted', 'in_transit')
        ) THEN COALESCE(p.phone, p.phone_number)
        ELSE NULL
    END AS phone_number,
    CASE
        WHEN auth.uid() = p.id THEN p.upi_id
        WHEN public.has_active_admin_session() THEN p.upi_id
        WHEN EXISTS (
            SELECT 1 FROM public.rental_requests rr
            WHERE ((rr.renter_id = auth.uid() AND rr.owner_id = p.id)
                OR (rr.owner_id = auth.uid() AND rr.renter_id = p.id))
              AND rr.status IN ('accepted', 'active', 'completed')
        ) THEN p.upi_id
        WHEN EXISTS (
            SELECT 1 FROM public.ride_requests rq
            JOIN public.rides r ON r.id = rq.ride_id
            WHERE ((rq.passenger_id = auth.uid() AND r.driver_id = p.id)
                OR (r.driver_id = auth.uid() AND rq.passenger_id = p.id))
              AND rq.status = 'accepted'
        ) THEN p.upi_id
        WHEN EXISTS (
            SELECT 1 FROM public.carry_requests cr
            WHERE ((cr.requester_id = auth.uid() AND cr.assigned_carrier_id = p.id)
                OR (cr.assigned_carrier_id = auth.uid() AND cr.requester_id = p.id))
              AND cr.status IN ('accepted', 'in_transit', 'delivered')
        ) THEN p.upi_id
        ELSE NULL
    END AS upi_id,
    CASE
        WHEN auth.uid() = p.id THEN COALESCE(p.phone, p.phone_number)
        WHEN public.has_active_admin_session() THEN COALESCE(p.phone, p.phone_number)
        WHEN EXISTS (
            SELECT 1 FROM public.rental_requests rr
            WHERE ((rr.renter_id = auth.uid() AND rr.owner_id = p.id)
                OR (rr.owner_id = auth.uid() AND rr.renter_id = p.id))
              AND rr.status IN ('accepted', 'active')
        ) THEN COALESCE(p.phone, p.phone_number)
        WHEN EXISTS (
            SELECT 1 FROM public.ride_requests rq
            JOIN public.rides r ON r.id = rq.ride_id
            WHERE ((rq.passenger_id = auth.uid() AND r.driver_id = p.id)
                OR (r.driver_id = auth.uid() AND rq.passenger_id = p.id))
              AND rq.status = 'accepted'
        ) THEN COALESCE(p.phone, p.phone_number)
        WHEN EXISTS (
            SELECT 1 FROM public.carry_requests cr
            WHERE ((cr.requester_id = auth.uid() AND cr.assigned_carrier_id = p.id)
                OR (cr.assigned_carrier_id = auth.uid() AND cr.requester_id = p.id))
              AND cr.status IN ('accepted', 'in_transit')
        ) THEN COALESCE(p.phone, p.phone_number)
        ELSE NULL
    END AS phone
FROM public.profiles p;

GRANT SELECT ON public.public_profiles TO authenticated, anon;

CREATE OR REPLACE FUNCTION public.get_admin_verifications(p_status text DEFAULT NULL)
RETURNS TABLE (
    id uuid,
    user_id uuid,
    student_id_number text,
    id_document_path text,
    document_type public.document_type,
    status public.verification_submission_status,
    rejection_reason text,
    created_at timestamptz,
    reviewed_at timestamptz,
    reviewed_by uuid,
    full_name text,
    email text,
    university_name text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NOT public.has_active_admin_session() THEN
        RAISE EXCEPTION 'Access Denied: Valid verified administrator session required.';
    END IF;

    RETURN QUERY
    SELECT
        sv.id,
        sv.user_id,
        sv.student_id_number,
        sv.id_document_path,
        sv.document_type,
        sv.status,
        sv.rejection_reason,
        sv.created_at,
        sv.reviewed_at,
        sv.reviewed_by,
        p.full_name,
        u.email::text,
        p.university_name
    FROM public.student_verifications sv
    JOIN public.profiles p ON p.id = sv.user_id
    LEFT JOIN auth.users u ON u.id = sv.user_id
    WHERE (p_status IS NULL OR sv.status::text = p_status)
    ORDER BY sv.created_at DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_admin_verifications(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_admin_verifications(text) TO authenticated, service_role;


-- ============================================================================
-- 3. VEHICLES SENSITIVE COMPLIANCE/DOCUMENT COLUMN CONTAINMENT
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

CREATE OR REPLACE FUNCTION public.get_admin_vehicle_verifications()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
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
$$;

REVOKE ALL ON FUNCTION public.get_admin_vehicle_verifications() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_admin_vehicle_verifications() TO authenticated, service_role;


-- ============================================================================
-- 4. NOTIFICATION FORGERY & AUDIT-LOG MANIPULATION CONTAINMENT
-- ============================================================================

REVOKE ALL ON FUNCTION public.send_inapp_notification(uuid, public.notification_type, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.send_inapp_notification(uuid, public.notification_type, text, text, jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.create_audit_log(uuid, text, text, uuid, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_audit_log(uuid, text, text, uuid, jsonb, text) TO service_role;

DROP POLICY IF EXISTS "authenticated_insert_audit_logs" ON public.audit_logs;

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
    v_is_participant boolean := false;
    v_log_id uuid;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Unauthorized: Authentication required.';
    END IF;

    IF v_service = 'rent' THEN
        SELECT EXISTS (
            SELECT 1 FROM public.rental_requests rr
            WHERE rr.id = p_request_id
              AND (rr.renter_id = v_uid OR rr.owner_id = v_uid)
              AND rr.status = 'cancelled'
        ) INTO v_is_participant;
    ELSIF v_service = 'ride' THEN
        SELECT EXISTS (
            SELECT 1 FROM public.ride_requests rq
            JOIN public.rides r ON r.id = rq.ride_id
            WHERE rq.id = p_request_id
              AND (rq.passenger_id = v_uid OR r.driver_id = v_uid)
              AND rq.status = 'cancelled'
        ) INTO v_is_participant;
    ELSIF v_service = 'carry' THEN
        SELECT EXISTS (
            SELECT 1 FROM public.carry_requests cr
            WHERE cr.id = p_request_id
              AND (cr.requester_id = v_uid OR cr.assigned_carrier_id = v_uid)
              AND cr.status = 'cancelled'
        ) INTO v_is_participant;
    ELSE
        RAISE EXCEPTION 'Invalid exchange service type.';
    END IF;

    IF NOT v_is_participant THEN
        RAISE EXCEPTION 'Forbidden: Only participants of a cancelled transaction can log cancellation.';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.audit_logs
        WHERE target_entity = v_service
          AND target_id = p_request_id
          AND action = 'TRANSACTION_CANCELLED_' || upper(v_service)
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
        'TRANSACTION_CANCELLED_' || upper(v_service),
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

REVOKE ALL ON FUNCTION public.log_exchange_cancellation(text, uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.log_exchange_cancellation(text, uuid, text, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.submit_safety_report(
    p_target_type text,
    p_target_id uuid,
    p_category text,
    p_explanation text,
    p_target_title text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid uuid := auth.uid();
    v_target_type text := lower(trim(COALESCE(p_target_type, '')));
    v_clean_explanation text := trim(COALESCE(p_explanation, ''));
    v_target_exists boolean := false;
    v_log_id uuid;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Unauthorized: Authentication required.';
    END IF;

    IF v_target_type = 'vehicle' THEN
        SELECT EXISTS (SELECT 1 FROM public.vehicles WHERE id = p_target_id) INTO v_target_exists;
    ELSIF v_target_type = 'ride' THEN
        SELECT EXISTS (SELECT 1 FROM public.rides WHERE id = p_target_id) INTO v_target_exists;
    ELSIF v_target_type = 'carry' THEN
        SELECT EXISTS (SELECT 1 FROM public.carry_requests WHERE id = p_target_id) INTO v_target_exists;
    ELSIF v_target_type = 'user' THEN
        SELECT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_target_id) INTO v_target_exists;
    ELSE
        RAISE EXCEPTION 'Invalid report target type.';
    END IF;

    IF NOT v_target_exists THEN
        RAISE EXCEPTION 'Invalid report target reference.';
    END IF;

    IF length(v_clean_explanation) < 10 THEN
        RAISE EXCEPTION 'Report explanation must be at least 10 characters.';
    END IF;

    INSERT INTO public.audit_logs (
        actor_id,
        action,
        target_entity,
        target_id,
        details
    ) VALUES (
        v_uid,
        'USER_REPORT_' || upper(v_target_type),
        v_target_type,
        p_target_id,
        jsonb_build_object(
            'category', left(trim(COALESCE(p_category, 'other')), 120),
            'explanation', left(v_clean_explanation, 2000),
            'target_title', CASE WHEN p_target_title IS NULL THEN NULL ELSE left(trim(p_target_title), 200) END,
            'reported_at', now()
        )
    )
    RETURNING id INTO v_log_id;

    RETURN v_log_id;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_safety_report(text, uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_safety_report(text, uuid, text, text, text) TO authenticated, service_role;

DROP POLICY IF EXISTS "disputes_insert_reporter" ON public.disputes;
DROP POLICY IF EXISTS "disputes_insert_system" ON public.disputes;
CREATE POLICY "disputes_insert_system"
    ON public.disputes
    FOR INSERT
    TO authenticated
    WITH CHECK (false);

REVOKE INSERT ON public.disputes FROM PUBLIC, anon, authenticated;
GRANT INSERT ON public.disputes TO service_role;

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
              AND rq.status = 'accepted'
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
        trim(p_dispute_reason),
        trim(p_dispute_details),
        'open'
    )
    RETURNING id INTO v_dispute_id;

    -- Restore original B1 payment_status = 'disputed' transition atomically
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
            'reason', trim(p_dispute_reason)
        )
    );

    RETURN v_dispute_id;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_transaction_dispute(text, uuid, uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_transaction_dispute(text, uuid, uuid, text, text) TO authenticated, service_role;


-- ============================================================================
-- 5. WEBHOOK TRIGGER HARDENING (VAULT SECRET + FAIL-CLOSED URL)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.notify_exchange_on_insert()
RETURNS trigger AS $$
DECLARE
    v_payload jsonb;
    v_headers jsonb;
    v_driver_id uuid;
    v_webhook_secret text;
    v_function_url text;
BEGIN
    SELECT decrypted_secret INTO v_webhook_secret
    FROM vault.decrypted_secrets
    WHERE name = 'notify_exchange_webhook_secret'
    LIMIT 1;

    IF COALESCE(v_webhook_secret, '') = '' THEN
        v_webhook_secret := NULLIF(trim(current_setting('app.settings.notify_exchange_webhook_secret', true)), '');
    END IF;

    SELECT decrypted_secret INTO v_function_url
    FROM vault.decrypted_secrets
    WHERE name = 'notify_exchange_url'
    LIMIT 1;

    IF COALESCE(v_function_url, '') = '' THEN
        v_function_url := NULLIF(trim(current_setting('app.settings.notify_exchange_url', true)), '');
    END IF;

    IF COALESCE(v_webhook_secret, '') = ''
       OR COALESCE(v_function_url, '') = ''
       OR v_function_url !~ '^https://[a-z0-9.-]+/functions/v1/notify-exchange$' THEN
        RETURN NEW;
    END IF;

    IF TG_TABLE_NAME = 'ride_requests' THEN
        SELECT driver_id INTO v_driver_id
        FROM public.rides
        WHERE id = NEW.ride_id;

        v_payload := jsonb_build_object(
            'type', TG_OP,
            'table', TG_TABLE_NAME,
            'schema', TG_TABLE_SCHEMA,
            'record', to_jsonb(NEW) || jsonb_build_object('driver_id', v_driver_id),
            'old_record', NULL
        );
    ELSE
        v_payload := jsonb_build_object(
            'type', TG_OP,
            'table', TG_TABLE_NAME,
            'schema', TG_TABLE_SCHEMA,
            'record', to_jsonb(NEW),
            'old_record', NULL
        );
    END IF;

    v_headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'X-Zenway-Webhook-Secret', v_webhook_secret
    );

    PERFORM net.http_post(
        url := v_function_url,
        body := v_payload,
        headers := v_headers
    );

    RETURN NEW;
EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'notify_exchange_on_insert error: %', SQLERRM;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, net, extensions, pg_temp;

CREATE OR REPLACE FUNCTION public.notify_exchange_on_update()
RETURNS trigger AS $$
DECLARE
    v_payload jsonb;
    v_headers jsonb;
    v_webhook_secret text;
    v_function_url text;
BEGIN
    IF (OLD.status IS DISTINCT FROM NEW.status) AND NEW.status::text = 'accepted' THEN
        SELECT decrypted_secret INTO v_webhook_secret
        FROM vault.decrypted_secrets
        WHERE name = 'notify_exchange_webhook_secret'
        LIMIT 1;

        IF COALESCE(v_webhook_secret, '') = '' THEN
            v_webhook_secret := NULLIF(trim(current_setting('app.settings.notify_exchange_webhook_secret', true)), '');
        END IF;

        SELECT decrypted_secret INTO v_function_url
        FROM vault.decrypted_secrets
        WHERE name = 'notify_exchange_url'
        LIMIT 1;

        IF COALESCE(v_function_url, '') = '' THEN
            v_function_url := NULLIF(trim(current_setting('app.settings.notify_exchange_url', true)), '');
        END IF;

        IF COALESCE(v_webhook_secret, '') = ''
           OR COALESCE(v_function_url, '') = ''
           OR v_function_url !~ '^https://[a-z0-9.-]+/functions/v1/notify-exchange$' THEN
            RETURN NEW;
        END IF;

        v_payload := jsonb_build_object(
            'type', 'UPDATE',
            'table', TG_TABLE_NAME,
            'schema', TG_TABLE_SCHEMA,
            'record', to_jsonb(NEW),
            'old_record', to_jsonb(OLD)
        );

        v_headers := jsonb_build_object(
            'Content-Type', 'application/json',
            'X-Zenway-Webhook-Secret', v_webhook_secret
        );

        PERFORM net.http_post(
            url := v_function_url,
            body := v_payload,
            headers := v_headers
        );
    END IF;

    RETURN NEW;
EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'notify_exchange_on_update error: %', SQLERRM;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, net, extensions, pg_temp;

REVOKE ALL ON FUNCTION public.notify_exchange_on_insert() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notify_exchange_on_update() FROM PUBLIC, anon, authenticated;
