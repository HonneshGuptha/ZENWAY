import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ALLOWED_EMAIL_TABLES,
  PROHIBITED_EXCHANGE_TABLES,
  validateWebhookPayload,
} from "../../supabase/functions/notify-exchange/security";

const rootDir = resolve(__dirname, "../..");

describe("Email Policy Allowlist Enforcement", () => {
  it("drops routine exchange email triggers and restricts intents/webhooks to verification decisions", () => {
    const sql = readFileSync(
      resolve(rootDir, "supabase/migrations/20261228113501_enforce_email_policy_allowlist.sql"),
      "utf8"
    ).replace(/\r\n/g, "\n");
    expect(sql).toContain("DROP TRIGGER IF EXISTS notify_exchange_insert ON public.rental_requests;");
    expect(sql).toContain("DROP TRIGGER IF EXISTS notify_exchange_update ON public.rental_requests;");
    expect(sql).toContain("DROP TRIGGER IF EXISTS record_notification_event ON public.rental_requests;");
    expect(sql).toContain("DROP TRIGGER IF EXISTS notify_exchange_insert ON public.ride_requests;");
    expect(sql).toContain("DROP TRIGGER IF EXISTS notify_exchange_update ON public.ride_requests;");
    expect(sql).toContain("DROP TRIGGER IF EXISTS record_notification_event ON public.ride_requests;");
    expect(sql).toContain("DROP TRIGGER IF EXISTS notify_exchange_insert ON public.carry_requests;");
    expect(sql).toContain("DROP TRIGGER IF EXISTS notify_exchange_update ON public.carry_requests;");
    expect(sql).toContain("DROP TRIGGER IF EXISTS record_notification_event ON public.carry_requests;");
    expect(sql).toContain("IF TG_TABLE_NAME NOT IN ('student_verifications', 'renter_driving_licences') THEN");
    expect(sql).toContain("CREATE TRIGGER notify_exchange_update\n    AFTER UPDATE OF status ON public.student_verifications");
    expect(sql).toContain("CREATE TRIGGER notify_exchange_update\n    AFTER UPDATE OF status ON public.renter_driving_licences");
    expect(sql).toContain("EXCEPTION WHEN OTHERS THEN");
  });

  it("enforces strict Edge Function allowlist and blocks all routine exchange tables", () => {
    expect([...ALLOWED_EMAIL_TABLES].sort()).toEqual([
      "renter_driving_licences",
      "student_verifications",
    ]);
    for (const table of ["rental_requests", "ride_requests", "carry_requests", "carry_offers", "vehicles", "rides"]) {
      expect(PROHIBITED_EXCHANGE_TABLES.has(table)).toBe(true);
      const res = validateWebhookPayload({
        type: "UPDATE",
        table,
        record: { id: "11111111-2222-3333-4444-555555555555" },
      });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.status).toBe(403);
    }
  });
});
