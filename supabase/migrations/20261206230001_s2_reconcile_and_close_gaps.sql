-- ============================================================================
-- ZENWAY Migration: 20261206230001_s2_reconcile_and_close_gaps.sql
-- Description: Forward-only S2 reconciliation & gap closure:
--   1. Restore the 5 S1 functions overwritten when P0 (20261128000001) is
--      applied out-of-chronological-order onto staging (46 -> 50), preserving
--      all P0, S1, and S2 security/authorization guards and grants.
--   2. Revalidate full B1 driving-licence eligibility (classification,
--      approval, category MCWOG/MCWG/LMV, exemptions, and expiry >= end_time)
--      inside accept_rental_request().
--   3. Support UPI disclosure on public_profiles for legitimate B2/B3
--      requests whose own status is 'completed' while payment remains
--      unsettled, while denying pending/rejected/cancelled/unrelated users.
-- ============================================================================

-- 1. Restore S1 functions & grants (converges staging-upgrade and chronological-50)
CREATE OR REPLACE FUNCTION public.confirm_test_user_email(p_email text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'pg_temp'
AS $$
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
$$;

REVOKE ALL ON FUNCTION public.confirm_test_user_email(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_test_user_email(text) TO service_role;

CREATE OR REPLACE FUNCTION public.get_admin_verifications(p_status text DEFAULT NULL::text)
RETURNS TABLE(
    id uuid,
    user_id uuid,
    student_id_number text,
    id_document_path text,
    document_type public.document_type,
    status public.verification_submission_status,
    rejection_reason text,
    created_at timestamp with time zone,
    reviewed_at timestamp with time zone,
    reviewed_by uuid,
    full_name text,
    email text,
    university_name text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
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
$$;

REVOKE ALL ON FUNCTION public.get_admin_verifications(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_admin_verifications(text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_presentation_backup_data()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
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
$$;

REVOKE ALL ON FUNCTION public.get_presentation_backup_data() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_presentation_backup_data() TO service_role;

CREATE OR REPLACE FUNCTION public.notify_exchange_on_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'net', 'extensions', 'pg_temp'
AS $$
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
$$;

CREATE OR REPLACE FUNCTION public.notify_exchange_on_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'net', 'extensions', 'pg_temp'
AS $$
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
$$;

-- 2. Revalidate full B1 driving-licence eligibility at rental acceptance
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

    -- Full B1 Driving Licence Eligibility Gate (revalidated at acceptance through rental end_time)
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

-- 3. Update public_profiles for completed-but-unsettled B2/B3 requests while preserving P0-04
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
              AND rq.status = 'accepted'::public.ride_request_status
        ) THEN COALESCE(p.phone, p.phone_number)
        WHEN EXISTS (
            SELECT 1 FROM public.carry_requests cr
            WHERE ((cr.requester_id = auth.uid() AND cr.assigned_carrier_id = p.id)
                OR (cr.assigned_carrier_id = auth.uid() AND cr.requester_id = p.id))
              AND cr.status IN ('accepted', 'in_transit')
        ) THEN COALESCE(p.phone, p.phone_number)
        ELSE NULL::text
    END AS phone_number,
    CASE
        WHEN auth.uid() = p.id THEN p.upi_id
        WHEN public.has_active_admin_session() THEN p.upi_id
        WHEN EXISTS (
            SELECT 1 FROM public.rental_requests rr
            WHERE ((rr.renter_id = auth.uid() AND rr.owner_id = p.id)
                OR (rr.owner_id = auth.uid() AND rr.renter_id = p.id))
              AND (
                  rr.status IN ('accepted', 'active')
                  OR (rr.status = 'completed' AND COALESCE(rr.payment_status, 'unpaid') != 'settled')
              )
        ) THEN p.upi_id
        WHEN EXISTS (
            SELECT 1 FROM public.ride_requests rq
            JOIN public.rides r ON r.id = rq.ride_id
            WHERE ((rq.passenger_id = auth.uid() AND r.driver_id = p.id)
                OR (r.driver_id = auth.uid() AND rq.passenger_id = p.id))
              AND (
                  rq.status = 'accepted'::public.ride_request_status
                  OR (rq.status = 'completed'::public.ride_request_status AND COALESCE(rq.payment_status, 'unpaid') != 'settled')
              )
        ) THEN p.upi_id
        WHEN EXISTS (
            SELECT 1 FROM public.carry_requests cr
            WHERE ((cr.requester_id = auth.uid() AND cr.assigned_carrier_id = p.id)
                OR (cr.assigned_carrier_id = auth.uid() AND cr.requester_id = p.id))
              AND (
                  cr.status IN ('accepted', 'in_transit')
                  OR (cr.status = 'delivered' AND COALESCE(cr.payment_status, 'unpaid') != 'settled')
              )
        ) THEN p.upi_id
        ELSE NULL::text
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
              AND rq.status = 'accepted'::public.ride_request_status
        ) THEN COALESCE(p.phone, p.phone_number)
        WHEN EXISTS (
            SELECT 1 FROM public.carry_requests cr
            WHERE ((cr.requester_id = auth.uid() AND cr.assigned_carrier_id = p.id)
                OR (cr.assigned_carrier_id = auth.uid() AND cr.requester_id = p.id))
              AND cr.status IN ('accepted', 'in_transit')
        ) THEN COALESCE(p.phone, p.phone_number)
        ELSE NULL::text
    END AS phone
FROM public.profiles p;

GRANT SELECT ON public.public_profiles TO authenticated, anon;
