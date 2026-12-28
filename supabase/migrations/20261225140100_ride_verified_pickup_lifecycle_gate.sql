-- New seat bookings require both private pickup confirmations before drop-off.
-- Parent ride status and per-passenger settlement remain independent.
ALTER TABLE public.ride_requests ADD COLUMN pickup_required boolean NOT NULL DEFAULT false,
  ADD COLUMN pickup_confirmed_at timestamptz;
ALTER TABLE public.ride_requests ALTER COLUMN pickup_required SET DEFAULT true;
REVOKE UPDATE(pickup_required,pickup_confirmed_at) ON public.ride_requests FROM PUBLIC,anon,authenticated;

CREATE FUNCTION zenway_ride_pickup.guard_booking_lifecycle()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE verified_at timestamptz;
BEGIN
  IF TG_OP='INSERT' THEN
    NEW.pickup_required:=true;
    NEW.pickup_confirmed_at:=NULL;
    NEW.driver_confirmed_at:=NULL;
    NEW.passenger_confirmed_at:=NULL;
    RETURN NEW;
  END IF;
  IF NEW.pickup_required IS DISTINCT FROM OLD.pickup_required THEN RAISE EXCEPTION 'Immutable pickup policy.'; END IF;
  IF NEW.pickup_confirmed_at IS DISTINCT FROM OLD.pickup_confirmed_at THEN
    SELECT greatest(c.driver_at,c.passenger_at) INTO verified_at FROM zenway_ride_pickup.confirmations c
      WHERE c.booking_id=OLD.id AND c.driver_at IS NOT NULL AND c.passenger_at IS NOT NULL;
    IF OLD.pickup_confirmed_at IS NOT NULL OR verified_at IS NULL OR NEW.pickup_confirmed_at IS DISTINCT FROM verified_at
      OR OLD.status<>'accepted' OR NEW.status<>'accepted' THEN
      RAISE EXCEPTION 'Both pickup confirmations are required.';
    END IF;
  END IF;
  IF OLD.pickup_required AND OLD.status='accepted' THEN
    IF OLD.pickup_confirmed_at IS NULL AND (NEW.status='completed' OR NEW.driver_confirmed_at IS DISTINCT FROM OLD.driver_confirmed_at
      OR NEW.passenger_confirmed_at IS DISTINCT FROM OLD.passenger_confirmed_at) THEN
      RAISE EXCEPTION 'Both students must verify pickup before confirming drop-off.';
    END IF;
    IF NEW.status='completed' AND (current_setting('zenway.in_mutual_completion_rpc',true) IS DISTINCT FROM 'true'
       OR NEW.driver_confirmed_at IS NULL OR NEW.passenger_confirmed_at IS NULL) THEN
      RAISE EXCEPTION 'Both students must confirm drop-off through the completion RPC.';
    END IF;
    IF NEW.status='cancelled' AND OLD.pickup_confirmed_at IS NOT NULL AND NOT public.has_active_admin_session() THEN
      RAISE EXCEPTION 'Pickup is verified; complete the ride or file a dispute.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION zenway_ride_pickup.guard_booking_lifecycle() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER trg_01_verified_ride_booking BEFORE INSERT OR UPDATE ON public.ride_requests
FOR EACH ROW EXECUTE FUNCTION zenway_ride_pickup.guard_booking_lifecycle();

-- The private row is written only by confirm_ride_pickup; publish just the
-- completed timestamp, not individual event data or coordinates.
CREATE FUNCTION zenway_ride_pickup.mark_booking_started()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NEW.driver_at IS NOT NULL AND NEW.passenger_at IS NOT NULL THEN
    UPDATE public.ride_requests SET pickup_confirmed_at=greatest(NEW.driver_at,NEW.passenger_at)
    WHERE id=NEW.booking_id AND status='accepted' AND pickup_confirmed_at IS NULL;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION zenway_ride_pickup.mark_booking_started() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER publish_verified_ride_pickup AFTER INSERT OR UPDATE ON zenway_ride_pickup.confirmations
FOR EACH ROW EXECUTE FUNCTION zenway_ride_pickup.mark_booking_started();

-- A driver cannot close the entire listing while a new booking is unresolved.
-- No one passenger's pickup changes parent status or another passenger's seat.
CREATE FUNCTION zenway_ride_pickup.guard_listing_closure()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT public.has_active_admin_session() THEN
    IF NEW.status='completed' AND EXISTS (
      SELECT 1 FROM public.ride_requests rr WHERE rr.ride_id=OLD.id
        AND rr.pickup_required AND rr.status IN ('pending','accepted')
    ) THEN RAISE EXCEPTION 'Resolve passenger bookings before completing this ride.'; END IF;
    IF NEW.status='cancelled' AND EXISTS (
      SELECT 1 FROM public.ride_requests rr WHERE rr.ride_id=OLD.id
        AND rr.pickup_required AND rr.status='accepted' AND rr.pickup_confirmed_at IS NOT NULL
    ) THEN RAISE EXCEPTION 'A passenger has verified pickup; complete the ride or file a dispute.'; END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION zenway_ride_pickup.guard_listing_closure() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER trg_01_guard_ride_listing_closure BEFORE UPDATE ON public.rides
FOR EACH ROW EXECUTE FUNCTION zenway_ride_pickup.guard_listing_closure();
