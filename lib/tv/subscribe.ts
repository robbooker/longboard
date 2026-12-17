// Rob Booker TV: email subscribers for new episodes (double opt-in). Server only.
//
// Sign-up (POST /api/tv/subscribe): one email address. Every well-formed address gets the same
// answer, on the same fast path, whether it is new, pending, already confirmed or unsubscribed: the
// confirm email is sent after the answer has gone (the route hands it to next/server's after()),
// so neither the answer nor its timing tells anyone who is subscribed. A confirm email goes to a
// new, pending or unsubscribed address at most once per 10 minutes and 3 times per 24 hours per
// address, and 300 an hour in all (counted in SQL, see tv_subscribe_request); a confirmed address
// is never emailed by a sign-up.
// The confirm link opens a page (/confirm, /tv/confirm on other hosts) with one button that posts
// to /api/tv/subscribe/confirm, so mail scanners that open links confirm nobody. Its random token
// is never stored, only its sha256, and it works for 7 days. Every TV email carries an unsubscribe
// link (a page with one button, the same way) and List-Unsubscribe headers for mail apps'
// one-click unsubscribe (POST /api/tv/subscribe/unsubscribe).
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { normalizeEmail } from "@/lib/memberAccess";
import { chatUrl, resendMailer, type Mail, type Mailer } from "@/lib/members/welcome";
import { isTvHost, tvAudience, tvHref, TV_BASE_PATH, TV_ORIGIN } from "@/lib/tv/host";
import { createWebinarRateLimiter, type WebinarRateLimiter } from "@/lib/webinar/rateLimit";
import { escapeHtml, renderWebinarEmailHtml, WEBINAR_EMAIL_FROM_NAME } from "@/lib/webinar/register";

export const TV_CONFIRM_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const TV_CONFIRM_RESEND_COOLDOWN_MS = 10 * 60 * 1000;
/** Confirm emails to one address per 24 hours. */
export const TV_CONFIRM_DAILY_LIMIT = 3;
/** Confirm emails across all addresses, per hour (a flood from many addresses stops here). */
export const TV_MAX_CONFIRM_EMAILS_PER_HOUR = 300;
export const TV_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export const TV_SUBSCRIBE_SOURCES = ["home", "series", "episode"] as const;
export type TvSubscribeSource = (typeof TV_SUBSCRIBE_SOURCES)[number];
export const TV_SUBSCRIBE_HONEYPOT = "tv_hp";
export const TV_MAIL_TAG_CONFIRM = "tv_confirm";
export const TV_MAIL_TAG_EPISODE = "tv_new_episode";
export const TV_MAIL_NOTE = "Rob Booker TV is for education only, not investment advice.";
export const TV_CONFIRM_API_PATH = "/api/tv/subscribe/confirm";
export const TV_UNSUBSCRIBE_API_PATH = "/api/tv/subscribe/unsubscribe";

/** Sign-ups: 5 per 10 minutes per address (IP), 3 per 10 minutes per email. In memory, per server. */
export const tvSubscribeLimiter = createWebinarRateLimiter({ windowMs: 10 * 60 * 1000, ipLimit: 5, emailLimit: 3 });

// ---- Tokens ----

export const newTvConfirmToken = (): string => randomBytes(32).toString("base64url");
export const tvTokenHash = (token: string): string => createHash("sha256").update(token).digest("hex");
export const validTvToken = (token: unknown): token is string => typeof token === "string" && TV_TOKEN_RE.test(token);

const UNSUBSCRIBE_KEY_LABEL = "longboard-tv-unsubscribe-v1";

/**
 * The secret behind unsubscribe tokens: TV_UNSUBSCRIBE_SECRET when set, else
 * SUPABASE_SERVICE_ROLE_KEY. Changing it makes the links in emails already sent stop working (the
 * next email fixes the stored hash).
 */
export function tvUnsubscribeSecret(env: Readonly<Record<string, string | undefined>> = process.env): string | undefined {
  return env.TV_UNSUBSCRIBE_SECRET?.trim() || env.SUPABASE_SERVICE_ROLE_KEY || undefined;
}

