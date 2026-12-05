-- Require the matching GoTrue session to remain live after logout.
CREATE OR REPLACE FUNCTION public.has_active_admin_session()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
    SELECT public.is_admin() AND EXISTS (
        SELECT 1 FROM public.admin_sessions elevation
        JOIN auth.sessions login ON login.user_id = elevation.admin_id
            AND login.id::text = elevation.auth_session_id
        WHERE elevation.admin_id = auth.uid()
          AND elevation.auth_session_id = auth.jwt()->>'session_id'
          AND elevation.expires_at > now()
    );
$$;

-- A committed trigger event binds the recipient before asynchronous delivery.
CREATE TABLE public.notification_event_intents (
    dedup_key text PRIMARY KEY,
    recipient_id uuid NOT NULL
);
ALTER TABLE public.notification_event_intents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.notification_event_intents FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.notification_event_intents TO service_role;

CREATE FUNCTION public.record_notification_event_intent() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    recipient uuid;
    action text := TG_OP;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF OLD.status IS NOT DISTINCT FROM NEW.status OR NEW.status::text <> 'accepted' THEN
            RETURN NEW;
        END IF;
        action := 'UPDATE_ACCEPTED';
    END IF;
    CASE TG_TABLE_NAME
        WHEN 'rental_requests' THEN
            recipient := CASE WHEN TG_OP = 'INSERT' THEN NEW.owner_id ELSE NEW.renter_id END;
        WHEN 'ride_requests' THEN
            IF TG_OP = 'INSERT' THEN
                SELECT driver_id INTO recipient FROM public.rides WHERE id = NEW.ride_id;
            ELSE
                recipient := NEW.passenger_id;
            END IF;
        WHEN 'carry_requests' THEN recipient := NEW.requester_id;
    END CASE;
    INSERT INTO public.notification_event_intents VALUES
        (TG_TABLE_NAME || ':' || action || ':' || NEW.id::text, recipient)
    ON CONFLICT (dedup_key) DO NOTHING;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.record_notification_event_intent() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER record_notification_event AFTER INSERT OR UPDATE OF status ON public.rental_requests
FOR EACH ROW EXECUTE FUNCTION public.record_notification_event_intent();
CREATE TRIGGER record_notification_event AFTER INSERT OR UPDATE OF status ON public.ride_requests
FOR EACH ROW EXECUTE FUNCTION public.record_notification_event_intent();
CREATE TRIGGER record_notification_event AFTER INSERT OR UPDATE OF status ON public.carry_requests
FOR EACH ROW EXECUTE FUNCTION public.record_notification_event_intent();

-- Existing reservations cannot establish whether the transport accepted a message.
ALTER TABLE public.notification_dispatch_log ADD COLUMN delivery_state text NOT NULL DEFAULT 'unknown'
    CHECK (delivery_state IN ('sending', 'sent', 'unknown', 'rejected'));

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
        IF p_action IS NULL OR p_action NOT IN ('pause', 'archive') THEN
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
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, pg_temp;

