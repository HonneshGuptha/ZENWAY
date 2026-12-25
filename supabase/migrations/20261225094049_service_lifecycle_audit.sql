-- Immutable ledger of server-authorized service transitions. No notification
-- writes, payment handles, contact details, location tokens or coordinates.
CREATE SCHEMA IF NOT EXISTS zenway_audit;
REVOKE ALL ON SCHEMA zenway_audit FROM PUBLIC, anon, authenticated;

CREATE FUNCTION zenway_audit.log_service_transition()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  service_name text;
  event_name text;
  prior_status text;
  next_status text;
  prior_payment text;
  next_payment text;
  actor uuid := auth.uid();
BEGIN
  service_name := CASE TG_TABLE_NAME
    WHEN 'rental_requests' THEN 'rent'
    WHEN 'ride_requests' THEN 'ride'
    WHEN 'carry_requests' THEN 'carry'
    WHEN 'carry_offers' THEN 'carry_offer'
    WHEN 'vehicles' THEN 'vehicle'
  END;
  IF service_name IS NULL THEN RETURN NEW; END IF;

  next_status := NEW.status::text;
  IF TG_OP = 'UPDATE' THEN prior_status := OLD.status::text; END IF;
  IF service_name IN ('rent','ride','carry') THEN
    next_payment := NEW.payment_status;
    IF TG_OP = 'UPDATE' THEN prior_payment := OLD.payment_status; END IF;
  END IF;

  IF TG_OP = 'INSERT' THEN
    event_name := CASE service_name
      WHEN 'vehicle' THEN 'VEHICLE_LISTED'
      WHEN 'carry' THEN 'DELIVERY_REQUEST_CREATED'
      WHEN 'carry_offer' THEN 'CARRY_OFFER_CREATED'
      ELSE 'SERVICE_BOOKING_CREATED'
    END;
  ELSIF service_name = 'vehicle' THEN
    IF prior_status = 'paused' AND next_status = 'available' THEN event_name := 'VEHICLE_RELISTED'; END IF;
  ELSIF service_name = 'carry_offer' THEN
    -- Acceptance is recorded on the request; do not duplicate it on the offer.
    IF prior_status IS DISTINCT FROM next_status AND next_status = 'rejected' THEN event_name := 'CARRY_OFFER_REJECTED'; END IF;
  ELSIF prior_status IS DISTINCT FROM next_status OR prior_payment IS DISTINCT FROM next_payment THEN
    IF next_status = 'cancelled' THEN
      -- Existing cancellation RPC records this action with its reason.
      RETURN NEW;
    ELSIF next_status IN ('completed','delivered') AND next_payment = 'settled'
       AND NOT (prior_status IN ('completed','delivered') AND prior_payment IS NOT DISTINCT FROM 'settled') THEN
      event_name := 'SERVICE_SETTLED';
    ELSIF next_status IN ('completed','delivered') AND prior_status IS DISTINCT FROM next_status THEN
      event_name := 'SERVICE_COMPLETED';
    ELSIF next_status = 'accepted' AND prior_status IS DISTINCT FROM next_status THEN
      event_name := 'SERVICE_ACCEPTED';
    ELSIF next_status = 'in_transit' AND prior_status IS DISTINCT FROM next_status THEN
      event_name := 'SERVICE_IN_TRANSIT';
    ELSIF next_payment = 'reported_paid' AND prior_payment IS DISTINCT FROM next_payment THEN
      event_name := 'SERVICE_PAYMENT_REPORTED';
    ELSE
      event_name := 'SERVICE_STATE_CHANGED';
    END IF;
  END IF;

  IF event_name IS NULL THEN RETURN NEW; END IF;
  IF actor IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = actor) THEN actor := NULL; END IF;
  INSERT INTO public.audit_logs(actor_id, action, target_entity, target_id, details)
    VALUES (actor, event_name, service_name, NEW.id,
      jsonb_strip_nulls(jsonb_build_object('previous_status', prior_status, 'status', next_status,
       'previous_payment_status', prior_payment, 'payment_status', next_payment)));
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION zenway_audit.log_service_transition() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER zenway_audit_rental_request AFTER INSERT OR UPDATE ON public.rental_requests
  FOR EACH ROW EXECUTE FUNCTION zenway_audit.log_service_transition();
CREATE TRIGGER zenway_audit_ride_request AFTER INSERT OR UPDATE ON public.ride_requests
  FOR EACH ROW EXECUTE FUNCTION zenway_audit.log_service_transition();
CREATE TRIGGER zenway_audit_carry_request AFTER INSERT OR UPDATE ON public.carry_requests
  FOR EACH ROW EXECUTE FUNCTION zenway_audit.log_service_transition();
CREATE TRIGGER zenway_audit_carry_offer AFTER INSERT OR UPDATE ON public.carry_offers
  FOR EACH ROW EXECUTE FUNCTION zenway_audit.log_service_transition();
CREATE TRIGGER zenway_audit_vehicle AFTER INSERT OR UPDATE ON public.vehicles
  FOR EACH ROW EXECUTE FUNCTION zenway_audit.log_service_transition();

-- Record explicit session starts and ends only (not individual GPS fixes).
CREATE FUNCTION zenway_audit.log_rental_share_lifecycle()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  actor uuid := auth.uid();
  event_name text;
  booking uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    booking := OLD.booking_id;
    event_name := 'RENTAL_LOCATION_SHARING_ENDED';
  ELSE
    booking := NEW.booking_id;
    IF TG_OP = 'UPDATE' AND NEW.share_token IS NOT DISTINCT FROM OLD.share_token THEN RETURN NEW; END IF;
    event_name := 'RENTAL_LOCATION_SHARING_STARTED';
  END IF;
  -- Expiry cleanup can be initiated by another transaction; never attribute
  -- that cleanup to an unrelated user. No precise location enters the ledger.
  IF NOT EXISTS (SELECT 1 FROM public.rental_requests b WHERE b.id = booking
       AND actor IN (b.owner_id, b.renter_id)) THEN actor := NULL; END IF;
  INSERT INTO public.audit_logs(actor_id, action, target_entity, target_id, details)
    VALUES (actor,event_name,'rent',booking,'{}'::jsonb);
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION zenway_audit.log_rental_share_lifecycle() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER zenway_audit_rental_share AFTER INSERT OR UPDATE OR DELETE ON public.rental_live_locations
  FOR EACH ROW EXECUTE FUNCTION zenway_audit.log_rental_share_lifecycle();
