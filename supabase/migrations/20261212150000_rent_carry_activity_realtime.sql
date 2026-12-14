-- Broadcast feed invalidation for Rent Browse, Rent Manage, Carry Browse, Carry Manage, and Activity.

CREATE POLICY "verified_students_receive_rent_browse"
ON realtime.messages
FOR SELECT TO authenticated
USING (
    realtime.topic() = 'rent-browse'
    AND extension = 'broadcast'
    AND (SELECT public.is_verified_student())
);

CREATE POLICY "verified_students_receive_own_rent_manage"
ON realtime.messages
FOR SELECT TO authenticated
USING (
    realtime.topic() = 'rent-manage:' || (SELECT auth.uid())::text
    AND extension = 'broadcast'
    AND (SELECT public.is_verified_student())
);

CREATE POLICY "verified_students_receive_carry_browse"
ON realtime.messages
FOR SELECT TO authenticated
USING (
    realtime.topic() = 'carry-browse'
    AND extension = 'broadcast'
    AND (SELECT public.is_verified_student())
);

CREATE POLICY "verified_students_receive_own_carry_manage"
ON realtime.messages
FOR SELECT TO authenticated
USING (
    realtime.topic() = 'carry-manage:' || (SELECT auth.uid())::text
    AND extension = 'broadcast'
    AND (SELECT public.is_verified_student())
);

CREATE POLICY "verified_students_receive_own_activity"
ON realtime.messages
FOR SELECT TO authenticated
USING (
    realtime.topic() = 'activity:' || (SELECT auth.uid())::text
    AND extension = 'broadcast'
    AND (SELECT public.is_verified_student())
);

-- 1. Rent Browse: public.vehicles
CREATE FUNCTION public.notify_rent_browse_changed()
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
        was_visible := OLD.status = 'available'
            AND public.is_active_verified_user(OLD.owner_id);
    END IF;

    IF TG_OP <> 'DELETE' THEN
        is_visible := NEW.status = 'available'
            AND public.is_active_verified_user(NEW.owner_id);
    END IF;

    IF was_visible OR is_visible THEN
        BEGIN
            PERFORM realtime.send('{}'::jsonb, 'changed', 'rent-browse', true);
        EXCEPTION WHEN OTHERS THEN
            RAISE WARNING 'Rent Browse broadcast failed (SQLSTATE %)', SQLSTATE;
        END;
    END IF;

    RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.notify_rent_browse_changed() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER notify_rent_browse_changed
AFTER INSERT OR UPDATE OR DELETE ON public.vehicles
FOR EACH ROW EXECUTE FUNCTION public.notify_rent_browse_changed();

-- 2. Rent Manage & Activity: public.rental_requests
CREATE FUNCTION public.notify_rent_manage_changed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_vehicle_id uuid;
    v_renter_id uuid;
    v_owner_id uuid;
BEGIN
    IF TG_OP = 'DELETE' THEN
        v_vehicle_id := OLD.vehicle_id;
        v_renter_id := OLD.renter_id;
        v_owner_id := OLD.owner_id;
    ELSE
        v_vehicle_id := NEW.vehicle_id;
        v_renter_id := NEW.renter_id;
        v_owner_id := NEW.owner_id;
    END IF;

    IF v_owner_id IS NULL THEN
        SELECT owner_id INTO v_owner_id FROM public.vehicles WHERE id = v_vehicle_id;
    END IF;

    IF v_renter_id IS NOT NULL THEN
        PERFORM realtime.send('{}'::jsonb, 'changed', 'rent-manage:' || v_renter_id::text, true);
        PERFORM realtime.send('{}'::jsonb, 'changed', 'activity:' || v_renter_id::text, true);
    END IF;

    IF v_owner_id IS NOT NULL AND v_owner_id IS DISTINCT FROM v_renter_id THEN
        PERFORM realtime.send('{}'::jsonb, 'changed', 'rent-manage:' || v_owner_id::text, true);
        PERFORM realtime.send('{}'::jsonb, 'changed', 'activity:' || v_owner_id::text, true);
    END IF;

    RETURN NULL;
EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'Rent Manage broadcast failed (SQLSTATE %)', SQLSTATE;
    RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.notify_rent_manage_changed() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER notify_rent_manage_changed
AFTER INSERT OR UPDATE OR DELETE ON public.rental_requests
FOR EACH ROW EXECUTE FUNCTION public.notify_rent_manage_changed();

-- 3. Carry Browse, Carry Manage & Activity: public.carry_requests
CREATE FUNCTION public.notify_carry_browse_changed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    was_visible boolean := false;
    is_visible boolean := false;
    v_requester_id uuid;
    v_carrier_id uuid;
