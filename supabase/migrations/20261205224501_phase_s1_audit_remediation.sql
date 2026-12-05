-- ============================================================================
-- ZENWAY Migration: 20261205224501_phase_s1_audit_remediation.sql
-- Description: Independent Phase S1 Audit Corrections
--   1. Reject known weak/public default admin keys in key update/provisioning RPCs.
--   2. Complete has_active_admin_session() enforcement across renter_driving_licences,
--      verification_audit_logs, audit_logs, app_settings, exchange policies,
--      public_profiles, get_platform_statistics, and promote_student_to_admin.
--   3. Revoke direct SELECT(upi_id) on public.profiles from anon/authenticated;
--      restrict anon SELECT on public.vehicles to non-document public columns.
--   4. Fail-closed non-production allowlist on destructive/test-only RPCs and
--      strict URL validation on notification webhook triggers.
-- ============================================================================

-- ============================================================================
-- 1. ADMIN KEY PROVISIONING HARDENING (REJECT KNOWN PUBLIC DEFAULTS)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.update_admin_access_key(p_old_key text, p_new_key text)
RETURNS boolean AS $$
DECLARE
    v_stored_hash text;
    v_clean_new text;
BEGIN
    IF NOT public.is_admin() OR NOT public.has_active_admin_session() THEN
        RAISE EXCEPTION 'Access Denied: Valid verified administrator session required.';
    END IF;

    v_clean_new := trim(COALESCE(p_new_key, ''));
    IF length(v_clean_new) < 8 THEN
        RAISE EXCEPTION 'Invalid Key: New admin access key must be at least 8 characters long for security compliance.';
    END IF;

    IF lower(v_clean_new) IN ('2077', 'zenway-admin', 'admin123', 'admin1234', 'password', '12345678') THEN
        RAISE EXCEPTION 'Invalid Key: Default or weak admin access keys are prohibited.';
    END IF;

    SELECT access_key_hash INTO v_stored_hash
    FROM public.admin_access_config
    WHERE id = true;

    IF v_stored_hash IS DISTINCT FROM extensions.crypt(trim(p_old_key), v_stored_hash) THEN
        RAISE EXCEPTION 'Authentication Failed: Current access key is incorrect.';
    END IF;

    UPDATE public.admin_access_config
    SET access_key_hash = extensions.crypt(v_clean_new, extensions.gen_salt('bf')),
        updated_at = now(),
        updated_by = auth.uid()
    WHERE id = true;

    DELETE FROM public.admin_sessions;

    PERFORM public.create_audit_log(
        auth.uid(),
        'ADMIN_ACCESS_KEY_CHANGED',
        'admin_access_config',
        gen_random_uuid(),
        jsonb_build_object('changed_by', auth.uid())
    );

    RETURN true;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, pg_temp;

