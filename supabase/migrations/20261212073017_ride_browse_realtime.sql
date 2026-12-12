-- Broadcast a feed invalidation without exposing ride rows or identifiers.
CREATE POLICY "verified_students_receive_ride_browse"
ON realtime.messages
FOR SELECT TO authenticated
USING (
    realtime.topic() = 'ride-browse'
    AND extension = 'broadcast'
    AND (SELECT public.is_verified_student())
);

CREATE FUNCTION public.notify_ride_browse_changed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    was_visible boolean := false;
    is_visible boolean := false;
BEGIN
    IF TG_OP <> 'INSERT' THEN
        was_visible := OLD.status = 'scheduled' AND OLD.available_seats > 0
            AND public.is_active_verified_user(OLD.driver_id);
    END IF;

    IF TG_OP <> 'DELETE' THEN
        is_visible := NEW.status = 'scheduled' AND NEW.available_seats > 0
            AND public.is_active_verified_user(NEW.driver_id);
    END IF;

    IF was_visible OR is_visible THEN
        BEGIN
            PERFORM realtime.send('{}'::jsonb, 'changed', 'ride-browse', true);
        EXCEPTION WHEN OTHERS THEN
            -- Realtime delivery must not roll back the ride operation.
            RAISE WARNING 'Ride Browse broadcast failed (SQLSTATE %)', SQLSTATE;
        END;
    END IF;

    RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.notify_ride_browse_changed() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER notify_ride_browse_changed
AFTER INSERT OR UPDATE OR DELETE ON public.rides
FOR EACH ROW EXECUTE FUNCTION public.notify_ride_browse_changed();
