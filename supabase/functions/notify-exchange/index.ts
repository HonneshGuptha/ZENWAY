import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import {
  buildNotificationDedupKey,
  escapeHtml,
  timingSafeEqual,
  validateAppUrl,
  validateWebhookPayload,
  type SupportedTable,
} from "./security.ts";

const JSON_HEADERS = {
  "Content-Type": "application/json",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
};

interface NotificationEmailTemplate {
  subject: string;
  heading: string;
  subheading: string;
  body: string;
}

const serviceTemplates = {
  rental_requests: {
    name: "Rental",
    accent: "#059669",
    accentDark: "#047857",
    insert: {
      subject: "New Rental Request on ZENWAY",
      heading: "A new rental request needs your review.",
      subheading: "Someone has requested to rent your vehicle.",
      body: "Review the renter's details and requested dates, then confirm or decline the request in your ZENWAY dashboard.",
    },
    accepted: {
      subject: "Your ZENWAY Rental Request Was Accepted!",
      heading: "Your rental request was accepted!",
      subheading: "Your vehicle booking is confirmed.",
      body: "Review the rental details and coordinate the pickup with the vehicle owner through your ZENWAY dashboard.",
    },
  },
  ride_requests: {
    name: "Carpool",
    accent: "#2563eb",
    accentDark: "#1d4ed8",
    insert: {
      subject: "New Carpool Seat Request on ZENWAY",
      heading: "A passenger is requesting a carpool seat.",
      subheading: "A new seat request is waiting for your review.",
      body: "Check the passenger's details and trip information, then confirm or decline the seat request in your ZENWAY dashboard.",
    },
    accepted: {
      subject: "Your ZENWAY Carpool Request Was Accepted!",
      heading: "Your carpool seat request was accepted!",
      subheading: "Your place in the carpool is confirmed.",
      body: "Review the trip details and coordinate with the driver through your ZENWAY dashboard.",
    },
  },
  carry_requests: {
    name: "Carry Items",
    accent: "#d97706",
    accentDark: "#b45309",
    insert: {
      subject: "New Carry Item Request on ZENWAY",
      heading: "Your carry item request is now posted.",
      subheading: "Campus carriers can now review your item and delivery details.",
      body: "Check your ZENWAY dashboard for offers from campus carriers and choose the offer that works best for you.",
    },
    accepted: {
      subject: "Your ZENWAY Carry Item Request Was Accepted!",
      heading: "A carrier has accepted your carry item request!",
      subheading: "Your delivery request has been matched with a carrier.",
      body: "Review the pickup and delivery details, then coordinate with your assigned carrier through your ZENWAY dashboard.",
    },
  },
} as const;

