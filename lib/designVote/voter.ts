import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

// Who is voting. The vote is public, so a voter is not an account: it is a random id the server
// makes on a first visit and keeps in a cookie. The cookie holds the id and a signature, nothing
// about the person. The signature (keyed from the server secret, like the other keyed hashes here)
// means a script cannot make up ids of its own: only an id this server handed out is accepted.
//
// The cookie is httpOnly (page scripts cannot read it), Secure, SameSite=Lax, and is sent only to
// the vote's own routes.

export const DESIGN_VOTER_COOKIE = "lb-design-voter";
export const DESIGN_VOTER_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: "lax" as const,
  path: "/api/design-vote",
  maxAge: 180 * 24 * 60 * 60,
};

const LABEL = "longboard-design-vote-voter-v1";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function signature(voterId: string, secret: string): string {
  const key = createHmac("sha256", secret).update(LABEL).digest();
  return createHmac("sha256", key).update(voterId).digest("base64url");
}

/** A cookie value for this voter id. Null when the server secret is missing. */
export function voterCookieValue(voterId: string, secret: string | undefined = process.env.SUPABASE_SERVICE_ROLE_KEY): string | null {
  return secret ? `${voterId}.${signature(voterId, secret)}` : null;
}

/** The voter id in a cookie value, when this server signed it. Otherwise null. */
export function voterFromCookie(value: string | undefined, secret: string | undefined = process.env.SUPABASE_SERVICE_ROLE_KEY): string | null {
  if (!secret || typeof value !== "string" || value.length > 120) return null;
  const dot = value.indexOf(".");
  if (dot < 0) return null;
  const voterId = value.slice(0, dot);
  if (!UUID.test(voterId)) return null;
  const given = Buffer.from(value.slice(dot + 1));
  const expected = Buffer.from(signature(voterId, secret));
  return given.length === expected.length && timingSafeEqual(given, expected) ? voterId : null;
}

/** A brand-new voter: the id and its cookie value. Null when the server secret is missing. */
export function newVoter(secret: string | undefined = process.env.SUPABASE_SERVICE_ROLE_KEY): { voterId: string; cookie: string } | null {
  const voterId = randomUUID();
  const cookie = voterCookieValue(voterId, secret);
  return cookie ? { voterId, cookie } : null;
}

/** A keyed hash of a value (an address, a voter id) for the rate limiter, so neither is stored. */
export function designVoteLimitHash(kind: "ip" | "voter", value: string, secret: string | undefined = process.env.SUPABASE_SERVICE_ROLE_KEY): string | null {
  if (!secret) return null;
  const key = createHmac("sha256", secret).update(`longboard-design-vote-${kind}-v1`).digest();
  return createHmac("sha256", key).update(value).digest("hex");
}