REVOKE EXECUTE ON FUNCTION public.admin_moderate_listing(text, uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_moderate_listing(text, uuid, text, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_admin_users()
RETURNS TABLE (
    id uuid,
    full_name text,
    email text,
    university_name text,
    role public.user_role,
    verification_status public.account_verification_status,
    registration_status public.registration_approval_status,
    created_at timestamptz
) AS $$
BEGIN
    IF NOT public.has_active_admin_session() THEN
        RAISE EXCEPTION 'Access Denied: Administrator privileges required.';
    END IF;

    RETURN QUERY
    SELECT
        p.id,
        p.full_name,
        u.email::text,
        p.university_name,
        p.role,
        p.verification_status,
        p.registration_status,
        p.created_at
    FROM public.profiles p
    LEFT JOIN auth.users u ON u.id = p.id
    ORDER BY p.created_at DESC;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp;

CREATE OR REPLACE FUNCTION public.get_admin_registrations(p_status text DEFAULT NULL)
RETURNS TABLE (
    id uuid,
    full_name text,
    email text,
    phone_number text,
    university_name text,
    role public.user_role,
    verification_status public.account_verification_status,
    registration_status public.registration_approval_status,
    registration_rejection_reason text,
    created_at timestamptz,
    registration_reviewed_at timestamptz,
    registration_reviewed_by uuid
) AS $$
BEGIN
    IF NOT public.has_active_admin_session() THEN
        RAISE EXCEPTION 'Access Denied: Administrator privileges required.';
    END IF;

    RETURN QUERY
    SELECT
        p.id,
        p.full_name,
        u.email::text,
        p.phone_number,
        p.university_name,
        p.role,
        p.verification_status,
        p.registration_status,
        p.registration_rejection_reason,
        p.created_at,
        p.registration_reviewed_at,
        p.registration_reviewed_by
    FROM public.profiles p
    LEFT JOIN auth.users u ON u.id = p.id
    WHERE (p_status IS NULL OR p.registration_status::text = p_status)
    ORDER BY p.created_at DESC;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp;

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

    IF NOT EXISTS (SELECT 1 FROM auth.sessions WHERE id::text = v_auth_session_id AND user_id = v_admin_id) THEN
        RETURN false;
    END IF;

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
        UPDATE public.admin_key_attempts SET failed_attempts = 0, last_failed_at = NULL, locked_until = NULL
        WHERE admin_id = v_admin_id;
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

ALTER POLICY disputes_select_participants_or_admin ON public.disputes
    USING (((reporter_id = auth.uid()) OR (respondent_id = auth.uid()) OR public.has_active_admin_session()));
ALTER POLICY disputes_update_admin ON public.disputes
    USING (public.has_active_admin_session())
    WITH CHECK (public.has_active_admin_session());
ALTER POLICY profiles_delete_admin ON public.profiles
    USING (public.has_active_admin_session());
ALTER POLICY student_verifications_delete_admin ON public.student_verifications
    USING (public.has_active_admin_session());
ALTER POLICY student_verifications_select ON public.student_verifications
    USING (((user_id = auth.uid()) OR public.has_active_admin_session()));
ALTER POLICY student_verifications_update_admin ON public.student_verifications
    USING (public.has_active_admin_session())
    WITH CHECK (public.has_active_admin_session());
ALTER POLICY driving_licences_select_owner_admin ON storage.objects
    USING (((bucket_id = 'driving-licences'::text) AND (((storage.foldername(name))[1] = (auth.uid())::text) OR public.has_active_admin_session())));
ALTER POLICY student_ids_delete_admin ON storage.objects
    USING (((bucket_id = 'student-ids'::text) AND public.has_active_admin_session()));
ALTER POLICY student_ids_select_owner_admin ON storage.objects
    USING (((bucket_id = 'student-ids'::text) AND (((storage.foldername(name))[1] = (auth.uid())::text) OR public.has_active_admin_session())));
ALTER POLICY student_ids_update_owner ON storage.objects
    USING (((bucket_id = 'student-ids'::text) AND (((storage.foldername(name))[1] = (auth.uid())::text) OR public.has_active_admin_session())))
    WITH CHECK (((bucket_id = 'student-ids'::text) AND (((storage.foldername(name))[1] = (auth.uid())::text) OR public.has_active_admin_session())));
ALTER POLICY vehicle_docs_select_owner_admin ON storage.objects
    USING (((bucket_id = 'vehicle-docs'::text) AND (public.has_active_admin_session() OR (((storage.foldername(name))[1] = (auth.uid())::text) AND (EXISTS ( SELECT 1
   FROM public.vehicles v
  WHERE (((v.id)::text = (storage.foldername(objects.name))[2]) AND (v.owner_id = auth.uid()))))))));
ALTER POLICY vehicle_docs_upload_owner ON storage.objects
    WITH CHECK (((bucket_id = 'vehicle-docs'::text) AND ((storage.foldername(name))[1] = (auth.uid())::text) AND (array_length(storage.foldername(name), 1) = 3) AND ((storage.foldername(name))[3] = ANY (ARRAY['rc'::text, 'insurance'::text, 'puc'::text, 'authorization'::text])) AND (lower(storage.extension(name)) = ANY (ARRAY['jpg'::text, 'jpeg'::text, 'png'::text, 'webp'::text, 'pdf'::text])) AND (EXISTS ( SELECT 1
   FROM public.vehicles v
  WHERE (((v.id)::text = (storage.foldername(objects.name))[2]) AND ((v.owner_id = auth.uid()) OR public.has_active_admin_session()))))));
