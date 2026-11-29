-- ============================================================================
-- ZENWAY Migration: 20261127000001_phase_b1_server_side_renter_licence_enforcement.sql
-- Description: Phase B / B1 — Authoritative Server-Side Driving Licence Eligibility
--              Gate, Duplicate Pending Rental Exclusion Constraint, and Direct
--              Student INSERT Bypass Closure.
-- Status: PENDING APPROVAL (Authored in migrations sequence; do not execute remotely)
-- ============================================================================

-- 1. Database-Level Concurrency Guard: GiST exclusion prevents duplicate pending
--    rental requests by the same renter for overlapping time windows on the same vehicle.
--    IMPORTANT: Existing database records are NOT automatically modified or cancelled.
--    Run this read-only preflight and resolve any returned rows before applying:
--    SELECT a.vehicle_id, a.renter_id, a.id AS request_a, b.id AS request_b
--    FROM public.rental_requests a
--    JOIN public.rental_requests b
--      ON a.id < b.id
--     AND a.vehicle_id = b.vehicle_id
--     AND a.renter_id = b.renter_id
--     AND a.status = 'pending'
--     AND b.status = 'pending'
--     AND tstzrange(a.start_time, a.end_time, '[)') && tstzrange(b.start_time, b.end_time, '[)')
--    ORDER BY a.vehicle_id, a.renter_id;
--    Constraint-name conflicts or unresolved overlapping records fail migration;
--    neither is suppressed or modified automatically.
ALTER TABLE public.rental_requests
ADD CONSTRAINT no_overlapping_pending_renter_requests
EXCLUDE USING gist (
    vehicle_id WITH =,
    renter_id WITH =,
    tstzrange(start_time, end_time, '[)') WITH &&
) WHERE (status = 'pending');

