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
  const db = { from(table) {
    const query = {
      key: null, operation: "read", changes: {},
      select() { return this; },
      eq(column, key) {
        this.key = key;
        if (this.operation === "delete") receipts.delete(key);
        if (this.operation === "update") receipts.set(key, this.changes.delivery_state);
        return this;
      },
      update(changes) { this.operation = "update"; this.changes = changes; return this; },
      delete() { this.operation = "delete"; return this; },
      insert(row) {
        if (receipts.has(row.dedup_key)) return { error: { code: "23505" } };
        receipts.set(row.dedup_key, row.delivery_state);
        return { error: null };
      },
      maybeSingle() {
        const rows = {
          rental_requests: { owner_id: id, renter_id: id, status: "accepted" },
          notification_event_intents: confirmed ? { recipient_id: id } : null,
          notification_dispatch_log: { delivery_state: receipts.get(this.key) },
          profiles: { full_name: "<script>marker</script>", email: "qa@example.test" }
        };
        return { data: rows[table], error: null };
      }
    };
    return query;
  }};
  let handler;
  runInNewContext(outputText, {
    exports: {}, Response, AbortSignal, URL, fetch: transport, console,
    require: (name) => name.includes("supabase-js") ? { createClient: () => db } : security,
    Deno: { env: { get: (key) => key === "APP_URL" ? "https://example.test" : "configured" }, serve: fn => { handler = fn; } }
  });
  const send = () => handler(new Request("https://example.test/hook", { method: "POST",
    headers: { "x-zenway-webhook-secret": "configured" },
    body: JSON.stringify({ table: "rental_requests", type: "UPDATE", record: { id }, old_record: { status: "pending" } })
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
  expect([...receipts.values()]).toEqual(["unknown"]);
  expect((await send()).status).toBe(409);
  expect(transport).toHaveBeenCalledTimes(1);
});
