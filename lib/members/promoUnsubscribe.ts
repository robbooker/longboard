import { createHmac, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Liz, 12-18: members can opt out of promotional emails (today: the Inner Circle P.S. in the club
 * welcome, Email 01). The link under the P.S. carries "<member_people id>.<signature>": an
 * HMAC-SHA256 of the id with a key derived from SUPABASE_SERVICE_ROLE_KEY and a fixed label (the
 * webinar unsubscribe's pattern, with its own label), so no email is in the address, no new secret
 * is needed, and nobody can make a link for someone else.
 *
 * Opting out only sets member_people.promo_opted_out_at (the first time; never cleared, never
 * deletes anything). Transactional emails (welcome, sign-in codes, Email 03) don't read it.
 */

const KEY_LABEL = "longboard-member-promo-unsubscribe-v1";
const SIGNED_PREFIX = "member-promo-unsubscribe:";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SIGNATURE_RE = /^[A-Za-z0-9_-]{43}$/;
export const PROMO_UNSUBSCRIBE_PAGE_PATH = "/members/unsubscribe";
export const PROMO_UNSUBSCRIBE_API_PATH = "/api/members/unsubscribe";

function signature(personId: string, secret: string | undefined): string | null {
  if (!secret) return null;
  const key = createHmac("sha256", secret).update(KEY_LABEL).digest();
  return createHmac("sha256", key).update(`${SIGNED_PREFIX}${personId}`).digest("base64url");
}

/** The token for one member, or null when the server secret is missing (then no P.S. is sent). */
export function promoUnsubscribeToken(personId: string, secret: string | undefined = process.env.SUPABASE_SERVICE_ROLE_KEY): string | null {
  const id = personId.trim().toLowerCase();
  if (!UUID_RE.test(id)) return null;
  const sig = signature(id, secret);
  return sig ? `${id}.${sig}` : null;
}

/** The member id a token was made for, or null for anything not made by us. */
export function verifyPromoUnsubscribeToken(token: unknown, secret: string | undefined = process.env.SUPABASE_SERVICE_ROLE_KEY): string | null {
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

const base = (siteUrl: string) => siteUrl.replace(/\/+$/, "");
/** The page people land on from the link in the email (opening it changes nothing). */
export const promoUnsubscribeUrl = (token: string, siteUrl: string) => `${base(siteUrl)}${PROMO_UNSUBSCRIBE_PAGE_PATH}?t=${encodeURIComponent(token)}`;
/** The one-click address for the List-Unsubscribe header (RFC 8058: mail apps POST to it). */
export const promoUnsubscribeOneClickUrl = (token: string, siteUrl: string) => `${base(siteUrl)}${PROMO_UNSUBSCRIBE_API_PATH}?t=${encodeURIComponent(token)}`;

export type PromoUnsubscribeOutcome = "unsubscribed" | "already" | "not_found";

export interface PromoUnsubscribeStore {
  /** Set promo_opted_out_at if it is not set yet. Never clears it, never deletes. */
  markOptedOut(personId: string, nowIso: string): Promise<PromoUnsubscribeOutcome>;
}

export function supabasePromoUnsubscribeStore(db: SupabaseClient): PromoUnsubscribeStore {
  return {
    async markOptedOut(personId, nowIso) {
      const { data, error } = await db
        .from("member_people")
        .update({ promo_opted_out_at: nowIso })
        .eq("id", personId)
        .is("promo_opted_out_at", null)
        .select("id");
      if (error) throw new Error("promo_unsubscribe_write_failed");
      if (Array.isArray(data) && data.length > 0) return "unsubscribed";
      const found = await db.from("member_people").select("id").eq("id", personId).maybeSingle();
      if (found.error) throw new Error("promo_unsubscribe_read_failed");
      return found.data ? "already" : "not_found";
    },
  };
}

export type PromoUnsubscribeReply = { status: 200 | 400 | 503; body: { ok: true } | { ok: false; error: "invalid_link" | "unavailable" } };

/** Check the token and record the opt-out. "Already" and "done" look the same to the person. */
export async function unsubscribeFromPromos(token: unknown, deps: { store: PromoUnsubscribeStore | null; secret?: string; now?: () => Date }): Promise<PromoUnsubscribeReply> {
  const personId = verifyPromoUnsubscribeToken(token, deps.secret ?? process.env.SUPABASE_SERVICE_ROLE_KEY);
  if (!personId) return { status: 400, body: { ok: false, error: "invalid_link" } };
  if (!deps.store) return { status: 503, body: { ok: false, error: "unavailable" } };
  try {
    const outcome = await deps.store.markOptedOut(personId, (deps.now?.() ?? new Date()).toISOString());
    if (outcome === "not_found") return { status: 400, body: { ok: false, error: "invalid_link" } };
    return { status: 200, body: { ok: true } };
  } catch {
    return { status: 503, body: { ok: false, error: "unavailable" } };
  }
}
