-- Private invalidation only: never broadcast documents, identities or reviewer data.
CREATE SCHEMA IF NOT EXISTS zenway_verification_internal;
REVOKE ALL ON SCHEMA zenway_verification_internal FROM PUBLIC, anon, authenticated;

CREATE POLICY "elevated_admins_receive_verification_queue"
ON realtime.messages
FOR SELECT TO authenticated
USING (
    realtime.topic() = 'admin-verification-queue'
    AND extension = 'broadcast'
    AND (SELECT public.has_active_admin_session())
);

CREATE FUNCTION zenway_verification_internal.notify_queue_changed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    PERFORM realtime.send('{}'::jsonb, 'changed', 'admin-verification-queue', true);
    RETURN NULL;
EXCEPTION WHEN OTHERS THEN
    -- Delivery is best-effort; authoritative writes and the existing refresh fallback survive.
    RAISE WARNING 'Verification queue broadcast failed (SQLSTATE %)', SQLSTATE;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION zenway_verification_internal.notify_queue_changed() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER notify_admin_student_submission
AFTER INSERT OR DELETE ON public.student_verifications
FOR EACH ROW EXECUTE FUNCTION zenway_verification_internal.notify_queue_changed();

CREATE TRIGGER notify_admin_student_review
AFTER UPDATE ON public.student_verifications
FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
EXECUTE FUNCTION zenway_verification_internal.notify_queue_changed();

CREATE TRIGGER notify_admin_vehicle_submission
AFTER INSERT OR DELETE ON public.vehicles
FOR EACH ROW EXECUTE FUNCTION zenway_verification_internal.notify_queue_changed();

CREATE TRIGGER notify_admin_vehicle_review
AFTER UPDATE ON public.vehicles
FOR EACH ROW WHEN (OLD.document_verification_status IS DISTINCT FROM NEW.document_verification_status)
EXECUTE FUNCTION zenway_verification_internal.notify_queue_changed();

CREATE TRIGGER notify_admin_licence_submission
AFTER INSERT OR DELETE ON public.renter_driving_licences
FOR EACH ROW EXECUTE FUNCTION zenway_verification_internal.notify_queue_changed();

CREATE TRIGGER notify_admin_licence_review
AFTER UPDATE ON public.renter_driving_licences
FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status OR OLD.is_current IS DISTINCT FROM NEW.is_current)
EXECUTE FUNCTION zenway_verification_internal.notify_queue_changed();
