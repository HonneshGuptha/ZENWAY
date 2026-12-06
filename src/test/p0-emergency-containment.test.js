import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  escapeHtml,
  timingSafeEqual,
  validateAppUrl,
  validateWebhookSecret,
} from "../../supabase/functions/notify-exchange/security.ts";

const rootDir = resolve(__dirname, "../..");
const migrationSql = readFileSync(
  resolve(rootDir, "supabase/migrations/20261128000001_p0_emergency_prod_containment.sql"),
  "utf8"
);
const edgeIndexTs = readFileSync(
  resolve(rootDir, "supabase/functions/notify-exchange/index.ts"),
  "utf8"
);
const edgeSecurityTs = readFileSync(
  resolve(rootDir, "supabase/functions/notify-exchange/security.ts"),
  "utf8"
);

describe("ZENWAY P0 — Emergency Production Containment", () => {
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
      expect(migrationSql).toContain(`REVOKE ALL ON FUNCTION public.${fn} FROM PUBLIC, anon, authenticated;`);
      expect(migrationSql).toContain(`GRANT EXECUTE ON FUNCTION public.${fn} TO service_role;`);
    }
  });

  it("closes profiles_select_public, revokes email/upi_id, and drops authenticated_insert_audit_logs", () => {
    expect(migrationSql).toContain('DROP POLICY IF EXISTS "profiles_select_public" ON public.profiles;');
    expect(migrationSql).toContain('CREATE POLICY "profiles_select_own_or_admin"');
    expect(migrationSql).toContain("REVOKE SELECT (email, upi_id) ON public.profiles FROM PUBLIC, anon, authenticated;");
    expect(migrationSql).toContain('DROP POLICY IF EXISTS "authenticated_insert_audit_logs" ON public.audit_logs;');
  });

  it("revokes table-level SELECT on public.vehicles and preserves grandfather_expires_at", () => {
    expect(migrationSql).toContain("REVOKE SELECT ON public.vehicles FROM PUBLIC, anon, authenticated;");
    expect(migrationSql).toContain("grandfather_expires_at");
    expect(migrationSql).toContain("CREATE OR REPLACE FUNCTION public.get_admin_vehicle_verifications()");
    expect(migrationSql).toContain("CREATE OR REPLACE FUNCTION public.get_admin_verifications(");
  });

  it("provides authorized server-side cancellation and safety-report RPCs", () => {
    expect(migrationSql).toContain("CREATE OR REPLACE FUNCTION public.log_exchange_cancellation(");
    expect(migrationSql).toContain("CREATE OR REPLACE FUNCTION public.submit_safety_report(");
    expect(migrationSql).toContain("GRANT EXECUTE ON FUNCTION public.log_exchange_cancellation(text, uuid, text, text) TO authenticated, service_role;");
    expect(migrationSql).toContain("GRANT EXECUTE ON FUNCTION public.submit_safety_report(text, uuid, text, text, text) TO authenticated, service_role;");
  });

  it("hardens notify_exchange triggers and Edge Function without depending on S1-only tables", () => {
    expect(migrationSql).toContain("notify_exchange_webhook_secret");
    expect(migrationSql).toContain("notify_exchange_url");
    expect(migrationSql).not.toContain("app.settings.service_role_key");
    expect(migrationSql).not.toContain("laqkpxmxwtjqjcmucygt.supabase.co");

    expect(edgeIndexTs).toContain("validateWebhookSecret");
    expect(edgeIndexTs).toContain("escapeHtml");
    expect(edgeIndexTs).toContain("validateAppUrl");
    expect(edgeIndexTs).not.toContain("Access-Control-Allow-Origin");
    expect(edgeIndexTs).not.toContain("notification_event_intents");
    expect(edgeIndexTs).not.toContain("claim_notification_dispatch");
    expect(edgeSecurityTs).toContain("timingSafeEqual");
  });

  it("adapts B1 frontend queries away from revoked columns and direct audit_logs inserts", () => {
    const authCtx = readFileSync(resolve(rootDir, "src/context/AuthContext.tsx"), "utf8");
    const pubModal = readFileSync(resolve(rootDir, "src/components/profile/StudentPublicProfileModal.tsx"), "utf8");
    const adminDash = readFileSync(resolve(rootDir, "src/pages/admin/AdminDashboardPage.tsx"), "utf8");
    const adminVer = readFileSync(resolve(rootDir, "src/pages/admin/AdminVerificationsPage.tsx"), "utf8");
    const cancelModal = readFileSync(resolve(rootDir, "src/components/exchange/CancellationModal.tsx"), "utf8");
    const reportModal = readFileSync(resolve(rootDir, "src/components/safety/ReportModal.tsx"), "utf8");

    expect(authCtx).toContain('.from("public_profiles")');
    expect(pubModal).toContain('.from("public_profiles")');
    expect(adminDash).toContain("get_admin_verifications");
    expect(adminVer).toContain("get_admin_vehicle_verifications");
    expect(cancelModal).toContain("log_exchange_cancellation");
    expect(cancelModal).not.toContain('.from("audit_logs").insert');
    expect(reportModal).toContain("submit_safety_report");
    expect(reportModal).not.toContain('.from("audit_logs").insert');
  });

  it("enforces fail-closed webhook secret, constant-time compare, HTML escaping, and URL validation", () => {
    expect(timingSafeEqual("secret-123", "secret-123")).toBe(true);
    expect(timingSafeEqual("secret-123", "secret-124")).toBe(false);
    expect(timingSafeEqual("short", "much-longer")).toBe(false);

    const unset = validateWebhookSecret(new Headers(), undefined);
    expect(unset).toEqual({
      ok: false,
      status: 503,
      error: "Webhook authentication secret is not configured.",
    });

    const bad = validateWebhookSecret(
      new Headers({ "x-zenway-webhook-secret": "wrong" }),
      "expected-secret"
    );
    expect(bad).toEqual({
      ok: false,
      status: 401,
      error: "Unauthorized webhook caller.",
    });

    const good = validateWebhookSecret(
      new Headers({ "x-zenway-webhook-secret": "expected-secret" }),
      "expected-secret"
    );
    expect(good).toEqual({ ok: true });

    expect(escapeHtml('<script>alert("x")</script>')).toBe(
      "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;"
    );
    expect(validateAppUrl("https://zenway.runs-on.dev/foo")).toBe("https://zenway.runs-on.dev");
    expect(validateAppUrl("javascript:alert(1)")).toBe("https://zenway.runs-on.dev");
  });
});
