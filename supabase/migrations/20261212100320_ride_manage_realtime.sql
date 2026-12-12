-- Only the signed-in participant may join their private Ride Manage topic.
CREATE POLICY "verified_students_receive_own_ride_manage"
ON realtime.messages
FOR SELECT TO authenticated
USING (
    realtime.topic() = 'ride-manage:' || (SELECT auth.uid())::text
    AND extension = 'broadcast'
    AND (SELECT public.is_verified_student())
);

CREATE FUNCTION public.notify_ride_manage_changed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_ride_id uuid;
    v_passenger_id uuid;
    v_driver_id uuid;
BEGIN
    IF TG_OP = 'DELETE' THEN
        v_ride_id := OLD.ride_id;
        v_passenger_id := OLD.passenger_id;
    ELSE
        v_ride_id := NEW.ride_id;
        v_passenger_id := NEW.passenger_id;
    END IF;

    SELECT driver_id INTO v_driver_id FROM public.rides WHERE id = v_ride_id;

    PERFORM realtime.send('{}'::jsonb, 'changed', 'ride-manage:' || v_passenger_id::text, true);

    IF v_driver_id IS NOT NULL AND v_driver_id <> v_passenger_id THEN
        PERFORM realtime.send('{}'::jsonb, 'changed', 'ride-manage:' || v_driver_id::text, true);
    END IF;

    RETURN NULL;
EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'Ride Manage broadcast failed (SQLSTATE %)', SQLSTATE;
    RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.notify_ride_manage_changed() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER notify_ride_manage_changed
AFTER INSERT OR UPDATE OR DELETE ON public.ride_requests
FOR EACH ROW EXECUTE FUNCTION public.notify_ride_manage_changed();