BEGIN
    IF TG_OP <> 'INSERT' THEN
        was_visible := OLD.status = 'open'
            AND public.is_active_verified_user(OLD.requester_id);
    END IF;

    IF TG_OP <> 'DELETE' THEN
        is_visible := NEW.status = 'open'
            AND public.is_active_verified_user(NEW.requester_id);
    END IF;

    IF was_visible OR is_visible THEN
        BEGIN
            PERFORM realtime.send('{}'::jsonb, 'changed', 'carry-browse', true);
        EXCEPTION WHEN OTHERS THEN
            RAISE WARNING 'Carry Browse broadcast failed (SQLSTATE %)', SQLSTATE;
        END;
    END IF;

    IF TG_OP = 'DELETE' THEN
        v_requester_id := OLD.requester_id;
        v_carrier_id := OLD.assigned_carrier_id;
    ELSE
        v_requester_id := NEW.requester_id;
        v_carrier_id := NEW.assigned_carrier_id;
    END IF;

    BEGIN
        IF v_requester_id IS NOT NULL THEN
            PERFORM realtime.send('{}'::jsonb, 'changed', 'carry-manage:' || v_requester_id::text, true);
            PERFORM realtime.send('{}'::jsonb, 'changed', 'activity:' || v_requester_id::text, true);
        END IF;
        IF v_carrier_id IS NOT NULL AND v_carrier_id IS DISTINCT FROM v_requester_id THEN
            PERFORM realtime.send('{}'::jsonb, 'changed', 'carry-manage:' || v_carrier_id::text, true);
            PERFORM realtime.send('{}'::jsonb, 'changed', 'activity:' || v_carrier_id::text, true);
        END IF;
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'Carry Manage participant broadcast failed (SQLSTATE %)', SQLSTATE;
    END;

    RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.notify_carry_browse_changed() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER notify_carry_browse_changed
AFTER INSERT OR UPDATE OR DELETE ON public.carry_requests
FOR EACH ROW EXECUTE FUNCTION public.notify_carry_browse_changed();

-- 4. Carry Manage & Activity: public.carry_offers
CREATE FUNCTION public.notify_carry_manage_changed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_request_id uuid;
    v_carrier_id uuid;
    v_requester_id uuid;
BEGIN
    IF TG_OP = 'DELETE' THEN
        v_request_id := OLD.request_id;
        v_carrier_id := OLD.carrier_id;
    ELSE
        v_request_id := NEW.request_id;
        v_carrier_id := NEW.carrier_id;
    END IF;

    SELECT requester_id INTO v_requester_id FROM public.carry_requests WHERE id = v_request_id;

    IF v_carrier_id IS NOT NULL THEN
        PERFORM realtime.send('{}'::jsonb, 'changed', 'carry-manage:' || v_carrier_id::text, true);
        PERFORM realtime.send('{}'::jsonb, 'changed', 'activity:' || v_carrier_id::text, true);
    END IF;

    IF v_requester_id IS NOT NULL AND v_requester_id IS DISTINCT FROM v_carrier_id THEN
        PERFORM realtime.send('{}'::jsonb, 'changed', 'carry-manage:' || v_requester_id::text, true);
        PERFORM realtime.send('{}'::jsonb, 'changed', 'activity:' || v_requester_id::text, true);
    END IF;

    RETURN NULL;
EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'Carry Manage broadcast failed (SQLSTATE %)', SQLSTATE;
    RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.notify_carry_manage_changed() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER notify_carry_manage_changed
AFTER INSERT OR UPDATE OR DELETE ON public.carry_offers
FOR EACH ROW EXECUTE FUNCTION public.notify_carry_manage_changed();

-- 5. Activity sync for Ride requests & Ride driver status updates
CREATE OR REPLACE FUNCTION public.notify_ride_manage_changed()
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
    PERFORM realtime.send('{}'::jsonb, 'changed', 'activity:' || v_passenger_id::text, true);

    IF v_driver_id IS NOT NULL AND v_driver_id <> v_passenger_id THEN
        PERFORM realtime.send('{}'::jsonb, 'changed', 'ride-manage:' || v_driver_id::text, true);
        PERFORM realtime.send('{}'::jsonb, 'changed', 'activity:' || v_driver_id::text, true);
    END IF;

    RETURN NULL;
EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'Ride Manage broadcast failed (SQLSTATE %)', SQLSTATE;
    RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.notify_ride_manage_changed() FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.notify_activity_ride_changed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_driver_id uuid;
BEGIN
    v_driver_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.driver_id ELSE NEW.driver_id END;
    IF v_driver_id IS NOT NULL THEN
        PERFORM realtime.send('{}'::jsonb, 'changed', 'activity:' || v_driver_id::text, true);
    END IF;
    RETURN NULL;
EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'Activity Ride broadcast failed (SQLSTATE %)', SQLSTATE;
    RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.notify_activity_ride_changed() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER notify_activity_ride_changed
AFTER INSERT OR UPDATE OR DELETE ON public.rides
FOR EACH ROW EXECUTE FUNCTION public.notify_activity_ride_changed();
