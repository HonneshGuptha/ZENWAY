import { describe, expect, it, vi, beforeEach } from "vitest"
import fs from "node:fs"
import path from "node:path"
import { decodeJwtPayload } from "@/utils/jwt"
import { calculateRoute } from "@/lib/routing"

function encodeBase64Url(value: string): string {
  return Buffer.from(value, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "")
}

describe("Phase S2: JWT base64url decoding", () => {
  it("decodes unpadded base64url payloads containing '-' and '_'", () => {
    const payload = {
      sub: "user-123",
      user_role: "admin",
      note: "subjects?with/special~chars>>>??",
    }
    const token = `${encodeBase64Url('{"alg":"HS256"}')}.${encodeBase64Url(JSON.stringify(payload))}.sig`
    expect(decodeJwtPayload(token)).toEqual(payload)
  })

  it("returns null for malformed or non-object tokens", () => {
    expect(decodeJwtPayload(null)).toBeNull()
    expect(decodeJwtPayload(undefined)).toBeNull()
    expect(decodeJwtPayload("not-a-jwt")).toBeNull()
    expect(decodeJwtPayload(`a.${encodeBase64Url("[1,2,3]")}.c`)).toBeNull()
    expect(decodeJwtPayload("a.%%%invalid%%%.c")).toBeNull()
  })
})

describe("Phase S2: mode-specific routing fallback speeds", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it("computes distinct fallback durations for walking, bike, and driving", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")))

    const walking = await calculateRoute(13.02, 77.56, 13.06, 77.60, "walking")
    const bike = await calculateRoute(13.02, 77.56, 13.06, 77.60, "bike")
    const driving = await calculateRoute(13.02, 77.56, 13.06, 77.60, "driving")

    expect(walking.distanceKm).toBe(bike.distanceKm)
    expect(bike.distanceKm).toBe(driving.distanceKm)
    expect(walking.durationMinutes).toBeGreaterThan(bike.durationMinutes)
    expect(bike.durationMinutes).toBeGreaterThan(driving.durationMinutes)
  })
})

describe("Phase S2: AuthContext, RouteGuard, and LoginPage source invariants", () => {
  const root = path.resolve(__dirname, "../..")

  it("RouteGuard synchronously blocks protected children before authorization", () => {
    const src = fs.readFileSync(path.join(root, "src/components/auth/RouteGuard.tsx"), "utf8")
    expect(src).toContain("if (isAdminRoute && !isAdminLoginRoute && (!user || !isAdmin || !adminAccessKeyVerified))")
    expect(src).toContain("if (!user && (isExchangeRoute || isProtectedUserRoute))")
    expect(src).toContain("if (user && isExchangeRoute && profileError && !profile)")
    expect(src).toContain("if (user && isExchangeRoute && !isVerified)")
  })

  it("AuthContext exposes profileError and does not treat null profile as isUnverified", () => {
    const src = fs.readFileSync(path.join(root, "src/context/AuthContext.tsx"), "utf8")
    expect(src).toContain("profileError: string | null")
    expect(src).toContain("setProfileError(profileErr.message || \"Failed to load profile\")")
    expect(src).toContain("profile?.verification_status === \"unverified\" || (Boolean(profile) && !profile?.verification_status)")
    expect(src).toContain("decodeJwtPayload(session?.access_token)")
  })

  it("LoginPage uses decodeJwtPayload and does not misclassify generic hook errors as REGISTRATION_PENDING", () => {
    const src = fs.readFileSync(path.join(root, "src/pages/auth/LoginPage.tsx"), "utf8")
    expect(src).toContain("decodeJwtPayload(data?.session?.access_token)")
    expect(src).toContain('if (msg.includes("REGISTRATION_PENDING"))')
    expect(src).toContain('else if (msg.includes("Error running hook URI") || msg.includes("custom_access_token_hook"))')
  })

  it("Phase S2 migration enforces admin elevation, lifecycle integrity, and abuse caps", () => {
    const sql = fs.readFileSync(
      path.join(root, "supabase/migrations/20261206220001_phase_s2_hardening.sql"),
      "utf8"
    )
    expect(sql).toContain("has_active_admin_session()")
    expect(sql).toContain("ux_student_verifications_active_id_number")
    expect(sql).toContain("maintenance_block_insert")
    expect(sql).toContain("maintenance_block_update")
    expect(sql).toContain("maintenance_block_delete")
    expect(sql).toContain("IF v_ride.status NOT IN ('pending', 'accepted') THEN")
    expect(sql).toContain("v_veh.admin_moderated")
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.suggest_campus_locality(text) FROM PUBLIC, anon;")
  })

  it("Phase S2 reconciliation migration restores S1 functions, DL category checks, and unsettled-completed UPI access", () => {
    const sql = fs.readFileSync(
      path.join(root, "supabase/migrations/20261206230001_s2_reconcile_and_close_gaps.sql"),
      "utf8"
    )
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.confirm_test_user_email")
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.get_admin_verifications")
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.get_presentation_backup_data")
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.notify_exchange_on_insert")
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.notify_exchange_on_update")
    expect(sql).toContain("Category Mismatch: Geared motorcycle requires MCWG endorsement")
    expect(sql).toContain("COALESCE(rq.payment_status, 'unpaid') != 'settled'")
    expect(sql).toContain("COALESCE(cr.payment_status, 'unpaid') != 'settled'")
  })

  it("Phase S2 final closure migration closes F2-F6 and locks trigger-only notification functions", () => {
    const sql = fs.readFileSync(
      path.join(root, "supabase/migrations/20261206235001_s2_final_closure_and_triggers.sql"),
      "utf8"
    )
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.notify_exchange_on_insert() FROM PUBLIC, anon, authenticated;")
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.notify_exchange_on_update() FROM PUBLIC, anon, authenticated;")
    expect(sql).toContain("CREATE UNIQUE INDEX IF NOT EXISTS ux_student_verifications_active_id_number")
    expect(sql).not.toContain("RAISE WARNING 'Duplicate active student_id_number")
    expect(sql).toContain("Active rentals must be completed or escalated to administration.")
    expect(sql).toContain("zenway.in_accept_rental_rpc")
    expect(sql).toContain("Schedule Expired:")
    expect(sql).toContain("AND rr.status IN ('accepted', 'active')")
  })

  it("Phase S2 ride review eligibility migration supports B2 completed ride_requests", () => {
    const sql = fs.readFileSync(
      path.join(root, "supabase/migrations/20261206235901_fix_b2_ride_review_eligibility.sql"),
      "utf8"
    )
    expect(sql).toContain("v_ride.request_status = 'completed'")
    expect(sql).toContain("has_active_admin_session()")
  })
})
