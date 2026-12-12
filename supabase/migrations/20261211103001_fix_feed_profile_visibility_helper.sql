-- ============================================================================
-- Fix Feed SELECT Policies: Use SECURITY DEFINER helper for owner/driver/requester
-- active-standing check so P0 profiles RLS does not hide other users' listings.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.is_active_verified_user(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = p_user_id
          AND p.verification_status = 'verified'
          AND p.registration_status = 'approved'
    );
$$;

REVOKE EXECUTE ON FUNCTION public.is_active_verified_user(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_active_verified_user(uuid) TO authenticated, service_role;

DROP POLICY IF EXISTS "rides_select_feed" ON public.rides;
CREATE POLICY "rides_select_feed" ON public.rides
    FOR SELECT TO authenticated
    USING (
        (
            status = 'scheduled'
            AND public.is_verified_student()
            AND public.is_active_verified_user(rides.driver_id)
        )
        OR driver_id = auth.uid()
        OR public.is_ride_participant(rides.id)
        OR public.has_active_admin_session()
    );

DROP POLICY IF EXISTS "carry_requests_select_feed" ON public.carry_requests;
CREATE POLICY "carry_requests_select_feed" ON public.carry_requests
    FOR SELECT TO authenticated
    USING (
        (
            status = 'open'
            AND public.is_verified_student()
            AND public.is_active_verified_user(carry_requests.requester_id)
        )
        OR requester_id = auth.uid()
        OR assigned_carrier_id = auth.uid()
        OR public.has_active_admin_session()
    );

DROP POLICY IF EXISTS "vehicles_select_browse" ON public.vehicles;
CREATE POLICY "vehicles_select_browse" ON public.vehicles
    FOR SELECT TO authenticated
    USING (
        (
            status = 'available'
            AND admin_moderated = false
            AND public.is_verified_student()
            AND public.is_active_verified_user(vehicles.owner_id)
        )
        OR owner_id = auth.uid()
        OR public.is_rental_participant(vehicles.id)
        OR public.has_active_admin_session()
    );
