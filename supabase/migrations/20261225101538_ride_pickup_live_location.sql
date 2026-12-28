-- Per-booking pickup confirmation and consent-based two-way latest location.
-- No coordinate history, direct table access, or coordinates in realtime messages.
CREATE SCHEMA IF NOT EXISTS zenway_ride_pickup;
REVOKE ALL ON SCHEMA zenway_ride_pickup FROM PUBLIC, anon, authenticated;

CREATE TABLE zenway_ride_pickup.confirmations (
  booking_id uuid PRIMARY KEY REFERENCES public.ride_requests(id) ON DELETE CASCADE,
  driver_at timestamptz,
  passenger_at timestamptz
);
CREATE TABLE zenway_ride_pickup.latest_locations (
  booking_id uuid NOT NULL REFERENCES public.ride_requests(id) ON DELETE CASCADE,
  sharer_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  share_token uuid NOT NULL,
  latitude double precision NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  accuracy double precision NOT NULL CHECK (accuracy BETWEEN 0 AND 100000),
  captured_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (booking_id, sharer_id)
);
ALTER TABLE zenway_ride_pickup.confirmations ENABLE ROW LEVEL SECURITY;
ALTER TABLE zenway_ride_pickup.latest_locations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA zenway_ride_pickup FROM PUBLIC, anon, authenticated;

CREATE POLICY "verified_students_receive_own_pickup"
ON realtime.messages FOR SELECT TO authenticated
USING (realtime.topic() = 'ride-pickup:' || (SELECT auth.uid())::text
  AND extension = 'broadcast' AND (SELECT public.is_verified_student()));

