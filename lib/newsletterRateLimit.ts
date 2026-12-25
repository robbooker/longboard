import { createHmac } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { clientIpFromHeaders } from "@/lib/clientIp";

// A per-address hourly limit on the two public newsletter sign-up routes (/api/subscribe and
// /api/newsletter/subscribe). A reader signs up once, so the limit is never reached in normal use;
// it stops one address from adding emails in bulk. Same durable store as the sign-in door's limiter
// (claim_open_door_code_slot, kept in Postgres so it holds across server instances), under its own
// keys. Only a keyed hash of the address is stored, never the address itself.

export const NEWSLETTER_SIGNUPS_IP_PER_HOUR = 20;
const NEWSLETTER_NO_GLOBAL_CAP = 1_000_000_000; // per address only
const NEWSLETTER_IP_HMAC_LABEL = "longboard-newsletter-ip-v1";

/** Which list the sign-up goes to: the Kit form, or the site's own subscriber table. */
export type NewsletterList = "kit" | "site";
export type NewsletterSlotResult = "ok" | "ip_rate_limited" | "unavailable";

export function newsletterLimitKey(list: NewsletterList): string {
  return `newsletter-${list}`;
}

/** Keyed HMAC-SHA256 of the caller's address. Null when the server secret is missing. */
export function newsletterIpHash(headers: Pick<Headers, "get">, secret: string | undefined = process.env.SUPABASE_SERVICE_ROLE_KEY): string | null {
  if (!secret) return null;
  const key = createHmac("sha256", secret).update(NEWSLETTER_IP_HMAC_LABEL).digest();
  return createHmac("sha256", key).update(clientIpFromHeaders(headers)).digest("hex");
}

/** A server-only database client for the limiter, or null when the server is not configured. */
export function newsletterLimiterClient(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

/**
 * Claim one sign-up slot for the caller's address. "ip_rate_limited" when this address has used its
 * hour's allowance. "unavailable" when the limiter cannot answer (no server secret, or the database
 * did not reply): the caller then lets the sign-up through, so a limiter fault never blocks a reader.
 */
export async function claimNewsletterSlot(db: Pick<SupabaseClient, "rpc"> | null, list: NewsletterList, headers: Pick<Headers, "get">, secret: string | undefined = process.env.SUPABASE_SERVICE_ROLE_KEY): Promise<NewsletterSlotResult> {
  const ipHash = newsletterIpHash(headers, secret);
  if (!db || !ipHash) return "unavailable";
  try {
    const { data, error } = await db.rpc("claim_open_door_code_slot", {
      p_door: newsletterLimitKey(list),
      p_ip_hash: ipHash,
      p_ip_limit: NEWSLETTER_SIGNUPS_IP_PER_HOUR,
      p_global_limit: NEWSLETTER_NO_GLOBAL_CAP,
      p_window_seconds: 3600,
    });
    if (error || typeof data !== "string") return "unavailable";
    return data === "ok" || data === "ip_rate_limited" ? data : "unavailable";
  } catch {
    return "unavailable";
  }
}
