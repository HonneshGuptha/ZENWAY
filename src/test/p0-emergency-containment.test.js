import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const rootDir = resolve(__dirname, "../..");
const p0Sql = readFileSync(
  resolve(rootDir, "supabase/migrations/20261128000001_p0_emergency_prod_containment.sql"),
  "utf8"
);
const reconcileSql = readFileSync(
  resolve(rootDir, "supabase/migrations/20261206200501_reconcile_p0_s1_b3.sql"),
  "utf8"
);
const edgeIndexTs = readFileSync(
  resolve(rootDir, "supabase/functions/notify-exchange/index.ts"),
  "utf8"
);

describe("ZENWAY P0 + S1 Integrated Security Closure", () => {
  it("revokes PUBLIC/anon/authenticated execute on backup, reset, test, notification, and audit RPCs", () => {
    const revokedFunctions = [
      "get_presentation_backup_data()",
      "execute_presentation_clean_slate_reset(text)",
      "clean_slate_demo_reset(text)",
      "confirm_test_user_email(text)",
      "send_inapp_notification(uuid, public.notification_type, text, text, jsonb)",
      "create_audit_log(uuid, text, text, uuid, jsonb, text)",
    ];

    for (const fn of revokedFunctions) {
      expect(p0Sql).toContain(`REVOKE ALL ON FUNCTION public.${fn} FROM PUBLIC, anon, authenticated;`);
      expect(p0Sql).toContain(`GRANT EXECUTE ON FUNCTION public.${fn} TO service_role;`);
    }
  });

  it("reconciles P0-04 public_profiles UPI predicate and P0-03 disputes_insert_system after S1", () => {
    expect(reconcileSql).toContain("CREATE OR REPLACE VIEW public.public_profiles AS");
    expect(reconcileSql).not.toContain("OR r.status = 'completed'");
    expect(reconcileSql).toContain('DROP POLICY IF EXISTS "disputes_insert_reporter" ON public.disputes;');
    expect(reconcileSql).toContain('CREATE POLICY "disputes_insert_system"');
    expect(reconcileSql).toContain("REVOKE INSERT ON public.disputes FROM PUBLIC, anon, authenticated;");
    expect(reconcileSql).toContain('CREATE POLICY "profiles_select_own_or_admin"');
  });

  it("preserves authorized server-side cancellation, dispute, and safety-report RPCs in frontend", () => {
    const authCtx = readFileSync(resolve(rootDir, "src/context/AuthContext.tsx"), "utf8");
    const pubModal = readFileSync(resolve(rootDir, "src/components/profile/StudentPublicProfileModal.tsx"), "utf8");
    const adminDash = readFileSync(resolve(rootDir, "src/pages/admin/AdminDashboardPage.tsx"), "utf8");
    const adminVer = readFileSync(resolve(rootDir, "src/pages/admin/AdminVerificationsPage.tsx"), "utf8");
    const cancelModal = readFileSync(resolve(rootDir, "src/components/exchange/CancellationModal.tsx"), "utf8");
    const disputeModal = readFileSync(resolve(rootDir, "src/components/exchange/DisputeModal.tsx"), "utf8");
    const reportModal = readFileSync(resolve(rootDir, "src/components/safety/ReportModal.tsx"), "utf8");

    expect(authCtx).toContain('.from("public_profiles")');
    expect(pubModal).toContain('.from("public_profiles")');
    expect(adminDash).toContain("get_admin_verifications");
    expect(adminVer).toContain("get_admin_vehicle_verifications");
    expect(cancelModal).toContain("log_exchange_cancellation");
    expect(cancelModal).not.toContain('.from("audit_logs").insert');
    expect(disputeModal).toContain("submit_transaction_dispute");
    expect(disputeModal).not.toContain('.from("audit_logs").insert');
    expect(reportModal).toContain("submit_safety_report");
    expect(reportModal).not.toContain('.from("audit_logs").insert');
  });

  it("uses S1 fenced notification dispatch with fail-closed webhook auth", () => {
    expect(edgeIndexTs).toContain("notification_event_intents");
    expect(edgeIndexTs).toContain("claim_notification_dispatch");
    expect(edgeIndexTs).not.toContain("Access-Control-Allow-Origin");
  });
});
