/// <reference types="node" />
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  buildNotificationDedupKey,
  escapeHtml,
  timingSafeEqual,
  validateAppUrl,
  validateWebhookPayload,
} from "../../supabase/functions/notify-exchange/security";

const ROOT = process.cwd();

describe("Phase S1 — Notification Webhook Security Helpers", () => {
  it("performs constant-time secret comparison", () => {
    expect(timingSafeEqual("super-secret-token", "super-secret-token")).toBe(true);
    expect(timingSafeEqual("super-secret-token", "super-secret-tokeN")).toBe(false);
    expect(timingSafeEqual("short", "longer-secret")).toBe(false);
    expect(timingSafeEqual("", "non-empty")).toBe(false);
  });

  it("escapes HTML and attribute injection payloads safely", () => {
    const xss = `<script>alert("xss")</script>'&/`;
    const escaped = escapeHtml(xss);
    expect(escaped).not.toContain("<");
    expect(escaped).not.toContain(">");
    expect(escaped).not.toContain('"');
    expect(escaped).not.toContain("'");
    expect(escaped).toBe(
      "&lt;script&gt;alert(&quot;xss&quot;)&lt;&#x2F;script&gt;&#39;&amp;&#x2F;"
    );
  });

  it("validates APP_URL without unsafe schemes or empty values", () => {
    expect(validateAppUrl("https://zenway.in/")).toBe("https://zenway.in");
    expect(validateAppUrl("http://127.0.0.1:5173")).toBe("http://127.0.0.1:5173");
    expect(validateAppUrl("http://localhost:5173")).toBe("http://localhost:5173");
    expect(validateAppUrl(undefined)).toBeNull();
    expect(validateAppUrl("")).toBeNull();
    expect(validateAppUrl("javascript:alert(1)")).toBeNull();
    expect(validateAppUrl("http://evil.example.com")).toBeNull();
  });

  it("validates webhook payloads and rejects routine exchange tables and malformed requests", () => {
    const validId = "11111111-2222-3333-4444-555555555555";
    expect(
      validateWebhookPayload({
        type: "UPDATE",
        table: "student_verifications",
        schema: "public",
        record: { id: validId, status: "approved" },
        old_record: { status: "pending" },
      })
    ).toEqual({
      ok: true,
      data: {
        eventType: "UPDATE",
        tableName: "student_verifications",
        recordId: validId,
        previousStatus: "pending",
      },
    });

    expect(
      validateWebhookPayload({
        type: "UPDATE",
        table: "renter_driving_licences",
        schema: "public",
        record: { id: validId, status: "rejected" },
        old_record: { status: "pending" },
      }).ok
    ).toBe(true);

    // Routine exchange tables must be blocked with 403 per email policy
    for (const prohibited of ["rental_requests", "ride_requests", "carry_requests"]) {
      const res = validateWebhookPayload({
        type: "INSERT",
        table: prohibited,
        record: { id: validId },
      });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.status).toBe(403);
    }

    expect(validateWebhookPayload(null).ok).toBe(false);
    expect(
      validateWebhookPayload({
        type: "DELETE",
        table: "student_verifications",
        record: { id: validId },
      }).ok
    ).toBe(false);
    expect(
      validateWebhookPayload({
        type: "UPDATE",
        table: "profiles",
        record: { id: validId },
      }).ok
    ).toBe(false);
    expect(
      validateWebhookPayload({
        type: "UPDATE",
        table: "student_verifications",
        schema: "private",
        record: { id: validId },
      }).ok
    ).toBe(false);
    expect(
      validateWebhookPayload({
        type: "UPDATE",
        table: "renter_driving_licences",
        record: { id: "not-a-uuid" },
      }).ok
    ).toBe(false);
  });

  it("builds deterministic deduplication keys", () => {
    const id = "11111111-2222-3333-4444-555555555555";
    expect(
      buildNotificationDedupKey(
        {
          eventType: "UPDATE",
          tableName: "student_verifications",
          recordId: id,
          previousStatus: "pending",
        },
        "approved"
      )
    ).toBe(`student_verifications:DECISION_APPROVED:${id}`);

    expect(
      buildNotificationDedupKey(
        {
          eventType: "UPDATE",
          tableName: "renter_driving_licences",
          recordId: id,
          previousStatus: "pending",
        },
        "rejected"
      )
    ).toBe(`renter_driving_licences:DECISION_REJECTED:${id}`);
  });
});

