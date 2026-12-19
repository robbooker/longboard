import type { Mail, Mailer } from "@/lib/members/welcome";
import { addCalendarDays, isoWeekdayOfDate, localWallTimeToUtc, parseDateParts, parseTimeParts, utcToLocalParts } from "@/lib/webinarCalendar/ics";

/**
 * Weekly Monday session reminders for Booker Stock Club members (Liz, 12-16 22:02 and 12-19).
 *
 * Two standing emails each week, from "Booker Stock Club", in the welcome emails' design (cream
 * card, Booker Stock Club heading, burgundy button, no promotional headline):
 *   day_before  Weekly Reminder 01, default Sunday 6 PM Eastern
 *   morning_of  Weekly Reminder 02, default 15 minutes before the session (Monday 7:45 AM)
 * Default session: Monday 8 AM Eastern, in the Booker Stock Club room.
 *
 * Approval (Liz's rules): every Friday at noon Eastern she is asked to confirm the next week's
 * session. She can approve both emails together, change the session's date or time (the copy's
 * times and the send times follow), edit the copy, adjust the send times, or skip the week. Any
 * change sets the week back to "waiting", so a change after approval needs approval again before
 * any remaining email goes. Not approved: nothing sends. Skipped: nothing more sends. Each
 * (session, email, member) is claimed once before sending, so nobody gets an email twice.
 * Approval can come any time before an email's send time (this week: Liz approves on the weekend).
 *
 * This file is pure (no database): the schedule, the copy, the state changes and the sender's
 * loop. lib/club/mondayReminderStore.ts is the Supabase side.
 */

export const MONDAY_TZ = "America/New_York";
export const MONDAY_EMAIL_KEYS = ["day_before", "morning_of"] as const;
export type MondayEmailKey = (typeof MONDAY_EMAIL_KEYS)[number];
export const MONDAY_FROM_NAME = "Booker Stock Club";
export const DEFAULT_SESSION_TIME = "08:00";
/** Weekly Reminder 01's default: the day before the session at 6 PM Eastern. */
export const DEFAULT_DAY_BEFORE_TIME = "18:00";
/** Weekly Reminder 02's default: this many minutes before the session. */
export const DEFAULT_MORNING_LEAD_MINUTES = 15;
/** Weekly Reminder 01 can still go out this long after its send time (a late approval), never after the session starts. */
export const DAY_BEFORE_SEND_WINDOW_MS = 3 * 60 * 60 * 1000;
/** The Booker Stock Club room, where Rob goes live on Mondays (the welcome's CLUB_PATH). */
export const MONDAY_ROOM_PATH = "/chat?room=club";
export const MONDAY_ADMIN_PATH = "/admin/club-monday-reminders";
export const MONDAY_MAIL_TAG: Record<MondayEmailKey, string> = { day_before: "club-monday-day-before", morning_of: "club-monday-morning-of" };
export const MONDAY_EMAIL_LABEL: Record<MondayEmailKey, string> = { day_before: "Weekly Reminder 01 — Day Before", morning_of: "Weekly Reminder 02 — Morning Of" };

/**
 * One email's words: paragraphs before the button, the button, and any lines after it (before the
 * sign-off). Placeholders fill in from the session: {day}, {time}, {when}, {countdown}.
 */
export type MondayCopy = { subject: string; preview: string; paragraphs: string[]; button: string; after?: string[] };
export type MondayCopyOverrides = Partial<Record<MondayEmailKey, MondayCopy>>;

/**
 * Liz's standing templates (revised 12-19), word for word once filled in for the default session:
 * {when} tomorrow, {time} 8 AM, {countdown} 15 minutes. Typographic apostrophes and arrow, as in
 * the other finalized emails.
 */
export const MONDAY_DEFAULT_COPY: Record<MondayEmailKey, MondayCopy> = {
  day_before: {
    subject: "Before the opening bell {when}.",
    preview: "Let’s get a head start on the trading week.",
    paragraphs: [
      "Let’s get a little head start on the trading week {when}.",
      "I’ll show you the stocks I’m watching, why I’m watching them, and what I’d want to see before taking a trade.",
      "I’ll be live in the Booker Stock Club room {when} at {time} Eastern.",
    ],
    button: "Open the Booker Stock Club →",
    after: ["See you in the morning!"],
  },
  morning_of: {
    subject: "I’ll be live in {countdown}!",
    preview: "Let’s get ready for the trading week.",
    paragraphs: [
      "Good morning!",
      "Before the stock market opens, let’s take a look at what’s moving, what I’m watching, and why.",
      "I’ll be live in the Booker Stock Club room at {time} Eastern.",
      "Come on in!",
    ],
    button: "Join me live →",
  },
};
export const MONDAY_PLACEHOLDERS = ["{day}", "{time}", "{when}", "{countdown}"] as const;

