-- The signed-out public landing does not query student profiles.
-- Own-profile onboarding, elevated admin and verified student reads remain available.
-- Preserve payment UPI predicates (including outstanding settlement to a former member).
CREATE OR REPLACE VIEW public.public_profiles WITH (security_barrier = true) AS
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
        WHEN NOT public.is_active_verified_user(auth.uid())
          OR NOT public.is_active_verified_user(p.id) THEN NULL::text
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
              AND rq.status = 'accepted'::public.ride_request_status
        ) THEN COALESCE(p.phone, p.phone_number)
        WHEN EXISTS (
            SELECT 1 FROM public.carry_requests cr
            WHERE ((cr.requester_id = auth.uid() AND cr.assigned_carrier_id = p.id)
                OR (cr.assigned_carrier_id = auth.uid() AND cr.requester_id = p.id))
              AND cr.status IN ('accepted', 'in_transit')
        ) THEN COALESCE(p.phone, p.phone_number)
        ELSE NULL::text
    END AS phone_number,
    CASE
        WHEN auth.uid() = p.id THEN p.upi_id
        WHEN public.has_active_admin_session() THEN p.upi_id
        WHEN EXISTS (
            SELECT 1 FROM public.rental_requests rr
            WHERE ((rr.renter_id = auth.uid() AND rr.owner_id = p.id)
                OR (rr.owner_id = auth.uid() AND rr.renter_id = p.id))
              AND (
                  rr.status IN ('accepted', 'active')
                  OR (rr.status = 'completed' AND COALESCE(rr.payment_status, 'unpaid') != 'settled')
              )
        ) THEN p.upi_id
        WHEN EXISTS (
            SELECT 1 FROM public.ride_requests rq
            JOIN public.rides r ON r.id = rq.ride_id
            WHERE ((rq.passenger_id = auth.uid() AND r.driver_id = p.id)
                OR (r.driver_id = auth.uid() AND rq.passenger_id = p.id))
              AND (
                  rq.status = 'accepted'::public.ride_request_status
                  OR (rq.status = 'completed'::public.ride_request_status AND COALESCE(rq.payment_status, 'unpaid') != 'settled')
              )
        ) THEN p.upi_id
        WHEN EXISTS (
            SELECT 1 FROM public.carry_requests cr
            WHERE ((cr.requester_id = auth.uid() AND cr.assigned_carrier_id = p.id)
                OR (cr.assigned_carrier_id = auth.uid() AND cr.requester_id = p.id))
              AND (
                  cr.status IN ('accepted', 'in_transit')
                  OR (cr.status = 'delivered' AND COALESCE(cr.payment_status, 'unpaid') != 'settled')
              )
        ) THEN p.upi_id
        ELSE NULL::text
    END AS upi_id,
    CASE
        WHEN auth.uid() = p.id THEN COALESCE(p.phone, p.phone_number)
        WHEN public.has_active_admin_session() THEN COALESCE(p.phone, p.phone_number)
        WHEN NOT public.is_active_verified_user(auth.uid())
          OR NOT public.is_active_verified_user(p.id) THEN NULL::text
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
              AND rq.status = 'accepted'::public.ride_request_status
        ) THEN COALESCE(p.phone, p.phone_number)
        WHEN EXISTS (
            SELECT 1 FROM public.carry_requests cr
            WHERE ((cr.requester_id = auth.uid() AND cr.assigned_carrier_id = p.id)
                OR (cr.assigned_carrier_id = auth.uid() AND cr.requester_id = p.id))
              AND cr.status IN ('accepted', 'in_transit')
        ) THEN COALESCE(p.phone, p.phone_number)
        ELSE NULL::text
    END AS phone
FROM public.profiles p
WHERE p.id = auth.uid()
   OR public.has_active_admin_session()
   OR public.is_active_verified_user(auth.uid());

REVOKE ALL ON public.public_profiles FROM PUBLIC, anon;
GRANT SELECT ON public.public_profiles TO authenticated, service_role;