REVOKE EXECUTE ON FUNCTION public.update_admin_access_key(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_admin_access_key(text, text) TO authenticated, service_role;


CREATE OR REPLACE FUNCTION public.provision_admin_access_key(p_new_key text)
RETURNS text AS $$
DECLARE
    v_clean_new text;
BEGIN
    IF current_user != 'service_role' AND COALESCE(auth.role(), '') != 'service_role' THEN
        RAISE EXCEPTION 'Access Denied: Only service_role can provision admin access key.';
    END IF;

    v_clean_new := trim(COALESCE(p_new_key, ''));
    IF length(v_clean_new) < 8 THEN
        RAISE EXCEPTION 'Security Policy: Admin access key must be at least 8 characters.';
    END IF;

    IF lower(v_clean_new) IN ('2077', 'zenway-admin', 'admin123', 'admin1234', 'password', '12345678') THEN
        RAISE EXCEPTION 'Security Policy: Default or weak admin access keys are prohibited.';
    END IF;

    INSERT INTO public.admin_access_config (id, access_key_hash, updated_at)
    VALUES (true, extensions.crypt(v_clean_new, extensions.gen_salt('bf')), now())
    ON CONFLICT (id) DO UPDATE SET
        access_key_hash = EXCLUDED.access_key_hash,
        updated_at = now();

    DELETE FROM public.admin_sessions;

    RETURN 'Admin access key updated successfully.';
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, pg_temp;

REVOKE ALL ON FUNCTION public.provision_admin_access_key(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.provision_admin_access_key(text) TO service_role;


-- ============================================================================
-- 2. COMPLETE ACTIVE-ADMIN-SESSION ENFORCEMENT (RLS & RPCs)
-- ============================================================================

ALTER POLICY renter_dl_select_owner_admin ON public.renter_driving_licences
    USING (user_id = auth.uid() OR public.has_active_admin_session());

ALTER POLICY renter_dl_admin_write ON public.renter_driving_licences
    USING (public.has_active_admin_session())
    WITH CHECK (public.has_active_admin_session());

ALTER POLICY val_select_owner_admin ON public.verification_audit_logs
    USING (public.has_active_admin_session() OR subject_user_id = auth.uid());

ALTER POLICY audit_logs_select_admin ON public.audit_logs
    USING (public.has_active_admin_session());

ALTER POLICY app_settings_admin_write ON public.app_settings
    USING (public.has_active_admin_session())
    WITH CHECK (public.has_active_admin_session());

ALTER POLICY vehicles_select_browse ON public.vehicles
    USING (
        status = 'available'
        OR (auth.uid() IS NOT NULL AND (owner_id = auth.uid() OR public.has_active_admin_session()))
    );

ALTER POLICY vehicles_update_owner ON public.vehicles
    USING (owner_id = auth.uid() OR public.has_active_admin_session())
    WITH CHECK (owner_id = auth.uid() OR public.has_active_admin_session());

ALTER POLICY vehicles_delete_owner ON public.vehicles
    USING (owner_id = auth.uid() OR public.has_active_admin_session());

ALTER POLICY rental_requests_select_parties ON public.rental_requests
    USING (renter_id = auth.uid() OR owner_id = auth.uid() OR public.has_active_admin_session());

ALTER POLICY rental_requests_update_lifecycle ON public.rental_requests
    USING (
        renter_id = auth.uid()
        OR owner_id = auth.uid()
        OR public.has_active_admin_session()
    )
    WITH CHECK (
        (status = 'cancelled' AND renter_id = auth.uid())
        OR (status IN ('accepted', 'rejected') AND owner_id = auth.uid())
        OR (status IN ('active', 'completed') AND (owner_id = auth.uid() OR public.has_active_admin_session()))
        OR public.has_active_admin_session()
    );

ALTER POLICY rental_requests_insert_admin ON public.rental_requests
    WITH CHECK (public.has_active_admin_session());

ALTER POLICY rental_requests_delete_admin ON public.rental_requests
    USING (public.has_active_admin_session());

ALTER POLICY rides_select_feed ON public.rides
    USING (
        status = 'scheduled'
        OR (auth.uid() IS NOT NULL AND (driver_id = auth.uid() OR public.has_active_admin_session()))
    );

ALTER POLICY rides_update_driver ON public.rides
    USING (driver_id = auth.uid() OR public.has_active_admin_session())
    WITH CHECK (driver_id = auth.uid() OR public.has_active_admin_session());

ALTER POLICY rides_delete_driver ON public.rides
    USING (driver_id = auth.uid() OR public.has_active_admin_session());

ALTER POLICY ride_requests_select_parties ON public.ride_requests
    USING (
        passenger_id = auth.uid()
        OR EXISTS (SELECT 1 FROM public.rides r WHERE r.id = ride_requests.ride_id AND r.driver_id = auth.uid())
        OR public.has_active_admin_session()
    );

ALTER POLICY ride_requests_update_parties ON public.ride_requests
    USING (
        passenger_id = auth.uid()
        OR EXISTS (
            SELECT 1 FROM public.rides
            WHERE rides.id = ride_requests.ride_id
              AND rides.driver_id = auth.uid()
        )
        OR public.has_active_admin_session()
    )
    WITH CHECK (
        (status = 'cancelled' AND passenger_id = auth.uid())
        OR (status = 'rejected' AND EXISTS (
            SELECT 1 FROM public.rides
            WHERE rides.id = ride_requests.ride_id
              AND rides.driver_id = auth.uid()
        ))
        OR public.has_active_admin_session()
    );

ALTER POLICY ride_requests_delete_admin ON public.ride_requests
    USING (public.has_active_admin_session());

ALTER POLICY carry_requests_select_feed ON public.carry_requests
    USING (
        status = 'open'
        OR (auth.uid() IS NOT NULL AND (requester_id = auth.uid() OR assigned_carrier_id = auth.uid() OR public.has_active_admin_session()))
    );

ALTER POLICY carry_requests_update_parties ON public.carry_requests
    USING (requester_id = auth.uid() OR assigned_carrier_id = auth.uid() OR public.has_active_admin_session())
    WITH CHECK (
        (requester_id = auth.uid() AND status IN ('open', 'cancelled', 'delivered'))
        OR (assigned_carrier_id = auth.uid() AND status IN ('in_transit', 'delivered'))
        OR public.has_active_admin_session()
    );

ALTER POLICY carry_requests_delete_admin ON public.carry_requests
    USING (public.has_active_admin_session());

ALTER POLICY carry_offers_select_parties ON public.carry_offers
    USING (
        carrier_id = auth.uid()
        OR EXISTS (SELECT 1 FROM public.carry_requests cr WHERE cr.id = carry_offers.request_id AND cr.requester_id = auth.uid())
        OR public.has_active_admin_session()
    );

ALTER POLICY carry_offers_update_carrier ON public.carry_offers
    USING (carrier_id = auth.uid() OR public.has_active_admin_session())
    WITH CHECK (status = 'cancelled' OR public.has_active_admin_session());

ALTER POLICY carry_offers_delete_admin ON public.carry_offers
    USING (public.has_active_admin_session());

ALTER POLICY reviews_delete_admin ON public.reviews
    USING (public.has_active_admin_session());

ALTER POLICY notifications_delete_recipient ON public.notifications
    USING (user_id = auth.uid() OR public.has_active_admin_session());


CREATE OR REPLACE FUNCTION public.get_platform_statistics()
RETURNS jsonb AS $$
DECLARE
    v_stats jsonb;
BEGIN
    IF NOT public.has_active_admin_session() THEN
        RAISE EXCEPTION 'Access Denied: Valid verified administrator session required.';
    END IF;

    SELECT jsonb_build_object(
        'total_users', (SELECT count(*) FROM public.profiles),
        'verified_students', (SELECT count(*) FROM public.profiles WHERE verification_status = 'verified'),
        'pending_verifications', (SELECT count(*) FROM public.student_verifications WHERE status = 'pending'),
        'pending_registrations', (SELECT count(*) FROM public.profiles WHERE registration_status = 'pending'),
        'active_rentals', (SELECT count(*) FROM public.rental_requests WHERE status IN ('accepted', 'active')),
        'open_rides', (SELECT count(*) FROM public.rides WHERE status = 'scheduled'),
        'open_carries', (SELECT count(*) FROM public.carry_requests WHERE status = 'open'),
        'total_vehicles', (SELECT count(*) FROM public.vehicles)
    ) INTO v_stats;

    RETURN v_stats;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE EXECUTE ON FUNCTION public.get_platform_statistics() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_platform_statistics() TO authenticated, service_role;


CREATE OR REPLACE FUNCTION public.promote_student_to_admin(p_user_email text)
RETURNS boolean AS $$
DECLARE
    v_target_id uuid;
BEGIN
    IF NOT public.has_active_admin_session()
       AND current_user != 'service_role'
       AND COALESCE(auth.role(), '') != 'service_role' THEN
        RAISE EXCEPTION 'Access Denied: Valid verified administrator session required.';
    END IF;

    SELECT id INTO v_target_id
    FROM auth.users
    WHERE email = lower(trim(p_user_email));

    IF v_target_id IS NULL THEN
        RAISE EXCEPTION 'User not found: No registered user found with email %.', p_user_email;
    END IF;

    SET LOCAL zenway.trusted_provisioning = 'true';
    UPDATE public.profiles
    SET role = 'admin',
        verification_status = 'verified',
        registration_status = 'approved',
        updated_at = now()
    WHERE id = v_target_id;

    PERFORM public.create_audit_log(
        COALESCE(auth.uid(), v_target_id),
        'ADMIN_PROMOTED',
        'profiles',
        v_target_id,
        jsonb_build_object('promoted_email', lower(trim(p_user_email)))
    );

    RETURN true;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp;

REVOKE EXECUTE ON FUNCTION public.promote_student_to_admin(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.promote_student_to_admin(text) TO authenticated, service_role;


-- ============================================================================
-- 3. UPI ID & VEHICLE METADATA PRIVACY HARDENING
-- ============================================================================

REVOKE SELECT (upi_id) ON public.profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT (upi_id) ON public.profiles TO service_role;

REVOKE SELECT ON public.vehicles FROM anon;
GRANT SELECT (
    id, owner_id, type, title, description, brand_model,
    hourly_rate, daily_rate, deposit_amount, pickup_location,
    latitude, longitude, status, document_verification_status,
    created_at, updated_at
) ON public.vehicles TO anon;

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
              AND (rq.status = 'accepted' OR r.status = 'completed')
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


-- ============================================================================
-- 4. FAIL-CLOSED NON-PROD GUARDS & WEBHOOK DESTINATION VALIDATION
-- ============================================================================

CREATE OR REPLACE FUNCTION public.confirm_test_user_email(p_email text)
RETURNS boolean AS $$
DECLARE
    v_env text;
BEGIN
    IF current_user != 'service_role' AND COALESCE(auth.role(), '') != 'service_role' THEN
        RAISE EXCEPTION 'Access Denied: Test email confirmation is restricted to service_role.';
    END IF;

    v_env := lower(COALESCE(NULLIF(trim(current_setting('app.settings.environment', true)), ''), ''));
    IF v_env NOT IN ('development', 'staging', 'test', 'local') THEN
        RAISE EXCEPTION 'Blocked: confirm_test_user_email requires explicit non-production app.settings.environment.';
    END IF;

    UPDATE auth.users
    SET email_confirmed_at = COALESCE(email_confirmed_at, now())
    WHERE email = lower(trim(p_email));

    RETURN FOUND;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, pg_temp;

REVOKE ALL ON FUNCTION public.confirm_test_user_email(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_test_user_email(text) TO service_role;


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

    v_env := lower(COALESCE(NULLIF(trim(current_setting('app.settings.environment', true)), ''), ''));
    IF v_env NOT IN ('development', 'staging', 'test', 'local') THEN
        RAISE EXCEPTION 'Blocked: Destructive clean-slate reset requires explicit non-production app.settings.environment.';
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


CREATE OR REPLACE FUNCTION public.notify_exchange_on_insert()
RETURNS trigger AS $$
DECLARE
    v_payload jsonb;
    v_headers jsonb;
    v_driver_id uuid;
    v_webhook_secret text;
    v_function_url text;
BEGIN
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

    IF v_function_url IS NULL OR v_webhook_secret IS NULL
       OR NOT (
           v_function_url ~ '^https://[a-zA-Z0-9.-]+/functions/v1/notify-exchange$'
           OR v_function_url ~ '^http://(127\.0\.0\.1|localhost)(:[0-9]+)?/functions/v1/notify-exchange$'
       ) THEN
        RAISE WARNING 'notify_exchange_on_insert skipped: invalid or missing notify_exchange_url/secret';
        RETURN NEW;
    END IF;

    IF TG_TABLE_NAME = 'ride_requests' THEN
        SELECT driver_id INTO v_driver_id FROM public.rides WHERE id = NEW.ride_id;
        v_payload := jsonb_build_object(
            'type', TG_OP, 'table', TG_TABLE_NAME, 'schema', TG_TABLE_SCHEMA,
            'record', jsonb_build_object('id', NEW.id, 'driver_id', v_driver_id), 'old_record', NULL
        );
    ELSE
        v_payload := jsonb_build_object(
            'type', TG_OP, 'table', TG_TABLE_NAME, 'schema', TG_TABLE_SCHEMA,
            'record', jsonb_build_object('id', NEW.id), 'old_record', NULL
        );
    END IF;

    v_headers := jsonb_build_object('Content-Type', 'application/json', 'X-Zenway-Webhook-Secret', v_webhook_secret);
    PERFORM net.http_post(url := v_function_url, body := v_payload, headers := v_headers);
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

        IF v_function_url IS NULL OR v_webhook_secret IS NULL
           OR NOT (
               v_function_url ~ '^https://[a-zA-Z0-9.-]+/functions/v1/notify-exchange$'
               OR v_function_url ~ '^http://(127\.0\.0\.1|localhost)(:[0-9]+)?/functions/v1/notify-exchange$'
           ) THEN
            RAISE WARNING 'notify_exchange_on_update skipped: invalid or missing notify_exchange_url/secret';
            RETURN NEW;
        END IF;

        v_payload := jsonb_build_object(
            'type', 'UPDATE', 'table', TG_TABLE_NAME, 'schema', TG_TABLE_SCHEMA,
            'record', jsonb_build_object('id', NEW.id, 'status', NEW.status),
            'old_record', jsonb_build_object('status', OLD.status)
        );

        v_headers := jsonb_build_object('Content-Type', 'application/json', 'X-Zenway-Webhook-Secret', v_webhook_secret);
        PERFORM net.http_post(url := v_function_url, body := v_payload, headers := v_headers);
    END IF;

    RETURN NEW;
EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'notify_exchange_on_update error: %', SQLERRM;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, net, extensions, pg_temp;

REVOKE EXECUTE ON FUNCTION public.notify_exchange_on_update() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.notify_exchange_on_update() TO postgres, service_role, authenticated;