describe("Phase S1 — Edge Function, Migration, and Deployment Hardening Invariants", () => {
  const edgeFn = fs.readFileSync(
    path.join(ROOT, "supabase/functions/notify-exchange/index.ts"),
    "utf8"
  );
  const migration = fs.readFileSync(
    path.join(ROOT, "supabase/migrations/20261204000001_phase_s1_security_hardening.sql"),
    "utf8"
  );
  const vercelRaw = fs.readFileSync(path.join(ROOT, "vercel.json"), "utf8");
  const pkgRaw = fs.readFileSync(path.join(ROOT, "package.json"), "utf8");

  it("enforces POST-only, secret auth, DB lookup, dedup, and log redaction in notify-exchange", () => {
    expect(edgeFn).toContain('req.method !== "POST"');
    expect(edgeFn).not.toContain("Access-Control-Allow-Origin");
    expect(edgeFn).toContain("x-zenway-webhook-secret");
    expect(edgeFn).toContain("timingSafeEqual");
    expect(edgeFn).toContain("resolveAuthoritativeRecipient");
    expect(edgeFn).toContain("claim_notification_dispatch");
    expect(edgeFn).toContain("complete_notification_dispatch");
    expect(edgeFn).not.toContain("https://zenway.in");
    expect(edgeFn).not.toMatch(/console\.(log|error|warn)\([^;]*JSON\.stringify/);
    expect(edgeFn).not.toMatch(/console\.(log|error|warn)\([^;]*recipientEmail/);
    expect(edgeFn).toContain("AbortSignal.timeout");
    expect(edgeFn).toContain("brevoResponse.status === 429");
  });

  it("enforces Phase S1 database security invariants in migration 20261204000001", () => {
    expect(migration).not.toContain("laqkpxmxwtjqjcmucygt");
    expect(migration).not.toContain("app.settings.service_role_key");
    expect(migration).toContain("vault.decrypted_secrets");
    expect(migration).toContain("X-Zenway-Webhook-Secret");
    expect(migration).toContain("REVOKE SELECT (email) ON public.profiles FROM PUBLIC, anon, authenticated");
    expect(migration).toContain("ALTER TABLE public.admin_access_config ENABLE ROW LEVEL SECURITY");
    expect(migration).toContain("CREATE TABLE IF NOT EXISTS public.admin_key_attempts");
    expect(migration).toContain("ADD COLUMN IF NOT EXISTS auth_session_id");
    expect(migration).toContain("auth.jwt()->>'session_id'");
    expect(migration).toContain("ON CONFLICT (admin_id) DO NOTHING");
    expect(migration).toContain("REVOKE ALL ON FUNCTION public.get_presentation_backup_data() FROM PUBLIC, anon, authenticated");
    expect(migration).toContain("REVOKE ALL ON FUNCTION public.execute_presentation_clean_slate_reset(text) FROM PUBLIC, anon, authenticated");
    expect(migration).toContain("REVOKE ALL ON FUNCTION public.clean_slate_demo_reset(text) FROM PUBLIC, anon, authenticated");
    expect(migration).toContain("REVOKE ALL ON FUNCTION public.confirm_test_user_email(text) FROM PUBLIC, anon, authenticated");
    expect(migration).toContain("Invalid moderation action");
    expect(migration).toContain("IF NOT FOUND THEN");
  });

  it("configures strict security headers in vercel.json and keeps shadcn out of prod dependencies", () => {
    const vercel = JSON.parse(vercelRaw);
    const headers: Array<{ key: string; value: string }> = vercel.headers[0].headers;
    const byKey = Object.fromEntries(headers.map((h) => [h.key, h.value]));

    expect(byKey["X-Frame-Options"]).toBe("DENY");
    expect(byKey["X-Content-Type-Options"]).toBe("nosniff");
    expect(byKey["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(byKey["Strict-Transport-Security"]).toContain("max-age=31536000");
    expect(byKey["Content-Security-Policy"]).toContain("script-src 'self'");
    expect(byKey["Content-Security-Policy"]).not.toContain("script-src 'self' 'unsafe-inline'");
    expect(byKey["Content-Security-Policy"]).toContain("https://*.supabase.co");
    expect(byKey["Content-Security-Policy"]).toContain("https://*.tile.openstreetmap.org");
    expect(byKey["Content-Security-Policy"]).toContain("frame-ancestors 'none'");

    const pkg = JSON.parse(pkgRaw);
    expect(pkg.dependencies.cn).toBeDefined();
    expect(pkg.dependencies.shadcn).toBeUndefined();
    expect(pkg.devDependencies.shadcn).toBeDefined();
  });
});

describe("S1 administrative RPC failures", () => {
  it.each(["AdminUsersPage", "AdminDisputesPage"])("%s uses RPCs exclusively", (page) => {
    const source = fs.readFileSync(path.join(ROOT, "src/pages/admin", page + ".tsx"), "utf8");
    expect(source).not.toMatch(/\.from\(/);
  });
  it("keeps registration decisions and dashboard verification decisions inside their RPCs", () => {
    const auth = fs.readFileSync(path.join(ROOT, "src/context/AuthContext.tsx"), "utf8");
    expect(auth.slice(auth.indexOf("const approveRegistration"), auth.indexOf("const jwtClaims"))).not.toMatch(/\.from\(/);
    const dashboard = fs.readFileSync(path.join(ROOT, "src/pages/admin/AdminDashboardPage.tsx"), "utf8");
    expect(dashboard.slice(dashboard.indexOf("const handleApprove ="), dashboard.indexOf("const handleUpdateKey"))).not.toMatch(/\.from\(/);
  });
});
