import { createHash, createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { canAccessChatRoom, type ChatEntitlements } from "@/lib/chatAccess";
import { clientIpFromHeaders } from "@/lib/clientIp";
import { accountCodeSignInEnabled } from "@/lib/accountCodeSignIn";
import { isLongboardEmail } from "@/lib/longboardEmail";
import { accessHasEntitlement, memberKeys } from "@/lib/memberAccess";
import { CODE_DIGITS, JOIN_DOORS, doorHasEntitlement, type JoinDoorKey } from "@/lib/members/doors";
import { memberReplyTo } from "@/lib/mail/replyTo";

/** Whether an already-signed-in browser already has access to this door's destination. */
export function doorHasSessionAccess(door: JoinDoorKey, access: ChatEntitlements): boolean {
  const rule = JOIN_DOORS[door].sessionAccess;
  return "room" in rule ? canAccessChatRoom(access, rule.room) : accessHasEntitlement(access, rule.entitlement);
}

/**
 * #384: the Booker Stock Club sign-up. The buyer proves the purchase email with an eight-digit code
 * we email them (no passwords anywhere), and gets a chat sign-in session like the ShortScout
 * sign-in's (the lb-chat-session cookie). Codes: 10 minutes, 5 tries each, 5 per email an hour;
 * only a hash is stored.
 */
export const CODE_TTL_MS = 10 * 60 * 1000;
export const CODE_MAX_ATTEMPTS = 5;
export const CODES_PER_HOUR = 5;
/** #549: durable per-IP and global hourly limits on open-door code emails (Postgres-backed). */
export const OPEN_DOOR_IP_PER_HOUR = 8;
export const OPEN_DOOR_GLOBAL_PER_HOUR = 2000; // a public webinar can bring several hundred sign-ins in a few minutes
/**
 * Per-address hourly limits on the sign-in door, every door. A member asks for one or two codes
 * and types one or two guesses, so none of these is reached in normal use. They share the open
 * door's durable store (claim_open_door_code_slot) under their own keys. A code belongs to an
 * email, not to a door, so code requests and code entries are counted per address across all
 * doors (naming another door buys no extra tries). Status lookups are counted per door, because
 * the club page's wait needs a larger allowance than the other doors.
 */
export const CODE_REQUESTS_IP_PER_HOUR = 10; // the closed doors together; each ask counts, sent or not
export const VERIFY_IP_PER_HOUR = 20; // all doors together; each code entry counts, right or wrong
export const STATUS_IP_PER_HOUR = 10; // email lookups on a door whose page never waits on them
// The club page asks every 2.5 seconds for up to 90 seconds while a purchase arrives (36 asks a wait).
export const STATUS_CHECKOUT_IP_PER_HOUR = 120;
export const CHECKOUT_SESSION_RE = /^cs_(test|live)_[A-Za-z0-9]{10,200}$/;

const OPEN_DOOR_IP_HMAC_LABEL = "longboard-open-door-ip-v1";

/**
 * Keyed HMAC-SHA256 of the client IP before sending to Postgres so raw IPs are never stored and
 * stored hashes cannot be reversed against the IPv4 space without the server secret. Derives its
 * key from SUPABASE_SERVICE_ROLE_KEY with a fixed domain label (same pattern as lib/chatRadioAccess.ts)
 * and fails closed (returns null) if the secret is missing.
 */
export function openDoorIpHash(
  headers: Pick<Headers, "get">,
  secret: string | undefined = process.env.SUPABASE_SERVICE_ROLE_KEY,
): string | null {
  if (!secret) return null;
  const key = createHmac("sha256", secret).update(OPEN_DOOR_IP_HMAC_LABEL).digest();
  return createHmac("sha256", key).update(clientIpFromHeaders(headers)).digest("hex");
}

export type OpenDoorSlotResult = "ok" | "ip_rate_limited" | "global_rate_limited" | "unavailable";

/** Claim one durable code-request slot for an open door (enforces both per-IP and global caps). */
export async function claimOpenDoorCodeSlot(
  db: SupabaseClient,
  door: JoinDoorKey,
  ipHash: string,
  limits: { ipLimit?: number; globalLimit?: number; windowSeconds?: number } = {},
): Promise<OpenDoorSlotResult> {
  const { data, error } = await db.rpc("claim_open_door_code_slot", {
    p_door: door,
    p_ip_hash: ipHash,
    p_ip_limit: limits.ipLimit ?? OPEN_DOOR_IP_PER_HOUR,
    p_global_limit: limits.globalLimit ?? OPEN_DOOR_GLOBAL_PER_HOUR,
    p_window_seconds: limits.windowSeconds ?? 3600,
  });
  if (error || typeof data !== "string") return "unavailable";
  if (data === "ok" || data === "ip_rate_limited" || data === "global_rate_limited") return data;
  return "unavailable";
}

export type JoinLimitKind = "code" | "verify" | "status";
const JOIN_LIMIT_NO_GLOBAL_CAP = 1_000_000_000; // these limits are per address only

/** The per-address hourly limit for one kind of request on one door. */
export function joinIpLimit(kind: JoinLimitKind, door: JoinDoorKey): number {
  if (kind === "code") return CODE_REQUESTS_IP_PER_HOUR;
  if (kind === "verify") return VERIFY_IP_PER_HOUR;
  return JOIN_DOORS[door].supportsCheckout ? STATUS_CHECKOUT_IP_PER_HOUR : STATUS_IP_PER_HOUR;
}

/** The limiter key: one for all doors for code requests and code entries, one per door for status lookups. */
export function joinLimitKey(kind: JoinLimitKind, door: JoinDoorKey): string {
  return kind === "status" ? `status-${door}` : `join-${kind}`;
}

/**
 * Claim one per-address slot for a code request, a code entry or a status lookup on a door. Same
 * store and same failure behaviour as the open door's limiter: "unavailable" when the server
 * secret is missing or the database cannot answer, and the caller then refuses the request.
 */
export async function claimJoinIpSlot(db: SupabaseClient, kind: JoinLimitKind, door: JoinDoorKey, headers: Pick<Headers, "get">): Promise<"ok" | "ip_rate_limited" | "unavailable"> {
  const ipHash = openDoorIpHash(headers);
  if (!ipHash) return "unavailable";
  const { data, error } = await db.rpc("claim_open_door_code_slot", {
    p_door: joinLimitKey(kind, door),
    p_ip_hash: ipHash,
    p_ip_limit: joinIpLimit(kind, door),
    p_global_limit: JOIN_LIMIT_NO_GLOBAL_CAP,
    p_window_seconds: 3600,
  });
  if (error || typeof data !== "string") return "unavailable";
  return data === "ok" || data === "ip_rate_limited" ? data : "unavailable";
}

const CODE_RE = new RegExp(`^\\d{${CODE_DIGITS}}$`);

export function newJoinCode() {
  return String(randomInt(0, 10 ** CODE_DIGITS)).padStart(CODE_DIGITS, "0");
}
export function joinCodeHash(id: string, code: string) {
  return createHash("sha256").update(`${id}:${code}`).digest("hex");
}
export function joinCodeMatches(id: string, code: unknown, hash: string) {
  if (typeof code !== "string" || !CODE_RE.test(code.trim())) return false;
  const a = Buffer.from(joinCodeHash(id, code.trim()), "hex");
  const b = Buffer.from(hash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

export type JoinStatus =
  | { status: "ready"; email?: string }
  | { status: "pending" }
  | { status: "inactive" }
  | { status: "longboard_account" }
  | { status: "account"; account?: string; id: string; email: string };

/** Internal only. Repeat after proof of email in case access changed since the send. */
export async function profileStatus(db: SupabaseClient, email: string, unified = false): Promise<JoinStatus> {
  const refused = { status: "longboard_account" } as const;
  if (!unified && !accountCodeSignInEnabled()) return await isLongboardEmail(db, email) ? refused : { status: "ready" };

  const profile = await db.from("profiles").select("id,email,role")
    .ilike("email", email.replace(/[\\%_]/g, (c) => `\\${c}`)).maybeSingle();
  if (profile.error) throw new Error("status_unavailable");
  if (!profile.data) return { status: "ready" };
  const { id, role } = profile.data;
  if (!id || role !== "user" || profile.data.email.toLowerCase() !== email) return refused;

  const [manager, account, person, auth] = await Promise.all([
    db.from("chat_member_managers").select("user_id").eq("user_id", id).maybeSingle(),
    db.from("chat_accounts").select("id").eq("longboard_user_id", id).maybeSingle(),
    db.from("member_people").select("chat_account_id").eq("email", email).maybeSingle(),
    db.auth.admin.getUserById(id),
  ]);
  if (manager.error || account.error || person.error || auth.error) throw new Error("status_unavailable");
  const user = auth.data.user;
  if ((unified && (!person.data || user?.deleted_at)) || manager.data || user?.id !== id || user.email?.toLowerCase() !== email ||
      (user.banned_until != null && !(Date.parse(user.banned_until) <= Date.now()))) return refused;
  // Check both the profile id and any linked chat identities, as in member management.
  const ids = [id, account.data?.id, person.data?.chat_account_id].filter(Boolean);
  const bots = await db.from("chat_bot_accounts").select("account_id").in("account_id", ids);
  if (bots.error || !Array.isArray(bots.data)) throw new Error("status_unavailable");
  return bots.data.length ? refused : { status: "account", id, email, ...(unified && {account: account.data?.id ?? id}) };
}

/** Whether this email (or checkout session) has access for this door yet. */
export async function joinStatus(db: SupabaseClient, by: { email?: string; sessionId?: string }, door: JoinDoorKey = "club"): Promise<JoinStatus> {
  let email = by.email ?? null;
  if (by.sessionId) {
    const { data, error } = await db
      .from("member_purchases")
      .select("person_id")
      .eq("stripe_checkout_session_id", by.sessionId)
      .maybeSingle();
    if (error) throw new Error("status_unavailable");
    if (!data) return { status: "pending" };
    const person = await db.from("member_people").select("email").eq("id", data.person_id).maybeSingle();
    if (person.error || !person.data) throw new Error("status_unavailable");
    email = person.data.email as string;
  }
  if (!email) return { status: "pending" };
  const { data, error } = await db.rpc("member_email_entitlements", { p_email: email });
  if (error) throw new Error("status_unavailable");
  if (!doorHasEntitlement(door, memberKeys(data))) return { status: by.sessionId ? "inactive" : "pending" };
  const profile = await profileStatus(db, email);
  if (profile.status !== "ready") return profile;
  // The email comes back only to the holder of the checkout session id, to fill in the form.
  return by.sessionId ? { status: "ready", email } : { status: "ready" };
}

// Moved unchanged to a shared file (the club's Monday reminders ask it too); passed on so the member code reads it here as before.
export { isLongboardEmail };

/** Make a code row; returns the code to email (and the row's id), or a reason it can't be sent now. */
export async function createJoinCode(db: SupabaseClient, email: string, now = new Date()): Promise<{ ok: true; code: string; id: string } | { ok: false; error: "too_many_codes" | "unavailable" }> {
  const since = new Date(now.getTime() - 60 * 60 * 1000).toISOString();
  const recent = await db.from("member_login_codes").select("id").eq("email", email).gt("created_at", since);
  if (recent.error || !Array.isArray(recent.data)) return { ok: false, error: "unavailable" };
  if ((recent.data ?? []).length >= CODES_PER_HOUR) return { ok: false, error: "too_many_codes" };
  const id = randomUUID();
  const code = newJoinCode();
  const { error } = await db.from("member_login_codes").insert({
    id,
    email,
    code_hash: joinCodeHash(id, code),
    expires_at: new Date(now.getTime() + CODE_TTL_MS).toISOString(),
  });
  return error ? { ok: false, error: "unavailable" } : { ok: true, code, id };
}

/**
 * The code's email definitely was not sent (sendJoinCodeEmail answered "failed"): take the unused
 * row away, so it does not count toward CODES_PER_HOUR (five failed sends in an email outage would
 * otherwise lock the address out for an hour after email is back). Never called when the send's
 * fate is unknown: that email may still arrive, so its code stays and counts. Only this one row,
 * and only while unused. The per-address limits
 * (claim_open_door_code_slot) were counted before the send and stay counted, sent or not. Never
 * throws: if the row cannot be removed it simply counts, as before.
 */
export async function forgetUnsentJoinCode(db: SupabaseClient, id: string): Promise<void> {
  try {
    await db.from("member_login_codes").delete().eq("id", id).is("consumed_at", null);
  } catch {
    // counted, as before
  }
}

/** Check a code against the newest live one for this email. Each try counts; a match is used up. */
export async function redeemJoinCode(db: SupabaseClient, email: string, code: unknown, now = new Date(), onUsed?: (id: string) => void): Promise<"ok" | "wrong_code" | "code_length" | "code_expired" | "too_many_attempts" | "unavailable"> {
  // Not eight digits (a code cut short, or a six-digit one from before codes grew): it can never
  // match, so say what a code looks like and leave the member's five tries alone.
  if (typeof code !== "string" || !CODE_RE.test(code.trim())) return "code_length";
  const { data, error } = await db
    .from("member_login_codes")
    .select("id,code_hash,attempts,expires_at")
    .eq("email", email)
    .is("consumed_at", null)
    .gt("expires_at", now.toISOString())
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) return "unavailable";
  const row = (data ?? [])[0] as { id: string; code_hash: string; attempts: number } | undefined;
  if (!row) return "code_expired";
  if (row.attempts >= CODE_MAX_ATTEMPTS) return "too_many_attempts";
  const counted = await db
    .from("member_login_codes")
    .update({ attempts: row.attempts + 1 })
    .eq("id", row.id)
    .eq("attempts", row.attempts)
    .is("consumed_at", null)
    .select("id");
  if (counted.error) return "unavailable";
  if (!(counted.data ?? []).length) return "wrong_code"; // a parallel try got there first
  if (!joinCodeMatches(row.id, code, row.code_hash)) return row.attempts + 1 >= CODE_MAX_ATTEMPTS ? "too_many_attempts" : "wrong_code";
  const used = await db
    .from("member_login_codes")
    .update({ consumed_at: now.toISOString() })
    .eq("id", row.id)
    .is("consumed_at", null)
    .select("id");
  if (used.error) return "unavailable";
  if (!used.data?.length) return "code_expired";
  onUsed?.(row.id);
  return "ok";
}

const escapeHtml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const accountMail = {
  codeEmailEyebrow: "Member sign-in",
  codeEmailTag: "account-sign-in",
  codeEmailSubject: (code: string) => `${code} is your sign-in code`,
  codeEmailText: (code: string) => `Your sign-in code is ${code}. It works for 10 minutes. If you didn't ask for it, you can ignore this email.`,
  codeEmailHtmlNote: undefined,
};

/** Build the code email payload for a door. */
export function buildJoinCodeEmail(code: string, door: JoinDoorKey | "account" = "club") {
  const config = door === "account" ? accountMail : JOIN_DOORS[door];
  const note = config.codeEmailHtmlNote ?? "It works for 10 minutes. If you didn't ask for it, you can ignore this email.";
  return {
    subject: config.codeEmailSubject(code),
    text: config.codeEmailText(code),
    html: `<div style="font-family:Georgia,serif;line-height:1.5;color:#17211f">
<p style="margin:0 0 12px;font-size:12px;letter-spacing:1.5px;text-transform:uppercase;color:#a8342e">${escapeHtml(config.codeEmailEyebrow)}</p>
<p style="margin:0 0 8px;font-size:16px">Your sign-in code:</p>
<p style="margin:0 0 18px;font-size:32px;font-weight:700;letter-spacing:6px">${escapeHtml(code)}</p>
<p style="margin:0;font-size:14px;color:#53605a">${escapeHtml(note)}</p></div>`,
    tags: [{ name: "kind", value: config.codeEmailTag }],
  };
}

/** "failed": it definitely did not go. "unknown": no answer came back, so it may still arrive. */
export type JoinCodeSend = "sent" | "failed" | "unknown";

/** Errors that mean the request never reached the provider (no address, refused, no route). */
const NEVER_SENT_CODES = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH"]);

function neverSent(error: unknown): boolean {
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
  return typeof cause?.code === "string" && NEVER_SENT_CODES.has(cause.code);
}

/**
 * The code email, through Resend (RESEND_API_KEY; from MEMBERS_FROM_EMAIL). "failed" only when it
 * is certain nothing was sent: email is not set up, the request could not be made, or the provider
 * answered with an error. A timeout or a lost answer is "unknown".
 */
export async function sendJoinCodeEmail(email: string, code: string, door: JoinDoorKey | "account" = "club"): Promise<JoinCodeSend> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.MEMBERS_FROM_EMAIL;
  if (!apiKey || !from) return "failed";
  let failure: unknown = null;
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from,
      to: [email],
      reply_to: [memberReplyTo()],
      ...buildJoinCodeEmail(code, door),
    }),
    signal: AbortSignal.timeout(8000),
  }).catch((error: unknown) => {
    failure = error;
    return null;
  });
  if (!response) return neverSent(failure) ? "failed" : "unknown";
  return response.ok ? "sent" : "failed";
}
