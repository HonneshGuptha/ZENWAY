-- ============================================================================
-- ZENWAY Migration: 20261204000001_phase_s1_security_hardening.sql
-- Description: Phase S1 Security Remediation & Hardening
--   A. Notification webhook trust boundary: Vault/app.settings secret & URL,
--      remove hardcoded production URL & service_role_key header, add dedup log.
--   B. Profile privacy: REVOKE SELECT(email) on public.profiles from anon/authenticated.
--   C. Admin authorization & access-key hardening: enable RLS on admin_access_config,
--      add server-side brute-force throttling (admin_key_attempts), enforce
--      has_active_admin_session() on review_vehicle_documents, review_renter_dl,
--      get_admin_verification_audit_logs, get_admin_verifications.
--   D. Destructive reset, backup & test-only RPC lockdown: restrict
--      get_presentation_backup_data, execute_presentation_clean_slate_reset,
--      clean_slate_demo_reset, confirm_test_user_email to service_role (+ non-prod guard).
--   E. Moderation RPC integrity: strict per-entity action validation & NOT FOUND check
--      in admin_moderate_listing.
-- ============================================================================

-- ============================================================================
-- A. NOTIFICATION WEBHOOK TRUST BOUNDARY & DEDUPLICATION
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.notification_dispatch_log (
    dedup_key text PRIMARY KEY,
    table_name text NOT NULL,
    event_type text NOT NULL,
    record_id uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.notification_dispatch_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.notification_dispatch_log FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.notification_dispatch_log TO service_role;

CREATE OR REPLACE FUNCTION public.notify_exchange_on_insert()
RETURNS trigger AS $$
DECLARE
    v_payload jsonb;
    v_headers jsonb;
    v_driver_id uuid;
    v_webhook_secret text;
    v_function_url text;
BEGIN
    -- Prefer Supabase Vault secrets; fall back to session/DB app.settings
    IF to_regclass('vault.decrypted_secrets') IS NOT NULL THEN
        EXECUTE 'SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = $1 LIMIT 1'
            INTO v_webhook_secret USING 'notify_exchange_webhook_secret';
        EXECUTE 'SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = $1 LIMIT 1'
            INTO v_function_url USING 'notify_exchange_url';
    END IF;

    v_webhook_secret := COALESCE(
        NULLIF(trim(v_webhook_secret), ''),
        NULLIF(trim(current_setting('app.settings.notify_exchange_webhook_secret', true)), '')
    );

    v_function_url := COALESCE(
        NULLIF(trim(v_function_url), ''),
        NULLIF(trim(current_setting('app.settings.edge_function_url', true)), '')
    );

    -- Fail safely: never fall back to hardcoded production URL or send without webhook secret
    IF v_function_url IS NULL OR v_webhook_secret IS NULL THEN
        RAISE WARNING 'notify_exchange_on_insert skipped: missing notify_exchange_url or notify_exchange_webhook_secret';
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
            'record', jsonb_build_object('id', NEW.id, 'driver_id', v_driver_id),
            'old_record', NULL
        );
    ELSE
        v_payload := jsonb_build_object(
            'type', TG_OP,
            'table', TG_TABLE_NAME,
            'schema', TG_TABLE_SCHEMA,
            'record', jsonb_build_object('id', NEW.id),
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

REVOKE EXECUTE ON FUNCTION public.notify_exchange_on_insert() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.notify_exchange_on_insert() TO postgres, service_role, authenticated;


CREATE OR REPLACE FUNCTION public.notify_exchange_on_update()
RETURNS trigger AS $$
DECLARE
    v_payload jsonb;
    v_headers jsonb;
    v_webhook_secret text;
    v_function_url text;
BEGIN
    IF (OLD.status IS DISTINCT FROM NEW.status) AND NEW.status::text = 'accepted' THEN
        IF to_regclass('vault.decrypted_secrets') IS NOT NULL THEN
            EXECUTE 'SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = $1 LIMIT 1'
                INTO v_webhook_secret USING 'notify_exchange_webhook_secret';
            EXECUTE 'SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = $1 LIMIT 1'
                INTO v_function_url USING 'notify_exchange_url';
        END IF;

        v_webhook_secret := COALESCE(
            NULLIF(trim(v_webhook_secret), ''),
            NULLIF(trim(current_setting('app.settings.notify_exchange_webhook_secret', true)), '')
        );

        v_function_url := COALESCE(
            NULLIF(trim(v_function_url), ''),
            NULLIF(trim(current_setting('app.settings.edge_function_url', true)), '')
        );

        IF v_function_url IS NULL OR v_webhook_secret IS NULL THEN
            RAISE WARNING 'notify_exchange_on_update skipped: missing notify_exchange_url or notify_exchange_webhook_secret';
            RETURN NEW;
        END IF;

        v_payload := jsonb_build_object(
            'type', 'UPDATE',
            'table', TG_TABLE_NAME,
            'schema', TG_TABLE_SCHEMA,
            'record', jsonb_build_object('id', NEW.id, 'status', NEW.status),
            'old_record', jsonb_build_object('status', OLD.status)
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

REVOKE EXECUTE ON FUNCTION public.notify_exchange_on_update() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.notify_exchange_on_update() TO postgres, service_role, authenticated;


-- ============================================================================
-- B. PROFILE PRIVACY: REVOKE DIRECT EMAIL COLUMN ACCESS FROM CLIENT ROLES
-- ============================================================================

REVOKE SELECT (email) ON public.profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT (email) ON public.profiles TO service_role;


-- ============================================================================
-- C. ADMIN AUTHORIZATION, RLS ON admin_access_config, & BRUTE-FORCE THROTTLING
-- ============================================================================

ALTER TABLE public.admin_access_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admin_access_config FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.admin_access_config TO service_role;

DROP POLICY IF EXISTS "admin_access_config_deny_all" ON public.admin_access_config;
CREATE POLICY "admin_access_config_deny_all" ON public.admin_access_config
    FOR ALL TO anon, authenticated
    USING (false)
    WITH CHECK (false);

CREATE TABLE IF NOT EXISTS public.admin_key_attempts (
    admin_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
    failed_attempts integer NOT NULL DEFAULT 0,
    last_failed_at timestamptz NULL,
    locked_until timestamptz NULL
);

ALTER TABLE public.admin_key_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admin_key_attempts FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.admin_key_attempts TO service_role;

ALTER TABLE public.admin_sessions
    ADD COLUMN IF NOT EXISTS auth_session_id text NULL;

CREATE OR REPLACE FUNCTION public.has_active_admin_session()
RETURNS boolean AS $$
DECLARE
    v_auth_session_id text;
BEGIN
    IF auth.uid() IS NULL OR NOT public.is_admin() THEN
        RETURN false;
    END IF;

    v_auth_session_id := NULLIF(auth.jwt()->>'session_id', '');

    RETURN EXISTS (
        SELECT 1
        FROM public.admin_sessions s
        WHERE s.admin_id = auth.uid()
          AND s.expires_at > now()
          AND (
              (v_auth_session_id IS NOT NULL AND s.auth_session_id = v_auth_session_id)
              OR (v_auth_session_id IS NULL AND s.auth_session_id IS NULL)
          )
    );
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE EXECUTE ON FUNCTION public.has_active_admin_session() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_active_admin_session() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.admin_sign_out()
RETURNS boolean AS $$
DECLARE
    v_auth_session_id text;
BEGIN
    IF auth.uid() IS NOT NULL THEN
        v_auth_session_id := NULLIF(auth.jwt()->>'session_id', '');

        DELETE FROM public.admin_sessions
        WHERE admin_id = auth.uid()
          AND (
              (v_auth_session_id IS NOT NULL AND auth_session_id = v_auth_session_id)
              OR (v_auth_session_id IS NULL AND auth_session_id IS NULL)
          );

        PERFORM public.create_audit_log(
            auth.uid(),
            'ADMIN_SIGNED_OUT',
            'admin_sessions',
            auth.uid(),
            jsonb_build_object('admin_id', auth.uid(), 'auth_session_id', v_auth_session_id)
        );
    END IF;
    RETURN true;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE EXECUTE ON FUNCTION public.admin_sign_out() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_sign_out() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.verify_admin_access_key(p_key text)
RETURNS boolean AS $$
DECLARE
    v_admin_id uuid;
    v_auth_session_id text;
    v_stored_hash text;
    v_token text;
    v_is_valid boolean;
    v_attempt RECORD;
    v_new_failures integer;
    v_locked_until timestamptz;
BEGIN
    v_admin_id := auth.uid();
    IF v_admin_id IS NULL OR NOT public.is_admin() THEN
        RETURN false;
    END IF;

    IF p_key IS NULL OR length(trim(p_key)) = 0 THEN
        RETURN false;
    END IF;

    v_auth_session_id := NULLIF(auth.jwt()->>'session_id', '');

    -- Ensure attempt row exists before locking so concurrent requests serialize safely
    INSERT INTO public.admin_key_attempts (admin_id, failed_attempts)
    VALUES (v_admin_id, 0)
    ON CONFLICT (admin_id) DO NOTHING;

    SELECT failed_attempts, last_failed_at, locked_until
    INTO v_attempt
    FROM public.admin_key_attempts
    WHERE admin_id = v_admin_id
    FOR UPDATE;

    IF v_attempt.locked_until IS NOT NULL AND v_attempt.locked_until > now() THEN
        PERFORM public.create_audit_log(
            v_admin_id,
            'ADMIN_ACCESS_KEY_LOCKED',
            'admin_access_config',
            v_admin_id,
            jsonb_build_object('admin_id', v_admin_id, 'locked_until', v_attempt.locked_until)
        );
        RAISE EXCEPTION 'Too many failed attempts. Please try again later.';
    END IF;

    SELECT access_key_hash INTO v_stored_hash
    FROM public.admin_access_config
    WHERE id = true;

    IF v_stored_hash IS NULL THEN
        RETURN false;
    END IF;

    v_is_valid := (v_stored_hash = extensions.crypt(trim(p_key), v_stored_hash));

    IF v_is_valid THEN
        DELETE FROM public.admin_key_attempts WHERE admin_id = v_admin_id;
        DELETE FROM public.admin_sessions
        WHERE admin_id = v_admin_id
          AND (expires_at < now() OR auth_session_id IS NOT DISTINCT FROM v_auth_session_id);

        v_token := encode(gen_random_bytes(32), 'hex');
        INSERT INTO public.admin_sessions (admin_id, session_token, auth_session_id, expires_at)
        VALUES (v_admin_id, v_token, v_auth_session_id, now() + interval '2 hours');

        PERFORM public.create_audit_log(
            v_admin_id,
            'ADMIN_ACCESS_KEY_VERIFIED',
            'admin_sessions',
            v_admin_id,
            jsonb_build_object('admin_id', v_admin_id, 'action', 'session_granted', 'auth_session_id', v_auth_session_id)
        );

        RETURN true;
    ELSE
        -- Reset failure counter if lockout expired or last failure was > 15 minutes ago
        IF v_attempt.locked_until IS NOT NULL AND v_attempt.locked_until <= now() THEN
            v_new_failures := 1;
        ELSIF v_attempt.last_failed_at IS NOT NULL AND v_attempt.last_failed_at > (now() - interval '15 minutes') THEN
            v_new_failures := COALESCE(v_attempt.failed_attempts, 0) + 1;
        ELSE
            v_new_failures := 1;
        END IF;

        v_locked_until := CASE
            WHEN v_new_failures >= 5 THEN now() + interval '15 minutes'
            ELSE NULL
        END;

        UPDATE public.admin_key_attempts
        SET failed_attempts = v_new_failures,
            last_failed_at = now(),
            locked_until = v_locked_until
        WHERE admin_id = v_admin_id;

        PERFORM public.create_audit_log(
            v_admin_id,
            'ADMIN_ACCESS_KEY_FAILED',
            'admin_access_config',
            v_admin_id,
            jsonb_build_object('admin_id', v_admin_id, 'failed_attempts', v_new_failures)
        );
        RETURN false;
    END IF;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, pg_temp;

REVOKE EXECUTE ON FUNCTION public.verify_admin_access_key(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.verify_admin_access_key(text) TO authenticated, service_role;


-- Enforce has_active_admin_session() on sensitive admin RPCs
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
) AS $$
BEGIN
    IF NOT public.is_admin() OR NOT public.has_active_admin_session() THEN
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
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE EXECUTE ON FUNCTION public.get_admin_verifications(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_admin_verifications(text) TO authenticated, service_role;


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
RETURNS jsonb AS $$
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

    RETURN jsonb_build_object(
        'success', true,
        'vehicle_id', p_vehicle_id,
        'document_verification_status', p_overall_status
    );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE EXECUTE ON FUNCTION public.review_vehicle_documents(uuid, text, text, text, text, text, text, text, boolean, text, boolean, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_vehicle_documents(uuid, text, text, text, text, text, text, text, boolean, text, boolean, text, text) TO authenticated, service_role;


CREATE OR REPLACE FUNCTION public.review_renter_dl(
    p_licence_id uuid,
    p_decision text,
    p_rejection_reason text DEFAULT NULL,
    p_notes text DEFAULT NULL,
    p_expected_status text DEFAULT NULL
)
RETURNS jsonb AS $$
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

    RETURN jsonb_build_object(
        'success', true,
        'licence_id', p_licence_id,
        'status', p_decision
    );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE EXECUTE ON FUNCTION public.review_renter_dl(uuid, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_renter_dl(uuid, text, text, text, text) TO authenticated, service_role;


CREATE OR REPLACE FUNCTION public.get_admin_verification_audit_logs(
    p_entity_type text DEFAULT NULL,
    p_limit integer DEFAULT 50,
    p_offset integer DEFAULT 0
)
RETURNS TABLE (
    id uuid,
    entity_type text,
    entity_id uuid,
    subject_user_id uuid,
    subject_name text,
    document_type text,
    action text,
    previous_status text,
    new_status text,
    reason text,
    actor_id uuid,
    actor_name text,
    created_at timestamptz
) AS $$
BEGIN
    IF NOT public.is_admin() OR NOT public.has_active_admin_session() THEN
        RAISE EXCEPTION 'Access Denied: Valid verified administrator session required.';
    END IF;

    RETURN QUERY
    SELECT 
        val.id,
        val.entity_type,
        val.entity_id,
        val.subject_user_id,
        p_sub.full_name AS subject_name,
        val.document_type,
        val.action,
        val.previous_status,
        val.new_status,
        val.reason,
        val.actor_id,
        p_act.full_name AS actor_name,
        val.created_at
    FROM public.verification_audit_logs val
    LEFT JOIN public.profiles p_sub ON p_sub.id = val.subject_user_id
    LEFT JOIN public.profiles p_act ON p_act.id = val.actor_id
    WHERE (p_entity_type IS NULL OR val.entity_type = p_entity_type)
    ORDER BY val.created_at DESC
    LIMIT LEAST(GREATEST(p_limit, 1), 200)
    OFFSET GREATEST(p_offset, 0);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE EXECUTE ON FUNCTION public.get_admin_verification_audit_logs(text, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_admin_verification_audit_logs(text, integer, integer) TO authenticated, service_role;


-- ============================================================================
-- D. DESTRUCTIVE RESET, BACKUP & TEST-ONLY RPC LOCKDOWN
-- ============================================================================

CREATE OR REPLACE FUNCTION public.get_presentation_backup_data()
RETURNS jsonb AS $$
DECLARE
    v_backup jsonb;
BEGIN
    IF current_user != 'service_role' AND COALESCE(auth.role(), '') != 'service_role' THEN
        RAISE EXCEPTION 'Access Denied: service_role required.';
    END IF;

    SELECT jsonb_build_object(
        'exported_at', now(),
        'records_to_delete', jsonb_build_object(
            'reviews', COALESCE((SELECT jsonb_agg(to_jsonb(r)) FROM public.reviews r), '[]'::jsonb),
            'disputes', COALESCE((SELECT jsonb_agg(to_jsonb(d)) FROM public.disputes d), '[]'::jsonb),
            'carry_offers', COALESCE((SELECT jsonb_agg(to_jsonb(co)) FROM public.carry_offers co), '[]'::jsonb),
            'ride_requests', COALESCE((SELECT jsonb_agg(to_jsonb(rr)) FROM public.ride_requests rr), '[]'::jsonb),
            'rental_requests', COALESCE((SELECT jsonb_agg(to_jsonb(req)) FROM public.rental_requests req), '[]'::jsonb),
            'vehicle_images', COALESCE((SELECT jsonb_agg(to_jsonb(vi)) FROM public.vehicle_images vi), '[]'::jsonb),
            'notifications', COALESCE((SELECT jsonb_agg(to_jsonb(n)) FROM public.notifications n), '[]'::jsonb),
            'carry_requests', COALESCE((SELECT jsonb_agg(to_jsonb(cr)) FROM public.carry_requests cr), '[]'::jsonb),
            'rides', COALESCE((SELECT jsonb_agg(to_jsonb(rd)) FROM public.rides rd), '[]'::jsonb),
            'vehicles', COALESCE((SELECT jsonb_agg(to_jsonb(v)) FROM public.vehicles v), '[]'::jsonb)
        ),
        'preserved_tables_snapshot', jsonb_build_object(
            'profiles_count', (SELECT count(*) FROM public.profiles),
            'student_verifications_count', (SELECT count(*) FROM public.student_verifications),
            'audit_logs_count', (SELECT count(*) FROM public.audit_logs),
            'campus_localities_count', (SELECT count(*) FROM public.campus_localities),
            'admin_access_config_count', (SELECT count(*) FROM public.admin_access_config),
            'admin_sessions_count', (SELECT count(*) FROM public.admin_sessions)
        )
    ) INTO v_backup;

    RETURN v_backup;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public.get_presentation_backup_data() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_presentation_backup_data() TO service_role;


CREATE OR REPLACE FUNCTION public.execute_presentation_clean_slate_reset(p_confirmation_token text)
RETURNS jsonb AS $$
DECLARE
    v_env text;
    v_actor_id uuid;
    v_reviews_del int := 0;
    v_disputes_del int := 0;
    v_carry_offers_del int := 0;
    v_ride_requests_del int := 0;
    v_rental_requests_del int := 0;
    v_vehicle_images_del int := 0;
    v_notifications_del int := 0;
    v_carry_requests_del int := 0;
    v_rides_del int := 0;
    v_vehicles_del int := 0;
    v_profiles_preserved int := 0;
    v_verifications_preserved int := 0;
    v_audit_logs_preserved int := 0;
    v_localities_preserved int := 0;
    v_admin_sessions_preserved int := 0;
BEGIN
    IF current_user != 'service_role' AND COALESCE(auth.role(), '') != 'service_role' THEN
        RAISE EXCEPTION 'Access Denied: Destructive reset is restricted to service_role.';
    END IF;

    v_env := COALESCE(NULLIF(trim(current_setting('app.settings.environment', true)), ''), 'production');
    IF v_env = 'production' THEN
        RAISE EXCEPTION 'Blocked: Destructive clean-slate reset is disabled in production.';
    END IF;

    IF p_confirmation_token IS DISTINCT FROM 'RESET' AND p_confirmation_token IS DISTINCT FROM 'PRESENTATION_CLEAN_SLATE_CONFIRMED' THEN
        RAISE EXCEPTION 'Access Denied: Invalid confirmation token.';
    END IF;

    SELECT id INTO v_actor_id FROM public.profiles WHERE role = 'admin' LIMIT 1;

    SELECT count(*) INTO v_profiles_preserved FROM public.profiles;
    SELECT count(*) INTO v_verifications_preserved FROM public.student_verifications;
    SELECT count(*) INTO v_localities_preserved FROM public.campus_localities;
    SELECT count(*) INTO v_admin_sessions_preserved FROM public.admin_sessions;

    WITH d AS (DELETE FROM public.reviews WHERE id IS NOT NULL RETURNING id) SELECT count(*) INTO v_reviews_del FROM d;
    WITH d AS (DELETE FROM public.disputes WHERE id IS NOT NULL RETURNING id) SELECT count(*) INTO v_disputes_del FROM d;
    WITH d AS (DELETE FROM public.carry_offers WHERE id IS NOT NULL RETURNING id) SELECT count(*) INTO v_carry_offers_del FROM d;
    WITH d AS (DELETE FROM public.ride_requests WHERE id IS NOT NULL RETURNING id) SELECT count(*) INTO v_ride_requests_del FROM d;
    WITH d AS (DELETE FROM public.rental_requests WHERE id IS NOT NULL RETURNING id) SELECT count(*) INTO v_rental_requests_del FROM d;
    WITH d AS (DELETE FROM public.vehicle_images WHERE id IS NOT NULL RETURNING id) SELECT count(*) INTO v_vehicle_images_del FROM d;
    WITH d AS (DELETE FROM public.notifications WHERE id IS NOT NULL RETURNING id) SELECT count(*) INTO v_notifications_del FROM d;
    WITH d AS (DELETE FROM public.carry_requests WHERE id IS NOT NULL RETURNING id) SELECT count(*) INTO v_carry_requests_del FROM d;
    WITH d AS (DELETE FROM public.rides WHERE id IS NOT NULL RETURNING id) SELECT count(*) INTO v_rides_del FROM d;
    WITH d AS (DELETE FROM public.vehicles WHERE id IS NOT NULL RETURNING id) SELECT count(*) INTO v_vehicles_del FROM d;

    INSERT INTO public.audit_logs (
        actor_id, action, target_entity, target_id, details, created_at
    ) VALUES (
        COALESCE(v_actor_id, '00000000-0000-0000-0000-000000000000'::uuid),
        'PRESENTATION_CLEAN_SLATE_RESET',
        'system',
        COALESCE(v_actor_id, '00000000-0000-0000-0000-000000000000'::uuid),
        jsonb_build_object('environment', v_env, 'reviews_deleted', v_reviews_del),
        now()
    );

    SELECT count(*) INTO v_audit_logs_preserved FROM public.audit_logs;

    RETURN jsonb_build_object(
        'success', true,
        'deleted_counts', jsonb_build_object(
            'total_deleted', (v_reviews_del + v_disputes_del + v_carry_offers_del + v_ride_requests_del + v_rental_requests_del + v_vehicle_images_del + v_notifications_del + v_carry_requests_del + v_rides_del + v_vehicles_del)
        ),
        'preserved_counts', jsonb_build_object(
            'profiles', v_profiles_preserved,
            'student_verifications', v_verifications_preserved,
            'audit_logs', v_audit_logs_preserved,
            'campus_localities', v_localities_preserved,
            'admin_sessions', v_admin_sessions_preserved
        )
    );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public.execute_presentation_clean_slate_reset(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.execute_presentation_clean_slate_reset(text) TO service_role;


CREATE OR REPLACE FUNCTION public.clean_slate_demo_reset(p_confirmation_token text)
RETURNS jsonb AS $$
BEGIN
    IF current_user != 'service_role' AND COALESCE(auth.role(), '') != 'service_role' THEN
        RAISE EXCEPTION 'Access Denied: Destructive reset is restricted to service_role.';
    END IF;
    RETURN public.execute_presentation_clean_slate_reset(p_confirmation_token);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public.clean_slate_demo_reset(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.clean_slate_demo_reset(text) TO service_role;


CREATE OR REPLACE FUNCTION public.confirm_test_user_email(p_email text)
RETURNS boolean AS $$
DECLARE
    v_env text;
BEGIN
    IF current_user != 'service_role' AND COALESCE(auth.role(), '') != 'service_role' THEN
        RAISE EXCEPTION 'Access Denied: Test email confirmation is restricted to service_role.';
    END IF;

    v_env := COALESCE(NULLIF(trim(current_setting('app.settings.environment', true)), ''), 'production');
    IF v_env = 'production' THEN
        RAISE EXCEPTION 'Blocked: confirm_test_user_email is disabled in production.';
    END IF;

    UPDATE auth.users
    SET email_confirmed_at = COALESCE(email_confirmed_at, now())
    WHERE email = lower(trim(p_email));

    RETURN FOUND;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp;

REVOKE ALL ON FUNCTION public.confirm_test_user_email(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_test_user_email(text) TO service_role;


-- ============================================================================
-- E. MODERATION RPC INTEGRITY (STRICT PER-ENTITY ACTION VALIDATION)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.admin_moderate_listing(
    p_entity_type text,
    p_entity_id uuid,
    p_action text,
    p_reason text DEFAULT NULL
)
RETURNS boolean AS $$
BEGIN
    IF auth.uid() IS NULL OR NOT public.is_admin() OR NOT public.has_active_admin_session() THEN
        RAISE EXCEPTION 'Access Denied: Valid verified administrator session required.';
    END IF;

    IF p_entity_id IS NULL THEN
        RAISE EXCEPTION 'Invalid input: entity ID is required.';
    END IF;

    IF p_entity_type = 'vehicle' THEN
        IF p_action NOT IN ('pause', 'archive') THEN
            RAISE EXCEPTION 'Invalid moderation action % for entity type vehicle.', COALESCE(p_action, '<null>');
        END IF;

        UPDATE public.vehicles
        SET status = CASE WHEN p_action = 'archive' THEN 'archived'::public.listing_status ELSE 'paused'::public.listing_status END,
            updated_at = now()
        WHERE id = p_entity_id;

    ELSIF p_entity_type = 'ride' THEN
        IF p_action IS DISTINCT FROM 'cancel' THEN
            RAISE EXCEPTION 'Invalid moderation action % for entity type ride.', COALESCE(p_action, '<null>');
        END IF;

        UPDATE public.rides
        SET status = 'cancelled',
            updated_at = now()
        WHERE id = p_entity_id;

    ELSIF p_entity_type = 'carry' THEN
        IF p_action IS DISTINCT FROM 'cancel' THEN
            RAISE EXCEPTION 'Invalid moderation action % for entity type carry.', COALESCE(p_action, '<null>');
        END IF;

        UPDATE public.carry_requests
        SET status = 'cancelled',
            updated_at = now()
        WHERE id = p_entity_id;

    ELSE
        RAISE EXCEPTION 'Invalid entity type for moderation: %', COALESCE(p_entity_type, '<null>');
    END IF;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Moderation target % (%) not found.', p_entity_type, p_entity_id;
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
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, pg_temp;

REVOKE EXECUTE ON FUNCTION public.admin_moderate_listing(text, uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_moderate_listing(text, uuid, text, text) TO authenticated, service_role;