/**
 * A subscriber's unsubscribe token: a keyed HMAC of the row id (key from the secret above and a
 * fixed label, the same pattern as lib/webinar/unsubscribe.ts), so every email can carry the same
 * link without the token being stored. The database keeps only its sha256 to find the row.
 * Null without a secret.
 */
export function tvUnsubscribeToken(subscriberId: string, secret: string | undefined = tvUnsubscribeSecret()): string | null {
  if (!secret) return null;
  const key = createHmac("sha256", secret).update(UNSUBSCRIBE_KEY_LABEL).digest();
  return createHmac("sha256", key).update(`tv-unsubscribe:${subscriberId.toLowerCase()}`).digest("base64url");
}

// ---- Links ----

export type TvMailSite = { origin: string; onTvHost: boolean };

/**
 * Where links in TV emails point. TV_SITE_URL (an http(s) address, for previews) wins; otherwise the
 * TV's own domain when the TV is public, and the chat's /tv when it is for members only.
 */
export function tvMailSite(env: Readonly<Record<string, string | undefined>> = process.env): TvMailSite {
  const configured = (env.TV_SITE_URL ?? "").trim();
  if (configured) {
    try {
      const url = new URL(configured);
      if (url.protocol === "https:" || url.protocol === "http:") return { origin: url.origin, onTvHost: isTvHost(url.hostname) };
    } catch {
      // Not an address: fall through to the usual one.
    }
  }
  if (tvAudience(env) === "public") return { origin: TV_ORIGIN, onTvHost: true };
  return { origin: chatUrl(), onTvHost: false };
}

export const tvUnsubscribePagePath = (onTvHost: boolean): string => (onTvHost ? "/unsubscribe" : `${TV_BASE_PATH}/unsubscribe`);
export const tvConfirmPagePath = (onTvHost: boolean): string => (onTvHost ? "/confirm" : `${TV_BASE_PATH}/confirm`);
export const tvConfirmUrl = (site: TvMailSite, token: string): string => `${site.origin}${tvConfirmPagePath(site.onTvHost)}?t=${encodeURIComponent(token)}`;
export const tvUnsubscribeUrl = (site: TvMailSite, token: string): string => `${site.origin}${tvUnsubscribePagePath(site.onTvHost)}?t=${encodeURIComponent(token)}`;
export const tvUnsubscribeOneClickUrl = (site: TvMailSite, token: string): string => `${site.origin}${TV_UNSUBSCRIBE_API_PATH}?t=${encodeURIComponent(token)}`;
export const tvSiteUrl = (site: TvMailSite, slug?: string | null): string => `${site.origin}${tvHref(site.onTvHost, slug)}`;

