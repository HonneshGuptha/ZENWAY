export function timingSafeEqual(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const aBytes = encoder.encode(a);
  const bBytes = encoder.encode(b);
  const maxLen = Math.max(aBytes.length, bBytes.length);
  let diff = aBytes.length ^ bBytes.length;

  for (let i = 0; i < maxLen; i += 1) {
    const aVal = i < aBytes.length ? aBytes[i] : 0;
    const bVal = i < bBytes.length ? bBytes[i] : 0;
    diff |= aVal ^ bVal;
  }

  return diff === 0;
}

export function escapeHtml(input: unknown): string {
  const str = String(input ?? "");
  return str
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function validateAppUrl(rawUrl: string | undefined): string {
  const fallback = "https://zenway.runs-on.dev";
  if (!rawUrl || !rawUrl.trim()) return fallback;

  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return fallback;
    }
    return parsed.origin;
  } catch {
    return fallback;
  }
}

export function validateWebhookSecret(
  headers: Headers,
  expectedSecret: string | undefined
): { ok: true } | { ok: false; status: number; error: string } {
  const cleanExpected = expectedSecret?.trim();
  if (!cleanExpected) {
    return {
      ok: false,
      status: 503,
      error: "Webhook authentication secret is not configured.",
    };
  }

  const provided = headers.get("x-zenway-webhook-secret")?.trim() ?? "";
  if (!provided || !timingSafeEqual(provided, cleanExpected)) {
    return {
      ok: false,
      status: 401,
      error: "Unauthorized webhook caller.",
    };
  }

  return { ok: true };
}
