import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { escapeHtml, validateAppUrl, validateWebhookSecret } from "./security.ts";

const jsonHeaders = {
  "Content-Type": "application/json",
};

interface WebhookPayload {
  type?: string;
  table?: string;
  table_name?: string;
  record?: { id?: string };
  new?: { id?: string };
  old_record?: { status?: string } | null;
  old?: { status?: string } | null;
  id?: string;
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

type SupportedTable = keyof typeof serviceTemplates;

function isSupportedTable(value: unknown): value is SupportedTable {
  return value === "rental_requests" || value === "ride_requests" || value === "carry_requests";
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") {
    return new Response(
      JSON.stringify({ error: "Method not allowed." }),
      { status: 405, headers: jsonHeaders }
    );
  }

  const authCheck = validateWebhookSecret(
    req.headers,
    Deno.env.get("NOTIFY_EXCHANGE_WEBHOOK_SECRET")
  );
  if (!authCheck.ok) {
    return new Response(
      JSON.stringify({ error: authCheck.error }),
      { status: authCheck.status, headers: jsonHeaders }
    );
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const supabaseServiceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (!supabaseUrl || !supabaseServiceRoleKey) {
      return new Response(
        JSON.stringify({ error: "Missing Supabase configuration." }),
        { status: 500, headers: jsonHeaders }
      );
    }

    const supabase = createClient(supabaseUrl, supabaseServiceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const body: WebhookPayload = await req.json();
    const eventType = body.type === "UPDATE" ? "UPDATE" : body.type === "INSERT" ? "INSERT" : null;
    const tableName = body.table ?? body.table_name;
    const recordId = body.record?.id ?? body.new?.id ?? body.id;
    const oldStatus = (body.old_record ?? body.old)?.status;

    if (!eventType || !isSupportedTable(tableName) || !recordId) {
      return new Response(
        JSON.stringify({ message: "Ignored unsupported or incomplete webhook event." }),
        { status: 200, headers: jsonHeaders }
      );
    }

    const serviceTemplate = serviceTemplates[tableName];
    let recipientId: string | null = null;
    let emailTemplate = serviceTemplate.insert;

    if (tableName === "rental_requests") {
      const { data: row, error } = await supabase
        .from("rental_requests")
        .select("id, owner_id, renter_id, status")
        .eq("id", recordId)
        .maybeSingle();

      if (error || !row) {
        return new Response(JSON.stringify({ error: "Record not found." }), { status: 404, headers: jsonHeaders });
      }
      if (eventType === "UPDATE") {
        if (row.status !== "accepted" || oldStatus === "accepted") {
          return new Response(JSON.stringify({ message: "Ignored non-acceptance transition." }), { status: 200, headers: jsonHeaders });
        }
        emailTemplate = serviceTemplate.accepted;
        recipientId = row.renter_id;
      } else {
        recipientId = row.owner_id;
      }
    } else if (tableName === "ride_requests") {
      const { data: row, error } = await supabase
        .from("ride_requests")
        .select("id, ride_id, passenger_id, status")
        .eq("id", recordId)
        .maybeSingle();

      if (error || !row) {
        return new Response(JSON.stringify({ error: "Record not found." }), { status: 404, headers: jsonHeaders });
      }
      if (eventType === "UPDATE") {
        if (row.status !== "accepted" || oldStatus === "accepted") {
          return new Response(JSON.stringify({ message: "Ignored non-acceptance transition." }), { status: 200, headers: jsonHeaders });
        }
        emailTemplate = serviceTemplate.accepted;
        recipientId = row.passenger_id;
      } else {
        const { data: ride } = await supabase
          .from("rides")
          .select("driver_id")
          .eq("id", row.ride_id)
          .maybeSingle();
        recipientId = ride?.driver_id ?? null;
      }
    } else {
      const { data: row, error } = await supabase
        .from("carry_requests")
        .select("id, requester_id, status")
        .eq("id", recordId)
        .maybeSingle();

      if (error || !row) {
        return new Response(JSON.stringify({ error: "Record not found." }), { status: 404, headers: jsonHeaders });
      }
      if (eventType === "UPDATE") {
        if (row.status !== "accepted" || oldStatus === "accepted") {
          return new Response(JSON.stringify({ message: "Ignored non-acceptance transition." }), { status: 200, headers: jsonHeaders });
        }
        emailTemplate = serviceTemplate.accepted;
      }
      recipientId = row.requester_id;
    }

    if (!recipientId) {
      return new Response(
        JSON.stringify({ error: "Could not resolve authorized recipient." }),
        { status: 400, headers: jsonHeaders }
      );
    }

    const { data: profile } = await supabase
      .from("profiles")
      .select("full_name, email")
      .eq("id", recipientId)
      .maybeSingle();

    const recipientName = escapeHtml(profile?.full_name?.trim() || "Campus Peer");
    let recipientEmail = profile?.email?.trim();
    if (!recipientEmail) {
      const { data: authUser } = await supabase.auth.admin.getUserById(recipientId);
      recipientEmail = authUser?.user?.email?.trim();
    }

    if (!recipientEmail) {
      return new Response(
        JSON.stringify({ error: "Recipient email not found." }),
        { status: 404, headers: jsonHeaders }
      );
    }

    const brevoApiKey = Deno.env.get("BREVO_API_KEY");
    if (!brevoApiKey) {
      return new Response(
        JSON.stringify({ error: "Missing BREVO_API_KEY configuration." }),
        { status: 500, headers: jsonHeaders }
      );
    }

    const brevoSenderEmail = Deno.env.get("BREVO_SENDER_EMAIL") || "notifications@zenway.in";
    const appUrl = validateAppUrl(Deno.env.get("APP_URL"));
    const safeSubject = escapeHtml(emailTemplate.subject);
    const safeHeading = escapeHtml(emailTemplate.heading);
    const safeSubheading = escapeHtml(emailTemplate.subheading);
    const safeBody = escapeHtml(emailTemplate.body);
    const safeServiceName = escapeHtml(serviceTemplate.name);

    const emailHtml = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${safeSubject}</title></head>
<body style="margin:0;padding:0;background-color:#0f172a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#f8fafc;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#0f172a;padding:40px 16px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:580px;background-color:#1e293b;border-radius:12px;border:1px solid #334155;overflow:hidden;">
        <tr><td style="background:linear-gradient(135deg,${serviceTemplate.accent} 0%,${serviceTemplate.accentDark} 100%);padding:28px 32px;">
          <p style="margin:0 0 6px;font-size:12px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:rgba(255,255,255,0.85);">ZENWAY • ${safeServiceName}</p>
          <h1 style="margin:0;font-size:22px;line-height:1.3;font-weight:700;color:#ffffff;">${safeHeading}</h1>
        </td></tr>
        <tr><td style="padding:32px;">
          <p style="margin:0 0 16px;font-size:16px;color:#e2e8f0;">Hi ${recipientName},</p>
          <p style="margin:0 0 12px;font-size:15px;font-weight:600;color:#f8fafc;">${safeSubheading}</p>
          <p style="margin:0 0 28px;font-size:14px;line-height:1.6;color:#cbd5e1;">${safeBody}</p>
          <a href="${appUrl}/activity" style="display:inline-block;background-color:${serviceTemplate.accent};color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;padding:12px 24px;border-radius:8px;">Open ZENWAY Dashboard</a>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;

    const brevoRes = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: {
        "api-key": brevoApiKey,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        sender: { name: "ZENWAY Campus", email: brevoSenderEmail },
        to: [{ email: recipientEmail, name: profile?.full_name?.trim() || "Campus Peer" }],
        subject: emailTemplate.subject,
        htmlContent: emailHtml,
      }),
    });

    if (!brevoRes.ok) {
      console.error(`[notify-exchange] Brevo delivery failed (${brevoRes.status}) for ${tableName}:${recordId}`);
      return new Response(
        JSON.stringify({ error: "Upstream email provider error." }),
        { status: 502, headers: jsonHeaders }
      );
    }

    console.log(`[notify-exchange] Dispatched ${eventType} email for ${tableName}:${recordId}`);
    return new Response(
      JSON.stringify({ success: true, table: tableName, event: eventType, recordId }),
      { status: 200, headers: jsonHeaders }
    );
  } catch (err) {
    console.error("[notify-exchange] Unexpected error:", err instanceof Error ? err.message : "unknown");
    return new Response(
      JSON.stringify({ error: "Internal server error." }),
      { status: 500, headers: jsonHeaders }
    );
  }
});