function jsonResponse(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

async function resolveAuthoritativeRecipient(
  supabase: ReturnType<typeof createClient>,
  tableName: SupportedTable,
  eventType: "INSERT" | "UPDATE",
  recordId: string,
  previousStatus: string | null
): Promise<
  | { ok: true; recipientId: string }
  | { ok: false; status: number; ignore?: boolean; reason: string }
> {
  if (tableName === "rental_requests") {
    const { data, error } = await supabase
      .from("rental_requests")
      .select("id, owner_id, renter_id, status")
      .eq("id", recordId)
      .maybeSingle();

    if (error || !data) {
      return { ok: false, status: 404, reason: "Authoritative record not found" };
    }

    if (eventType === "INSERT") {
      return { ok: true, recipientId: data.owner_id };
    }

    if (data.status !== "accepted" || previousStatus === "accepted") {
      return { ok: false, status: 200, ignore: true, reason: "Status transition ignored" };
    }
    return { ok: true, recipientId: data.renter_id };
  }

  if (tableName === "ride_requests") {
    const { data, error } = await supabase
      .from("ride_requests")
      .select("id, ride_id, passenger_id, status, rides!inner(driver_id)")
      .eq("id", recordId)
      .maybeSingle();

    if (error || !data) {
      return { ok: false, status: 404, reason: "Authoritative record not found" };
    }

    if (eventType === "INSERT") {
      const rideRel = Array.isArray(data.rides) ? data.rides[0] : data.rides;
      const driverId = (rideRel as { driver_id?: string } | null)?.driver_id;
      if (!driverId) {
        return { ok: false, status: 404, reason: "Authoritative ride driver not found" };
      }
      return { ok: true, recipientId: driverId };
    }

    if (data.status !== "accepted" || previousStatus === "accepted") {
      return { ok: false, status: 200, ignore: true, reason: "Status transition ignored" };
    }
    return { ok: true, recipientId: data.passenger_id };
  }

  // carry_requests
  const { data, error } = await supabase
    .from("carry_requests")
    .select("id, requester_id, status")
    .eq("id", recordId)
    .maybeSingle();

  if (error || !data) {
    return { ok: false, status: 404, reason: "Authoritative record not found" };
  }

  if (eventType === "UPDATE" && (data.status !== "accepted" || previousStatus === "accepted")) {
    return { ok: false, status: 200, ignore: true, reason: "Status transition ignored" };
  }
  return { ok: true, recipientId: data.requester_id };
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

    // 3. Parse and validate webhook payload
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
      validated.eventType,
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
    const dedupKey = buildNotificationDedupKey(validated);
    const { data: intent, error: intentError } = await supabase
      .from("notification_event_intents").select("recipient_id").eq("dedup_key", dedupKey).maybeSingle();
    if (intentError) return jsonResponse({ error: "Event lookup unavailable" }, 503);
    if (!intent || intent.recipient_id !== recipientId) return jsonResponse({ error: "Unconfirmed event" }, 409);

    const { error: dedupError } = await supabase
      .from("notification_dispatch_log")
      .insert({
        delivery_state: "sending",
        dedup_key: dedupKey,
        table_name: validated.tableName,
        event_type: validated.eventType,
        record_id: validated.recordId,
      });

    if (dedupError) {
      if (dedupError.code === "23505") {
        console.log(
          `[notify-exchange] Deduplicated ${validated.eventType} on ${validated.tableName} (${validated.recordId})`
        );
        const { data: prior } = await supabase.from("notification_dispatch_log")
          .select("delivery_state, created_at").eq("dedup_key", dedupKey).maybeSingle();
        if (prior?.delivery_state === "sent") return jsonResponse({ success: true, deduplicated: true }, 200);
        const isStaleSending =
          prior?.delivery_state === "sending" &&
          typeof prior.created_at === "string" &&
          Date.now() - Date.parse(prior.created_at) > 5 * 60 * 1000;
        if (isStaleSending) {
          await supabase
            .from("notification_dispatch_log")
            .delete()
            .eq("dedup_key", dedupKey)
            .eq("delivery_state", "sending");
          const { error: reclaimErr } = await supabase
            .from("notification_dispatch_log")
            .insert({
              delivery_state: "sending",
              dedup_key: dedupKey,
              table_name: validated.tableName,
              event_type: validated.eventType,
              record_id: validated.recordId,
            });
          if (reclaimErr) return jsonResponse({ error: "Delivery pending reconciliation" }, 409);
        } else {
          return jsonResponse({ error: "Delivery pending reconciliation" }, 409);
        }
      } else {
        console.error("[notify-exchange] Failed to record dispatch dedup key:", dedupError.code);
        return jsonResponse({ error: "Notification dispatch guard failed" }, 500);
      }
    }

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
      await supabase.from("notification_dispatch_log").delete().eq("dedup_key", dedupKey);
      console.error(
        `[notify-exchange] Recipient email unavailable for ${validated.tableName} (${validated.recordId})`
      );
      return jsonResponse({ error: "Recipient email unavailable" }, 404);
    }

    const serviceTemplate = serviceTemplates[validated.tableName];
    const emailTemplate: NotificationEmailTemplate =
      validated.eventType === "INSERT" ? serviceTemplate.insert : serviceTemplate.accepted;

    // 7. Escape all user-controlled and dynamic values before HTML interpolation
    const safeRecipientName = escapeHtml(rawName);
    const safeRecipientEmail = escapeHtml(recipientEmail);
    const safeAppUrl = escapeHtml(appUrl);
    const safeSubject = escapeHtml(emailTemplate.subject);
    const safeServiceName = escapeHtml(serviceTemplate.name);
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
            <td style="padding: 32px 32px 24px; background: linear-gradient(135deg, ${serviceTemplate.accent} 0%, ${serviceTemplate.accentDark} 100%); text-align: left;">
              <span style="font-size: 13px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: #a7f3d0;">ZENWAY ${safeServiceName}</span>
              <h1 style="margin: 8px 0 0; font-size: 24px; font-weight: 800; color: #ffffff; letter-spacing: -0.02em;">ZENWAY</h1>
            </td>
          </tr>
          <tr>
            <td style="padding: 36px 32px; text-align: left;">
              <p style="margin: 0 0 16px; font-size: 16px; line-height: 24px; color: #94a3b8;">
                Hi <strong style="color: #f8fafc;">${safeRecipientName}</strong>,
              </p>
              <div style="background-color: #0f172a; border-left: 4px solid ${serviceTemplate.accent}; border-radius: 6px; padding: 18px 20px; margin: 24px 0;">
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
                  <td align="center" style="border-radius: 8px; background-color: ${serviceTemplate.accent};">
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
      // A lost response can follow acceptance by the provider.
      await supabase.from("notification_dispatch_log").update({ delivery_state: "unknown" }).eq("dedup_key", dedupKey);
      const errName = fetchErr instanceof Error ? fetchErr.name : "FetchError";
      console.error(
        `[notify-exchange] Brevo request exception (${errName}) for ${validated.eventType} on ${validated.tableName} (${validated.recordId})`
      );
      return jsonResponse({ error: "Email delivery unavailable" }, 502);
    }

    if (!brevoResponse.ok) {
      if (brevoResponse.status === 429) {
        await supabase.from("notification_dispatch_log").delete().eq("dedup_key", dedupKey);
      } else {
        const state = brevoResponse.status >= 500 ? "unknown" : "rejected";
        await supabase.from("notification_dispatch_log").update({ delivery_state: state }).eq("dedup_key", dedupKey);
      }
      console.error(
        `[notify-exchange] Brevo dispatch failed with status ${brevoResponse.status} for ${validated.eventType} on ${validated.tableName} (${validated.recordId})`
      );
      return jsonResponse({ error: "Email delivery failed" }, 502);
    }

    const { error: receiptError } = await supabase.from("notification_dispatch_log")
      .update({ delivery_state: "sent" }).eq("dedup_key", dedupKey);
    if (receiptError) return jsonResponse({ error: "Delivery pending reconciliation" }, 503);

    console.log(
      `[notify-exchange] Dispatched ${validated.eventType} notification for ${validated.tableName} (${validated.recordId})`
    );

    return jsonResponse(
      {
        success: true,
        event: validated.eventType,
        table: validated.tableName,
      },
      200
    );
  } catch (err: unknown) {
    const errName = err instanceof Error ? err.name : "UnknownError";
    console.error(`[notify-exchange] Unhandled error (${errName})`);
    return jsonResponse({ error: "Internal Server Error" }, 500);
  }
});
