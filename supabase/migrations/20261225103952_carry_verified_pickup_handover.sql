-- Require independent sender handover and assigned-carrier pickup before transit.
-- No change to pre-existing in-transit or delivered requests.
ALTER TABLE public.carry_requests ADD COLUMN pickup_handed_over_at timestamptz;
REVOKE UPDATE(pickup_handed_over_at) ON public.carry_requests FROM PUBLIC, anon, authenticated;

CREATE SCHEMA IF NOT EXISTS zenway_carry_pickup;
REVOKE ALL ON SCHEMA zenway_carry_pickup FROM PUBLIC, anon, authenticated;

CREATE FUNCTION zenway_carry_pickup.guard_transition()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    NEW.pickup_handed_over_at:=NULL;
    RETURN NEW;
  END IF;
  IF NEW.assigned_carrier_id IS DISTINCT FROM OLD.assigned_carrier_id OR NEW.accepted_offer_id IS DISTINCT FROM OLD.accepted_offer_id THEN
    NEW.pickup_handed_over_at:=NULL;
  END IF;
  IF OLD.status='accepted' AND NEW.status='in_transit' THEN
    IF OLD.pickup_handed_over_at IS NULL OR NEW.pickup_handed_over_at IS NULL
      OR auth.uid() IS DISTINCT FROM OLD.assigned_carrier_id
      OR NOT public.is_active_verified_user(auth.uid())
      OR NEW.assigned_carrier_id IS DISTINCT FROM OLD.assigned_carrier_id
      OR NEW.accepted_offer_id IS DISTINCT FROM OLD.accepted_offer_id THEN
      RAISE EXCEPTION 'Pickup requires sender handover and confirmation by the verified assigned carrier.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.carry_offers o WHERE o.id=OLD.accepted_offer_id AND o.request_id=OLD.id AND o.carrier_id=OLD.assigned_carrier_id AND o.status='accepted') THEN
      RAISE EXCEPTION 'Accepted carrier offer is required.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION zenway_carry_pickup.guard_transition() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER zz_carry_pickup_guard BEFORE INSERT OR UPDATE ON public.carry_requests
FOR EACH ROW EXECUTE FUNCTION zenway_carry_pickup.guard_transition();

CREATE FUNCTION public.confirm_carry_pickup(p_request_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE b public.carry_requests%ROWTYPE; actor uuid:=auth.uid();
BEGIN
  IF actor IS NULL OR NOT public.is_active_verified_user(actor) THEN
    RAISE EXCEPTION 'Active verified participant required.';
  END IF;
  SELECT * INTO b FROM public.carry_requests WHERE id=p_request_id FOR UPDATE;
  IF NOT FOUND OR b.assigned_carrier_id IS NULL OR (actor<>b.requester_id AND actor<>b.assigned_carrier_id) THEN
    RAISE EXCEPTION 'Pickup unavailable.';
  END IF;
  IF b.status='in_transit' AND b.pickup_handed_over_at IS NOT NULL THEN RETURN true; END IF;
  IF b.status<>'accepted' OR NOT EXISTS (SELECT 1 FROM public.carry_offers o WHERE o.id=b.accepted_offer_id AND o.request_id=b.id AND o.carrier_id=b.assigned_carrier_id AND o.status='accepted') THEN
    RAISE EXCEPTION 'Pickup unavailable.';
  END IF;
  IF actor=b.requester_id THEN
    IF b.pickup_handed_over_at IS NULL THEN
      UPDATE public.carry_requests SET pickup_handed_over_at=clock_timestamp() WHERE id=b.id;
    END IF;
    RETURN false;
  END IF;
  IF b.pickup_handed_over_at IS NULL THEN RAISE EXCEPTION 'Sender handover is still pending.'; END IF;
  UPDATE public.carry_requests SET status='in_transit' WHERE id=b.id;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.confirm_carry_pickup(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_carry_pickup(uuid) TO authenticated;
