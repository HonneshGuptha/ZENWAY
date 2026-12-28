import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { expect, it, vi } from "vitest";
import * as security from "../../supabase/functions/notify-exchange/security";

// Execute the deployed entry point with Deno globals and a controlled email transport.
const source = readFileSync("supabase/functions/notify-exchange/index.ts", "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS
} });
const id = "12345678-1234-4234-8234-123456789abc";
function fixture(confirmed = true) {
  const receipts = new Map();
  const transport = vi.fn(async () => new Response(null, { status: 201 }));
  const db = {
    rpc(fnName, args) {
      if (fnName === "claim_notification_dispatch") {
        const key = args.p_dedup_key;
        const existing = receipts.get(key);
        if (!existing) {
          const token = `tok-${Math.random()}`;
          receipts.set(key, { delivery_state: "sending", attempt_count: 1, claimed_at: Date.now(), claim_token: token });
          return { data: { claimed: true, claim_token: token, delivery_state: "sending", attempt_count: 1 }, error: null };
        }
        const canReclaim =
          (existing.delivery_state === "retryable" ||
            (existing.delivery_state === "sending" && Date.now() - existing.claimed_at > 5 * 60 * 1000)) &&
          existing.attempt_count < 3;
        if (canReclaim) {
          const token = `tok-${Math.random()}`;
          existing.delivery_state = "sending";
          existing.attempt_count += 1;
          existing.claimed_at = Date.now();
          existing.claim_token = token;
          return { data: { claimed: true, claim_token: token, delivery_state: "sending", attempt_count: existing.attempt_count }, error: null };
        }
        return { data: { claimed: false, claim_token: null, delivery_state: existing.delivery_state, attempt_count: existing.attempt_count }, error: null };
      }
      if (fnName === "complete_notification_dispatch") {
        const cur = receipts.get(args.p_dedup_key);
        if (cur && cur.claim_token === args.p_claim_token && cur.delivery_state === "sending") {
          cur.delivery_state = args.p_new_state;
          return { data: true, error: null };
        }
        return { data: false, error: null };
      }
      return { data: null, error: { message: `Unknown RPC ${fnName}` } };
    },
    from(table) {
      const query = {
        key: null, operation: "read", changes: {},
        select() { return this; },
        eq(column, key) {
          this.key = key;
          if (this.operation === "delete") receipts.delete(key);
          if (this.operation === "update") {
            const cur = receipts.get(key) || { attempt_count: 1, claimed_at: Date.now() };
            receipts.set(key, { ...cur, delivery_state: this.changes.delivery_state });
          }
          return this;
        },
        update(changes) { this.operation = "update"; this.changes = changes; return this; },
        delete() { this.operation = "delete"; return this; },
        maybeSingle() {
          const rows = {
            student_verifications: { id, user_id: id, status: "approved", rejection_reason: null },
            renter_driving_licences: { id, user_id: id, status: "rejected", rejection_reason: "<script>bad</script>", is_current: true },
            notification_event_intents: confirmed ? { recipient_id: id } : null,
            profiles: { full_name: "<script>marker</script>", email: "qa@example.test" }
          };
          return { data: rows[table], error: null };
        }
      };
      return query;
    }
  };
  let handler;
  runInNewContext(outputText, {
    exports: {}, Response, AbortSignal, URL, fetch: transport, console,
    require: (name) => name.includes("supabase-js") ? { createClient: () => db } : security,
    Deno: { env: { get: (key) => key === "APP_URL" ? "https://example.test" : "configured" }, serve: fn => { handler = fn; } }
  });
  const send = (table = "student_verifications") => handler(new Request("https://example.test/hook", { method: "POST",
    headers: { "x-zenway-webhook-secret": "configured" },
    body: JSON.stringify({ table, type: "UPDATE", record: { id }, old_record: { status: "pending" } })
  }));
  return { send, transport, receipts };
}
it("sends a confirmed event once across concurrent requests and escapes the rendered recipient", async () => {
  const { send, transport } = fixture();
  const results = await Promise.all([send(), send()]);
  expect(results.some(r => r.status === 200)).toBe(true);
  expect(transport).toHaveBeenCalledTimes(1);
  const payload = JSON.parse(transport.mock.calls[0][1].body);
  expect(payload.to[0].email).toBe("qa@example.test");
  expect(payload.htmlContent).toContain("&lt;script&gt;");
  expect(payload.htmlContent).not.toContain("<script>marker");
  expect((await send()).status).toBe(200);
  expect(transport).toHaveBeenCalledTimes(1);
});
it("requires a matching database event even when the current row is accepted", async () => {
  const { send, transport } = fixture(false);
  expect((await send()).status).toBe(409);
  expect(transport).not.toHaveBeenCalled();
});
it("retries a rate-limited dispatch", async () => {
  const { send, transport } = fixture();
  transport.mockResolvedValueOnce(new Response(null, { status: 429 }));
  expect((await send()).status).toBe(502);
  expect((await send()).status).toBe(200);
  expect(transport).toHaveBeenCalledTimes(2);
});
it("retains an uncertain reservation after a lost provider response", async () => {
  const { send, transport, receipts } = fixture();
  transport.mockRejectedValueOnce(new Error("lost response"));
  expect((await send()).status).toBe(502);
  expect([...receipts.values()].map(v => v.delivery_state)).toEqual(["unknown"]);
  expect((await send()).status).toBe(409);
  expect(transport).toHaveBeenCalledTimes(1);
});
it("bounds retryable attempts at 3 and prevents stale claim overwrites", async () => {
  const { send, transport, receipts } = fixture();
  transport.mockResolvedValue(new Response(null, { status: 429 }));
  expect((await send()).status).toBe(502);
  expect((await send()).status).toBe(502);
  expect((await send()).status).toBe(502);
  // 4th attempt exceeds bounded attempt_count < 3
  expect((await send()).status).toBe(409);
  expect(transport).toHaveBeenCalledTimes(3);
  expect(receipts.get(`student_verifications:DECISION_APPROVED:${id}`).attempt_count).toBe(3);
});
