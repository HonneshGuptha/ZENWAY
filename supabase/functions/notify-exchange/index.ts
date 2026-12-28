import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import {
  buildNotificationDedupKey,
  escapeHtml,
  timingSafeEqual,
  validateAppUrl,
  validateWebhookPayload,
  type SupportedTable,
  type VerificationDecision,
} from "./security.ts";

const JSON_HEADERS = {
  "Content-Type": "application/json",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
};

interface VerificationEmailTemplate {
  name: string;
  accent: string;
  accentDark: string;
  subject: string;
  heading: string;
  subheading: string;
  body: string;
}

function buildVerificationTemplate(
  tableName: SupportedTable,
  decision: VerificationDecision,
  rejectionReason: string | null
): VerificationEmailTemplate {
  const isApproved = decision === "approved";
  const accent = isApproved ? "#059669" : "#dc2626";
  const accentDark = isApproved ? "#047857" : "#b91c1c";

  if (tableName === "student_verifications") {
    return isApproved
      ? {
          name: "Student ID Verification",
          accent,
          accentDark,
          subject: "Your ZENWAY Student ID Verification Was Approved",
          heading: "Your Student ID has been verified!",
          subheading: "Your campus mobility account now has full verified student access.",
          body: "You can now browse, book, and participate in verified student-only RENT, RIDE, and CARRY exchanges on ZENWAY.",
        }
      : {
          name: "Student ID Verification",
          accent,
          accentDark,
          subject: "Update on Your ZENWAY Student ID Verification",
          heading: "Your Student ID submission requires attention.",
          subheading: rejectionReason
            ? `Review note: ${rejectionReason}`
            : "Your submitted Student ID could not be verified.",
          body: "Please review the feedback in your ZENWAY verification page and submit a clear, valid student ID image.",
        };
  }

  return isApproved
    ? {
        name: "Driving Licence Verification",
        accent,
        accentDark,
        subject: "Your ZENWAY Driving Licence Verification Was Approved",
        heading: "Your Driving Licence has been verified!",
        subheading: "You are now eligible to book matching motorized vehicles on ZENWAY.",
        body: "Your approved driving licence categories are active in your ZENWAY profile for motorized vehicle rentals.",
      }
    : {
        name: "Driving Licence Verification",
        accent,
        accentDark,
        subject: "Update on Your ZENWAY Driving Licence Verification",
        heading: "Your Driving Licence submission requires attention.",
        subheading: rejectionReason
          ? `Review note: ${rejectionReason}`
          : "Your submitted Driving Licence could not be verified.",
        body: "Please check the review note in your ZENWAY profile and upload a clear, valid driving licence to book motorized vehicles.",
      };
}