CREATE FUNCTION zenway_ride_pickup.notify_pair(p_driver uuid, p_passenger uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM realtime.send('{}'::jsonb,'changed','ride-pickup:' || p_driver::text,true);
  PERFORM realtime.send('{}'::jsonb,'changed','ride-pickup:' || p_passenger::text,true);
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Ride pickup invalidation failed (SQLSTATE %)',SQLSTATE;
END;
$$;

-- Lock request first, then its ride, matching existing accept/complete flows.
CREATE FUNCTION zenway_ride_pickup.context(p_booking_id uuid,p_lock boolean)
RETURNS TABLE(driver_id uuid,passenger_id uuid,caller_role text,can_confirm boolean,
  share_until timestamptz,driver_at timestamptz,passenger_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL THEN RETURN; END IF;
  IF p_lock THEN
    PERFORM 1 FROM public.ride_requests rr JOIN public.rides r ON r.id=rr.ride_id
      WHERE rr.id=p_booking_id AND auth.uid() IN (rr.passenger_id,r.driver_id) FOR UPDATE OF rr;
    IF NOT FOUND THEN RETURN; END IF;
    PERFORM 1 FROM public.rides r JOIN public.ride_requests rr ON rr.ride_id=r.id WHERE rr.id=p_booking_id FOR SHARE OF r;
  END IF;
  RETURN QUERY SELECT r.driver_id,rr.passenger_id,
    CASE WHEN auth.uid()=r.driver_id THEN 'driver' ELSE 'passenger' END,
    (rr.status='accepted' AND r.status IN ('scheduled','in_progress') AND rr.driver_confirmed_at IS NULL AND rr.passenger_confirmed_at IS NULL),
    r.departure_time + interval '2 hours',c.driver_at,c.passenger_at
  FROM public.ride_requests rr JOIN public.rides r ON r.id=rr.ride_id
  LEFT JOIN zenway_ride_pickup.confirmations c ON c.booking_id=rr.id
  WHERE rr.id=p_booking_id AND auth.uid() IN (r.driver_id,rr.passenger_id)
    AND public.is_active_verified_user(r.driver_id) AND public.is_active_verified_user(rr.passenger_id);
END;
$$;

CREATE FUNCTION zenway_ride_pickup.purge_stale()
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  DELETE FROM zenway_ride_pickup.latest_locations l USING (
    SELECT x.booking_id,x.sharer_id FROM zenway_ride_pickup.latest_locations x
    WHERE x.updated_at <= clock_timestamp() - interval '90 seconds'
    FOR UPDATE SKIP LOCKED LIMIT 100
  ) stale WHERE l.booking_id=stale.booking_id AND l.sharer_id=stale.sharer_id;
$$;

CREATE FUNCTION public.get_ride_pickup(p_booking_id uuid,p_include_location boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE c record; t timestamptz:=clock_timestamp(); eligible boolean; fix jsonb;
BEGIN
  SELECT * INTO c FROM zenway_ride_pickup.context(p_booking_id,false);
  IF NOT FOUND THEN RETURN NULL; END IF;
  eligible:=c.can_confirm AND c.driver_at IS NULL AND c.passenger_at IS NULL AND t<c.share_until;
  IF eligible AND p_include_location IS TRUE THEN
    SELECT jsonb_build_object('latitude',l.latitude,'longitude',l.longitude,'accuracy',l.accuracy,
      'captured_at',l.captured_at,'updated_at',l.updated_at,'visible_until',least(c.share_until,l.updated_at+interval '90 seconds'))
    INTO fix FROM zenway_ride_pickup.latest_locations l
    WHERE l.booking_id=p_booking_id AND l.sharer_id=CASE WHEN c.caller_role='driver' THEN c.passenger_id ELSE c.driver_id END
      AND l.updated_at>t-interval '90 seconds';
  END IF;
  PERFORM zenway_ride_pickup.purge_stale();
  RETURN jsonb_build_object('role',c.caller_role,'can_confirm',c.can_confirm,'can_share',eligible,'share_until',c.share_until,
    'driver_confirmed_at',c.driver_at,'passenger_confirmed_at',c.passenger_at,'peer_location',fix);
END;
$$;

CREATE FUNCTION public.publish_ride_pickup_location(p_booking_id uuid,p_share_token uuid,p_start boolean,
  p_latitude double precision,p_longitude double precision,p_accuracy double precision,p_captured_at timestamptz)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE c record; t timestamptz;
BEGIN
  SELECT * INTO c FROM zenway_ride_pickup.context(p_booking_id,true);
  t:=clock_timestamp();
  IF NOT FOUND OR NOT c.can_confirm OR c.driver_at IS NOT NULL OR c.passenger_at IS NOT NULL OR t>=c.share_until
    OR p_share_token IS NULL OR p_start IS NULL OR p_latitude IS NULL OR p_longitude IS NULL OR p_accuracy IS NULL OR p_captured_at IS NULL
    OR NOT (p_latitude BETWEEN -90 AND 90 AND p_longitude BETWEEN -180 AND 180 AND p_accuracy BETWEEN 0 AND 100000)
    OR p_captured_at<t-interval '30 seconds' OR p_captured_at>t+interval '5 seconds'
    THEN RETURN false; END IF;
  PERFORM zenway_ride_pickup.purge_stale();
  IF p_start THEN
    INSERT INTO zenway_ride_pickup.latest_locations(booking_id,sharer_id,share_token,latitude,longitude,accuracy,captured_at,updated_at)
    VALUES(p_booking_id,auth.uid(),p_share_token,p_latitude,p_longitude,p_accuracy,p_captured_at,t)
    ON CONFLICT (booking_id,sharer_id) DO UPDATE SET share_token=EXCLUDED.share_token,latitude=EXCLUDED.latitude,
      longitude=EXCLUDED.longitude,accuracy=EXCLUDED.accuracy,captured_at=EXCLUDED.captured_at,updated_at=EXCLUDED.updated_at;
  ELSE
    UPDATE zenway_ride_pickup.latest_locations SET latitude=p_latitude,longitude=p_longitude,accuracy=p_accuracy,captured_at=p_captured_at,updated_at=t
    WHERE booking_id=p_booking_id AND sharer_id=auth.uid() AND share_token=p_share_token AND updated_at>t-interval '90 seconds'
      AND captured_at<p_captured_at;
    IF NOT FOUND THEN RETURN false; END IF;
  END IF;
  PERFORM zenway_ride_pickup.notify_pair(c.driver_id,c.passenger_id);
  RETURN true;
END;
$$;

-- A stopped/suspended participant can always revoke their own exact token.
CREATE FUNCTION public.stop_ride_pickup_location(p_booking_id uuid,p_share_token uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE d uuid; p uuid;
BEGIN
  SELECT r.driver_id,rr.passenger_id INTO d,p FROM public.ride_requests rr JOIN public.rides r ON r.id=rr.ride_id
    WHERE rr.id=p_booking_id AND auth.uid() IN (r.driver_id,rr.passenger_id) FOR UPDATE OF rr;
  IF NOT FOUND THEN RETURN false; END IF;
  DELETE FROM zenway_ride_pickup.latest_locations WHERE booking_id=p_booking_id AND sharer_id=auth.uid() AND share_token=p_share_token;
  IF FOUND THEN PERFORM zenway_ride_pickup.notify_pair(d,p); END IF;
  RETURN true;
END;
$$;

CREATE FUNCTION public.confirm_ride_pickup(p_booking_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE c record; t timestamptz:=clock_timestamp();
BEGIN
  SELECT * INTO c FROM zenway_ride_pickup.context(p_booking_id,true);
  IF NOT FOUND OR NOT c.can_confirm THEN RETURN false; END IF;
  IF (c.caller_role='driver' AND c.driver_at IS NOT NULL) OR (c.caller_role='passenger' AND c.passenger_at IS NOT NULL) THEN RETURN true; END IF;
  INSERT INTO zenway_ride_pickup.confirmations(booking_id,driver_at,passenger_at)
    VALUES(p_booking_id,CASE WHEN c.caller_role='driver' THEN t END,CASE WHEN c.caller_role='passenger' THEN t END)
    ON CONFLICT (booking_id) DO UPDATE SET driver_at=coalesce(zenway_ride_pickup.confirmations.driver_at,EXCLUDED.driver_at),
      passenger_at=coalesce(zenway_ride_pickup.confirmations.passenger_at,EXCLUDED.passenger_at);
  -- Either participant can end both shares; no retry or stale token can restart them.
  DELETE FROM zenway_ride_pickup.latest_locations WHERE booking_id=p_booking_id;
  PERFORM zenway_ride_pickup.notify_pair(c.driver_id,c.passenger_id);
  RETURN true;
END;
$$;

CREATE FUNCTION zenway_ride_pickup.close_on_request()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE d uuid;
BEGIN
  IF NEW.status <> 'accepted' OR NEW.driver_confirmed_at IS NOT NULL OR NEW.passenger_confirmed_at IS NOT NULL THEN
    DELETE FROM zenway_ride_pickup.latest_locations WHERE booking_id=NEW.id;
    IF FOUND THEN
      SELECT driver_id INTO d FROM public.rides WHERE id=NEW.ride_id;
      PERFORM zenway_ride_pickup.notify_pair(d,NEW.passenger_id);
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER close_ride_pickup_on_request AFTER UPDATE ON public.ride_requests
FOR EACH ROW EXECUTE FUNCTION zenway_ride_pickup.close_on_request();

CREATE FUNCTION zenway_ride_pickup.close_on_ride()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE p uuid;
BEGIN
  IF NEW.status NOT IN ('scheduled','in_progress') OR NEW.departure_time IS DISTINCT FROM OLD.departure_time THEN
    FOR p IN SELECT DISTINCT rr.passenger_id FROM public.ride_requests rr
      JOIN zenway_ride_pickup.latest_locations l ON l.booking_id=rr.id WHERE rr.ride_id=NEW.id
    LOOP
      PERFORM zenway_ride_pickup.notify_pair(NEW.driver_id,p);
    END LOOP;
    DELETE FROM zenway_ride_pickup.latest_locations l USING public.ride_requests rr WHERE rr.id=l.booking_id AND rr.ride_id=NEW.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER close_ride_pickup_on_ride AFTER UPDATE ON public.rides
FOR EACH ROW EXECUTE FUNCTION zenway_ride_pickup.close_on_ride();

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA zenway_ride_pickup FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.get_ride_pickup(uuid,boolean),public.publish_ride_pickup_location(uuid,uuid,boolean,double precision,double precision,double precision,timestamptz),
  public.stop_ride_pickup_location(uuid,uuid),public.confirm_ride_pickup(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.get_ride_pickup(uuid,boolean),public.publish_ride_pickup_location(uuid,uuid,boolean,double precision,double precision,double precision,timestamptz),
  public.stop_ride_pickup_location(uuid,uuid),public.confirm_ride_pickup(uuid) TO authenticated;
