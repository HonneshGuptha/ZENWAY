-- ============================================================================
-- ZENWAY Migration: 20261203000002_fix_maintenance_guard_security_definer.sql
-- Description: Ensure guard_maintenance_mode_write() does not bypass
--              maintenance mode when an authenticated student invokes a
--              SECURITY DEFINER RPC (where current_user is 'postgres' but
--              auth.uid() IS NOT NULL and auth.role() = 'authenticated').
-- ============================================================================

CREATE OR REPLACE FUNCTION public.guard_maintenance_mode_write()
RETURNS trigger AS $$
BEGIN
    IF auth.role() = 'service_role'
       OR (auth.uid() IS NULL AND current_user IN ('postgres', 'supabase_admin'))
       OR public.is_admin() THEN
        RETURN COALESCE(NEW, OLD);
    END IF;

    IF public.is_maintenance_mode() THEN
        RAISE EXCEPTION 'Maintenance Mode: ZENWAY exchange operations are temporarily paused for scheduled maintenance.';
    END IF;

    RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;