function jsonResponse(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

async function resolveAuthoritativeRecipient(
  supabase: ReturnType<typeof createClient>,
  tableName: SupportedTable,
  recordId: string,
  previousStatus: string | null
): Promise<
  | { ok: true; recipientId: string; decision: VerificationDecision; rejectionReason: string | null }
  | { ok: false; status: number; ignore?: boolean; reason: string }
> {
  if (tableName === "student_verifications") {
    const { data, error } = await supabase
      .from("student_verifications")
      .select("id, user_id, status, rejection_reason")
      .eq("id", recordId)
      .maybeSingle();

    if (error || !data) {
      return { ok: false, status: 404, reason: "Authoritative record not found" };
    }

    if (data.status !== "approved" && data.status !== "rejected") {
      return { ok: false, status: 200, ignore: true, reason: "Status transition ignored" };
    }
    if (previousStatus === data.status) {
      return { ok: false, status: 200, ignore: true, reason: "Status transition ignored" };
    }

    return {
      ok: true,
      recipientId: data.user_id,
      decision: data.status,
      rejectionReason: data.rejection_reason ?? null,
    };
  }

  // renter_driving_licences
  const { data, error } = await supabase
    .from("renter_driving_licences")
    .select("id, user_id, status, rejection_reason, is_current")
    .eq("id", recordId)
    .maybeSingle();

  if (error || !data) {
    return { ok: false, status: 404, reason: "Authoritative record not found" };
  }

  if (data.is_current === false || (data.status !== "approved" && data.status !== "rejected")) {
    return { ok: false, status: 200, ignore: true, reason: "Status transition ignored" };
  }
  if (previousStatus === data.status) {
    return { ok: false, status: 200, ignore: true, reason: "Status transition ignored" };
  }

  return {
    ok: true,
    recipientId: data.user_id,
    decision: data.status,
    rejectionReason: data.rejection_reason ?? null,
  };
}

Deno.serve(async (req: Request) => {
  // Restrict HTTP methods: internal webhook only accepts POST
  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  try {
    // 1. Authenticate caller using dedicated shared webhook secret
    const expectedSecret = Deno.env.get("NOTIFY_EXCHANGE_WEBHOOK_SECRET")?.trim();
    if (!expectedSecret) {
      console.error("[notify-exchange] Missing NOTIFY_EXCHANGE_WEBHOOK_SECRET");
      return jsonResponse({ error: "Server configuration error" }, 500);
    }

    const providedSecret = req.headers.get("x-zenway-webhook-secret")?.trim() ?? "";
    if (!providedSecret || !timingSafeEqual(providedSecret, expectedSecret)) {
      console.warn("[notify-exchange] Rejected unauthorized webhook request");
      return jsonResponse({ error: "Unauthorized" }, 401);
    }

    // 2. Validate required environment configuration (no hardcoded production fallbacks)
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const supabaseServiceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const brevoApiKey = Deno.env.get("BREVO_API_KEY");
    const brevoSenderEmail = Deno.env.get("BREVO_SENDER_EMAIL")?.trim();
    const appUrl = validateAppUrl(Deno.env.get("APP_URL"));

    if (!supabaseUrl || !supabaseServiceRoleKey || !brevoApiKey || !brevoSenderEmail || !appUrl) {
      console.error("[notify-exchange] Incomplete Edge Function environment configuration");
      return jsonResponse({ error: "Server configuration error" }, 500);
    }

    // 3. Parse and validate webhook payload (enforces strict email allowlist)
    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return jsonResponse({ error: "Malformed JSON payload" }, 400);
    }

    const validation = validateWebhookPayload(rawBody);
    if (!validation.ok) {
      return jsonResponse({ error: validation.reason }, validation.status);
    }

    const validated = validation.data;

    // 4. Initialize Supabase Admin client and verify against authoritative DB state
    const supabase = createClient(supabaseUrl, supabaseServiceRoleKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });

    const authResolution = await resolveAuthoritativeRecipient(
      supabase,
      validated.tableName,
      validated.recordId,
      validated.previousStatus
    );

    if (!authResolution.ok) {
      if (authResolution.ignore) {
        return jsonResponse({ ignored: true, reason: authResolution.reason }, 200);
      }
      return jsonResponse({ error: authResolution.reason }, authResolution.status);
    }

    const recipientId = authResolution.recipientId;

    // 5. Idempotency / replay protection
    const dedupKey = buildNotificationDedupKey(validated, authResolution.decision);
    const { data: intent, error: intentError } = await supabase
      .from("notification_event_intents")
      .select("recipient_id")
      .eq("dedup_key", dedupKey)
      .maybeSingle();
    if (intentError) return jsonResponse({ error: "Event lookup unavailable" }, 503);
    if (!intent || intent.recipient_id !== recipientId) {
      return jsonResponse({ error: "Unconfirmed event" }, 409);
    }

    const { data: claim, error: claimError } = await supabase.rpc("claim_notification_dispatch", {
      p_dedup_key: dedupKey,
      p_table_name: validated.tableName,
      p_event_type: validated.eventType,
      p_record_id: validated.recordId,
    });

    if (claimError || !claim) {
      console.error("[notify-exchange] Failed to claim dispatch reservation:", claimError?.code);
      return jsonResponse({ error: "Notification dispatch guard failed" }, 500);
    }

    if (!claim.claimed) {
      console.log(
        `[notify-exchange] Deduplicated ${validated.eventType} on ${validated.tableName} (${validated.recordId})`
      );
      if (claim.delivery_state === "sent") {
        return jsonResponse({ success: true, deduplicated: true }, 200);
      }
      return jsonResponse({ error: "Delivery pending reconciliation" }, 409);
    }

    const claimToken = claim.claim_token as string;

    // 6. Query recipient profile & email server-side
    const { data: profile } = await supabase
      .from("profiles")
      .select("full_name, email")
      .eq("id", recipientId)
      .maybeSingle();

    const rawName = profile?.full_name?.trim() || "Campus Peer";
    let recipientEmail = profile?.email?.trim();

    if (!recipientEmail) {
      const { data: authUserData, error: authUserError } = await supabase.auth.admin.getUserById(
        recipientId
      );
      if (!authUserError && authUserData?.user?.email) {
        recipientEmail = authUserData.user.email.trim();
      }
    }

    if (!recipientEmail) {
      await supabase.rpc("complete_notification_dispatch", {
        p_dedup_key: dedupKey,
        p_claim_token: claimToken,
        p_new_state: "rejected",
      });
      console.error(
        `[notify-exchange] Recipient email unavailable for ${validated.tableName} (${validated.recordId})`
      );
      return jsonResponse({ error: "Recipient email unavailable" }, 404);
    }

    const emailTemplate = buildVerificationTemplate(
      validated.tableName,
      authResolution.decision,
      authResolution.rejectionReason
    );

    // 7. Escape all user-controlled and dynamic values before HTML interpolation
    const safeRecipientName = escapeHtml(rawName);
    const safeRecipientEmail = escapeHtml(recipientEmail);
    const safeAppUrl = escapeHtml(appUrl);
    const safeSubject = escapeHtml(emailTemplate.subject);
    const safeServiceName = escapeHtml(emailTemplate.name);
    const safeHeading = escapeHtml(emailTemplate.heading);
    const safeSubheading = escapeHtml(emailTemplate.subheading);
    const safeBody = escapeHtml(emailTemplate.body);

    const emailHtml = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${safeSubject}</title>
</head>
<body style="margin: 0; padding: 0; background-color: #0f172a; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #f8fafc;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #0f172a; padding: 40px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width: 580px; background-color: #1e293b; border-radius: 12px; border: 1px solid #334155; overflow: hidden; box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.4);">
          <tr>
            <td style="padding: 32px 32px 24px; background: linear-gradient(135deg, ${emailTemplate.accent} 0%, ${emailTemplate.accentDark} 100%); text-align: left;">
              <span style="font-size: 13px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: #ffffff;">ZENWAY ${safeServiceName}</span>
              <h1 style="margin: 8px 0 0; font-size: 24px; font-weight: 800; color: #ffffff; letter-spacing: -0.02em;">ZENWAY</h1>
            </td>
          </tr>
          <tr>
            <td style="padding: 36px 32px; text-align: left;">
              <p style="margin: 0 0 16px; font-size: 16px; line-height: 24px; color: #94a3b8;">
                Hi <strong style="color: #f8fafc;">${safeRecipientName}</strong>,
              </p>
              <div style="background-color: #0f172a; border-left: 4px solid ${emailTemplate.accent}; border-radius: 6px; padding: 18px 20px; margin: 24px 0;">
                <p style="margin: 0; font-size: 17px; font-weight: 600; line-height: 26px; color: #f1f5f9;">
                  ${safeHeading}
                </p>
                <p style="margin: 8px 0 0; font-size: 14px; line-height: 20px; color: #94a3b8;">
                  ${safeSubheading}
                </p>
              </div>
              <p style="margin: 0 0 28px; font-size: 15px; line-height: 24px; color: #cbd5e1;">
                ${safeBody}
              </p>
              <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin: 32px 0 16px;">
                <tr>
                  <td align="center" style="border-radius: 8px; background-color: ${emailTemplate.accent};">
                    <a href="${safeAppUrl}" target="_blank" rel="noopener noreferrer" style="display: inline-block; padding: 14px 28px; font-size: 15px; font-weight: 600; color: #ffffff; text-decoration: none; border-radius: 8px; letter-spacing: 0.01em;">
                      Log In to ZENWAY Dashboard &rarr;
                    </a>
                  </td>
                </tr>
              </table>
              <p style="margin: 28px 0 0; font-size: 13px; line-height: 20px; color: #64748b;">
                Safe, verified peer-to-peer campus transit. Maintain communication exclusively via authenticated campus channels.
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding: 24px 32px; background-color: #172033; border-top: 1px solid #334155; text-align: center;">
              <p style="margin: 0; font-size: 12px; color: #64748b; line-height: 18px;">
                Sent securely by ZENWAY Campus Mobility System.<br>
                This automated notification was delivered to <span style="color: #94a3b8;">${safeRecipientEmail}</span>.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
    `.trim();

    // 8. Dispatch Transactional Email via Brevo API
    const brevoPayload = {
      sender: {
        name: "ZENWAY Campus",
        email: brevoSenderEmail,
      },
      to: [
        {
          email: recipientEmail,
          name: rawName,
        },
      ],
      subject: emailTemplate.subject,
      htmlContent: emailHtml,
    };

    let brevoResponse: Response;
    try {
      brevoResponse = await fetch("https://api.brevo.com/v3/smtp/email", {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          "api-key": brevoApiKey,
        },
        body: JSON.stringify(brevoPayload),
        signal: AbortSignal.timeout(10000),
      });
    } catch (fetchErr: unknown) {
      await supabase.rpc("complete_notification_dispatch", {
        p_dedup_key: dedupKey,
        p_claim_token: claimToken,
        p_new_state: "unknown",
      });
      const errName = fetchErr instanceof Error ? fetchErr.name : "FetchError";
      console.error(
        `[notify-exchange] Brevo request exception (${errName}) for ${validated.eventType} on ${validated.tableName} (${validated.recordId})`
      );
      return jsonResponse({ error: "Email delivery unavailable" }, 502);
    }

    if (!brevoResponse.ok) {
      const state =
        brevoResponse.status === 429
          ? "retryable"
          : brevoResponse.status >= 500
            ? "unknown"
            : "rejected";
      await supabase.rpc("complete_notification_dispatch", {
        p_dedup_key: dedupKey,
        p_claim_token: claimToken,
        p_new_state: state,
      });
      console.error(
        `[notify-exchange] Brevo dispatch failed with status ${brevoResponse.status} for ${validated.eventType} on ${validated.tableName} (${validated.recordId})`
      );
      return jsonResponse({ error: "Email delivery failed" }, 502);
    }

    const { error: receiptError } = await supabase.rpc("complete_notification_dispatch", {
      p_dedup_key: dedupKey,
      p_claim_token: claimToken,
      p_new_state: "sent",
    });
    if (receiptError) return jsonResponse({ error: "Delivery pending reconciliation" }, 503);

    console.log(
      `[notify-exchange] Dispatched ${authResolution.decision} verification email for ${validated.tableName} (${validated.recordId})`
    );

    return jsonResponse(
      {
        success: true,
        event: validated.eventType,
        table: validated.tableName,
        decision: authResolution.decision,
      },
      200
    );
  } catch (err: unknown) {
    const errName = err instanceof Error ? err.name : "UnknownError";
    console.error(`[notify-exchange] Unhandled error (${errName})`);
    return jsonResponse({ error: "Internal Server Error" }, 500);
  }
});
