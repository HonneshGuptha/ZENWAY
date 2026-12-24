-- Require current verified/approved standing and restrict anonymous execution.
-- Preserve the existing service aliases, accepted states and return contract.
CREATE OR REPLACE FUNCTION public.get_accepted_contact(
    p_service text,
    p_request_id uuid
)
RETURNS TABLE (
    full_name text,
    phone text,
    email text
) AS $$
DECLARE
    v_caller_id uuid;
    v_other_party_id uuid;
    v_status text;
BEGIN
    v_caller_id := auth.uid();
    IF v_caller_id IS NULL OR NOT public.is_active_verified_user(v_caller_id) THEN
        RETURN;
    END IF;

    -- Rentals
    IF lower(p_service) IN ('rental', 'rent', 'rental_requests') THEN
        SELECT
            status::text,
            CASE
                WHEN renter_id = v_caller_id THEN owner_id
                WHEN owner_id = v_caller_id THEN renter_id
                ELSE NULL
            END
        INTO v_status, v_other_party_id
        FROM public.rental_requests
        WHERE id = p_request_id;

        IF v_status IS NULL OR v_status NOT IN ('accepted', 'active', 'completed') OR v_other_party_id IS NULL THEN
            RETURN;
        END IF;

    -- Carpool / Rides
    ELSIF lower(p_service) IN ('ride', 'rides', 'carpool', 'ride_requests') THEN
        SELECT
            rq.status::text,
            CASE
                WHEN rq.passenger_id = v_caller_id THEN r.driver_id
                WHEN r.driver_id = v_caller_id THEN rq.passenger_id
                ELSE NULL
            END
        INTO v_status, v_other_party_id
        FROM public.ride_requests rq
        JOIN public.rides r ON r.id = rq.ride_id
        WHERE rq.id = p_request_id;

        IF v_status IS NULL OR v_status NOT IN ('accepted', 'completed') OR v_other_party_id IS NULL THEN
            RETURN;
        END IF;

    -- Carry Items
    ELSIF lower(p_service) IN ('carry', 'carry_requests', 'carry_item', 'carry_items') THEN
        SELECT
            status::text,
            CASE
                WHEN requester_id = v_caller_id THEN assigned_carrier_id
                WHEN assigned_carrier_id = v_caller_id THEN requester_id
                ELSE NULL
            END
        INTO v_status, v_other_party_id
        FROM public.carry_requests
        WHERE id = p_request_id;

        IF v_status IS NULL OR v_status NOT IN ('accepted', 'in_transit', 'delivered', 'completed') OR v_other_party_id IS NULL THEN
            RETURN;
        END IF;

    ELSE
        RETURN;
    END IF;

    -- Standing is checked at reveal time for both parties.
    IF NOT public.is_active_verified_user(v_other_party_id) THEN
        RETURN;
    END IF;

    -- Return the counterpart's verified contact information
    RETURN QUERY
    SELECT
        p.full_name::text,
        COALESCE(NULLIF(p.phone, ''), NULLIF(p.phone_number, ''))::text AS phone,
        COALESCE(NULLIF(p.email, ''), NULLIF(u.email::text, ''))::text AS email
    FROM public.profiles p
    LEFT JOIN auth.users u ON u.id = p.id
    WHERE p.id = v_other_party_id;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp;

REVOKE EXECUTE ON FUNCTION public.get_accepted_contact(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_accepted_contact(text, uuid) TO authenticated, service_role;
