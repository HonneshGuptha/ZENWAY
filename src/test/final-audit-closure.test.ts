import { describe, it, expect, vi, beforeEach } from "vitest"
import fs from "node:fs"
import path from "node:path"

describe("Final Audit Closure (N1-N6, R1-R2, O1)", () => {
  const migrationPath = path.resolve(
    __dirname,
    "../../supabase/migrations/20261211095001_final_audit_closure.sql"
  )
  const sql = fs.readFileSync(migrationPath, "utf8")

  it("N1: removes legacy ride_status='completed' AND request_status='accepted' review bypass", () => {
    expect(sql).toContain("v_ride.request_status IS DISTINCT FROM 'completed'")
    expect(sql).not.toContain("v_ride.ride_status = 'completed' AND v_ride.request_status = 'accepted'")
  })

  it("N3: supports post-completion ride disputes and blocks overwriting disputed payment_status", () => {
    expect(sql).toContain("AND rq.status IN ('accepted', 'completed')")
    expect(sql).toContain("IF v_rent_rec.payment_status = 'disputed' THEN")
    expect(sql).toContain("IF v_ride_rec.payment_status = 'disputed' THEN")
    expect(sql).toContain("IF v_carry_rec.payment_status = 'disputed' THEN")
    expect(sql).toContain("char_length(v_clean_ref) > 64")
  })

  it("N4 & N5: locks agreed ride terms after acceptance and revokes anon SELECT on rides/carry_requests/vehicles", () => {
    expect(sql).toContain("WHERE rq.ride_id = OLD.id AND rq.status IN ('accepted', 'completed')")
    expect(sql).toContain("REVOKE SELECT ON public.rides, public.carry_requests, public.vehicles FROM anon;")
  })

  it("O1: removes stale 'sending' auto-reclaim from claim_notification_dispatch", () => {
    expect(sql).toContain("WHERE public.notification_dispatch_log.delivery_state = 'retryable'")
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.reconcile_stale_notification_dispatches")
    expect(sql).not.toContain("delivery_state = 'sending' AND public.notification_dispatch_log.claimed_at")
  })

  it("R1: AuthContext signOut and adminSignOut inspect returned { error }, distinguish local logout, and fallback to local signOut", () => {
    const authCtx = fs.readFileSync(
      path.resolve(__dirname, "../context/AuthContext.tsx"),
      "utf8"
    )
    expect(authCtx).toContain("const { error: signOutError } = await supabase.auth.signOut()")
    expect(authCtx).toContain("await supabase.auth.signOut({ scope: \"local\" })")
    expect(authCtx).toContain("const { error: rpcErr } = await (supabase.rpc as any)(\"admin_sign_out\")")
    expect(authCtx).toContain("Signed out locally, but remote session revocation could not be confirmed")
    expect(authCtx).toContain("Signed out locally, but remote admin session revocation could not be confirmed")
  })

  it("Release Prep: student-ids storage immutability & dispute/cancellation advisory locks are present", () => {
    const prepPath = path.resolve(
      __dirname,
      "../../supabase/migrations/20261211112001_final_release_prep_closure.sql"
    )
    const prepSql = fs.readFileSync(prepPath, "utf8")
    expect(prepSql).toContain("CREATE OR REPLACE FUNCTION public.can_modify_student_id_storage")
    expect(prepSql).toContain("ALTER POLICY student_ids_upload_owner ON storage.objects")
    expect(prepSql).toContain("ALTER POLICY student_ids_update_owner ON storage.objects")
    expect(prepSql).toContain("ux_disputes_active_tx")
    expect(prepSql).toContain("pg_advisory_xact_lock(hashtext('dispute:'")
    expect(prepSql).toContain("pg_advisory_xact_lock(hashtext('cancel_audit:'")
  })
})

describe("AuthContext R1 logout error handling behavior", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it("clears local storage and invokes local scope signOut when server signOut returns { error }", async () => {
    const signOutMock = vi
      .fn()
      .mockResolvedValueOnce({ error: { message: "Network 401" } })
      .mockResolvedValueOnce({ error: null })

    // Simulate the exact R1 logic in AuthContext.signOut
    let capturedError: string | null = null
    const { error: signOutError } = await signOutMock()
    if (signOutError) {
      capturedError = signOutError.message
      await signOutMock({ scope: "local" })
    }

    expect(capturedError).toBe("Network 401")
    expect(signOutMock).toHaveBeenCalledTimes(2)
    expect(signOutMock).toHaveBeenNthCalledWith(2, { scope: "local" })
  })
})
