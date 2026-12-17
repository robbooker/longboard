import type { SupabaseClient } from "@supabase/supabase-js";
import { normalizeEmail } from "@/lib/memberAccess";
import { buildWebinarCalendarLinks, type WebinarCalendarLinks } from "@/lib/webinar/calendarLinks";
import { chatUrl, resendMailer, type Mail, type Mailer } from "@/lib/members/welcome";
import { defaultWebinarRateLimiter, type WebinarRateLimiter } from "@/lib/webinar/rateLimit";
import {
  BRIEFING_ENDED_MESSAGE,
  SECOND_PAYCHECK_WEBINAR,
  TIME_TBA_LABEL,
  hasBriefingClosed,
  type WebinarConfig,
} from "@/lib/webinar/secondPaycheck";
import { hasPremiereStarted } from "@/lib/webinar/watch";


/** Liz 12-16: briefing emails (confirmation, reminders, follow-ups) come from "Rob Booker"; the club welcome stays "Booker Stock Club". */
export const WEBINAR_EMAIL_FROM_NAME = "Rob Booker";
export const MAX_FIRST_NAME_LEN = 60;
export const MAX_TRACKING_LEN = 200;
export const MAX_CONFIRMATION_EMAILS_PER_HOUR = 500;
export const CONFIRMATION_RESEND_COOLDOWN_MS = 10 * 60 * 1000;

export const WEBINAR_EMAIL_RISK_LINE =
  "Standard Risk Disclosure: Trading micro-cap and small-cap stocks involves substantial risk of loss and is not suitable for every investor.";

/** The risk line without its label, for the personal-note follow-ups (Liz, 12-16). */
export const WEBINAR_EMAIL_RISK_TEXT = WEBINAR_EMAIL_RISK_LINE.replace(/^Standard Risk Disclosure:\s*/, "");

const CONTROL_OR_LINE_BREAK_RE = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/;
const ALLOWED_FIRST_NAME_RE = /^[\p{L}\p{M} .'\u2019-]+$/u;
const HAS_LETTER_RE = /\p{L}/u;
const URL_LIKE_RE = /(?:https?:\/\/|www\.|\b[a-z0-9-]+\.[a-z]{2,}\b)/i;

export interface RegistrationTracking {
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  utm_content: string | null;
  utm_term: string | null;
  referrer: string | null;
}

export interface UpsertRegistrationInput extends RegistrationTracking {
  webinarSlug: string;
  firstName: string;
  email: string;
  flagged: boolean;
}

export interface SavedRegistration {
  id: string;
  watchToken: string;
  confirmationSentAt: string | null;
  flagged: boolean;
}

export interface ClaimConfirmationOptions {
  previousSentAt: string | null;
  resendCutoffIso?: string;
}

export interface WebinarRegistrationStore {
  upsertRegistration(input: UpsertRegistrationInput): Promise<SavedRegistration>;
  countConfirmationsSentSince(webinarSlug: string, sinceIso: string): Promise<number>;
  claimConfirmationSend(
    id: string,
    claimedAtIso: string,
    options?: ClaimConfirmationOptions,
  ): Promise<boolean>;
  releaseConfirmationClaim(
    id: string,
    previousSentAt?: string | null,
    claimedAtIso?: string,
  ): Promise<void>;
}

export type RegisterReply =
  | {
      status: 200;
      body: { ok: true; emailed: boolean; watchPath: string; onDemand: boolean };
      /** Internal only: route sets httpOnly cookie from this and never returns it in JSON. */
      watchToken?: string;
    }
  | { status: 400 | 409 | 410 | 429 | 503; body: { ok: false; error: string; message: string } };

/** The reply for a sign-up after the briefing has closed: nothing is stored and no email is sent. */
export const BRIEFING_ENDED_REPLY = {
  status: 410,
  body: { ok: false, error: "briefing_ended", message: BRIEFING_ENDED_MESSAGE },
} as const satisfies RegisterReply;

export type RegisterDeps = {
  config?: WebinarConfig;
  store: WebinarRegistrationStore;
  rateLimiter?: WebinarRateLimiter;
  mailer?: Mailer;
  siteUrl?: () => string;
  now?: () => Date;
  maxEmailsPerHour?: number;
  resendCooldownMs?: number;
};

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Strip lone surrogates and C0/DEL/C1 control characters, trim, and slice by Unicode code points.
 */
export function sanitizeCodePoints(value: string, maxCodePoints = MAX_TRACKING_LEN): string {
  const cleaned: string[] = [];
  for (const ch of Array.from(value)) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) continue;
    if ((cp >= 0xd800 && cp <= 0xdfff) || cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f)) {
      continue;
    }
    cleaned.push(ch);
  }
  const trimmed = cleaned.join("").trim();
  return Array.from(trimmed).slice(0, maxCodePoints).join("");
}

