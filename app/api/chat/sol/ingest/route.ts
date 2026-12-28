import { createChatAdminClient } from "@/lib/chatAdmin";
import { publishRoomEventAfterResponse } from "@/lib/chatRealtimePublish";
import { parseSolSubject } from "@/lib/chatSol";
import { solSigningKey, verifiedSolId } from "@/lib/chatSolWebhook";
import { after, NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

// undefined means no usable response. A null authentication is a real negative answer.
async function readAuthentication(id: string, key: string) {
  try {
    const response = await fetch(`https://api.resend.com/emails/receiving/${encodeURIComponent(id)}`, {
      headers: { Authorization: `Bearer ${key}` },
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return undefined;
    const result = await response.json();
    if (!result || typeof result !== "object" || !("authentication" in result)) return undefined;
    const { authentication } = result;
    return authentication && typeof authentication === "object" && !Array.isArray(authentication)
      ? authentication
      : null;
  } catch {
    return undefined;
  }
}

export async function POST(request: NextRequest) {
  const key = solSigningKey(process.env.CHAT_SOL_WEBHOOK_SECRET);
  const inbox = process.env.CHAT_SOL_INBOX_ADDRESS?.trim().toLowerCase();
  const sender = process.env.CHAT_SOL_SENDER?.trim().toLowerCase();
  const strict = process.env.CHAT_SOL_REQUIRE_DMARC === "1";
  const resendKey = process.env.RESEND_API_KEY?.trim();
  if (!key || !inbox || !sender || (strict && !resendKey)) return json({ error: "ingest_not_configured" }, 503);

  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 32768) {
        await reader.cancel();
        return json({ error: "payload_too_large" }, 413);
      }
      chunks.push(value);
    }
  } catch {
    return json({ error: "invalid_body" }, 400);
  }
  const raw = Buffer.concat(chunks);
  const id = verifiedSolId(request.headers, raw, key);
  if (!id) return json({ error: "unauthorized" }, 401);

  let event;
  try {
    event = JSON.parse(raw.toString("utf8"));
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  if (typeof event?.type !== "string") return json({ error: "invalid_event" }, 400);
  if (event.type !== "email.received") return json({ ignored: true });
  const mail = event.data;
  if (
    typeof mail?.email_id !== "string" ||
    !/^[\w-]+$/.test(mail.email_id) ||
    typeof mail.from !== "string" ||
    typeof mail.subject !== "string" ||
    ![mail.to, mail.received_for].some(Array.isArray)
  )
    return json({ error: "invalid_event" }, 400);
  if (
    ![mail.to, mail.received_for].some(
      (list) =>
        Array.isArray(list) &&
        list.some((address) => typeof address === "string" && address.toLowerCase() === inbox),
    )
  )
    return json({ ignored: true });

  const alert = mail.from.toLowerCase() === sender && parseSolSubject(mail.subject);
  const unavailable = () => json({ error: "ingest_unavailable" }, 503);
  try {
    const admin = createChatAdminClient();
    if (!admin) return json({ error: "ingest_not_configured" }, 503);
    const logMail = async (reason: "not_an_alert" | "dmarc") => {
      const { error } = await admin.rpc("log_chat_sol_inbox", {
        p_email_id: mail.email_id,
        p_from: mail.from,
        p_subject: Array.from(mail.subject).slice(0, 300).join(""),
        p_reason: reason,
      });
      if (error) return unavailable();
      return json(reason === "dmarc" ? { skipped_reason: reason } : { not_an_alert: true });
    };
    if (!alert) return await logMail("not_an_alert");
    const authentication = strict && resendKey ? await readAuthentication(mail.email_id, resendKey) : null;
    if (strict && authentication === undefined) return unavailable();
    if (strict && authentication?.dmarc !== "pass") return await logMail("dmarc");
    const { data, error } = await admin.rpc("ingest_chat_sol_alert", {
      p_ticker: alert.ticker,
      p_kind: alert.kind,
      p_signal_at: alert.signalAt,
      p_email_id: mail.email_id,
      p_svix_id: id,
      p_authentication: authentication,
    });
    if (error || !data) return unavailable();
    if (data.posted && !data.duplicate) {
      for (const room of ["sol-alerts", "shortscout", "ic-chat"] as const)
        if (data.rooms.includes(room)) publishRoomEventAfterResponse(room, { kind: "changed", topics: ["history"] });
    }
    if (!strict && resendKey && !data.duplicate) {
      const emailId = mail.email_id;
      after(async () => {
        const result = await readAuthentication(emailId, resendKey);
        if (!result) return;
        try {
          await admin.rpc("save_chat_sol_authentication", {
            p_email_id: emailId,
            p_svix_id: id,
            p_authentication: result,
          });
        } catch {
          // Best effort only. The alert is already committed and acknowledged.
        }
      });
    }
    return json(data);
  } catch {
    return unavailable();
  }
}
