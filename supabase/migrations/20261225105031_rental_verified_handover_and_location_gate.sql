-- Keep pre-migration bookings on their existing lifecycle. New bookings require
-- two authenticated pickup confirmations before active service and GPS.
ALTER TABLE public.rental_requests ADD COLUMN handover_required boolean NOT NULL DEFAULT false,
  ADD COLUMN renter_pickup_at timestamptz;
ALTER TABLE public.rental_requests ALTER COLUMN handover_required SET DEFAULT true;
REVOKE UPDATE(handover_required,renter_pickup_at) ON public.rental_requests FROM PUBLIC,anon,authenticated;
CREATE SCHEMA IF NOT EXISTS zenway_rental_handover;
REVOKE ALL ON SCHEMA zenway_rental_handover FROM PUBLIC,anon,authenticated;

CREATE FUNCTION zenway_rental_handover.assert_pickup(b public.rental_requests)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v public.vehicles%ROWTYPE; dl public.renter_driving_licences%ROWTYPE; t timestamptz:=clock_timestamp();
BEGIN
  IF b.status<>'accepted' OR NOT public.is_active_verified_user(b.owner_id) OR NOT public.is_active_verified_user(b.renter_id)
    OR t<b.start_time OR t>=b.end_time THEN
    RAISE EXCEPTION 'Handover requires an accepted rental, both verified participants, and the scheduled rental window.';
  END IF;
  SELECT * INTO v FROM public.vehicles WHERE id=b.vehicle_id FOR UPDATE;
  IF NOT FOUND OR v.owner_id<>b.owner_id OR v.admin_moderated OR v.status='archived' THEN
    RAISE EXCEPTION 'Vehicle unavailable for handover.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.rental_requests rr WHERE rr.vehicle_id=b.vehicle_id AND rr.id<>b.id AND rr.status='active') THEN
    RAISE EXCEPTION 'Previous active rental must be returned before handover.';
  END IF;
  -- Recheck the existing acceptance policy at physical handover, including any
  -- revocation after acceptance. Paused listings may have accepted reservations.
  IF v.type='bicycle' THEN
    IF v.document_verification_status IS DISTINCT FROM 'approved' THEN RAISE EXCEPTION 'Bicycle verification required.'; END IF;
    RETURN;
  END IF;
  IF v.document_verification_status IS DISTINCT FROM 'approved' AND NOT COALESCE(v.document_verification_status='legacy_grandfathered' AND v.grandfather_expires_at>b.end_time,false) THEN
    RAISE EXCEPTION 'Vehicle documents do not cover this rental.';
  END IF;
  IF v.type='e_scooter' AND v.ev_speed_class='low_speed_exempt' AND v.ev_exemption_verified THEN RETURN; END IF;
  IF v.type NOT IN ('car','motorcycle') THEN RAISE EXCEPTION 'Vehicle classification is not eligible for pickup.'; END IF;
  SELECT * INTO dl FROM public.renter_driving_licences WHERE user_id=b.renter_id AND is_current=true FOR SHARE;
  IF NOT FOUND OR dl.status IS DISTINCT FROM 'approved' OR dl.expiry_date IS NULL OR dl.expiry_date<(b.end_time AT TIME ZONE 'Asia/Kolkata')::date THEN
    RAISE EXCEPTION 'Approved driving licence must cover the rental end date.';
  END IF;
  IF v.type='car' THEN
    IF ('LMV'=ANY(dl.licence_categories)) IS NOT TRUE THEN RAISE EXCEPTION 'LMV endorsement required.'; END IF;
  ELSIF v.transmission_type='gearless' THEN
    IF ('MCWOG'=ANY(dl.licence_categories) OR 'MCWG'=ANY(dl.licence_categories)) IS NOT TRUE THEN RAISE EXCEPTION 'MCWOG or MCWG endorsement required.'; END IF;
  ELSIF ('MCWG'=ANY(dl.licence_categories)) IS NOT TRUE THEN
    RAISE EXCEPTION 'MCWG endorsement required.';
  END IF;
END;
$$;