/**
 * Validate and normalize a webinar registrant's first name:
 * - rejects control characters / newlines / lone surrogates
 * - trims and collapses inner spaces
 * - accepts only Unicode letters & combining marks, spaces, '.', '\'', '’', '-'
 * - rejects URL-like strings
 * - 1–60 characters
 */
export function parseWebinarFirstName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (CONTROL_OR_LINE_BREAK_RE.test(value)) return null;
  for (const ch of Array.from(value)) {
    const cp = ch.codePointAt(0);
    if (cp !== undefined && cp >= 0xd800 && cp <= 0xdfff) return null;
  }
  const normalized = value.trim().replace(/ +/g, " ");
  const len = Array.from(normalized).length;
  if (len < 1 || len > MAX_FIRST_NAME_LEN) return null;
  if (!ALLOWED_FIRST_NAME_RE.test(normalized)) return null;
  if (!HAS_LETTER_RE.test(normalized)) return null;
  if (URL_LIKE_RE.test(normalized)) return null;
  return normalized;
}

function sanitizeTrackingValue(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = sanitizeCodePoints(value, MAX_TRACKING_LEN);
  return cleaned || null;
}

/** Store only origin + pathname of an http(s) referrer (never query string or fragment). */
export function sanitizeReferrer(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const preCleaned = sanitizeCodePoints(value, 2048);
  if (!preCleaned) return null;
  try {
    const parsed = new URL(preCleaned);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const stripped = sanitizeCodePoints(`${parsed.origin}${parsed.pathname}`, MAX_TRACKING_LEN);
    return stripped || null;
  } catch {
    return null;
  }
}

export function extractTracking(payload: Record<string, unknown>): RegistrationTracking {
  return {
    utm_source: sanitizeTrackingValue(payload.utm_source),
    utm_medium: sanitizeTrackingValue(payload.utm_medium),
    utm_campaign: sanitizeTrackingValue(payload.utm_campaign),
    utm_content: sanitizeTrackingValue(payload.utm_content),
    utm_term: sanitizeTrackingValue(payload.utm_term),
    referrer: sanitizeReferrer(payload.referrer),
  };
}

export function buildWebinarWatchUrl(
  config: Pick<WebinarConfig, "watchPath">,
  siteUrl: () => string = chatUrl,
): string {
  const base = siteUrl().replace(/\/+$/, "");
  const path = config.watchPath.startsWith("/") ? config.watchPath : `/${config.watchPath}`;
  return `${base}${path}`;
}

/**
 * The person's own briefing link. With `emailKey` (a follow-up's key, lower case letters, digits
 * and _), the link says which email it came from ("?e=<key>"), so opening the page from it counts
 * as a click on that email (app/webinar/w/[token]/route.ts). Without it the link is unchanged.
 */
export function buildWebinarTokenUrl(token: string, siteUrl: () => string = chatUrl, emailKey?: string): string {
  const base = siteUrl().replace(/\/+$/, "");
  const tag = emailKey && /^[a-z0-9_]{1,60}$/.test(emailKey) ? `?e=${emailKey}` : "";
  return `${base}/webinar/w/${encodeURIComponent(token)}${tag}`;
}

