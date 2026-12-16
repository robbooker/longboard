import { createHmac, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { chatUrl } from "@/lib/members/welcome";

/**
 * Unsubscribe links in the webinar follow-up emails.
 *
 * The link carries "<registration id>.<signature>": an HMAC-SHA256 of the registration id with a
 * key derived from SUPABASE_SERVICE_ROLE_KEY and a fixed label (the same pattern as
 * lib/chatRadioAccess.ts and lib/members/join.ts), so no new secret is needed and nobody can make
 * a link for someone else. Changing SUPABASE_SERVICE_ROLE_KEY makes links already sent stop
 * working (the page then says the link is not valid).
 *
 * Unsubscribing only sets webinar_registrations.unsubscribed_at (the first time; never cleared,
 * never deletes anything). Follow-ups skip anyone with it set.
 */

const KEY_LABEL = "longboard-webinar-unsubscribe-v1";
const SIGNED_PREFIX = "webinar-unsubscribe:";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SIGNATURE_RE = /^[A-Za-z0-9_-]{43}$/;
export const WEBINAR_UNSUBSCRIBE_PAGE_PATH = "/webinar/unsubscribe";
export const WEBINAR_UNSUBSCRIBE_API_PATH = "/api/webinar/unsubscribe";

function signingKey(secret: string | undefined): Buffer | null {
  return secret ? createHmac("sha256", secret).update(KEY_LABEL).digest() : null;
}

function signature(registrationId: string, secret: string | undefined): string | null {
  const key = signingKey(secret);
  return key ? createHmac("sha256", key).update(`${SIGNED_PREFIX}${registrationId}`).digest("base64url") : null;
}

/** The token for one registration, or null when the server secret is missing. */
export function webinarUnsubscribeToken(
  registrationId: string,
  secret: string | undefined = process.env.SUPABASE_SERVICE_ROLE_KEY,
): string | null {
  const id = registrationId.trim().toLowerCase();
  if (!UUID_RE.test(id)) return null;
  const sig = signature(id, secret);
  return sig ? `${id}.${sig}` : null;
}

/** The registration id a token was made for, or null for anything not made by us. */
export function verifyWebinarUnsubscribeToken(
  token: unknown,
  secret: string | undefined = process.env.SUPABASE_SERVICE_ROLE_KEY,
): string | null {
  if (typeof token !== "string" || token.length > 120) return null;
  const dot = token.indexOf(".");
  if (dot < 0) return null;
  const id = token.slice(0, dot);
  const given = token.slice(dot + 1);
  if (!UUID_RE.test(id) || !SIGNATURE_RE.test(given)) return null;
  const expected = signature(id, secret);
  if (!expected) return null;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b) ? id : null;
}

/** The page people land on from the link in the email. */
export function buildWebinarUnsubscribeUrl(token: string, siteUrl: () => string = chatUrl): string {
  const base = siteUrl().replace(/\/+$/, "");
  return `${base}${WEBINAR_UNSUBSCRIBE_PAGE_PATH}?t=${encodeURIComponent(token)}`;
}

/** The one-click address for the List-Unsubscribe header (mail apps POST to it). */
export function buildWebinarUnsubscribeOneClickUrl(token: string, siteUrl: () => string = chatUrl): string {
  const base = siteUrl().replace(/\/+$/, "");
  return `${base}${WEBINAR_UNSUBSCRIBE_API_PATH}?t=${encodeURIComponent(token)}`;
}

export type WebinarUnsubscribeOutcome = "unsubscribed" | "already" | "not_found";

export interface WebinarUnsubscribeStore {
  /** Set unsubscribed_at if it is not set yet. Never clears it, never deletes. */
  markUnsubscribed(registrationId: string, nowIso: string): Promise<WebinarUnsubscribeOutcome>;
}

export function supabaseWebinarUnsubscribeStore(db: SupabaseClient): WebinarUnsubscribeStore {
  return {
    async markUnsubscribed(registrationId, nowIso) {
      const { data, error } = await db
        .from("webinar_registrations")
        .update({ unsubscribed_at: nowIso })
        .eq("id", registrationId)
        .is("unsubscribed_at", null)
        .select("id");
      if (error) throw new Error("unsubscribe_write_failed");
      if (Array.isArray(data) && data.length > 0) return "unsubscribed";
      const found = await db.from("webinar_registrations").select("id").eq("id", registrationId).maybeSingle();
      if (found.error) throw new Error("unsubscribe_read_failed");
      return found.data ? "already" : "not_found";
    },
  };
}

export type WebinarUnsubscribeReply = { status: 200 | 400 | 503; body: { ok: true } | { ok: false; error: "invalid_link" | "unavailable" } };

/** Check the token and record the unsubscribe. "Already" and "done" look the same to the person. */
export async function unsubscribeFromWebinarFollowups(
  token: unknown,
  deps: { store: WebinarUnsubscribeStore | null; secret?: string; now?: () => Date },
): Promise<WebinarUnsubscribeReply> {
  const registrationId = verifyWebinarUnsubscribeToken(token, deps.secret ?? process.env.SUPABASE_SERVICE_ROLE_KEY);
  if (!registrationId) return { status: 400, body: { ok: false, error: "invalid_link" } };
  if (!deps.store) return { status: 503, body: { ok: false, error: "unavailable" } };
  try {
    const outcome = await deps.store.markUnsubscribed(registrationId, (deps.now?.() ?? new Date()).toISOString());
    if (outcome === "not_found") return { status: 400, body: { ok: false, error: "invalid_link" } };
    return { status: 200, body: { ok: true } };
  } catch {
    return { status: 503, body: { ok: false, error: "unavailable" } };
  }
}