export type MondayStatus = "waiting" | "approved" | "skipped";

export interface MondaySession {
  id: string;
  /** That week's Monday (Eastern), YYYY-MM-DD: one row per week. */
  week_of: string;
  /** The session's date and time, Eastern. */
  session_date: string;
  session_time: string;
  day_before_at: string;
  morning_of_at: string;
  copy: MondayCopyOverrides;
  status: MondayStatus;
  version: number;
  approved_version: number | null;
  approved_at: string | null;
  approved_by: string | null;
  skipped_at: string | null;
  skipped_by: string | null;
  changed_at: string | null;
  changed_by: string | null;
  approval_requested_at: string | null;
  created_at: string;
  updated_at: string;
}

export type MondaySessionInsert = Pick<MondaySession, "week_of" | "session_date" | "session_time" | "day_before_at" | "morning_of_at">;
export type MondaySessionPatch = Partial<Omit<MondaySession, "id" | "week_of" | "created_at">>;

export const isMondayReminderSendingOn = (env: Record<string, string | undefined> = process.env) => env.CLUB_MONDAY_REMINDERS === "on";

// ---------- dates and times (Eastern) ----------

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export const validDate = (value: unknown): value is string => {
  if (typeof value !== "string" || !DATE_RE.test(value)) return false;
  try {
    parseDateParts(value);
    return true;
  } catch {
    return false;
  }
};
export const validTime = (value: unknown): value is string => typeof value === "string" && TIME_RE.test(value);