export interface WebinarEmailShellInput {
  title: string;
  firstName: string;
  bodyHtml: string;
  buttonUrl: string;
  buttonLabel?: string;
  calendar?: WebinarCalendarLinks | null;
  /** Inbox preview text, rendered as a hidden preheader at the top of the body. */
  preheader?: string;
  /** Greeting line (plain text, escaped here). Defaults to "Hi <first name>,"; "" leaves the line out. */
  greeting?: string;
  /** Show the fourth "Other" calendar link (same file as Apple). Defaults to true. */
  calendarShowOther?: boolean;
  /** Ready-made HTML paragraphs placed after the button and calendar line. */
  afterButtonHtml?: string;
  /** Sign-off (plain text, escaped here; "\n" starts a new line) placed just above the risk line. */
  signOff?: string;
  /** Ready-made HTML placed under the risk line (the follow-ups' unsubscribe line). */
  footerHtml?: string;
  /**
   * "note": a personal email from Rob (the follow-ups). No kicker or title heading, a little
   * less side padding for phones, and the risk line without its label in small italics.
   */
  style?: "note";
  /** "note" style only: the small italic line above the footer (default: the webinar risk line). */
  noteRiskText?: string;
}

/** Zero-width non-joiner + no-break space pairs that pad the preheader so body text stays out of the inbox preview. */
const PREHEADER_PADDING = "&zwnj;&nbsp;".repeat(90);

export function renderWebinarPreheaderHtml(preheader: string | undefined): string {
  if (!preheader) return "";
  return `<span style="display:none !important;visibility:hidden;mso-hide:all;font-size:1px;line-height:1px;color:#fff4e8;max-height:0;max-width:0;opacity:0;overflow:hidden">${escapeHtml(preheader)}${PREHEADER_PADDING}</span>`;
}

export function renderWebinarCalendarHtml(calendar: WebinarCalendarLinks | null, showOther = true): string {
  if (!calendar) return "";
  const calLink = (href: string, label: string) =>
    `<a href="${escapeHtml(href)}" style="color:#9b2c26">${label}</a>`;
  const other = showOther ? ` · ${calLink(calendar.file, "Other")}` : "";
  return `<p style="margin:0 0 22px;font-size:15px;line-height:1.6;font-family:Helvetica,Arial,sans-serif">Add it to your calendar: ${calLink(calendar.file, "Apple")} · ${calLink(calendar.google, "Google")} · ${calLink(calendar.outlook, "Outlook")}${other}</p>`;
}

export function renderWebinarCalendarTextLines(calendar: WebinarCalendarLinks | null): string[] {
  if (!calendar) return [];
  return [
    "",
    `Add it to your calendar (Apple, Outlook and others): ${calendar.file}`,
    `Google Calendar: ${calendar.google}`,
  ];
}

