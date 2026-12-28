export type SupportedTable = "student_verifications" | "renter_driving_licences";
export type SupportedEventType = "UPDATE";
export type VerificationDecision = "approved" | "rejected";

export interface ValidatedWebhookRequest {
  eventType: SupportedEventType;
  tableName: SupportedTable;
  recordId: string;
  previousStatus: string | null;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const ALLOWED_EMAIL_TABLES = new Set<string>([
  "student_verifications",
  "renter_driving_licences",
]);

export const PROHIBITED_EXCHANGE_TABLES = new Set<string>([
  "rental_requests",
  "ride_requests",
  "carry_requests",
  "carry_offers",
  "vehicles",
  "rides",
]);

/**
 * Constant-time string comparison to prevent timing side-channels on webhook secrets.
 */
export function timingSafeEqual(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const aBytes = encoder.encode(a);
  const bBytes = encoder.encode(b);

  const maxLen = Math.max(aBytes.length, bBytes.length);
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < maxLen; i++) {
    const byteA = i < aBytes.length ? aBytes[i] : 0;
    const byteB = i < bBytes.length ? bBytes[i] : 0;
    diff |= byteA ^ byteB;
  }
  return diff === 0;
}

/**
 * Escapes HTML special characters for safe interpolation into HTML text and attributes.
 */
export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/\//g, "&#x2F;");
}

/**
 * Validates that an application URL is explicitly configured and uses a safe scheme.
 */
export function validateAppUrl(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    const isHttps = parsed.protocol === "https:";
    const isLocalHttp =
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost");
    if (!isHttps && !isLocalHttp) {
      return null;
    }
    return parsed.toString().replace(/\/+$/, "");
  } catch {
    return null;
  }
}

/**
 * Validates incoming webhook JSON structure and enforces the strict email event allowlist.
 * Routine exchange tables (rental_requests, ride_requests, carry_requests) are explicitly blocked.
 */
export function validateWebhookPayload(
  payload: unknown
): { ok: true; data: ValidatedWebhookRequest } | { ok: false; status: number; reason: string } {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { ok: false, status: 400, reason: "Invalid webhook payload" };
  }

  const body = payload as Record<string, unknown>;
  const eventType = body.type;
  const tableName = body.table ?? body.table_name;
  const schema = body.schema;

  if (schema !== undefined && schema !== "public") {
    return { ok: false, status: 400, reason: "Unsupported schema" };
  }

  if (typeof tableName !== "string") {
    return { ok: false, status: 400, reason: "Unsupported table" };
  }

  if (PROHIBITED_EXCHANGE_TABLES.has(tableName)) {
    return {
      ok: false,
      status: 403,
      reason: "Email policy violation: routine exchange emails are prohibited",
    };
  }

  if (!ALLOWED_EMAIL_TABLES.has(tableName)) {
    return { ok: false, status: 400, reason: "Unsupported table" };
  }

  if (eventType !== "UPDATE") {
    return { ok: false, status: 400, reason: "Unsupported event type" };
  }

  const record = body.record ?? body.new;
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    return { ok: false, status: 400, reason: "Missing record object" };
  }

  const recordId = (record as Record<string, unknown>).id;
  if (typeof recordId !== "string" || !UUID_REGEX.test(recordId)) {
    return { ok: false, status: 400, reason: "Invalid record id" };
  }

  const oldRecord = body.old_record ?? body.old;
  let previousStatus: string | null = null;
  if (oldRecord && typeof oldRecord === "object" && !Array.isArray(oldRecord)) {
    const rawPrev = (oldRecord as Record<string, unknown>).status;
    if (typeof rawPrev === "string") {
      previousStatus = rawPrev;
    }
  }

  return {
    ok: true,
    data: {
      eventType,
      tableName: tableName as SupportedTable,
      recordId,
      previousStatus,
    },
  };
}

/**
 * Builds deterministic idempotency key to prevent duplicate/replayed verification decision emails.
 */
export function buildNotificationDedupKey(
  req: ValidatedWebhookRequest,
  decision: VerificationDecision
): string {
  return `${req.tableName}:DECISION_${decision.toUpperCase()}:${req.recordId}`;
}