/** The List-Unsubscribe headers every TV email carries. */
export function tvUnsubscribeHeaders(site: TvMailSite, token: string): Record<string, string> {
  return { "List-Unsubscribe": `<${tvUnsubscribeOneClickUrl(site, token)}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };
}

/** The small print at the bottom of every TV email: why they got it, and the unsubscribe link. */
export function tvMailFooter(why: string, unsubscribeUrl: string): { html: string; text: string } {
  return {
    html: `<p style="margin:10px 0 0;font-size:11px;line-height:1.55;color:#4b5651;font-family:Helvetica,Arial,sans-serif">${escapeHtml(why)} <a href="${escapeHtml(unsubscribeUrl)}" style="color:#4b5651">Unsubscribe</a></p>`,
    text: `${why} Unsubscribe: ${unsubscribeUrl}`,
  };
}

const paragraph = (text: string, bottom = 12) =>
  `<p style="margin:0 0 ${bottom}px;font-size:16px;line-height:1.6;font-family:Helvetica,Arial,sans-serif">${escapeHtml(text)}</p>`;

// ---- The confirm email ----

export const TV_CONFIRM_SUBJECT = "Confirm your Rob Booker TV emails";

export function buildTvConfirmEmail(site: TvMailSite, confirmToken: string, unsubscribeToken: string): Omit<Mail, "to"> {
  const confirmUrl = tvConfirmUrl(site, confirmToken);
  const unsubscribeUrl = tvUnsubscribeUrl(site, unsubscribeToken);
  const body = [
    "Thanks for signing up for Rob Booker TV.",
    "Tap the button, then Confirm on the page it opens, and I'll email you each time a new episode comes out.",
  ];
  const after = "If you didn't ask for this, just ignore this email and you won't hear from us. The link works for 7 days.";
  const footer = tvMailFooter("You're getting this because someone entered this address on Rob Booker TV.", unsubscribeUrl);
  const html = renderWebinarEmailHtml({
    title: "Rob Booker TV",
    firstName: "",
    greeting: "",
    preheader: "One tap and you'll hear about every new episode.",
    bodyHtml: body.map((p, i) => paragraph(p, i === body.length - 1 ? 20 : 12)).join("\n"),
    buttonUrl: confirmUrl,
    buttonLabel: "Confirm my email",
    calendar: null,
    afterButtonHtml: paragraph(after, 12),
    signOff: "Rob",
    style: "note",
    noteRiskText: TV_MAIL_NOTE,
    footerHtml: footer.html,
  });
  const text = [...body.flatMap((p, i) => (i === 0 ? [p] : ["", p])), "", `Confirm my email: ${confirmUrl}`, "", after, "", "Rob", "", TV_MAIL_NOTE, "", footer.text].join("\n");
  return {
    subject: TV_CONFIRM_SUBJECT,
    text,
    html,
    tag: TV_MAIL_TAG_CONFIRM,
    fromName: WEBINAR_EMAIL_FROM_NAME,
    headers: tvUnsubscribeHeaders(site, unsubscribeToken),
  };
}

// ---- Store ----

export type TvSubscribeReason = "confirmed" | "cooldown" | "daily_limit" | "hourly_cap";
export type TvSubscribeClaim = {
  id: string;
  send: boolean;
  reason: TvSubscribeReason | null;
  sendId: number | null;
  sentAt: string | null;
  previousSentAt: string | null;
  previousHash: string | null;
  previousStatus: "pending" | "unsubscribed" | null;
  unsubscribeTokenHash: string | null;
};
export type TvConfirmOutcome = "confirmed" | "expired" | "invalid";
export type TvUnsubscribeOutcome = "unsubscribed" | "already" | "not_found";

/** What the subscriber flows read and write. Supabase (service role) in the app, memory in tests. */
export interface TvSubscriberStore {
  /** Make the row if new, and claim a confirm email if one may go now (see tv_subscribe_request). */
  request(input: { email: string; source: TvSubscribeSource; newId: string; unsubscribeHash: string; confirmHash: string; cooldownMs: number; dailyLimit: number; hourlyCap: number }): Promise<TvSubscribeClaim>;
  /** The confirm email failed: put the earlier token, time and status back, and un-log the send. */
  release(claim: TvSubscribeClaim): Promise<void>;
  setUnsubscribeHash(id: string, hash: string): Promise<void>;
  confirm(confirmHash: string, ttlMs: number): Promise<TvConfirmOutcome>;
  unsubscribe(unsubscribeHash: string): Promise<TvUnsubscribeOutcome>;
}

const seconds = (ms: number) => Math.max(0, Math.round(ms / 1000));

export function supabaseTvSubscriberStore(db: SupabaseClient): TvSubscriberStore {
  return {
    async request(input) {
      const { data, error } = await db.rpc("tv_subscribe_request", {
        p_email: input.email,
        p_source: input.source,
        p_new_id: input.newId,
        p_unsubscribe_hash: input.unsubscribeHash,
        p_confirm_hash: input.confirmHash,
        p_cooldown_seconds: seconds(input.cooldownMs),
        p_daily_limit: input.dailyLimit,
        p_hourly_cap: input.hourlyCap,
      });
      if (error || !data || typeof data !== "object") throw new Error("tv_subscribe_request_failed");
      const row = data as Record<string, unknown>;
      if (typeof row.id !== "string") throw new Error("tv_subscribe_request_failed");
      const text = (value: unknown) => (typeof value === "string" ? value : null);
      const reason = ["confirmed", "cooldown", "daily_limit", "hourly_cap"].find((r) => r === row.reason) as TvSubscribeReason | undefined;
      return {
        id: row.id,
        send: row.send === true,
        reason: reason ?? null,
        sendId: typeof row.send_id === "number" ? row.send_id : typeof row.send_id === "string" && /^\d+$/.test(row.send_id) ? Number(row.send_id) : null,
        sentAt: text(row.sent_at),
        previousSentAt: text(row.previous_sent_at),
        previousHash: text(row.previous_hash),
        previousStatus: row.previous_status === "pending" || row.previous_status === "unsubscribed" ? row.previous_status : null,
        unsubscribeTokenHash: text(row.unsubscribe_token_hash),
      };
    },
    async release(claim) {
      const { error } = await db.rpc("tv_subscribe_release", {
        p_id: claim.id,
        p_send_id: claim.sendId,
        p_sent_at: claim.sentAt,
        p_previous_sent_at: claim.previousSentAt,
        p_previous_hash: claim.previousHash,
        p_previous_status: claim.previousStatus,
      });
      if (error) throw new Error("tv_subscribe_release_failed");
    },
    async setUnsubscribeHash(id, hash) {
      const { error } = await db.from("tv_subscribers").update({ unsubscribe_token_hash: hash, updated_at: new Date().toISOString() }).eq("id", id);
      if (error) throw new Error("tv_subscribe_hash_failed");
    },
    async confirm(confirmHash, ttlMs) {
      const { data, error } = await db.rpc("tv_subscribe_confirm", { p_confirm_hash: confirmHash, p_ttl_seconds: seconds(ttlMs) });
      if (error) throw new Error("tv_subscribe_confirm_failed");
      return data === "confirmed" || data === "expired" ? data : "invalid";
    },
    async unsubscribe(unsubscribeHash) {
      const { data, error } = await db.rpc("tv_unsubscribe", { p_unsubscribe_hash: unsubscribeHash });
      if (error) throw new Error("tv_unsubscribe_failed");
      return data === "unsubscribed" || data === "already" ? data : "not_found";
    },
  };
}

// ---- Sign-up ----

export type TvSubscribeReply = { status: 200 | 400 | 429 | 503; body: { ok: true } | { ok: false; error: "invalid_body" | "invalid_email" | "rate_limited" | "unavailable"; message: string } };

export const TV_SUBSCRIBE_OK: TvSubscribeReply = { status: 200, body: { ok: true } };

export type TvSubscribeDeps = {
  store: TvSubscriberStore | null;
  /**
   * Runs work after the answer has gone (the route passes next/server's after()), so every
   * well-formed sign-up is answered just as fast whether or not an email goes.
   */
  defer: (task: () => Promise<void>) => void;
  mailer?: Mailer;
  limiter?: WebinarRateLimiter;
  site?: TvMailSite;
  secret?: string;
  newId?: () => string;
  maxEmailsPerHour?: number;
  dailyLimit?: number;
};

export function parseTvSubscribeSource(value: unknown): TvSubscribeSource {
  return TV_SUBSCRIBE_SOURCES.find((source) => source === value) ?? "home";
}

/**
 * Validate, rate-limit and store; the confirm email (when one may go) is sent later, through
 * deps.defer. A well-formed address always gets TV_SUBSCRIBE_OK, whatever happened behind it (new,
 * pending, confirmed, unsubscribed, a limit reached, the mail failing later), so the answer never
 * says whether an address is subscribed.
 */
export async function subscribeToTv(rawBody: unknown, clientIp: string, deps: TvSubscribeDeps): Promise<TvSubscribeReply> {
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody))
    return { status: 400, body: { ok: false, error: "invalid_body", message: "Something went wrong. Please try again." } };
  const payload = rawBody as Record<string, unknown>;
  const email = normalizeEmail(payload.email);
  if (!email) return { status: 400, body: { ok: false, error: "invalid_email", message: "Please enter a valid email address." } };
  // The hidden field only a robot fills in: the same answer, nothing stored or sent.
  const honeypot = payload[TV_SUBSCRIBE_HONEYPOT];
  if (typeof honeypot === "string" && honeypot.trim()) return TV_SUBSCRIBE_OK;

  const limiter = deps.limiter ?? tvSubscribeLimiter;
  if (!limiter.checkAndConsume(clientIp, email).ok)
    return { status: 429, body: { ok: false, error: "rate_limited", message: "Too many tries. Please wait a few minutes and try again." } };

  const unavailable: TvSubscribeReply = { status: 503, body: { ok: false, error: "unavailable", message: "Something went wrong. Please try again." } };
  const secret = deps.secret ?? tvUnsubscribeSecret();
  if (!deps.store || !secret) return unavailable;
  const store = deps.store;

  const newId = deps.newId?.() ?? randomUUID();
  const confirmToken = newTvConfirmToken();
  let claim: TvSubscribeClaim;
  try {
    claim = await store.request({
      email,
      source: parseTvSubscribeSource(payload.source),
      newId,
      unsubscribeHash: tvTokenHash(tvUnsubscribeToken(newId, secret) ?? ""),
      confirmHash: tvTokenHash(confirmToken),
      cooldownMs: TV_CONFIRM_RESEND_COOLDOWN_MS,
      dailyLimit: deps.dailyLimit ?? TV_CONFIRM_DAILY_LIMIT,
      hourlyCap: deps.maxEmailsPerHour ?? TV_MAX_CONFIRM_EMAILS_PER_HOUR,
    });
  } catch {
    return unavailable;
  }
  if (!claim.send || !claim.sentAt) return TV_SUBSCRIBE_OK;

  const site = deps.site ?? tvMailSite();
  const mailer = deps.mailer ?? resendMailer;
  deps.defer(async () => {
    const unsubscribeToken = tvUnsubscribeToken(claim.id, secret);
    let sent = false;
    if (unsubscribeToken) {
      // The secret changed since this row was made: keep its stored hash in step with the link we send.
      if (claim.unsubscribeTokenHash !== tvTokenHash(unsubscribeToken)) await store.setUnsubscribeHash(claim.id, tvTokenHash(unsubscribeToken)).catch(() => {});
      const mail = buildTvConfirmEmail(site, confirmToken, unsubscribeToken);
      sent = (await mailer({ to: email, ...mail }).catch(() => ({ ok: false }))).ok;
    }
    // Not sent: the earlier link keeps working and this try counts against no limit.
    if (!sent) await store.release(claim).catch(() => {});
  });
  return TV_SUBSCRIBE_OK;
}

// ---- Confirm and unsubscribe ----

export type TvConfirmResult = TvConfirmOutcome | "unavailable";

export async function confirmTvSubscription(token: unknown, deps: { store: TvSubscriberStore | null }): Promise<TvConfirmResult> {
  if (!validTvToken(token)) return "invalid";
  if (!deps.store) return "unavailable";
  try {
    return await deps.store.confirm(tvTokenHash(token), TV_CONFIRM_TTL_MS);
  } catch {
    return "unavailable";
  }
}

export type TvUnsubscribeReply = { status: 200 | 400 | 503; body: { ok: true } | { ok: false; error: "invalid_link" | "unavailable" } };

/** "Already unsubscribed" and "done" look the same to the person. */
export async function unsubscribeFromTv(token: unknown, deps: { store: TvSubscriberStore | null }): Promise<TvUnsubscribeReply> {
  if (!validTvToken(token)) return { status: 400, body: { ok: false, error: "invalid_link" } };
  if (!deps.store) return { status: 503, body: { ok: false, error: "unavailable" } };
  try {
    const outcome = await deps.store.unsubscribe(tvTokenHash(token));
    return outcome === "not_found" ? { status: 400, body: { ok: false, error: "invalid_link" } } : { status: 200, body: { ok: true } };
  } catch {
    return { status: 503, body: { ok: false, error: "unavailable" } };
  }
}