export function renderWebinarEmailHtml(input: WebinarEmailShellInput): string {
  const buttonLabel = input.buttonLabel ?? "Open your briefing page";
  const calendarHtml = renderWebinarCalendarHtml(input.calendar ?? null, input.calendarShowOther ?? true);
  // Every optional part renders as "" when not given, so the sign-up confirmation stays byte-identical.
  const preheaderHtml = renderWebinarPreheaderHtml(input.preheader);
  const greeting = input.greeting ?? `Hi ${input.firstName},`;
  // An empty greeting ("") leaves the greeting line out (Liz's follow-ups open straight into the text).
  const greetingHtml =
    greeting === ""
      ? ""
      : `<p style="margin:0 0 14px;font-size:16px;line-height:1.6;font-family:Helvetica,Arial,sans-serif">${escapeHtml(greeting)}</p>\n`;
  const afterButtonHtml = input.afterButtonHtml ? `${input.afterButtonHtml}\n` : "";
  // A sign-off on several lines ("I love the heck out of you,\nRob") keeps its line breaks.
  const signOffHtml = input.signOff
    ? `<p style="margin:0 0 22px;font-size:16px;line-height:1.6;font-family:Helvetica,Arial,sans-serif">${input.signOff.split("\n").map(escapeHtml).join("<br>")}</p>\n`
    : "";
  const footerHtml = input.footerHtml ? `\n${input.footerHtml}` : "";
  if (input.style === "note") {
    return `<!doctype html><html><body style="margin:0;padding:0;background:#fff4e8">${preheaderHtml}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#fff4e8;padding:24px 8px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:540px;background:#fffaf3;border:1px solid #dbc4b4;border-radius:4px">
<tr><td style="padding:28px 24px 22px;font-family:Georgia,serif;color:#17211f">
${greetingHtml}${input.bodyHtml}
<p style="margin:0 0 22px;font-family:Helvetica,Arial,sans-serif"><a href="${escapeHtml(input.buttonUrl)}" style="display:inline-block;padding:12px 22px;background:#ff6a13;color:#1a0f05;font-size:16px;font-weight:700;text-decoration:none;border-radius:8px">${escapeHtml(buttonLabel)}</a></p>
${calendarHtml}${afterButtonHtml}${signOffHtml}<p style="margin:0;padding-top:16px;border-top:1px solid #dbc4b4;font-size:11px;line-height:1.55;font-style:italic;color:#4b5651;font-family:Helvetica,Arial,sans-serif">${escapeHtml(input.noteRiskText ?? WEBINAR_EMAIL_RISK_TEXT)}</p>${footerHtml}
</td></tr></table></td></tr></table></body></html>`;
  }
  return `<!doctype html><html><body style="margin:0;padding:0;background:#fff4e8">${preheaderHtml}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#fff4e8;padding:32px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:540px;background:#fffaf3;border:1px solid #dbc4b4;border-radius:4px">
<tr><td style="padding:32px 32px 24px;font-family:Georgia,serif;color:#17211f">
<p style="margin:0 0 14px;font-size:12px;letter-spacing:1.4px;text-transform:uppercase;color:#9b2c26">Limited-Time Briefing</p>
<h1 style="margin:0 0 18px;font-size:24px;line-height:1.25;font-weight:600">${escapeHtml(input.title)}</h1>
${greetingHtml}${input.bodyHtml}
<p style="margin:0 0 22px;font-family:Helvetica,Arial,sans-serif"><a href="${escapeHtml(input.buttonUrl)}" style="display:inline-block;padding:12px 22px;background:#ff6a13;color:#1a0f05;font-size:16px;font-weight:700;text-decoration:none;border-radius:8px">${escapeHtml(buttonLabel)}</a></p>
${calendarHtml}${afterButtonHtml}${signOffHtml}<p style="margin:0;padding-top:16px;border-top:1px solid #dbc4b4;font-size:12px;line-height:1.55;color:#4b5651;font-family:Helvetica,Arial,sans-serif">${escapeHtml(WEBINAR_EMAIL_RISK_LINE)}</p>${footerHtml}
</td></tr></table></td></tr></table></body></html>`;
}