/** Today's date in Eastern time, YYYY-MM-DD. */
export function easternDate(at: Date): string {
  const p = utcToLocalParts(at, MONDAY_TZ);
  return `${String(p.year).padStart(4, "0")}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/**
 * The week whose session is "next": this Monday until noon Eastern on Monday, then the following
 * Monday. From Friday noon on, that is the coming Monday (Liz's Friday approval request).
 */
export function weekOfFor(now: Date): string {
  const p = utcToLocalParts(now, MONDAY_TZ);
  const today = easternDate(now);
  if (p.weekday === 1 && p.hour < 12) return today;
  return addCalendarDays(today, 8 - p.weekday);
}

export const sessionStart = (s: Pick<MondaySession, "session_date" | "session_time">) => localWallTimeToUtc(s.session_date, s.session_time, MONDAY_TZ);

/** The default send times for a session: the day before at 6 PM, and 15 minutes before it starts. */
export function defaultSendTimes(sessionDate: string, sessionTime: string): { day_before_at: string; morning_of_at: string } {
  const start = localWallTimeToUtc(sessionDate, sessionTime, MONDAY_TZ);
  return {
    day_before_at: localWallTimeToUtc(addCalendarDays(sessionDate, -1), DEFAULT_DAY_BEFORE_TIME, MONDAY_TZ).toISOString(),
    morning_of_at: new Date(start.getTime() - DEFAULT_MORNING_LEAD_MINUTES * 60_000).toISOString(),
  };
}

export function defaultSessionFor(weekOf: string): MondaySessionInsert {
  return { week_of: weekOf, session_date: weekOf, session_time: DEFAULT_SESSION_TIME, ...defaultSendTimes(weekOf, DEFAULT_SESSION_TIME) };
}

/** "8 AM", "8:30 AM", "12 PM". */
export function spokenTime(hhmm: string): string {
  const { hour, minute } = parseTimeParts(hhmm);
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${h12}${minute ? `:${String(minute).padStart(2, "0")}` : ""} ${hour >= 12 ? "PM" : "AM"}`;
}

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const weekdayName = (date: string) => WEEKDAYS[isoWeekdayOfDate(date) - 1];
/** "Monday, December 21". */
export function longDate(date: string): string {
  const { month, day } = parseDateParts(date);
  return `${weekdayName(date)}, ${MONTHS[month - 1]} ${day}`;
}
/** "Sunday, December 20, 6 PM" for an instant, in Eastern time. */
export function easternLabel(iso: string): string {
  const at = new Date(iso);
  const p = utcToLocalParts(at, MONDAY_TZ);
  return `${longDate(easternDate(at))}, ${spokenTime(`${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`)}`;
}
/** The wall-clock parts of an instant in Eastern time, for the admin form. */
export function easternParts(iso: string): { date: string; time: string } {
  const at = new Date(iso);
  const p = utcToLocalParts(at, MONDAY_TZ);
  return { date: easternDate(at), time: `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}` };
}
export const easternToIso = (date: string, time: string) => localWallTimeToUtc(date, time, MONDAY_TZ).toISOString();

/** "15 minutes", "1 minute", "1 hour", "2 hours", "90 minutes". */
export function countdownPhrase(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  if (m >= 60 && m % 60 === 0) return m === 60 ? "1 hour" : `${m / 60} hours`;
  return m === 1 ? "1 minute" : `${m} minutes`;
}

/** "tomorrow" when the email goes the day before the session, "today" the same day, else "on Monday". */
export function whenPhrase(sendAtIso: string, sessionDate: string): string {
  const sendDate = easternDate(new Date(sendAtIso));
  if (sendDate === addCalendarDays(sessionDate, -1)) return "tomorrow";
  if (sendDate === sessionDate) return "today";
  return `on ${weekdayName(sessionDate)}`;
}

export type MondayCopyContext = { day: string; time: string; when: string; countdown: string };

export function copyContext(s: Pick<MondaySession, "session_date" | "session_time" | "day_before_at" | "morning_of_at">, key: MondayEmailKey): MondayCopyContext {
  const sendAt = key === "day_before" ? s.day_before_at : s.morning_of_at;
  return {
    day: weekdayName(s.session_date),
    time: spokenTime(s.session_time),
    when: whenPhrase(sendAt, s.session_date),
    countdown: countdownPhrase((sessionStart(s).getTime() - Date.parse(s.morning_of_at)) / 60_000),
  };
}

export const fillPlaceholders = (text: string, ctx: MondayCopyContext) =>
  text.replace(/\{(day|time|when|countdown)\}/g, (_, name: keyof MondayCopyContext) => ctx[name]);

export function templateFor(s: Pick<MondaySession, "copy">, key: MondayEmailKey): MondayCopy {
  const own = s.copy?.[key];
  return own && validCopy(own) ? own : MONDAY_DEFAULT_COPY[key];
}

/** The email's words for this session: its template with the session's day, times and countdown filled in. */
export function filledCopy(s: Pick<MondaySession, "copy" | "session_date" | "session_time" | "day_before_at" | "morning_of_at">, key: MondayEmailKey): MondayCopy {
  const t = templateFor(s, key);
  const ctx = copyContext(s, key);
  return {
    subject: fillPlaceholders(t.subject, ctx),
    preview: fillPlaceholders(t.preview, ctx),
    paragraphs: t.paragraphs.map((p) => fillPlaceholders(p, ctx)),
    button: fillPlaceholders(t.button, ctx),
    ...(t.after?.length ? { after: t.after.map((p) => fillPlaceholders(p, ctx)) } : {}),
  };
}

export function validCopy(value: unknown): value is MondayCopy {
  if (!value || typeof value !== "object") return false;
  const c = value as Record<string, unknown>;
  const line = (v: unknown, max: number) => typeof v === "string" && v.trim().length > 0 && v.length <= max && !/[\r\n]/.test(v);
  return (
    line(c.subject, 200) &&
    line(c.preview, 200) &&
    line(c.button, 80) &&
    Array.isArray(c.paragraphs) &&
    c.paragraphs.length >= 1 &&
    c.paragraphs.length <= 12 &&
    c.paragraphs.every((p) => typeof p === "string" && p.trim().length > 0 && p.length <= 1000) &&
    (c.after === undefined || (Array.isArray(c.after) && c.after.length <= 6 && c.after.every((p) => typeof p === "string" && p.trim().length > 0 && p.length <= 1000)))
  );
}

/** Copy as Liz typed it, trimmed; paragraphs from a text box (blank lines between them). */
export function normalizeCopy(value: unknown): MondayCopy | null {
  if (!value || typeof value !== "object") return null;
  const c = value as Record<string, unknown>;
  const lines = (v: unknown) =>
    (Array.isArray(v) ? v : typeof v === "string" ? v.split(/\n\s*\n/) : []).map((p) => (typeof p === "string" ? p.replace(/\s*\n\s*/g, " ").trim() : "")).filter(Boolean);
  const after = lines(c.after);
  const copy: MondayCopy = {
    subject: typeof c.subject === "string" ? c.subject.trim() : "",
    preview: typeof c.preview === "string" ? c.preview.trim() : "",
    paragraphs: lines(c.paragraphs ?? c.body),
    button: typeof c.button === "string" ? c.button.trim() : "",
    ...(after.length ? { after } : {}),
  };
  return validCopy(copy) ? copy : null;
}

/** Things in the copy that may no longer read right after a change (shown to Liz before she approves). */
export function copyWarnings(s: Pick<MondaySession, "copy" | "session_date" | "session_time" | "day_before_at" | "morning_of_at">): string[] {
  const warnings: string[] = [];
  const start = sessionStart(s);
  const { hour, minute } = parseTimeParts(s.session_time);
  const words = MONDAY_EMAIL_KEYS.map((key) => {
    const c = filledCopy(s, key);
    return [c.subject, c.preview, ...c.paragraphs, ...(c.after ?? [])].join("\n");
  }).join("\n");
  if (hour * 60 + minute >= 9 * 60 + 30 && /before the stock market opens|opening bell/i.test(words))
    warnings.push("The session starts at or after 9:30 AM, but the emails mention the market opening (“before the stock market opens”, “opening bell”).");
  if (hour >= 12 && /morning/i.test(words)) warnings.push("The session is in the afternoon, but the emails say “morning”.");
  if (weekdayName(s.session_date) !== "Monday") warnings.push(`The session is on a ${weekdayName(s.session_date)}: check that the copy doesn’t mention Monday.`);
  if (Date.parse(s.morning_of_at) >= start.getTime()) warnings.push("Reminder 02 is set to go at or after the session starts.");
  if (Date.parse(s.day_before_at) >= Date.parse(s.morning_of_at)) warnings.push("Reminder 01 is set to go after Reminder 02.");
  return warnings;
}

// ---------- approval state ----------

/** When an email's sending ends: Reminder 01 up to 3 hours after its time (never after the start), Reminder 02 when the session starts. */
export function sendWindow(s: Pick<MondaySession, "session_date" | "session_time" | "day_before_at" | "morning_of_at">, key: MondayEmailKey): { opensMs: number; closesMs: number } {
  const startMs = sessionStart(s).getTime();
  if (key === "day_before") {
    const opensMs = Date.parse(s.day_before_at);
    return { opensMs, closesMs: Math.min(opensMs + DAY_BEFORE_SEND_WINDOW_MS, startMs) };
  }
  return { opensMs: Date.parse(s.morning_of_at), closesMs: startMs };
}

export const isApproved = (s: Pick<MondaySession, "status" | "version" | "approved_version">) => s.status === "approved" && s.approved_version === s.version;

/** Both emails' windows are over: nothing more can be sent or changed for this session. */
export const isFinished = (s: Pick<MondaySession, "session_date" | "session_time" | "day_before_at" | "morning_of_at">, now: Date) =>
  MONDAY_EMAIL_KEYS.every((key) => now.getTime() >= sendWindow(s, key).closesMs);

export type MondaySendCounts = Record<MondayEmailKey, { sent: number; failed: number; pending: number; clicked: number }>;
export const emptyCounts = (): MondaySendCounts => ({ day_before: { sent: 0, failed: 0, pending: 0, clicked: 0 }, morning_of: { sent: 0, failed: 0, pending: 0, clicked: 0 } });

export type MondayDisplayStatus = "Waiting for approval" | "Approved" | "Skipped" | "Sent" | "Not sent";

/** The status Liz sees: Waiting for approval / Approved / Skipped / Sent (or Not sent: the week ended unapproved). */
export function displayStatus(s: MondaySession, counts: MondaySendCounts, now: Date): MondayDisplayStatus {
  if (s.status === "skipped") return "Skipped";
  const sentAny = counts.day_before.sent + counts.morning_of.sent > 0;
  if (isFinished(s, now)) return sentAny ? "Sent" : "Not sent";
  if (isApproved(s)) return "Approved";
  return "Waiting for approval";
}

export type MondayActionError = "stale" | "finished" | "skipped" | "already_approved" | "invalid_date" | "invalid_time" | "invalid_send_times" | "invalid_copy" | "no_change";
export type MondayActionResult = { ok: true; patch: MondaySessionPatch } | { ok: false; error: MondayActionError };

/** Approve both emails as they stand (the version Liz looked at). */
export function approve(s: MondaySession, seenVersion: number, by: string, now: Date): MondayActionResult {
  if (seenVersion !== s.version) return { ok: false, error: "stale" };
  if (isFinished(s, now)) return { ok: false, error: "finished" };
  if (s.status === "skipped") return { ok: false, error: "skipped" };
  if (isApproved(s)) return { ok: false, error: "already_approved" };
  const nowIso = now.toISOString();
  return { ok: true, patch: { status: "approved", approved_version: s.version, approved_at: nowIso, approved_by: by, updated_at: nowIso } };
}

/** Skip (cancel) the week: whatever has not gone yet never goes. */
export function skip(s: MondaySession, seenVersion: number, by: string, now: Date): MondayActionResult {
  if (seenVersion !== s.version) return { ok: false, error: "stale" };
  if (isFinished(s, now)) return { ok: false, error: "finished" };
  if (s.status === "skipped") return { ok: false, error: "skipped" };
  const nowIso = now.toISOString();
  return { ok: true, patch: { status: "skipped", approved_version: null, skipped_at: nowIso, skipped_by: by, version: s.version + 1, updated_at: nowIso } };
}

export type MondayChangeInput = {
  sessionDate?: string;
  sessionTime?: string;
  /** Reminder 01's send time; left out, it follows the session (the day before at 6 PM). Reminder 02 always goes 15 minutes before the start (Liz, 12-19). */
  dayBeforeAt?: string | null;
  /** Edited copy per email; null puts Liz's standing template back. */
  copy?: Partial<Record<MondayEmailKey, MondayCopy | null>>;
};

/**
 * A change (date, time, Reminder 01's send time or copy). Always needs approval again: status
 * 'waiting', version + 1. A skipped week can be brought back the same way. A new session time
 * without a new send time moves Reminder 01 with it; Reminder 02 always goes 15 minutes before the
 * confirmed start (Liz, 12-19).
 */
export function change(s: MondaySession, seenVersion: number, input: MondayChangeInput, by: string, now: Date): MondayActionResult {
  if (seenVersion !== s.version) return { ok: false, error: "stale" };
  if (isFinished(s, now)) return { ok: false, error: "finished" };
  const sessionDate = input.sessionDate ?? s.session_date;
  const sessionTime = input.sessionTime ?? s.session_time;
  if (!validDate(sessionDate)) return { ok: false, error: "invalid_date" };
  // The session stays within a week either side of its Monday (it is that week's session).
  if (sessionDate < addCalendarDays(s.week_of, -6) || sessionDate > addCalendarDays(s.week_of, 6)) return { ok: false, error: "invalid_date" };
  if (!validTime(sessionTime)) return { ok: false, error: "invalid_time" };
  const moved = sessionDate !== s.session_date || sessionTime !== s.session_time;
  const defaults = defaultSendTimes(sessionDate, sessionTime);
  const pick = (given: string | null | undefined, current: string, fallback: string) => {
    if (given === null) return fallback;
    if (given === undefined) return moved ? fallback : current;
    const ms = Date.parse(given);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : "";
  };
  const dayBeforeAt = pick(input.dayBeforeAt, s.day_before_at, defaults.day_before_at);
  const morningOfAt = defaults.morning_of_at;
  const startMs = localWallTimeToUtc(sessionDate, sessionTime, MONDAY_TZ).getTime();
  if (!dayBeforeAt || !morningOfAt || Date.parse(dayBeforeAt) >= Date.parse(morningOfAt) || Date.parse(morningOfAt) >= startMs || startMs - Date.parse(dayBeforeAt) > 7 * 24 * 3600_000)
    return { ok: false, error: "invalid_send_times" };
  const copy: MondayCopyOverrides = { ...(s.copy ?? {}) };
  for (const key of MONDAY_EMAIL_KEYS) {
    if (!input.copy || !(key in input.copy)) continue;
    const given = input.copy[key];
    if (given === null) {
      delete copy[key];
      continue;
    }
    const clean = normalizeCopy(given);
    if (!clean) return { ok: false, error: "invalid_copy" };
    // The same as the standing template: keep no override.
    if (JSON.stringify(clean) === JSON.stringify(MONDAY_DEFAULT_COPY[key])) delete copy[key];
    else copy[key] = clean;
  }
  const same =
    sessionDate === s.session_date &&
    sessionTime === s.session_time &&
    dayBeforeAt === new Date(s.day_before_at).toISOString() &&
    morningOfAt === new Date(s.morning_of_at).toISOString() &&
    JSON.stringify(copy) === JSON.stringify(s.copy ?? {});
  if (same && s.status !== "skipped") return { ok: false, error: "no_change" };
  const nowIso = now.toISOString();
  return {
    ok: true,
    patch: {
      session_date: sessionDate,
      session_time: sessionTime,
      day_before_at: dayBeforeAt,
      morning_of_at: morningOfAt,
      copy,
      status: "waiting",
      approved_version: null,
      version: s.version + 1,
      changed_at: nowIso,
      changed_by: by,
      updated_at: nowIso,
    },
  };
}

// ---------- the email ----------

const escapeHtml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const ent = (value: string) => escapeHtml(value).replace(/’/g, "&rsquo;").replace(/→/g, "&rarr;").replace(/—/g, "&mdash;");
const PREHEADER_PADDING = "&zwnj;&nbsp;".repeat(90);
const BURGUNDY = "#9b2c26";
const LOVE = "I love the heck out of you,";
const SIGNATURE = "Rob";
export const MONDAY_SUPPORT_EMAIL = "support@robbooker.com";
export const MONDAY_RISK_DISCLOSURE =
  "Trading involves substantial risk of loss and is not suitable for all investors. Past performance is not indicative of future results. All information provided is for educational and informational purposes only and should not be construed as investment advice.";
const LINK_NOTE = "Your personal sign-in link is valid for seven days and can be used once. You can request a new link if needed.";

export type MondayEmailOptions = {
  /** The button's address (the tracked click link). */
  link: string;
  /** The link carries a one-tap sign-in (adds the welcome's seven-day line). */
  oneTap?: boolean;
  /** The mail apps' one-click unsubscribe (promotional opt-out), as List-Unsubscribe headers. */
  unsubscribeOneClickUrl?: string | null;
};

/**
 * One Monday reminder for a session, in the welcome emails' design: the Booker Stock Club heading,
 * Rob's lines, the burgundy button, the sign-off, then the small footer (the link as text, help
 * address, risk disclosure). From "Booker Stock Club".
 */
export function buildMondayEmail(s: Pick<MondaySession, "copy" | "session_date" | "session_time" | "day_before_at" | "morning_of_at">, key: MondayEmailKey, opts: MondayEmailOptions): Omit<Mail, "to"> {
  const c = filledCopy(s, key);
  const link = opts.link;
  const fallback = "If the button doesn’t work, copy this address into your browser:";
  const after = c.after ?? [];
  const text = [
    ...c.paragraphs,
    `${c.button.replace(/\s*→$/, "")}: ${link}`,
    ...after,
    `${LOVE}\n\n${SIGNATURE}`,
    "---",
    ...(opts.oneTap ? [LINK_NOTE] : []),
    `${fallback} ${link}`,
    `Need help? Contact ${MONDAY_SUPPORT_EMAIL}.`,
    MONDAY_RISK_DISCLOSURE,
  ].join("\n\n");
  const P = '<p style="margin:0 0 14px;font-size:16px;line-height:1.55">';
  const html = `<!doctype html><html><body style="margin:0;padding:0;background:#fff4e8">
<span style="display:none !important;visibility:hidden;mso-hide:all;font-size:1px;line-height:1px;color:#fff4e8;max-height:0;max-width:0;opacity:0;overflow:hidden">${ent(c.preview)}${PREHEADER_PADDING}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#fff4e8;padding:32px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#fffaf3;border:1px solid #dbc4b4;border-radius:4px">
<tr><td style="padding:32px 32px 8px;font-family:Georgia,serif;color:#17211f">
<p style="margin:0 0 18px;text-align:center;font-size:26px;line-height:1.2;font-weight:700;letter-spacing:0.5px;color:${BURGUNDY}">Booker Stock Club</p>
<hr style="border:none;border-top:1px solid #dbc4b4;margin:0 0 24px">
${c.paragraphs.map((p) => `${P}${ent(p)}</p>`).join("\n")}
</td></tr>
<tr><td style="padding:10px 32px 28px">
<a href="${escapeHtml(link)}" style="display:inline-block;background:${BURGUNDY};color:#ffffff;font-family:Helvetica,Arial,sans-serif;font-size:16px;font-weight:700;text-decoration:none;padding:14px 26px;border-radius:8px">${ent(c.button)}</a>
</td></tr>
<tr><td style="padding:0 32px 14px;font-family:Georgia,serif;color:#17211f">
${after.map((p) => `${P}${ent(p)}</p>`).join("\n")}${after.length ? "\n" : ""}${P}${ent(LOVE)}<br><br>${ent(SIGNATURE)}</p>
</td></tr>
<tr><td style="padding:0 32px 28px;font-family:Helvetica,Arial,sans-serif;font-size:13px;line-height:1.5;color:#53605a">
<hr style="border:none;border-top:1px solid #dbc4b4;margin:0 0 18px">
${opts.oneTap ? `<em>${ent(LINK_NOTE)}</em><br><br>\n` : ""}${ent(fallback)}<br><a href="${escapeHtml(link)}" style="color:#53605a;word-break:break-all">${escapeHtml(link)}</a><br><br>
Need help? Contact <a href="mailto:${MONDAY_SUPPORT_EMAIL}" style="color:#53605a">${MONDAY_SUPPORT_EMAIL}</a>.<br><br>
<em style="font-size:12px">${ent(MONDAY_RISK_DISCLOSURE)}</em>
</td></tr></table></td></tr></table></body></html>`;
  const headers = opts.unsubscribeOneClickUrl ? { "List-Unsubscribe": `<${opts.unsubscribeOneClickUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } : undefined;
  return { subject: c.subject, text, html, tag: MONDAY_MAIL_TAG[key], fromName: MONDAY_FROM_NAME, ...(headers ? { headers } : {}) };
}

/** The button's tracked address: records the click, then opens the room (through a one-tap sign-in when there is one). */
export function mondayClickUrl(chatBase: string, clickId: string, token: string | null): string {
  return `${chatBase.replace(/\/+$/, "")}/api/club/monday-reminders/click?c=${encodeURIComponent(clickId)}${token ? `&t=${encodeURIComponent(token)}` : ""}`;
}

// ---------- the approval request ----------

/** The Friday note to Liz (Booker Bot DM and email): the session, both send times, the page where she acts. */
export function approvalRequestText(s: MondaySession, adminUrl: string): string {
  return [
    `Monday session reminders: please confirm next week’s session.`,
    `Session: ${longDate(s.session_date)} at ${spokenTime(s.session_time)} Eastern, in the Booker Stock Club room.`,
    `Reminder 01 (“${filledCopy(s, "day_before").subject}”): ${easternLabel(s.day_before_at)} Eastern.`,
    `Reminder 02 (“${filledCopy(s, "morning_of").subject}”): ${easternLabel(s.morning_of_at)} Eastern.`,
    `Approve, change or skip it here: ${adminUrl}`,
    `Nothing goes out until you approve.`,
  ].join("\n\n");
}

/** Friday noon Eastern through the session: the window in which the week's approval request is sent (once). */
export function approvalRequestDue(now: Date, s: Pick<MondaySession, "session_date" | "session_time" | "week_of">): boolean {
  const p = utcToLocalParts(now, MONDAY_TZ);
  const friday = addCalendarDays(s.week_of, -3);
  const today = easternDate(now);
  const afterFridayNoon = today > friday || (today === friday && p.hour >= 12);
  return afterFridayNoon && now.getTime() < sessionStart(s).getTime();
}

// ---------- the sender ----------

export type MondayRecipient = { person_id: string; email: string; name: string | null };
export type MondaySendRow = { session_id: string; email_key: MondayEmailKey; person_id: string; status: "pending" | "sent" | "failed"; clicked_at: string | null };

export interface MondayReminderStore {
  sessionByWeek(weekOf: string): Promise<MondaySession | null>;
  /** Insert the week's row if it is not there (on conflict do nothing); returns the week's row. */
  ensureSession(row: MondaySessionInsert): Promise<MondaySession>;
  session(id: string): Promise<MondaySession | null>;
  /** Sessions whose session_date is in [from, to]. */
  sessionsBetween(fromDate: string, toDate: string): Promise<MondaySession[]>;
  recentSessions(limit: number): Promise<MondaySession[]>;
  /** Apply the patch only if the row is still at `version`; returns the new row, or null when it changed meanwhile. */
  updateSession(id: string, version: number, patch: MondaySessionPatch): Promise<MondaySession | null>;
  /** Mark the week's approval request sent (only the first caller gets true). */
  claimApprovalRequest(id: string, atIso: string): Promise<boolean>;
  audience(): Promise<MondayRecipient[]>;
  sends(sessionIds: readonly string[]): Promise<MondaySendRow[]>;
  /** Claim one send (insert on conflict do nothing): its click id, or null when it was already claimed. */
  claimSend(sessionId: string, key: MondayEmailKey, personId: string): Promise<{ clickId: string } | null>;
  finishSend(sessionId: string, key: MondayEmailKey, personId: string, status: "sent" | "failed", error: string | null, atIso: string): Promise<void>;
  /** Undo a claim whose send never reached the provider (rate limited), so a later run tries it. */
  releaseSend(sessionId: string, key: MondayEmailKey, personId: string): Promise<void>;
  /** First click on a button: returns true when the click id is known. */
  recordClick(clickId: string, atIso: string): Promise<boolean>;
}

export type MondayLinkMaker = (person: MondayRecipient, clickId: string) => Promise<{ link: string; oneTap: boolean; unsubscribeOneClickUrl: string | null }>;
export type MondayNotifier = (text: string, session: MondaySession) => Promise<{ sent: number; failed: number }>;

export type RunMondayDeps = {
  store: MondayReminderStore;
  mailer: Mailer;
  linkFor: MondayLinkMaker;
  notify: MondayNotifier;
  adminUrl: string;
  now?: () => Date;
  dry?: boolean;
  pauseMs?: number;
  maxRuntimeMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Re-read the session every this many sends, so a change or skip stops the rest at once. */
  recheckEvery?: number;
};

export type MondayEmailRun = { sessionId: string; key: MondayEmailKey; due: number; sent: number; failed: number; remaining: number; stopped: string | null };
export type MondayRunResult = { weekOf: string; approvalRequested: boolean; approvalNotified: { sent: number; failed: number } | null; emails: MondayEmailRun[] };

export const MONDAY_PAUSE_MS = 600;
export const MONDAY_MAX_RUNTIME_MS = 240_000;
export const MONDAY_MAX_CONSECUTIVE_FAILURES = 3;
const NO_SEND_CLOSE_GUARD_MS = 30_000;

const sanitizeError = (message: string) => message.replace(/[^\w .:-]/g, "").slice(0, 300) || "failed";

/**
 * One cron run: the approval request (Friday noon Eastern on, once per week, only while the
 * week is waiting), then every approved email whose send window is open, to each member not yet
 * claimed for it. dry: counts only, nothing sent or written.
 */
export async function runMondayReminders(deps: RunMondayDeps): Promise<MondayRunResult> {
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const started = now().getTime();
  const pauseMs = deps.pauseMs ?? MONDAY_PAUSE_MS;
  const maxRuntimeMs = deps.maxRuntimeMs ?? MONDAY_MAX_RUNTIME_MS;
  const recheckEvery = deps.recheckEvery ?? 20;
  const { store } = deps;
  const weekOf = weekOfFor(now());
  const result: MondayRunResult = { weekOf, approvalRequested: false, approvalNotified: null, emails: [] };

  // 1. The week's row and the approval request.
  const week = deps.dry ? ((await store.sessionByWeek(weekOf)) ?? null) : await store.ensureSession(defaultSessionFor(weekOf));
  if (week && week.status === "waiting" && !week.approval_requested_at && approvalRequestDue(now(), week)) {
    result.approvalRequested = true;
    if (!deps.dry && (await store.claimApprovalRequest(week.id, now().toISOString()))) {
      result.approvalNotified = await deps.notify(approvalRequestText(week, deps.adminUrl), week).catch(() => ({ sent: 0, failed: 1 }));
    }
  }

  // 2. Approved emails whose window is open (a rescheduled session can sit in the week before or after).
  const today = easternDate(now());
  const sessions = await store.sessionsBetween(addCalendarDays(today, -1), addCalendarDays(today, 8));
  let audience: MondayRecipient[] | null = null;
  for (const session of sessions) {
    if (!isApproved(session)) continue;
    for (const key of MONDAY_EMAIL_KEYS) {
      const { opensMs, closesMs } = sendWindow(session, key);
      const t = now().getTime();
      if (t < opensMs || t >= closesMs) continue;
      audience ??= await store.audience();
      const done = new Set((await store.sends([session.id])).filter((row) => row.email_key === key).map((row) => row.person_id));
      const due = audience.filter((person) => !done.has(person.person_id));
      const run: MondayEmailRun = { sessionId: session.id, key, due: due.length, sent: 0, failed: 0, remaining: due.length, stopped: null };
      result.emails.push(run);
      if (deps.dry) continue;
      let failuresInARow = 0;
      for (let i = 0; i < due.length; i++) {
        const at = now().getTime();
        if (at - started >= maxRuntimeMs) {
          run.stopped = "run_budget";
          break;
        }
        if (at >= closesMs - NO_SEND_CLOSE_GUARD_MS) {
          run.stopped = "window_closed";
          break;
        }
        // A change, skip or re-approval stops the rest at once (approval is of one version).
        if (i > 0 && i % recheckEvery === 0) {
          const fresh = await store.session(session.id);
          if (!fresh || !isApproved(fresh) || fresh.version !== session.version) {
            run.stopped = "changed";
            break;
          }
        }
        const person = due[i];
        const claim = await store.claimSend(session.id, key, person.person_id);
        if (!claim) {
          run.remaining -= 1;
          continue;
        }
        let ok = false;
        let error: string | null = null;
        try {
          const made = await deps.linkFor(person, claim.clickId);
          const mail = buildMondayEmail(session, key, { link: made.link, oneTap: made.oneTap, unsubscribeOneClickUrl: made.unsubscribeOneClickUrl });
          const sent = await deps.mailer({ to: person.email, ...mail, idempotencyKey: `club-monday-${session.id}-v${session.version}-${key}-${person.person_id}` });
          ok = sent.ok;
          error = sent.ok ? null : (sent.error ?? "send_failed");
        } catch (err) {
          error = err instanceof Error ? err.message : "send_failed";
        }
        if (!ok && error === "resend_429") {
          await store.releaseSend(session.id, key, person.person_id).catch(() => {});
          run.stopped = "rate_limited";
          break;
        }
        await store.finishSend(session.id, key, person.person_id, ok ? "sent" : "failed", ok ? null : sanitizeError(error ?? "failed"), now().toISOString()).catch(() => {});
        run.remaining -= 1;
        if (ok) {
          run.sent += 1;
          failuresInARow = 0;
        } else {
          run.failed += 1;
          failuresInARow += 1;
          if (failuresInARow >= MONDAY_MAX_CONSECUTIVE_FAILURES) {
            run.stopped = "failures";
            break;
          }
        }
        if (pauseMs > 0 && i < due.length - 1) await sleep(pauseMs);
      }
    }
  }
  return result;
}

/** Per-session counts from the send rows. */
export function countSends(rows: readonly MondaySendRow[]): Map<string, MondaySendCounts> {
  const out = new Map<string, MondaySendCounts>();
  for (const row of rows) {
    const counts = out.get(row.session_id) ?? emptyCounts();
    const c = counts[row.email_key];
    if (!c) continue;
    c[row.status] += 1;
    if (row.clicked_at) c.clicked += 1;
    out.set(row.session_id, counts);
  }
  return out;
}

export const CLICK_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
