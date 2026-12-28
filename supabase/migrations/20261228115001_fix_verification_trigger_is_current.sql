-- Migration: 20261228115001_fix_verification_trigger_is_current.sql
-- Purpose:
--   Fix PL/pgSQL record field reference in record_notification_event_intent() and
--   notify_exchange_on_update() so student_verifications (which has no is_current
--   column) does not raise SQLSTATE 42703 ("record new has no field is_current").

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

    IF TG_TABLE_NAME = 'renter_driving_licences'
       AND COALESCE((to_jsonb(NEW)->>'is_current')::boolean, true) IS NOT TRUE THEN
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

    IF TG_TABLE_NAME = 'renter_driving_licences'
       AND COALESCE((to_jsonb(NEW)->>'is_current')::boolean, true) IS NOT TRUE THEN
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
    RAISE WARNING 'notify_exchange_on_update error: %', SQLERRM;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.notify_exchange_on_update() FROM PUBLIC, anon, authenticated;