export function buildWebinarConfirmationEmail(
  firstName: string,
  config: WebinarConfig,
  watchToken: string,
  siteUrl: () => string = chatUrl,
  now: Date = new Date(),
): Omit<Mail, "to"> {
  const subject = `You're registered: ${config.title}`;
  const timeText = config.timeLabel ?? TIME_TBA_LABEL;
  const personalUrl = buildWebinarTokenUrl(watchToken, siteUrl);
  const watchUrl = buildWebinarWatchUrl(config, siteUrl);
  const premiered = hasPremiereStarted(config.startsAtIso, now);
  // After the premiere: no premiere date, time or add-to-calendar (it is on demand now).
  const calendar = premiered ? null : buildWebinarCalendarLinks(config, watchUrl, siteUrl());
  const availableLine = premiered && config.availableThroughLabel ? `Available through ${config.availableThroughLabel}.` : null;

  const openingLine = premiered
    ? "Your briefing is ready to watch now."
    : config.timeLabel
      ? `It opens ${config.dateLabel} at ${config.timeLabel}.`
      : `Date: ${config.dateLabel}. Time: ${TIME_TBA_LABEL}.`;

  const text = [
    `Hi ${firstName},`,
    "",
    ...(premiered ? [`Thanks for signing up for ${config.title}.`, openingLine, ...(availableLine ? [availableLine] : [])] : [`Your seat is reserved for ${config.title}.`, openingLine, "", `Date: ${config.dateLabel}`, `Time: ${timeText}`]),
    "",
    `Open your briefing page: ${personalUrl}`,
    ...renderWebinarCalendarTextLines(calendar),
    "",
    WEBINAR_EMAIL_RISK_LINE,
  ].join("\n");

  const bodyHtml = premiered
    ? [
        `<p style="margin:0 0 10px;font-size:16px;line-height:1.6;font-family:Helvetica,Arial,sans-serif">Thanks for signing up for ${escapeHtml(config.title)}.</p>`,
        `<p style="margin:0 0 20px;font-size:16px;line-height:1.6;font-family:Helvetica,Arial,sans-serif">${escapeHtml([openingLine, availableLine].filter(Boolean).join(" "))}</p>`,
      ].join("\n")
    : [
    `<p style="margin:0 0 10px;font-size:16px;line-height:1.6;font-family:Helvetica,Arial,sans-serif">Your seat is reserved for ${escapeHtml(config.title)}.</p>`,
    `<p style="margin:0 0 16px;font-size:16px;line-height:1.6;font-family:Helvetica,Arial,sans-serif">${escapeHtml(openingLine)}</p>`,
    `<p style="margin:0 0 6px;font-size:15px;line-height:1.6;font-family:Helvetica,Arial,sans-serif"><strong>Date:</strong> ${escapeHtml(config.dateLabel)}</p>`,
    `<p style="margin:0 0 20px;font-size:15px;line-height:1.6;font-family:Helvetica,Arial,sans-serif"><strong>Time:</strong> ${escapeHtml(timeText)}</p>`,
  ].join("\n");

  const html = renderWebinarEmailHtml({
    title: config.title,
    firstName,
    bodyHtml,
    buttonUrl: personalUrl,
    calendar,
  });

  return { subject, text, html, tag: "webinar-registration", fromName: WEBINAR_EMAIL_FROM_NAME };
}

type ExistingRow = {
  id: string;
  watch_token: string;
  confirmation_sent_at: string | null;
  flagged: boolean;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  utm_content: string | null;
  utm_term: string | null;
  referrer: string | null;
};

type SavedRow = {
  id: string;
  watch_token: string;
  confirmation_sent_at: string | null;
  flagged: boolean;
};

