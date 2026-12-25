-- Start a fresh delivery-confirmation cycle at verified pickup.
CREATE OR REPLACE FUNCTION zenway_carry_pickup.guard_transition()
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
    -- A newly started transit cannot inherit historical premature delivery confirmations.
    NEW.requester_confirmed_at:=NULL;
    NEW.carrier_confirmed_at:=NULL;
  END IF;
  RETURN NEW;
END;
$$;
