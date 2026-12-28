-- Migration: 20261228113501_enforce_email_policy_allowlist.sql
-- Purpose:
--   Enforce the approved ZENWAY email policy server-side:
--   1. Prohibit all automatic emails for routine RENT, RIDE, and CARRY activity
--      (while preserving all in-app notifications in public.notifications).
--   2. Allow automatic transactional emails ONLY for Student ID and Driving Licence
--      verification decisions (approved / rejected) via notify-exchange, with
--      intent binding, dedup_key idempotency, and non-blocking error isolation.

-- 1. Drop routine exchange email triggers on rental_requests, ride_requests, carry_requests
DROP TRIGGER IF EXISTS notify_exchange_insert ON public.rental_requests;
DROP TRIGGER IF EXISTS notify_exchange_update ON public.rental_requests;
DROP TRIGGER IF EXISTS record_notification_event ON public.rental_requests;

DROP TRIGGER IF EXISTS notify_exchange_insert ON public.ride_requests;
DROP TRIGGER IF EXISTS notify_exchange_update ON public.ride_requests;
DROP TRIGGER IF EXISTS record_notification_event ON public.ride_requests;

DROP TRIGGER IF EXISTS notify_exchange_insert ON public.carry_requests;
DROP TRIGGER IF EXISTS notify_exchange_update ON public.carry_requests;
DROP TRIGGER IF EXISTS record_notification_event ON public.carry_requests;

-- 2. Restrict record_notification_event_intent() to verification decision allowlist
CREATE OR REPLACE FUNCTION public.record_notification_event_intent()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_decision text;
    v_dedup_key text;
BEGIN
    IF TG_TABLE_NAME NOT IN ('student_verifications', 'renter_driving_licences') THEN
        RETURN NEW;
    END IF;

    IF TG_OP <> 'UPDATE' THEN
        RETURN NEW;
    END IF;

    IF OLD.status IS NOT DISTINCT FROM NEW.status THEN
        RETURN NEW;
    END IF;

    v_decision := lower(trim(COALESCE(NEW.status::text, '')));
    IF v_decision NOT IN ('approved', 'rejected') THEN
        RETURN NEW;
    END IF;

    IF TG_TABLE_NAME = 'renter_driving_licences' AND COALESCE(NEW.is_current, true) IS NOT TRUE THEN
        RETURN NEW;
    END IF;

    v_dedup_key := TG_TABLE_NAME || ':DECISION_' || upper(v_decision) || ':' || NEW.id::text;

    INSERT INTO public.notification_event_intents (dedup_key, recipient_id)
    VALUES (v_dedup_key, NEW.user_id)
    ON CONFLICT (dedup_key) DO NOTHING;

    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.record_notification_event_intent() FROM PUBLIC, anon, authenticated;

-- 3. Keep notify_exchange_on_insert() as a strict no-op (no INSERT email events allowed)
CREATE OR REPLACE FUNCTION public.notify_exchange_on_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, net, extensions, pg_temp
AS $$
BEGIN
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.notify_exchange_on_insert() FROM PUBLIC, anon, authenticated;

-- 4. Restrict notify_exchange_on_update() to verification decision allowlist
CREATE OR REPLACE FUNCTION public.notify_exchange_on_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, net, extensions, pg_temp
AS $$
DECLARE
    v_payload jsonb;
    v_headers jsonb;
    v_webhook_secret text;
    v_function_url text;
    v_decision text;
BEGIN
    IF TG_TABLE_NAME NOT IN ('student_verifications', 'renter_driving_licences') THEN
        RETURN NEW;
    END IF;

    IF OLD.status IS NOT DISTINCT FROM NEW.status THEN
        RETURN NEW;
    END IF;

    v_decision := lower(trim(COALESCE(NEW.status::text, '')));
    IF v_decision NOT IN ('approved', 'rejected') THEN
        RETURN NEW;
    END IF;

    IF TG_TABLE_NAME = 'renter_driving_licences' AND COALESCE(NEW.is_current, true) IS NOT TRUE THEN
        RETURN NEW;
    END IF;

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
        'type', 'UPDATE',
        'table', TG_TABLE_NAME,
        'schema', TG_TABLE_SCHEMA,
        'record', jsonb_build_object('id', NEW.id, 'status', v_decision),
        'old_record', jsonb_build_object('status', OLD.status::text)
    );

    v_headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'X-Zenway-Webhook-Secret', v_webhook_secret
    );

    PERFORM net.http_post(url := v_function_url, body := v_payload, headers := v_headers);
    RETURN NEW;
EXCEPTION WHEN OTHERS THEN
    -- Email delivery failures must never block valid verification decisions.
    RAISE WARNING 'notify_exchange_on_update error: %', SQLERRM;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.notify_exchange_on_update() FROM PUBLIC, anon, authenticated;

-- 5. Attach intent + webhook triggers to student_verifications and renter_driving_licences
--    Note: record_notification_event runs alphabetically before notify_exchange_update
--    so the intent row exists before the async HTTP dispatch fires.
DROP TRIGGER IF EXISTS record_notification_event ON public.student_verifications;
CREATE TRIGGER record_notification_event
    AFTER UPDATE OF status ON public.student_verifications
    FOR EACH ROW EXECUTE FUNCTION public.record_notification_event_intent();

DROP TRIGGER IF EXISTS notify_exchange_update ON public.student_verifications;
CREATE TRIGGER notify_exchange_update
    AFTER UPDATE OF status ON public.student_verifications
    FOR EACH ROW EXECUTE FUNCTION public.notify_exchange_on_update();

DROP TRIGGER IF EXISTS record_notification_event ON public.renter_driving_licences;
CREATE TRIGGER record_notification_event
    AFTER UPDATE OF status ON public.renter_driving_licences
    FOR EACH ROW EXECUTE FUNCTION public.record_notification_event_intent();

DROP TRIGGER IF EXISTS notify_exchange_update ON public.renter_driving_licences;
CREATE TRIGGER notify_exchange_update
    AFTER UPDATE OF status ON public.renter_driving_licences
    FOR EACH ROW EXECUTE FUNCTION public.notify_exchange_on_update();
