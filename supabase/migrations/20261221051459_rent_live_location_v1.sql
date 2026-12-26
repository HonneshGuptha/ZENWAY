-- Rent V1: one latest fix per booking; no coordinate broadcast or direct client access.
CREATE TABLE public.rental_live_locations (
  booking_id uuid PRIMARY KEY REFERENCES public.rental_requests(id) ON DELETE CASCADE,
  share_token uuid NOT NULL,
  latitude double precision NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  accuracy double precision NOT NULL CHECK (accuracy BETWEEN 0 AND 100000),
  captured_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.rental_live_locations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rental_live_locations FROM PUBLIC, anon, authenticated;

CREATE POLICY "verified_owners_receive_location_invalidation"
ON realtime.messages FOR SELECT TO authenticated
USING (EXISTS (SELECT 1 FROM public.rental_requests b WHERE realtime.topic() = 'rent-location:' || b.id::text AND b.owner_id = (SELECT auth.uid()))
  AND extension = 'broadcast' AND (SELECT public.is_verified_student()));

CREATE FUNCTION public.notify_rental_live_location(p_booking uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM realtime.send('{}'::jsonb, 'changed', 'rent-location:' || p_booking::text, true);
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Rent location invalidation failed (SQLSTATE %)', SQLSTATE;
END;
$$;
REVOKE ALL ON FUNCTION public.notify_rental_live_location(uuid) FROM PUBLIC, anon, authenticated;

-- Start and update are distinct operations; only an explicit new start can create a share.
-- Lock the booking first, matching completion/cancellation transaction ordering.
CREATE FUNCTION public.publish_rental_location(
  p_booking_id uuid, p_share_token uuid, p_start boolean,
  p_latitude double precision, p_longitude double precision,
  p_accuracy double precision, p_captured_at timestamptz
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  b public.rental_requests%ROWTYPE;
  t timestamptz;
BEGIN
  SELECT * INTO b FROM public.rental_requests WHERE id = p_booking_id FOR UPDATE;
  t := clock_timestamp();
  IF NOT FOUND OR auth.uid() IS NULL OR auth.uid() IS DISTINCT FROM b.renter_id
    OR NOT public.is_active_verified_user(b.renter_id)
    OR NOT public.is_active_verified_user(b.owner_id)
    OR b.status NOT IN ('accepted','active') OR t < b.start_time OR t >= b.end_time
    OR b.renter_confirmed_at IS NOT NULL OR b.owner_confirmed_at IS NOT NULL THEN
    RETURN false;
  END IF;
  IF p_share_token IS NULL OR p_start IS NULL OR p_latitude IS NULL OR p_longitude IS NULL
    OR p_accuracy IS NULL OR p_captured_at IS NULL
    OR NOT (p_latitude BETWEEN -90 AND 90 AND p_longitude BETWEEN -180 AND 180
      AND p_accuracy BETWEEN 0 AND 100000)
    OR p_captured_at < t - interval '30 seconds' OR p_captured_at > t + interval '5 seconds' THEN
    RETURN false;
  END IF;
  IF p_start THEN
    INSERT INTO public.rental_live_locations
      (booking_id,share_token,latitude,longitude,accuracy,captured_at,updated_at)
    VALUES (p_booking_id,p_share_token,p_latitude,p_longitude,p_accuracy,p_captured_at,t)
    ON CONFLICT (booking_id) DO UPDATE SET share_token=excluded.share_token,
      latitude=excluded.latitude, longitude=excluded.longitude, accuracy=excluded.accuracy,
      captured_at=excluded.captured_at, updated_at=excluded.updated_at;
  ELSE
    UPDATE public.rental_live_locations SET latitude=p_latitude, longitude=p_longitude,
      accuracy=p_accuracy, captured_at=p_captured_at, updated_at=t
    WHERE booking_id=p_booking_id AND share_token=p_share_token
      AND updated_at > t - interval '90 seconds' AND captured_at < p_captured_at;
    IF NOT FOUND THEN RETURN false; END IF;
  END IF;
  PERFORM public.notify_rental_live_location(b.id);
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.publish_rental_location(uuid,uuid,boolean,double precision,double precision,double precision,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.publish_rental_location(uuid,uuid,boolean,double precision,double precision,double precision,timestamptz) TO authenticated;

CREATE FUNCTION public.stop_rental_location(p_booking_id uuid, p_share_token uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE b public.rental_requests%ROWTYPE;
BEGIN
  SELECT * INTO b FROM public.rental_requests WHERE id=p_booking_id FOR UPDATE;
  IF NOT FOUND OR auth.uid() IS NULL OR auth.uid() IS DISTINCT FROM b.renter_id THEN RETURN false; END IF;
  DELETE FROM public.rental_live_locations WHERE booking_id=p_booking_id AND share_token=p_share_token;
  IF FOUND THEN PERFORM public.notify_rental_live_location(b.id); END IF;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.stop_rental_location(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.stop_rental_location(uuid,uuid) TO authenticated;

CREATE FUNCTION public.get_rental_location(p_booking_id uuid)
RETURNS TABLE(latitude double precision, longitude double precision, accuracy double precision,
  captured_at timestamptz, updated_at timestamptz, visible_until timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT l.latitude,l.longitude,l.accuracy,l.captured_at,l.updated_at,
    least(b.end_time,l.updated_at + interval '90 seconds')
  FROM public.rental_live_locations l JOIN public.rental_requests b ON b.id=l.booking_id
  WHERE b.id=p_booking_id AND auth.uid()=b.owner_id
    AND public.is_active_verified_user(b.owner_id) AND public.is_active_verified_user(b.renter_id)
    AND b.status IN ('accepted','active') AND b.renter_confirmed_at IS NULL
    AND b.owner_confirmed_at IS NULL AND clock_timestamp() >= b.start_time
    AND clock_timestamp() < b.end_time AND clock_timestamp() < l.updated_at + interval '90 seconds';
$$;
REVOKE ALL ON FUNCTION public.get_rental_location(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_rental_location(uuid) TO authenticated;

CREATE FUNCTION public.revoke_rental_location_on_lifecycle()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.status NOT IN ('accepted','active') OR NEW.renter_confirmed_at IS NOT NULL
    OR NEW.owner_confirmed_at IS NOT NULL OR NEW.end_time <= clock_timestamp() THEN
    DELETE FROM public.rental_live_locations WHERE booking_id=NEW.id;
    IF FOUND THEN PERFORM public.notify_rental_live_location(NEW.id); END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.revoke_rental_location_on_lifecycle() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER revoke_rental_location_on_lifecycle
AFTER UPDATE ON public.rental_requests FOR EACH ROW
EXECUTE FUNCTION public.revoke_rental_location_on_lifecycle();
