-- Apply after both B3 and S1. Keep B3 participant transitions and S1 admin elevation.
ALTER POLICY "rental_requests_update_lifecycle" ON public.rental_requests
    USING (
        renter_id = auth.uid()
        OR owner_id = auth.uid()
        OR public.has_active_admin_session()
    )
    WITH CHECK (
        (status IN ('cancelled', 'rejected') AND (renter_id = auth.uid() OR owner_id = auth.uid()))
        OR (status = 'active' AND (owner_id = auth.uid() OR public.has_active_admin_session()))
        OR public.has_active_admin_session()
    );

ALTER POLICY "carry_requests_update_parties" ON public.carry_requests
    USING (
        requester_id = auth.uid()
        OR assigned_carrier_id = auth.uid()
        OR public.has_active_admin_session()
    )
    WITH CHECK (
        (requester_id = auth.uid() AND status IN ('open', 'cancelled'))
        OR (assigned_carrier_id = auth.uid() AND status IN ('in_transit', 'cancelled'))
        OR public.has_active_admin_session()
    );
