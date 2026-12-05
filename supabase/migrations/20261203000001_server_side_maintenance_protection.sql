-- ============================================================================
-- ZENWAY Migration: 20261203000001_server_side_maintenance_protection.sql
-- Description: Server-side Maintenance Mode protection across RENT, RIDE, and CARRY.
--              1. Adds maintenance_mode and maintenance_message to public.app_settings.
--              2. Adds public.is_maintenance_mode() (SECURITY DEFINER, locked search_path).
--              3. Adds guard_maintenance_mode_write() trigger + RESTRICTIVE RLS write
--                 policies on vehicles, rental_requests, rides, ride_requests,
--                 carry_requests, and carry_offers so cached bundles, active sessions,
--                 direct PostgREST writes, and SECURITY DEFINER RPCs are blocked
--                 whenever maintenance_mode = true (while admins/service_role remain
--                 authorized to operate and toggle maintenance).
-- ============================================================================

-- 1. Extend public.app_settings singleton with maintenance columns
ALTER TABLE public.app_settings
    ADD COLUMN IF NOT EXISTS maintenance_mode boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS maintenance_message text NULL;

-- 2. Authoritative maintenance state reader (SECURITY DEFINER, search_path locked)
CREATE OR REPLACE FUNCTION public.is_maintenance_mode()
RETURNS boolean AS $$
    SELECT COALESCE(
        (SELECT maintenance_mode FROM public.app_settings WHERE id = 'default'),
        false
    );
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public.is_maintenance_mode() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_maintenance_mode() TO authenticated, service_role;

-- 3. Authoritative trigger guard (covers direct writes AND SECURITY DEFINER RPCs)
CREATE OR REPLACE FUNCTION public.guard_maintenance_mode_write()
RETURNS trigger AS $$
BEGIN
    IF auth.role() = 'service_role'
       OR current_user IN ('postgres', 'supabase_admin')
       OR public.is_admin() THEN
        RETURN COALESCE(NEW, OLD);
    END IF;

    IF public.is_maintenance_mode() THEN
        RAISE EXCEPTION 'Maintenance Mode: ZENWAY exchange operations are temporarily paused for scheduled maintenance.';
    END IF;

    RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- 4. Attach BEFORE INSERT/UPDATE/DELETE trigger + RESTRICTIVE RLS write policies
DO $$
DECLARE
    v_tbl text;
    v_tables text[] := ARRAY[
        'vehicles',
        'rental_requests',
        'rides',
        'ride_requests',
        'carry_requests',
        'carry_offers'
    ];
BEGIN
    FOREACH v_tbl IN ARRAY v_tables LOOP
        EXECUTE format('DROP TRIGGER IF EXISTS trg_00_guard_maintenance_mode ON public.%I;', v_tbl);
        EXECUTE format(
            'CREATE TRIGGER trg_00_guard_maintenance_mode
             BEFORE INSERT OR UPDATE OR DELETE ON public.%I
             FOR EACH ROW
             EXECUTE FUNCTION public.guard_maintenance_mode_write();',
            v_tbl
        );

        EXECUTE format('DROP POLICY IF EXISTS "maintenance_block_insert" ON public.%I;', v_tbl);
        EXECUTE format(
            'CREATE POLICY "maintenance_block_insert" ON public.%I
             AS RESTRICTIVE FOR INSERT TO authenticated
             WITH CHECK (NOT public.is_maintenance_mode() OR public.is_admin());',
            v_tbl
        );

        EXECUTE format('DROP POLICY IF EXISTS "maintenance_block_update" ON public.%I;', v_tbl);
        EXECUTE format(
            'CREATE POLICY "maintenance_block_update" ON public.%I
             AS RESTRICTIVE FOR UPDATE TO authenticated
             USING (NOT public.is_maintenance_mode() OR public.is_admin())
             WITH CHECK (NOT public.is_maintenance_mode() OR public.is_admin());',
            v_tbl
        );

        EXECUTE format('DROP POLICY IF EXISTS "maintenance_block_delete" ON public.%I;', v_tbl);
        EXECUTE format(
            'CREATE POLICY "maintenance_block_delete" ON public.%I
             AS RESTRICTIVE FOR DELETE TO authenticated
             USING (NOT public.is_maintenance_mode() OR public.is_admin());',
            v_tbl
        );
    END LOOP;
END $$;
