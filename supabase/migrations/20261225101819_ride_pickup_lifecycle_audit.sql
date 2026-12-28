-- Keep pickup and sharing lifecycle visible in the existing admin audit trail.
-- No coordinates, codes, tokens, contact data, in-app notifications or per-fix entries.
CREATE FUNCTION zenway_audit.log_ride_pickup()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.driver_at IS NOT NULL AND NEW.passenger_at IS NOT NULL THEN
    IF TG_OP='UPDATE' AND OLD.driver_at IS NOT NULL AND OLD.passenger_at IS NOT NULL THEN RETURN NEW; END IF;
    INSERT INTO public.audit_logs(actor_id,action,target_entity,target_id,details)
      VALUES(auth.uid(),'RIDE_PICKUP_CONFIRMED','ride',NEW.booking_id,'{}'::jsonb);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION zenway_audit.log_ride_pickup() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER audit_ride_pickup_confirmed AFTER INSERT OR UPDATE ON zenway_ride_pickup.confirmations
FOR EACH ROW EXECUTE FUNCTION zenway_audit.log_ride_pickup();

CREATE FUNCTION zenway_audit.log_ride_pickup_share()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE actor uuid:=auth.uid(); booking uuid; event_name text;
BEGIN
  IF TG_OP='DELETE' THEN
    booking:=OLD.booking_id; event_name:='RIDE_PICKUP_LOCATION_ENDED';
  ELSE
    IF TG_OP='UPDATE' AND NEW.share_token IS NOT DISTINCT FROM OLD.share_token THEN RETURN NEW; END IF;
    booking:=NEW.booking_id; event_name:='RIDE_PICKUP_LOCATION_STARTED';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ride_requests rr JOIN public.rides r ON rr.ride_id=r.id
      WHERE rr.id=booking AND actor IN (rr.passenger_id,r.driver_id)) THEN actor:=NULL; END IF;
  INSERT INTO public.audit_logs(actor_id,action,target_entity,target_id,details)
    VALUES(actor,event_name,'ride',booking,'{}'::jsonb);
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION zenway_audit.log_ride_pickup_share() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER audit_ride_pickup_share AFTER INSERT OR UPDATE OR DELETE ON zenway_ride_pickup.latest_locations
FOR EACH ROW EXECUTE FUNCTION zenway_audit.log_ride_pickup_share();