-- INSERT RLS enforces ownership, but does not protect admin-only columns.
-- Require client-created vehicles to start in the schema's unreviewed defaults.
CREATE OR REPLACE FUNCTION public.trg_guard_vehicle_verification_on_insert()
RETURNS trigger AS $$
BEGIN
    IF NOT public.is_admin() AND (
        NEW.document_verification_status IS DISTINCT FROM 'pending'
        OR NEW.rc_status IS DISTINCT FROM 'pending'
        OR NEW.insurance_status IS DISTINCT FROM 'pending'
        OR NEW.insurance_suitability_status IS DISTINCT FROM 'requires_review'
        OR NEW.puc_status IS DISTINCT FROM 'pending'
        OR NEW.puc_exempt IS DISTINCT FROM false
        OR NEW.authorization_status IS DISTINCT FROM 'not_required'
        OR NEW.ev_exemption_verified IS DISTINCT FROM false
        OR NEW.grandfather_expires_at IS NOT NULL
        OR NEW.document_rejection_reason IS NOT NULL
        OR NEW.verified_at IS NOT NULL
        OR NEW.verified_by IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'Access Denied: Vehicle verification fields are assigned by the review process.';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_guard_vehicle_verification_on_insert ON public.vehicles;
CREATE TRIGGER trg_guard_vehicle_verification_on_insert
BEFORE INSERT ON public.vehicles
FOR EACH ROW EXECUTE FUNCTION public.trg_guard_vehicle_verification_on_insert();

-- Type changes affect required vehicle documents and must invalidate prior review.
CREATE OR REPLACE FUNCTION public.trg_zz_vehicle_type_change_invalidation()
RETURNS trigger AS $$
BEGIN
    IF auth.uid() IS NULL
       AND current_user != 'service_role'
       AND COALESCE(auth.role(), '') != 'service_role' THEN
        RAISE EXCEPTION 'Authentication Required: Vehicle classification changes require an authenticated actor.';
    END IF;

    IF NEW.type IS DISTINCT FROM OLD.type AND NOT public.is_admin() THEN
        IF OLD.document_verification_status IN ('approved', 'legacy_grandfathered')
           AND NEW.document_verification_status IS DISTINCT FROM 'pending' THEN
            INSERT INTO public.verification_audit_logs (
                entity_type,
                entity_id,
                subject_user_id,
                document_type,
                action,
                previous_status,
                new_status,
                reason,
                actor_id
            ) VALUES (
                'vehicle_document',
                NEW.id,
                NEW.owner_id,
                'vehicle_profile',
                'invalidated_on_edit',
                OLD.document_verification_status,
                'pending',
                'Vehicle type changed by owner.',
                auth.uid()
            );
        END IF;

        NEW.document_verification_status := 'pending';
        NEW.verified_at := NULL;
        NEW.verified_by := NULL;
        NEW.document_rejection_reason := NULL;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_zz_vehicle_type_change_invalidation ON public.vehicles;
CREATE TRIGGER trg_zz_vehicle_type_change_invalidation
BEFORE UPDATE OF type ON public.vehicles
FOR EACH ROW EXECUTE FUNCTION public.trg_zz_vehicle_type_change_invalidation();

-- Keep licence submission expiry semantics aligned with the booking gate:
-- a licence remains valid through its expiry date in Asia/Kolkata.
CREATE OR REPLACE FUNCTION public.submit_renter_dl(
    p_submission_id uuid,
    p_licence_number text,
    p_licence_categories text[],
    p_expiry_date date,
    p_front_document_path text,
    p_back_document_path text DEFAULT NULL
)
RETURNS uuid AS $$
DECLARE
    v_user_id uuid;
    v_clean_number text;
    v_prior_id uuid;
    v_had_prior boolean := false;
    v_submission_user_id uuid;
    v_submission_status text;
    v_expected_prefix text;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication Required: Please sign in to submit driving licence.';
    END IF;

    IF p_submission_id IS NULL THEN
        RAISE EXCEPTION 'Missing Submission ID: Submission ID is required.';
    END IF;

    SELECT user_id, status
    INTO v_submission_user_id, v_submission_status
    FROM public.renter_driving_licences
    WHERE id = p_submission_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Invalid Submission: Submission record not found.';
    END IF;

    IF v_submission_user_id != v_user_id THEN
        RAISE EXCEPTION 'Access Denied: You do not own this driving licence submission.';
    END IF;

    IF v_submission_status != 'draft' THEN
        RAISE EXCEPTION 'Invalid Submission State: Submission has already been finalized or is not in draft state.';
    END IF;

    v_clean_number := upper(trim(p_licence_number));
    IF length(v_clean_number) < 5 THEN
        RAISE EXCEPTION 'Invalid Driving Licence Number: Must be at least 5 alphanumeric characters.';
    END IF;

    IF p_licence_categories IS NULL OR array_length(p_licence_categories, 1) = 0 THEN
        RAISE EXCEPTION 'Invalid Categories: Please select at least one driving licence category.';
    END IF;

    IF NOT (p_licence_categories <@ ARRAY['MCWOG', 'MCWG', 'LMV']) THEN
        RAISE EXCEPTION 'Invalid Categories: Selected categories must be a subset of MCWOG, MCWG, LMV.';
    END IF;

    IF p_expiry_date IS NULL
       OR p_expiry_date < (now() AT TIME ZONE 'Asia/Kolkata')::date THEN
        RAISE EXCEPTION 'Invalid Expiry Date: Driving licence has expired.';
    END IF;

    IF trim(COALESCE(p_front_document_path, '')) = '' THEN
        RAISE EXCEPTION 'Missing Document: Front driving licence image is required.';
    END IF;

    v_expected_prefix := v_user_id::text || '/' || p_submission_id::text || '/';

    IF p_front_document_path !~* ('^' || v_expected_prefix || 'front_[a-zA-Z0-9_\-]+\.(jpg|jpeg|png|webp|pdf)$') THEN
        RAISE EXCEPTION 'Security Violation: Front DL document path must be formatted as %front_<upload_id>.<ext>', v_expected_prefix;
    END IF;

    IF p_back_document_path IS NOT NULL AND trim(p_back_document_path) <> '' THEN
        IF p_back_document_path !~* ('^' || v_expected_prefix || 'back_[a-zA-Z0-9_\-]+\.(jpg|jpeg|png|webp|pdf)$') THEN
            RAISE EXCEPTION 'Security Violation: Back DL document path must be formatted as %back_<upload_id>.<ext>', v_expected_prefix;
        END IF;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM storage.objects
        WHERE bucket_id = 'driving-licences'
          AND name = p_front_document_path
    ) THEN
        RAISE EXCEPTION 'Storage Verification Failed: Front DL document does not exist in private storage.';
    END IF;

    IF p_back_document_path IS NOT NULL AND trim(p_back_document_path) <> '' THEN
        IF NOT EXISTS (
            SELECT 1 FROM storage.objects
            WHERE bucket_id = 'driving-licences'
              AND name = p_back_document_path
        ) THEN
            RAISE EXCEPTION 'Storage Verification Failed: Back DL document does not exist in private storage.';
        END IF;
    END IF;

    SELECT id INTO v_prior_id
    FROM public.renter_driving_licences
    WHERE user_id = v_user_id AND is_current = true
    FOR UPDATE;

    IF FOUND THEN
        UPDATE public.renter_driving_licences
        SET
            is_current = false,
            status = CASE WHEN status = 'approved' THEN 'superseded' ELSE status END,
            updated_at = now()
        WHERE id = v_prior_id;
        v_had_prior := true;
    END IF;

    UPDATE public.renter_driving_licences
    SET
        licence_number = v_clean_number,
        licence_categories = p_licence_categories,
        expiry_date = p_expiry_date,
        front_document_path = p_front_document_path,
        back_document_path = NULLIF(trim(p_back_document_path), ''),
        status = 'pending',
        is_current = true,
        updated_at = now()
    WHERE id = p_submission_id;

    INSERT INTO public.verification_audit_logs (
        entity_type,
        entity_id,
        subject_user_id,
        document_type,
        action,
        previous_status,
        new_status,
        reason,
        actor_id
    ) VALUES (
        'renter_dl',
        p_submission_id,
        v_user_id,
        'driving_licence',
        CASE WHEN v_had_prior THEN 'resubmitted' ELSE 'submitted' END,
        'draft',
        'pending',
        'Student finalized driving licence credentials for campus verification.',
        v_user_id
    );

    RETURN p_submission_id;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE EXECUTE ON FUNCTION public.submit_renter_dl(uuid, text, text[], date, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_renter_dl(uuid, text, text[], date, text, text) TO authenticated, service_role;

-- 2. Hardened create_rental_booking RPC with Authoritative Eligibility Gate
CREATE OR REPLACE FUNCTION public.create_rental_booking(
    p_vehicle_id uuid,
    p_start_time timestamptz,
    p_end_time timestamptz,
    p_renter_notes text DEFAULT NULL
)
RETURNS uuid AS $$
DECLARE
    v_owner_id uuid;
    v_vehicle_status public.listing_status;
    v_vehicle_type public.vehicle_type;
    v_document_verification_status text;
    v_grandfather_expires_at timestamptz;
    v_ev_speed_class text;
    v_ev_exemption_verified boolean;
    v_transmission_type text;
    v_hourly_rate numeric(10,2);
    v_daily_rate numeric(10,2);
    v_deposit_amount numeric(10,2);
    v_rate numeric(10,2);
    v_duration_hours integer;
    v_total_price numeric(10,2);
    v_new_request_id uuid;
    v_renter_dl record;
BEGIN
    -- 1. Authorization checks
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Authentication Required: Please sign in to book a vehicle.';
    END IF;

    IF NOT public.is_verified_student() THEN
        RAISE EXCEPTION 'Verification Required: Only verified students can submit rental bookings.';
    END IF;

    -- Transaction-level advisory lock serializes concurrent booking requests
    -- by the same renter for the same vehicle before invariant checks.
    PERFORM pg_advisory_xact_lock(hashtext('rental_booking:' || auth.uid()::text || ':' || p_vehicle_id::text));

    -- 2. Validate timestamps
    IF p_start_time IS NULL OR p_end_time IS NULL THEN
        RAISE EXCEPTION 'Invalid Schedule: Start and end times must be specified.';
    END IF;

    IF p_start_time < (now() - interval '5 minutes') THEN
        RAISE EXCEPTION 'Invalid Schedule: Rental start time cannot be in the past.';
    END IF;

    IF p_end_time <= p_start_time THEN
        RAISE EXCEPTION 'Invalid Schedule: Rental end time must be after the start time.';
    END IF;

    -- Calculate duration in whole hours (minimum 1 hour)
    v_duration_hours := ceil(extract(epoch from (p_end_time - p_start_time)) / 3600.0)::integer;
    IF v_duration_hours < 1 THEN
        v_duration_hours := 1;
    END IF;

    -- Maximum duration guard (30 days = 720 hours)
    IF v_duration_hours > 720 THEN
        RAISE EXCEPTION 'Invalid Duration: Maximum rental booking duration is 30 days.';
    END IF;

    -- 3. Fetch and lock vehicle for classification and price calculation
    SELECT
        owner_id,
        status,
        hourly_rate,
        daily_rate,
        deposit_amount,
        type,
        document_verification_status,
        grandfather_expires_at,
        ev_speed_class,
        ev_exemption_verified,
        transmission_type
    INTO
        v_owner_id,
        v_vehicle_status,
        v_hourly_rate,
        v_daily_rate,
        v_deposit_amount,
        v_vehicle_type,
        v_document_verification_status,
        v_grandfather_expires_at,
        v_ev_speed_class,
        v_ev_exemption_verified,
        v_transmission_type
    FROM public.vehicles
    WHERE id = p_vehicle_id
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Invalid Vehicle: The requested vehicle does not exist.';
    END IF;

    IF v_vehicle_status != 'available' THEN
        RAISE EXCEPTION 'Vehicle Unavailable: Vehicle is not currently listed as available.';
    END IF;

    -- 4. Prevent self-rental
    IF v_owner_id = auth.uid() THEN
        RAISE EXCEPTION 'Invalid Booking: You cannot rent your own vehicle.';
    END IF;

    -- Require a classification whose Phase A document verification is still valid.
    IF v_vehicle_type = 'bicycle' THEN
        IF v_document_verification_status IS DISTINCT FROM 'approved' THEN
            RAISE EXCEPTION 'Vehicle Verification Required: Bicycle classification must be reviewed before booking.';
        END IF;
    ELSIF v_document_verification_status IS DISTINCT FROM 'approved'
       AND NOT COALESCE(
           v_document_verification_status = 'legacy_grandfathered'
           AND v_grandfather_expires_at > now(),
           false
       ) THEN
        RAISE EXCEPTION 'Vehicle Verification Required: Vehicle documents or classification are pending, expired, or unverified.';
    END IF;

    -- 5. Authoritative Driving Licence Eligibility Gate (Phase B / B1)
    IF v_vehicle_type = 'bicycle' THEN
        -- Bicycles: Completely exempt from driving licence
        NULL;
    ELSIF v_vehicle_type = 'e_scooter' AND v_ev_speed_class = 'low_speed_exempt' AND v_ev_exemption_verified = true THEN
        -- Low-speed exempt e-scooters (<= 25 km/h, verified exemption): Exempt from driving licence
        NULL;
    ELSIF v_vehicle_type = 'e_scooter' AND v_ev_speed_class = 'high_speed_registered' THEN
        -- Block high-speed registered e-scooters until explicit category policy is approved
        RAISE EXCEPTION 'Policy Blocked: High-speed registered e-scooter rentals are temporarily blocked pending institutional licence category policy approval.';
    ELSIF v_vehicle_type = 'e_scooter' THEN
        -- Unknown or unverified e-scooter: fail closed
        RAISE EXCEPTION 'Eligibility Blocked: E-scooter speed classification is unverified or non-exempt.';
    ELSIF v_vehicle_type IN ('car', 'motorcycle') THEN
        -- Motorized vehicles require approved, current, unexpired driving licence
        SELECT * INTO v_renter_dl
        FROM public.renter_driving_licences
        WHERE user_id = auth.uid()
          AND is_current = true
        FOR SHARE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Licence Required: A verified driving licence is required to reserve this vehicle.';
        END IF;

        -- Explicit NULL-safe status check: Only 'approved' is accepted
        IF v_renter_dl.status IS NULL OR v_renter_dl.status != 'approved' THEN
            RAISE EXCEPTION 'Licence Not Approved: Your driving licence status is %; an approved licence is required.', COALESCE(v_renter_dl.status, 'missing');
        END IF;

        -- Explicit NULL-safe expiry check using authoritative Asia/Kolkata calendar date
        -- Licence remains valid throughout its expiry date; rejected if NULL or strictly before today's IST date
        IF v_renter_dl.expiry_date IS NULL OR v_renter_dl.expiry_date < (now() AT TIME ZONE 'Asia/Kolkata')::date THEN
            RAISE EXCEPTION 'Licence Expired: Your driving licence expired on %; please renew before booking.', COALESCE(v_renter_dl.expiry_date::text, 'unknown');
        END IF;

        -- Explicit NULL-safe Category Endorsement Enforcement
        -- Uses ('CATEGORY' = ANY(licence_categories)) IS NOT TRUE to ensure NULL arrays,
        -- empty arrays, and arrays with NULL elements fail closed.
        IF v_vehicle_type = 'car' THEN
            IF ('LMV' = ANY(v_renter_dl.licence_categories)) IS NOT TRUE THEN
                RAISE EXCEPTION 'Category Mismatch: Car rental requires an LMV driving licence endorsement.';
            END IF;
        ELSIF v_vehicle_type = 'motorcycle' AND v_transmission_type = 'gearless' THEN
            IF ('MCWOG' = ANY(v_renter_dl.licence_categories) OR 'MCWG' = ANY(v_renter_dl.licence_categories)) IS NOT TRUE THEN
                RAISE EXCEPTION 'Category Mismatch: Gearless motorcycle requires MCWOG or MCWG endorsement.';
            END IF;
        ELSIF v_vehicle_type = 'motorcycle' THEN
            -- Geared or unspecified transmission defaults to geared (requires MCWG)
            IF ('MCWG' = ANY(v_renter_dl.licence_categories)) IS NOT TRUE THEN
                RAISE EXCEPTION 'Category Mismatch: Geared motorcycle requires MCWG endorsement (MCWOG does not cover geared motorcycles).';
            END IF;
        END IF;
    ELSE
        -- Unknown or unverified vehicle classifications fail closed
        RAISE EXCEPTION 'Eligibility Blocked: Unknown or unverified vehicle classification: %', v_vehicle_type;
    END IF;

    -- 6. Authoritative price calculation using database values
    IF v_hourly_rate IS NOT NULL AND v_hourly_rate > 0 THEN
        v_rate := v_hourly_rate;
    ELSIF v_daily_rate IS NOT NULL AND v_daily_rate > 0 THEN
        v_rate := round(v_daily_rate / 24.0, 2);
    ELSE
        v_rate := 100.00;
    END IF;

    v_total_price := round(v_duration_hours * v_rate, 2);

    -- 7. Check for overlapping accepted/active bookings for this vehicle
    IF EXISTS (
        SELECT 1 FROM public.rental_requests
        WHERE vehicle_id = p_vehicle_id
          AND status IN ('accepted', 'active')
          AND tstzrange(start_time, end_time, '[)') && tstzrange(p_start_time, p_end_time, '[)')
    ) THEN
        RAISE EXCEPTION 'Schedule Conflict: This vehicle is already reserved for the selected period.';
    END IF;

    -- 8. Prevent duplicate pending requests by same renter for same timeframe
    IF EXISTS (
        SELECT 1 FROM public.rental_requests
        WHERE vehicle_id = p_vehicle_id
          AND renter_id = auth.uid()
          AND status = 'pending'
          AND tstzrange(start_time, end_time, '[)') && tstzrange(p_start_time, p_end_time, '[)')
    ) THEN
        RAISE EXCEPTION 'Duplicate Request: You already have a pending booking request for this vehicle during this period.';
    END IF;

    -- 9. Insert authoritative rental request
    INSERT INTO public.rental_requests (
        vehicle_id,
        renter_id,
        owner_id,
        start_time,
        end_time,
        total_price,
        deposit_amount,
        status,
        renter_notes
    ) VALUES (
        p_vehicle_id,
        auth.uid(),
        v_owner_id,
        p_start_time,
        p_end_time,
        v_total_price,
        COALESCE(v_deposit_amount, 0.00),
        'pending',
        NULLIF(trim(p_renter_notes), '')
    )
    RETURNING id INTO v_new_request_id;

    RETURN v_new_request_id;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE EXECUTE ON FUNCTION public.create_rental_booking(uuid, timestamptz, timestamptz, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_rental_booking(uuid, timestamptz, timestamptz, text) TO authenticated, service_role;

-- 3. Closure of Direct Student INSERT Bypass on public.rental_requests
-- Ordinary student booking creation MUST ONLY happen through authoritative create_rental_booking RPC.
-- Direct table-level INSERT is restricted to administrators and service_role.
DROP POLICY IF EXISTS "rental_requests_insert_verified" ON public.rental_requests;
DROP POLICY IF EXISTS "rental_requests_insert_admin" ON public.rental_requests;
CREATE POLICY "rental_requests_insert_admin" ON public.rental_requests
    FOR INSERT TO authenticated
    WITH CHECK (public.is_admin());

REVOKE INSERT ON public.rental_requests FROM anon, PUBLIC;
GRANT INSERT ON public.rental_requests TO authenticated, service_role;
