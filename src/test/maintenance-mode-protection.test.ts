import { describe, it, expect } from "vitest"
import maintenanceSql from "../../supabase/migrations/20261203000001_server_side_maintenance_protection.sql?raw"
import maintenanceFixSql from "../../supabase/migrations/20261203000002_fix_maintenance_guard_security_definer.sql?raw"

describe("ZENWAY Server-Side Maintenance Mode Protection (20261203000001)", () => {
  it("adds maintenance_mode and maintenance_message columns to public.app_settings", () => {
    expect(maintenanceSql).toContain("ALTER TABLE public.app_settings")
    expect(maintenanceSql).toContain("maintenance_mode boolean NOT NULL DEFAULT false")
    expect(maintenanceSql).toContain("maintenance_message text NULL")
  })

  it("locks SECURITY DEFINER search_path on is_maintenance_mode and guard_maintenance_mode_write", () => {
    expect(maintenanceSql).toMatch(/CREATE OR REPLACE FUNCTION public\.is_maintenance_mode\(\)[\s\S]*SECURITY DEFINER SET search_path = public, pg_temp/)
    expect(maintenanceSql).toMatch(/CREATE OR REPLACE FUNCTION public\.guard_maintenance_mode_write\(\)[\s\S]*SECURITY DEFINER SET search_path = public, pg_temp/)
    expect(maintenanceSql).toContain("REVOKE ALL ON FUNCTION public.is_maintenance_mode() FROM PUBLIC;")
    expect(maintenanceSql).toContain("GRANT EXECUTE ON FUNCTION public.is_maintenance_mode() TO authenticated, service_role;")
  })

  it("attaches BEFORE INSERT/UPDATE/DELETE triggers and RESTRICTIVE RLS write policies to all 6 exchange tables", () => {
    const protectedTables = [
      "vehicles",
      "rental_requests",
      "rides",
      "ride_requests",
      "carry_requests",
      "carry_offers",
    ]
    for (const tbl of protectedTables) {
      expect(maintenanceSql).toContain(`'${tbl}'`)
    }
    expect(maintenanceSql).toContain("CREATE TRIGGER trg_00_guard_maintenance_mode")
    expect(maintenanceSql).toContain("AS RESTRICTIVE FOR INSERT TO authenticated")
    expect(maintenanceSql).toContain("AS RESTRICTIVE FOR UPDATE TO authenticated")
    expect(maintenanceSql).toContain("AS RESTRICTIVE FOR DELETE TO authenticated")
  })

  it("allows service_role and admin operations while blocking non-admin writes during maintenance", () => {
    expect(maintenanceSql).toContain("auth.role() = 'service_role'")
    expect(maintenanceSql).toContain("public.is_admin()")
    expect(maintenanceSql).toContain("IF public.is_maintenance_mode() THEN")
    expect(maintenanceSql).toContain("RAISE EXCEPTION 'Maintenance Mode:")
  })

  it("prevents authenticated students from bypassing maintenance guard inside SECURITY DEFINER RPCs (20261203000002)", () => {
    expect(maintenanceFixSql).toMatch(/CREATE OR REPLACE FUNCTION public\.guard_maintenance_mode_write\(\)[\s\S]*SECURITY DEFINER SET search_path = public, pg_temp/)
    expect(maintenanceFixSql).toContain("auth.uid() IS NULL AND current_user IN ('postgres', 'supabase_admin')")
    expect(maintenanceFixSql).toContain("RAISE EXCEPTION 'Maintenance Mode:")
  })
})