CREATE FUNCTION zenway_rental_handover.guard_transition()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    NEW.handover_required:=true;
    NEW.renter_pickup_at:=NULL;
    NEW.renter_confirmed_at:=NULL;
    NEW.owner_confirmed_at:=NULL;
    RETURN NEW;
  END IF;
  IF NEW.handover_required IS DISTINCT FROM OLD.handover_required THEN RAISE EXCEPTION 'Immutable handover policy.'; END IF;
  IF NOT OLD.handover_required THEN RETURN NEW; END IF;
  IF NEW.renter_pickup_at IS DISTINCT FROM OLD.renter_pickup_at THEN
    IF OLD.renter_pickup_at IS NOT NULL OR NEW.renter_pickup_at IS NULL OR auth.uid() IS DISTINCT FROM OLD.renter_id OR NEW.status<>'accepted' THEN
      RAISE EXCEPTION 'Only the renter may confirm receipt once.';
    END IF;
    PERFORM zenway_rental_handover.assert_pickup(OLD);
  END IF;
  IF OLD.status='accepted' THEN
    IF NEW.status='active' THEN
      IF OLD.renter_pickup_at IS NULL OR auth.uid() IS DISTINCT FROM OLD.owner_id THEN RAISE EXCEPTION 'Renter receipt and owner handover confirmation required.'; END IF;
      PERFORM zenway_rental_handover.assert_pickup(OLD);
      NEW.renter_confirmed_at:=NULL;
      NEW.owner_confirmed_at:=NULL;
    ELSIF NEW.status='completed' OR NEW.renter_confirmed_at IS DISTINCT FROM OLD.renter_confirmed_at OR NEW.owner_confirmed_at IS DISTINCT FROM OLD.owner_confirmed_at THEN
      RAISE EXCEPTION 'Rental must start through verified handover before completion.';
    ELSIF NEW.status='cancelled' AND OLD.renter_pickup_at IS NOT NULL AND NOT public.has_active_admin_session() THEN
      RAISE EXCEPTION 'Vehicle receipt is confirmed; contact support or file a dispute to cancel.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA zenway_rental_handover FROM PUBLIC,anon,authenticated;
CREATE TRIGGER trg_01_verified_rental_handover BEFORE INSERT OR UPDATE ON public.rental_requests
FOR EACH ROW EXECUTE FUNCTION zenway_rental_handover.guard_transition();

CREATE FUNCTION public.confirm_rental_handover(p_request_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE b public.rental_requests%ROWTYPE; actor uuid:=auth.uid();
BEGIN
  IF actor IS NULL OR NOT public.is_active_verified_user(actor) THEN RAISE EXCEPTION 'Active verified student required.'; END IF;
  SELECT * INTO b FROM public.rental_requests WHERE id=p_request_id FOR UPDATE;
  IF NOT FOUND OR NOT b.handover_required OR actor NOT IN (b.renter_id,b.owner_id) THEN RAISE EXCEPTION 'Handover unavailable.'; END IF;
  IF b.status='active' AND b.renter_pickup_at IS NOT NULL THEN RETURN true; END IF;
  IF b.status<>'accepted' THEN RAISE EXCEPTION 'Handover unavailable.'; END IF;
  IF actor=b.renter_id THEN
    IF b.renter_pickup_at IS NULL THEN UPDATE public.rental_requests SET renter_pickup_at=clock_timestamp() WHERE id=b.id; END IF;
    RETURN false;
  END IF;
  IF b.renter_pickup_at IS NULL THEN RAISE EXCEPTION 'Renter must confirm vehicle receipt first.'; END IF;
  UPDATE public.rental_requests SET status='active' WHERE id=b.id;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.confirm_rental_handover(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_rental_handover(uuid) TO authenticated;

-- Preserve all prior GPS permission, freshness and expiry rules; add handover gate.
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
    OR b.status NOT IN ('accepted','active') OR (b.handover_required AND b.status<>'active') OR t < b.start_time OR t >= b.end_time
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
    AND b.status IN ('accepted','active') AND (NOT b.handover_required OR b.status='active') AND b.renter_confirmed_at IS NULL
    AND b.owner_confirmed_at IS NULL AND clock_timestamp() >= b.start_time
    AND clock_timestamp() < b.end_time AND clock_timestamp() < l.updated_at + interval '90 seconds';
END;
$$;