export function supabaseWebinarRegistrationStore(
  db: SupabaseClient,
  now: () => Date = () => new Date(),
): WebinarRegistrationStore {
  const updateExisting = async (
    existing: ExistingRow,
    input: UpsertRegistrationInput,
    nowIso: string,
  ): Promise<SavedRegistration> => {
    // A honeypot-flagged submission for an existing email must never alter or lock out the row.
    if (input.flagged) {
      return {
        id: existing.id,
        watchToken: existing.watch_token,
        confirmationSentAt: existing.confirmation_sent_at,
        flagged: true,
      };
    }

    const patch: Record<string, unknown> = {
      first_name: input.firstName,
      flagged: false,
      updated_at: nowIso,
    };
    // Preserve first-touch attribution: only fill tracking columns that are currently null.
    if (existing.utm_source === null && input.utm_source !== null) patch.utm_source = input.utm_source;
    if (existing.utm_medium === null && input.utm_medium !== null) patch.utm_medium = input.utm_medium;
    if (existing.utm_campaign === null && input.utm_campaign !== null) patch.utm_campaign = input.utm_campaign;
    if (existing.utm_content === null && input.utm_content !== null) patch.utm_content = input.utm_content;
    if (existing.utm_term === null && input.utm_term !== null) patch.utm_term = input.utm_term;
    if (existing.referrer === null && input.referrer !== null) patch.referrer = input.referrer;

    const updated = await db
      .from("webinar_registrations")
      .update(patch)
      .eq("id", existing.id)
      .select("id, watch_token, confirmation_sent_at, flagged")
      .single();

    if (updated.error || !updated.data) throw new Error("registration_update_failed");
    const row = updated.data as SavedRow;
    return {
      id: row.id,
      watchToken: row.watch_token,
      confirmationSentAt: row.confirmation_sent_at,
      flagged: Boolean(row.flagged),
    };
  };

  const findExisting = async (webinarSlug: string, email: string): Promise<ExistingRow | null> => {
    const res = await db
      .from("webinar_registrations")
      .select(
        "id, watch_token, confirmation_sent_at, flagged, utm_source, utm_medium, utm_campaign, utm_content, utm_term, referrer",
      )
      .eq("webinar_slug", webinarSlug)
      .eq("email", email)
      .maybeSingle();
    if (res.error) throw new Error("registration_read_failed");
    return (res.data as ExistingRow | null) ?? null;
  };

  return {
    async upsertRegistration(input) {
      const nowIso = now().toISOString();
      const existing = await findExisting(input.webinarSlug, input.email);
      if (existing) {
        return updateExisting(existing, input, nowIso);
      }

      const inserted = await db
        .from("webinar_registrations")
        .insert({
          webinar_slug: input.webinarSlug,
          first_name: input.firstName,
          email: input.email,
          utm_source: input.utm_source,
          utm_medium: input.utm_medium,
          utm_campaign: input.utm_campaign,
          utm_content: input.utm_content,
          utm_term: input.utm_term,
          referrer: input.referrer,
          flagged: input.flagged,
          updated_at: nowIso,
        })
        .select("id, watch_token, confirmation_sent_at, flagged")
        .single();

      if (inserted.error) {
        // Handle race where a concurrent request inserted the same (webinar_slug, email).
        if (inserted.error.code === "23505") {
          const concurrent = await findExisting(input.webinarSlug, input.email);
          if (concurrent) return updateExisting(concurrent, input, nowIso);
        }
        throw new Error("registration_insert_failed");
      }
      if (!inserted.data) throw new Error("registration_insert_failed");

      const row = inserted.data as SavedRow;
      return {
        id: row.id,
        watchToken: row.watch_token,
        confirmationSentAt: row.confirmation_sent_at,
        flagged: Boolean(row.flagged),
      };
    },

    async countConfirmationsSentSince(webinarSlug, sinceIso) {
      const { count, error } = await db
        .from("webinar_registrations")
        .select("id", { count: "exact", head: true })
        .eq("webinar_slug", webinarSlug)
        .gte("confirmation_sent_at", sinceIso);
      if (error) throw new Error("confirmation_count_failed");
      return count ?? 0;
    },

    async claimConfirmationSend(id, claimedAtIso, options) {
      const previousSentAt = options?.previousSentAt ?? null;
      let query = db
        .from("webinar_registrations")
        .update({ confirmation_sent_at: claimedAtIso, updated_at: claimedAtIso })
        .eq("id", id);

      if (previousSentAt === null) {
        query = query.is("confirmation_sent_at", null);
      } else {
        query = query.eq("confirmation_sent_at", previousSentAt);
        if (options?.resendCutoffIso !== undefined) {
          query = query.lte("confirmation_sent_at", options.resendCutoffIso);
        }
      }

      const { data, error } = await query.select("id");
      if (error) throw new Error("confirmation_claim_failed");
      return Array.isArray(data) && data.length > 0;
    },

    async releaseConfirmationClaim(id, previousSentAt = null, claimedAtIso) {
      let query = db
        .from("webinar_registrations")
        .update({ confirmation_sent_at: previousSentAt, updated_at: now().toISOString() })
        .eq("id", id);
      if (claimedAtIso !== undefined) {
        query = query.eq("confirmation_sent_at", claimedAtIso);
      }
      const { error } = await query;
      if (error) throw new Error("confirmation_release_failed");
    },
  };
}

