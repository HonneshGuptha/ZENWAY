-- Keep compliance invalidation and its audit row in the same transaction.
CREATE OR REPLACE FUNCTION public.trg_vehicles_verification_tamper_and_invalidation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_is_elevated_admin boolean;
    v_has_doc_path_changed boolean := false;
    v_has_spec_changed boolean := false;
BEGIN
    v_is_elevated_admin := (
        current_user = 'service_role'
        OR COALESCE(auth.role(), '') = 'service_role'
        OR public.has_active_admin_session()
    );

    IF NOT v_is_elevated_admin THEN
        IF (NEW.document_verification_status IS DISTINCT FROM OLD.document_verification_status) OR
           (NEW.rc_status IS DISTINCT FROM OLD.rc_status) OR
           (NEW.insurance_status IS DISTINCT FROM OLD.insurance_status) OR
           (NEW.insurance_suitability_status IS DISTINCT FROM OLD.insurance_suitability_status) OR
           (NEW.insurance_use_type IS DISTINCT FROM OLD.insurance_use_type) OR
           (NEW.puc_status IS DISTINCT FROM OLD.puc_status) OR
           (NEW.puc_exempt IS DISTINCT FROM OLD.puc_exempt) OR
           (NEW.authorization_status IS DISTINCT FROM OLD.authorization_status) OR
           (NEW.ev_exemption_verified IS DISTINCT FROM OLD.ev_exemption_verified) OR
           (NEW.grandfather_expires_at IS DISTINCT FROM OLD.grandfather_expires_at) OR
           (NEW.document_rejection_reason IS DISTINCT FROM OLD.document_rejection_reason) OR
           (NEW.verified_at IS DISTINCT FROM OLD.verified_at) OR
           (NEW.verified_by IS DISTINCT FROM OLD.verified_by) OR
           (NEW.admin_moderated IS DISTINCT FROM OLD.admin_moderated) OR
           (NEW.moderated_at IS DISTINCT FROM OLD.moderated_at) OR
           (NEW.moderated_by IS DISTINCT FROM OLD.moderated_by) THEN
            RAISE EXCEPTION 'Access Denied: Verification statuses and admin metadata cannot be modified by vehicle owners.';
        END IF;

        IF OLD.admin_moderated = true AND NEW.status IS DISTINCT FROM OLD.status THEN
            RAISE EXCEPTION 'Access Denied: This vehicle has been moderated by an administrator and cannot be reactivated by the owner.';
        END IF;
    END IF;

    IF (NEW.registration_number IS DISTINCT FROM OLD.registration_number) THEN
        NEW.rc_status := 'pending';
        v_has_doc_path_changed := true;
    END IF;

    IF (NEW.rc_document_path IS DISTINCT FROM OLD.rc_document_path) THEN
        NEW.rc_status := 'pending';
        v_has_doc_path_changed := true;
    END IF;

    IF (NEW.insurance_document_path IS DISTINCT FROM OLD.insurance_document_path) OR
       (NEW.insurance_policy_number IS DISTINCT FROM OLD.insurance_policy_number) OR
       (NEW.insurance_expiry_date IS DISTINCT FROM OLD.insurance_expiry_date) THEN
        NEW.insurance_status := 'pending';
        NEW.insurance_suitability_status := 'requires_review';
        v_has_doc_path_changed := true;
    END IF;

    IF (NEW.puc_document_path IS DISTINCT FROM OLD.puc_document_path) OR
       (NEW.puc_expiry_date IS DISTINCT FROM OLD.puc_expiry_date) THEN
        NEW.puc_status := 'pending';
        v_has_doc_path_changed := true;
    END IF;

    IF (NEW.authorization_document_path IS DISTINCT FROM OLD.authorization_document_path) THEN
        NEW.authorization_status := 'pending';
        v_has_doc_path_changed := true;
    END IF;

    IF (NEW.is_registered_owner IS DISTINCT FROM OLD.is_registered_owner) THEN
        IF NOT NEW.is_registered_owner THEN
            NEW.authorization_status := 'pending';
        ELSE
            NEW.authorization_status := 'not_required';
        END IF;
        v_has_spec_changed := true;
    END IF;

    IF (NEW.ev_speed_class IS DISTINCT FROM OLD.ev_speed_class) THEN
        NEW.ev_exemption_verified := false;
        v_has_spec_changed := true;
    END IF;

    IF (NEW.transmission_type IS DISTINCT FROM OLD.transmission_type) THEN
        v_has_spec_changed := true;
    END IF;

    IF (v_has_doc_path_changed OR v_has_spec_changed) AND NOT v_is_elevated_admin THEN
        NEW.document_verification_status := 'pending';
        NEW.verified_at := NULL;
        NEW.verified_by := NULL;
        NEW.document_rejection_reason := NULL;

        IF OLD.document_verification_status IN ('approved', 'legacy_grandfathered') THEN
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
                'Owner modified vehicle compliance documents or classification details.',
                auth.uid()
            );
        END IF;
    END IF;

    RETURN NEW;
END;
$$;
