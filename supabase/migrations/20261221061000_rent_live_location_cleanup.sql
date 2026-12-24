-- Forward-only hardening: automatically purge expired or lifecycle-closed rental_live_locations rows
-- without relying on pg_cron, while never deleting active valid shares.

CREATE FUNCTION public.purge_expired_rental_locations()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  deleted_count integer := 0;
  t timestamptz := clock_timestamp();
BEGIN
  WITH expired AS (
    SELECT l.booking_id
    FROM public.rental_live_locations l
    LEFT JOIN public.rental_requests b ON b.id = l.booking_id
    WHERE l.updated_at <= t - interval '90 seconds'
       OR b.id IS NULL
       OR b.status NOT IN ('accepted', 'active')
       OR b.renter_confirmed_at IS NOT NULL
       OR b.owner_confirmed_at IS NOT NULL
       OR b.end_time <= t
    FOR UPDATE OF l SKIP LOCKED
    LIMIT 100
  )
  DELETE FROM public.rental_live_locations l
  USING expired e
  WHERE l.booking_id = e.booking_id;

  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count;
END;
$$;

REVOKE ALL ON FUNCTION public.purge_expired_rental_locations() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.publish_rental_location(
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
  PERFORM public.purge_expired_rental_locations();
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

CREATE OR REPLACE FUNCTION public.stop_rental_location(p_booking_id uuid, p_share_token uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE b public.rental_requests%ROWTYPE;
BEGIN
  SELECT * INTO b FROM public.rental_requests WHERE id=p_booking_id FOR UPDATE;
  IF NOT FOUND OR auth.uid() IS NULL OR auth.uid() IS DISTINCT FROM b.renter_id THEN RETURN false; END IF;
  DELETE FROM public.rental_live_locations WHERE booking_id=p_booking_id AND share_token=p_share_token;
  IF FOUND THEN PERFORM public.notify_rental_live_location(b.id); END IF;
  PERFORM public.purge_expired_rental_locations();
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_rental_location(p_booking_id uuid)
RETURNS TABLE(latitude double precision, longitude double precision, accuracy double precision,
  captured_at timestamptz, updated_at timestamptz, visible_until timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN;
  END IF;
  PERFORM public.purge_expired_rental_locations();
  RETURN QUERY
  SELECT l.latitude,l.longitude,l.accuracy,l.captured_at,l.updated_at,
    least(b.end_time,l.updated_at + interval '90 seconds')
  FROM public.rental_live_locations l JOIN public.rental_requests b ON b.id=l.booking_id
  WHERE b.id=p_booking_id AND auth.uid()=b.owner_id
    AND public.is_active_verified_user(b.owner_id) AND public.is_active_verified_user(b.renter_id)
    AND b.status IN ('accepted','active') AND b.renter_confirmed_at IS NULL
    AND b.owner_confirmed_at IS NULL AND clock_timestamp() >= b.start_time
    AND clock_timestamp() < b.end_time AND clock_timestamp() < l.updated_at + interval '90 seconds';
END;
$$;
