-- Fresh window on owner relisting; legacy/new unbounded listings remain compatible.
ALTER TABLE public.vehicles ADD COLUMN available_from timestamptz, ADD COLUMN available_until timestamptz;
ALTER TABLE public.vehicles ADD CONSTRAINT vehicle_availability_pair
CHECK ((available_from IS NULL AND available_until IS NULL)
    OR (available_from IS NOT NULL AND available_until IS NOT NULL AND isfinite(available_from) AND isfinite(available_until) AND available_until>available_from));
-- The current schema exposes vehicles via column grants, not table-wide SELECT/UPDATE.
GRANT SELECT (available_from,available_until) ON public.vehicles TO authenticated;
REVOKE UPDATE (available_from,available_until) ON public.vehicles FROM PUBLIC,anon,authenticated;

CREATE SCHEMA IF NOT EXISTS zenway_rental_availability;
REVOKE ALL ON SCHEMA zenway_rental_availability FROM PUBLIC,anon,authenticated;

CREATE FUNCTION zenway_rental_availability.valid_fresh_window(p_from timestamptz,p_until timestamptz)
RETURNS boolean LANGUAGE sql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
 SELECT p_from IS NOT NULL AND p_until IS NOT NULL AND isfinite(p_from) AND isfinite(p_until)
   AND p_from>=clock_timestamp()-interval '1 minute' AND p_until>greatest(p_from,clock_timestamp());
$$;

CREATE FUNCTION zenway_rental_availability.guard_vehicle()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
 IF TG_OP='INSERT' THEN
   IF (NEW.available_from IS NOT NULL OR NEW.available_until IS NOT NULL)
      AND NOT zenway_rental_availability.valid_fresh_window(NEW.available_from,NEW.available_until)
      THEN RAISE EXCEPTION 'Availability Window: Select a valid future start and end.'; END IF;
   RETURN NEW;
 END IF;
 -- Completion/owner pausing releases the old window; preserve moderation metadata and its window.
 IF OLD.status='available' AND NEW.status='paused' AND NOT coalesce(NEW.admin_moderated,false) THEN
   NEW.available_from:=NULL; NEW.available_until:=NULL;
 END IF;
 IF NEW.status='available' AND OLD.status IS DISTINCT FROM 'available' THEN
   -- Elevated admin moderation restoration is not an owner relist. Keep its existing window;
   -- if already expired it cannot be booked and the owner must schedule it again.
   IF OLD.admin_moderated AND NOT NEW.admin_moderated AND public.has_active_admin_session() THEN
     RETURN NEW;
   END IF;
   IF NOT zenway_rental_availability.valid_fresh_window(NEW.available_from,NEW.available_until)
      OR (NEW.available_from IS NOT DISTINCT FROM OLD.available_from AND NEW.available_until IS NOT DISTINCT FROM OLD.available_until)
      THEN RAISE EXCEPTION 'Availability Window: Relisting requires fresh start and end times.'; END IF;
 END IF;
 IF NEW.status='available' AND OLD.status='available' AND
   (NEW.available_from IS DISTINCT FROM OLD.available_from OR NEW.available_until IS DISTINCT FROM OLD.available_until) THEN
   IF OLD.available_until IS NULL OR OLD.available_until>clock_timestamp()
      OR NOT zenway_rental_availability.valid_fresh_window(NEW.available_from,NEW.available_until)
      THEN RAISE EXCEPTION 'Availability Window: An active listing window cannot be replaced.'; END IF;
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER trg_zz_vehicle_availability_window BEFORE INSERT OR UPDATE ON public.vehicles
FOR EACH ROW EXECUTE FUNCTION zenway_rental_availability.guard_vehicle();

CREATE FUNCTION public.relist_rental_vehicle(p_vehicle_id uuid,p_available_from timestamptz,p_available_until timestamptz)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v public.vehicles%ROWTYPE;
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_active_verified_user(auth.uid()) THEN
   RAISE EXCEPTION 'Verification Required: Only active verified owners can relist vehicles.';
 END IF;
 IF NOT zenway_rental_availability.valid_fresh_window(p_available_from,p_available_until) THEN
   RAISE EXCEPTION 'Availability Window: Start must be now or later; end must be after start.';
 END IF;
 SELECT * INTO v FROM public.vehicles WHERE id=p_vehicle_id AND owner_id=auth.uid() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Vehicle not found or not owned by you.'; END IF;
 IF v.admin_moderated OR NOT (v.status='paused' OR (v.status='available' AND v.available_until IS NOT NULL AND v.available_until<=clock_timestamp())) THEN
   RAISE EXCEPTION 'Vehicle cannot be relisted: it is already listed, archived, or moderated.';
 END IF;
 IF EXISTS (SELECT 1 FROM public.rental_requests rr WHERE rr.vehicle_id=v.id AND rr.status IN ('accepted','active')) THEN
   RAISE EXCEPTION 'Vehicle cannot be relisted while an accepted or active rental remains.';
 END IF;
 UPDATE public.vehicles SET status='available',available_from=p_available_from,available_until=p_available_until WHERE id=v.id;
 RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.relist_rental_vehicle(uuid,timestamptz,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.relist_rental_vehicle(uuid,timestamptz,timestamptz) TO authenticated;

-- Authoritative creation and acceptance gate (including a direct allowed INSERT). Reuses
-- existing request/vehicle lock ordering and leaves accepted/active/completed rows alone.
CREATE FUNCTION zenway_rental_availability.guard_booking()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v public.vehicles%ROWTYPE;
BEGIN
 IF TG_OP='UPDATE' THEN
   IF NOT ((OLD.status='pending' AND NEW.status='accepted')
      OR (NEW.status='pending' AND (NEW.start_time IS DISTINCT FROM OLD.start_time OR NEW.end_time IS DISTINCT FROM OLD.end_time))) THEN
      RETURN NEW;
   END IF;
 END IF;
 SELECT * INTO v FROM public.vehicles WHERE id=NEW.vehicle_id FOR SHARE;
 IF NOT FOUND OR v.status<>'available' OR v.admin_moderated THEN
   RAISE EXCEPTION 'Vehicle Unavailable: This vehicle is no longer listed.';
 END IF;
 IF v.available_until IS NOT NULL AND (v.available_until<=clock_timestamp() OR
      NEW.start_time<v.available_from OR NEW.end_time>v.available_until) THEN
   RAISE EXCEPTION 'Availability Window: Requested rental must be within the owner’s current availability.';
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER trg_zz_rental_booking_availability BEFORE INSERT OR UPDATE ON public.rental_requests
FOR EACH ROW EXECUTE FUNCTION zenway_rental_availability.guard_booking();
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA zenway_rental_availability FROM PUBLIC,anon,authenticated;

-- Existing audit trigger records paused -> available. Expired available -> renewed
-- does not change status, so write its one relist event separately.
CREATE FUNCTION zenway_audit.log_expired_vehicle_relist()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
 IF OLD.status='available' AND NEW.status='available' AND OLD.available_until<=clock_timestamp()
   AND NEW.available_until>clock_timestamp() AND NEW.available_until IS DISTINCT FROM OLD.available_until THEN
   INSERT INTO public.audit_logs(actor_id,action,target_entity,target_id,details)
   VALUES(auth.uid(),'VEHICLE_RELISTED','vehicle',NEW.id,'{}'::jsonb);
 END IF;
 RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION zenway_audit.log_expired_vehicle_relist() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER zenway_audit_expired_relist AFTER UPDATE OF available_from,available_until ON public.vehicles
FOR EACH ROW EXECUTE FUNCTION zenway_audit.log_expired_vehicle_relist();