/** Validate, rate-limit, store, and send confirmation email for a webinar registration. */
export async function registerForWebinar(
  rawBody: unknown,
  clientIp: string,
  deps: RegisterDeps,
): Promise<RegisterReply> {
  const config = deps.config ?? SECOND_PAYCHECK_WEBINAR;
  if (!config.registrationOpen) {
    return {
      status: 409,
      body: { ok: false, error: "registration_closed", message: "Registration is closed." },
    };
  }

  const now = deps.now?.() ?? new Date();
  if (hasBriefingClosed(now, config)) {
    return { status: BRIEFING_ENDED_REPLY.status, body: { ...BRIEFING_ENDED_REPLY.body } };
  }

  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return {
      status: 400,
      body: { ok: false, error: "invalid_body", message: "Something went wrong. Please try again." },
    };
  }

  const payload = rawBody as Record<string, unknown>;
  const flagged = typeof payload.wb_hp === "string" && payload.wb_hp.trim().length > 0;

  const firstName = parseWebinarFirstName(payload.firstName ?? payload.first_name);
  if (!firstName) {
    return {
      status: 400,
      body: { ok: false, error: "invalid_first_name", message: "Please enter your first name." },
    };
  }

  const email = normalizeEmail(payload.email);
  if (!email) {
    return {
      status: 400,
      body: { ok: false, error: "invalid_email", message: "Please enter a valid email address." },
    };
  }

  const limiter = deps.rateLimiter ?? defaultWebinarRateLimiter;
  const limit = limiter.checkAndConsume(clientIp, email);
  if (!limit.ok) {
    return {
      status: 429,
      body: {
        ok: false,
        error: "rate_limited",
        message: "Too many tries. Please wait a minute and try again.",
      },
    };
  }

  const tracking = extractTracking(payload);
  let saved: SavedRegistration;
  try {
    saved = await deps.store.upsertRegistration({
      webinarSlug: config.slug,
      firstName,
      email,
      flagged,
      ...tracking,
    });
  } catch {
    return {
      status: 503,
      body: { ok: false, error: "unavailable", message: "Something went wrong. Please try again." },
    };
  }

  const onDemand = hasPremiereStarted(config.startsAtIso, now);
  const watchPath = config.watchPath;

  // Honeypot-flagged submissions are stored with flagged = true; skip email and set no cookie.
  if (flagged || saved.flagged) {
    return { status: 200, body: { ok: true, emailed: false, watchPath, onDemand } };
  }

  // Accepted trade-off: every clean registration (before or after the premiere) sets that
  // registration's watch cookie, so someone who enters another person's email receives their
  // watch cookie. The briefing is free, so this is acceptable.
  const okWithCookie = (emailed: boolean): RegisterReply => ({
    status: 200,
    body: { ok: true, emailed, watchPath, onDemand },
    watchToken: saved.watchToken,
  });

  const cooldownMs = deps.resendCooldownMs ?? CONFIRMATION_RESEND_COOLDOWN_MS;
  const previousSentAt = saved.confirmationSentAt;
  const resendCutoffIso = new Date(now.getTime() - cooldownMs).toISOString();

  // Repeat registration inside the cooldown window: return identical shape without resending.
  if (previousSentAt !== null) {
    const previousSentMs = Date.parse(previousSentAt);
    if (!Number.isFinite(previousSentMs) || now.getTime() - previousSentMs < cooldownMs) {
      return okWithCookie(true);
    }
  }

  const maxPerHour = deps.maxEmailsPerHour ?? MAX_CONFIRMATION_EMAILS_PER_HOUR;
  const oneHourAgoIso = new Date(now.getTime() - 60 * 60 * 1000).toISOString();

  let sentLastHour: number;
  try {
    sentLastHour = await deps.store.countConfirmationsSentSince(config.slug, oneHourAgoIso);
  } catch {
    return okWithCookie(false);
  }
  if (sentLastHour >= maxPerHour) {
    return okWithCookie(false);
  }

  const claimedAtIso = now.toISOString();
  let claimed = false;
  try {
    claimed = await deps.store.claimConfirmationSend(
      saved.id,
      claimedAtIso,
      previousSentAt === null ? undefined : { previousSentAt, resendCutoffIso },
    );
  } catch {
    return okWithCookie(false);
  }
  if (!claimed) {
    // Another request already claimed confirmation_sent_at for this row.
    return okWithCookie(true);
  }

  const mailer = deps.mailer ?? resendMailer;
  const mail = buildWebinarConfirmationEmail(
    firstName,
    config,
    saved.watchToken,
    deps.siteUrl ?? chatUrl,
    now,
  );
  const sent = await mailer({ to: email, ...mail }).catch(() => ({ ok: false as const }));
  if (!sent.ok) {
    await deps.store
      .releaseConfirmationClaim(saved.id, previousSentAt, claimedAtIso)
      .catch(() => {});
    return okWithCookie(false);
  }

  return okWithCookie(true);
}
