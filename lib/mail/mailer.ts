import { memberReplyTo } from "@/lib/mail/replyTo";

/**
 * The app's mailer: the shape of an email, the Resend sender, and the chat's address for links.
 * Shared: it belongs to no area (docs/chat-area-walls.md). Moved here unchanged from
 * lib/members/welcome.ts (#659), which still re-exports these for the member emails.
 */

/** The club chat's address in links (MEMBERS_CHAT_URL, for tests and previews). */
export function chatUrl() {
  return (process.env.MEMBERS_CHAT_URL || "https://chat.robbooker.com").replace(/\/+$/, "");
}

/**
 * headers: optional extra email headers (e.g. List-Unsubscribe on webinar follow-ups). Left out,
 * the request to the provider is exactly what it was before the field existed.
 */
/** fromName: optional sender display name (e.g. "Rob Booker" on webinar emails); the address stays MEMBERS_FROM_EMAIL's. */
/** idempotencyKey: optional Resend Idempotency-Key request header (the same key within 24 hours sends once). */
export type Mail = { to: string; subject: string; text: string; html: string; tag: string; headers?: Record<string, string>; fromName?: string; idempotencyKey?: string };

/** MEMBERS_FROM_EMAIL with its display name swapped for `name` (address unchanged). */
export function senderWithName(from: string, name: string | undefined): string {
  const clean = (name ?? "").replace(/["<>\r\n]/g, "").trim();
  if (!clean) return from;
  const address = from.match(/<([^<>\s]+@[^<>\s]+)>\s*$/)?.[1] ?? (/^[^<>\s]+@[^<>\s]+$/.test(from.trim()) ? from.trim() : null);
  return address ? `${clean} <${address}>` : from;
}
export type Mailer = (mail: Mail) => Promise<{ ok: boolean; error?: string }>;

/** Resend (RESEND_API_KEY), from MEMBERS_FROM_EMAIL; replies to MEMBERS_REPLY_TO (default support@robbooker.com). */
export const resendMailer: Mailer = async (mail) => {
  const apiKey = process.env.RESEND_API_KEY;
  const configuredFrom = process.env.MEMBERS_FROM_EMAIL;
  if (!apiKey || !configuredFrom) return { ok: false, error: "email_not_configured" };
  const from = senderWithName(configuredFrom, mail.fromName);
  const extraHeaders = mail.headers && Object.keys(mail.headers).length > 0 ? { headers: mail.headers } : {};
  const replyTo = memberReplyTo();
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", ...(mail.idempotencyKey ? { "Idempotency-Key": mail.idempotencyKey } : {}) },
      body: JSON.stringify({ from, to: [mail.to], subject: mail.subject, text: mail.text, html: mail.html, reply_to: [replyTo], tags: [{ name: "kind", value: mail.tag }], ...extraHeaders }),
      signal: AbortSignal.timeout(8000),
    });
    return response.ok ? { ok: true } : { ok: false, error: `resend_${response.status}` };
  } catch (error) {
    return { ok: false, error: error instanceof Error && error.name === "TimeoutError" ? "resend_timeout" : "resend_unreachable" };
  }
};
