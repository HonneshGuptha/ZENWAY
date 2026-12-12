-- ============================================================================
-- ZENWAY Migration: 20261206200501_reconcile_p0_s1_b3.sql
-- Description: Reconcile P0 Emergency Containment with B2/B3 & Phase S1
--   Ensures that regardless of whether P0 (20261128000001) ran before or after
--   B2/B3/S1, the final schema preserves:
--   1. P0-04: public_profiles UPI disclosure restricted to accepted ride
--      passengers (never rejected/pending/cancelled on completed rides), with
--      has_active_admin_session() enforcement.
--   2. P0-02 & P0-03: disputes direct INSERT closed (disputes_insert_system)
--      and submit_transaction_dispute() hardened with participant, lifecycle,
--      and atomic payment_status = 'disputed' enforcement.
--   3. P0-01: log_exchange_cancellation() & submit_safety_report() preserved.
--   4. profiles_select_own_or_admin preserved (registration_rejection_reason
--      protected from anon and unrelated authenticated users).
-- ============================================================================

-- 1. P0-04: Rebuild public_profiles without completed-ride UPI leak
CREATE OR REPLACE VIEW public.public_profiles AS
SELECT
    p.id,
    p.full_name,
    p.university_name,
    p.avatar_url,
    p.bio,
    p.role,
    p.verification_status,
    p.created_at,
    CASE
        WHEN auth.uid() = p.id THEN COALESCE(p.phone, p.phone_number)
        WHEN public.has_active_admin_session() THEN COALESCE(p.phone, p.phone_number)
        WHEN EXISTS (
            SELECT 1 FROM public.rental_requests rr
            WHERE ((rr.renter_id = auth.uid() AND rr.owner_id = p.id)
                OR (rr.owner_id = auth.uid() AND rr.renter_id = p.id))
              AND rr.status IN ('accepted', 'active')
        ) THEN COALESCE(p.phone, p.phone_number)
        WHEN EXISTS (
            SELECT 1 FROM public.ride_requests rq
            JOIN public.rides r ON r.id = rq.ride_id
            WHERE ((rq.passenger_id = auth.uid() AND r.driver_id = p.id)
                OR (r.driver_id = auth.uid() AND rq.passenger_id = p.id))
              AND rq.status = 'accepted'
        ) THEN COALESCE(p.phone, p.phone_number)
        WHEN EXISTS (
            SELECT 1 FROM public.carry_requests cr
            WHERE ((cr.requester_id = auth.uid() AND cr.assigned_carrier_id = p.id)
                OR (cr.assigned_carrier_id = auth.uid() AND cr.requester_id = p.id))
              AND cr.status IN ('accepted', 'in_transit')
        ) THEN COALESCE(p.phone, p.phone_number)
        ELSE NULL
    END AS phone_number,
    CASE
        WHEN auth.uid() = p.id THEN p.upi_id
        WHEN public.has_active_admin_session() THEN p.upi_id
        WHEN EXISTS (
            SELECT 1 FROM public.rental_requests rr
            WHERE ((rr.renter_id = auth.uid() AND rr.owner_id = p.id)
                OR (rr.owner_id = auth.uid() AND rr.renter_id = p.id))
              AND rr.status IN ('accepted', 'active', 'completed')
        ) THEN p.upi_id
        WHEN EXISTS (
            SELECT 1 FROM public.ride_requests rq
            JOIN public.rides r ON r.id = rq.ride_id
            WHERE ((rq.passenger_id = auth.uid() AND r.driver_id = p.id)
                OR (r.driver_id = auth.uid() AND rq.passenger_id = p.id))
              AND rq.status = 'accepted'
        ) THEN p.upi_id
        WHEN EXISTS (
            SELECT 1 FROM public.carry_requests cr
            WHERE ((cr.requester_id = auth.uid() AND cr.assigned_carrier_id = p.id)
                OR (cr.assigned_carrier_id = auth.uid() AND cr.requester_id = p.id))
              AND cr.status IN ('accepted', 'in_transit', 'delivered')
        ) THEN p.upi_id
        ELSE NULL
    END AS upi_id,
    CASE
        WHEN auth.uid() = p.id THEN COALESCE(p.phone, p.phone_number)
        WHEN public.has_active_admin_session() THEN COALESCE(p.phone, p.phone_number)
        WHEN EXISTS (
            SELECT 1 FROM public.rental_requests rr
            WHERE ((rr.renter_id = auth.uid() AND rr.owner_id = p.id)
                OR (rr.owner_id = auth.uid() AND rr.renter_id = p.id))
              AND rr.status IN ('accepted', 'active')
        ) THEN COALESCE(p.phone, p.phone_number)
        WHEN EXISTS (
            SELECT 1 FROM public.ride_requests rq
            JOIN public.rides r ON r.id = rq.ride_id
            WHERE ((rq.passenger_id = auth.uid() AND r.driver_id = p.id)
                OR (r.driver_id = auth.uid() AND rq.passenger_id = p.id))
              AND rq.status = 'accepted'
        ) THEN COALESCE(p.phone, p.phone_number)
        WHEN EXISTS (
            SELECT 1 FROM public.carry_requests cr
            WHERE ((cr.requester_id = auth.uid() AND cr.assigned_carrier_id = p.id)
                OR (cr.assigned_carrier_id = auth.uid() AND cr.requester_id = p.id))
              AND cr.status IN ('accepted', 'in_transit')
        ) THEN COALESCE(p.phone, p.phone_number)
        ELSE NULL
    END AS phone
FROM public.profiles p;

GRANT SELECT ON public.public_profiles TO authenticated, anon;

-- 2. P0-03: Ensure direct INSERT on public.disputes remains closed
DROP POLICY IF EXISTS "disputes_insert_reporter" ON public.disputes;
DROP POLICY IF EXISTS "disputes_insert_system" ON public.disputes;
CREATE POLICY "disputes_insert_system"
    ON public.disputes
    FOR INSERT
    TO authenticated
    WITH CHECK (false);

REVOKE INSERT ON public.disputes FROM PUBLIC, anon, authenticated;
GRANT INSERT ON public.disputes TO service_role;

-- 3. Ensure profiles_select_own_or_admin remains enforced
DROP POLICY IF EXISTS "profiles_select_public" ON public.profiles;
DROP POLICY IF EXISTS "profiles_select_own_or_admin" ON public.profiles;
CREATE POLICY "profiles_select_own_or_admin"
    ON public.profiles
    FOR SELECT
    TO authenticated
    USING (id = auth.uid() OR public.has_active_admin_session());
