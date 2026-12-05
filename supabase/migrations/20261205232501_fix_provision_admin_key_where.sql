-- ============================================================================
-- ZENWAY Migration: 20261205232501_fix_provision_admin_key_where.sql
-- Description: Fix pg_safeupdate (SQLSTATE 21000) in admin key rotation RPCs
--   Adds explicit WHERE admin_id IS NOT NULL to DELETE FROM public.admin_sessions
--   inside update_admin_access_key() and provision_admin_access_key().
-- ============================================================================

CREATE OR REPLACE FUNCTION public.update_admin_access_key(p_old_key text, p_new_key text)
RETURNS boolean AS $$
DECLARE
    v_stored_hash text;
    v_clean_new text;
BEGIN
    IF NOT public.is_admin() OR NOT public.has_active_admin_session() THEN
        RAISE EXCEPTION 'Access Denied: Valid verified administrator session required.';
    END IF;

    v_clean_new := trim(COALESCE(p_new_key, ''));
    IF length(v_clean_new) < 8 THEN
        RAISE EXCEPTION 'Invalid Key: New admin access key must be at least 8 characters long for security compliance.';
    END IF;

    IF lower(v_clean_new) IN ('2077', 'zenway-admin', 'admin123', 'admin1234', 'password', '12345678') THEN
        RAISE EXCEPTION 'Invalid Key: Default or weak admin access keys are prohibited.';
    END IF;

    SELECT access_key_hash INTO v_stored_hash
    FROM public.admin_access_config
    WHERE id = true;

    IF v_stored_hash IS DISTINCT FROM extensions.crypt(trim(p_old_key), v_stored_hash) THEN
        RAISE EXCEPTION 'Authentication Failed: Current access key is incorrect.';
    END IF;

    UPDATE public.admin_access_config
    SET access_key_hash = extensions.crypt(v_clean_new, extensions.gen_salt('bf')),
        updated_at = now(),
        updated_by = auth.uid()
    WHERE id = true;

    DELETE FROM public.admin_sessions
    WHERE admin_id IS NOT NULL;

    PERFORM public.create_audit_log(
        auth.uid(),
        'ADMIN_ACCESS_KEY_CHANGED',
        'admin_access_config',
        gen_random_uuid(),
        jsonb_build_object('changed_by', auth.uid())
    );

    RETURN true;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, pg_temp;

CREATE OR REPLACE FUNCTION public.provision_admin_access_key(p_new_key text)
RETURNS text AS $$
DECLARE
    v_clean_new text;
BEGIN
    v_clean_new := trim(COALESCE(p_new_key, ''));
    IF length(v_clean_new) < 8 THEN
        RAISE EXCEPTION 'Invalid Key: Provisioned admin access key must be at least 8 characters long.';
    END IF;

    IF lower(v_clean_new) IN ('2077', 'zenway-admin', 'admin123', 'admin1234', 'password', '12345678') THEN
        RAISE EXCEPTION 'Invalid Key: Default or weak admin access keys are prohibited.';
    END IF;

    INSERT INTO public.admin_access_config (id, access_key_hash, updated_at)
    VALUES (true, extensions.crypt(v_clean_new, extensions.gen_salt('bf')), now())
    ON CONFLICT (id) DO UPDATE
    SET access_key_hash = EXCLUDED.access_key_hash,
        updated_at = now();

    DELETE FROM public.admin_sessions
    WHERE admin_id IS NOT NULL;

    RETURN 'Admin access key provisioned and existing admin sessions invalidated.';
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, pg_temp;

REVOKE ALL ON FUNCTION public.provision_admin_access_key(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.provision_admin_access_key(text) TO service_role;
