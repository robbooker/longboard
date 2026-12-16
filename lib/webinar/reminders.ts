import type { SupabaseClient } from "@supabase/supabase-js";
import { chatUrl, resendMailer, type Mail, type Mailer } from "@/lib/members/welcome";
import { buildWebinarCalendarLinks } from "@/lib/webinar/calendarLinks";
import {
  WEBINAR_EMAIL_FROM_NAME,
  WEBINAR_EMAIL_RISK_LINE,
  buildWebinarTokenUrl,
  buildWebinarWatchUrl,
  escapeHtml,
  renderWebinarEmailHtml,
} from "@/lib/webinar/register";
import { SECOND_PAYCHECK_WEBINAR, type WebinarConfig } from "@/lib/webinar/secondPaycheck";

export type WebinarReminderKey = "day_before" | "morning_of" | "hour_before" | "at_start";

export const WEBINAR_REMINDER_KEYS: readonly WebinarReminderKey[] = [
  "day_before",
  "morning_of",
  "hour_before",
  "at_start",
] as const;

export const WEBINAR_REMINDER_MAIL_TAG = "webinar-reminder";
/**
 * Pace: the mail provider allows a few requests a second for the whole account and a refused
 * send is never retried, so stay well under it (600 ms pause plus the request itself is about
 * one send a second). 200 sends then take about 3 minutes, inside the 4 minute budget of a
 * 300 second route, and the run is over before the next 5-minute run starts.
 */
export const DEFAULT_MAX_SENDS_PER_RUN = 200;
export const DEFAULT_SEND_PAUSE_MS = 600;
export const DEFAULT_MAX_RUNTIME_MS = 240_000;
/** No new send is started this close to the end of a reminder's window (a send can take 8 s). */
export const SEND_CLOSE_GUARD_MS = 30_000;
/** Stop the run after this many failed sends in a row; the people left are tried by the next run. */
export const MAX_CONSECUTIVE_FAILURES = 3;
const RATE_LIMITED_ERROR = "resend_429";

const HOUR_MS = 60 * 60 * 1000;
/** The at-start reminder is open from the start time until this long after it, never later. */
export const AT_START_SEND_WINDOW_MS = 30 * 60 * 1000;
const PAGE_SIZE = 1000;
const SEND_LOOKUP_CHUNK_SIZE = 200;

/** One piece of a paragraph: plain text, or text shown in bold in the HTML version. */
export type ReminderTextPart = string | { bold: string };
export type ReminderParagraph = ReminderTextPart[];

/** Everything a reminder says. Written by Liz (webinar marketing); keep her wording. */
export interface WebinarReminderCopy {
  subject: string;
  /** Inbox preview line (hidden preheader). */
  preview: string;
  greeting: string;
  /** Paragraphs above the button. */
  beforeButton: ReminderParagraph[];
  buttonLabel: string;
  /** Paragraphs below the button (and the calendar line, when shown). */
  afterButton: ReminderParagraph[];
  signOff: string;
}

export interface WebinarReminderDefinition {
  key: WebinarReminderKey;
  hoursBefore: number;
  offsetBeforeMs: number;
  includeCalendar: boolean;
  buildCopy: (config: WebinarConfig, firstName: string) => WebinarReminderCopy;
}

export interface WebinarReminderWindow {
  key: WebinarReminderKey;
  definition: WebinarReminderDefinition;
  dueAtMs: number;
  dueAtIso: string;
  closesAtMs: number;
  closesAtIso: string;
}

export interface ReminderCandidate {
  id: string;
  firstName: string;
  email: string;
  watchToken: string;
  createdAt: string;
}

export interface WebinarReminderStore {
  listUnsentEligible(
    webinarSlug: string,
    reminder: WebinarReminderKey,
    dueAtIso: string,
  ): Promise<ReminderCandidate[]>;
  claimSend(
    registrationId: string,
    reminder: WebinarReminderKey,
    sentAtIso: string,
  ): Promise<boolean>;
  markSendFailed(
    registrationId: string,
    reminder: WebinarReminderKey,
    error: string,
  ): Promise<void>;
}

export interface RunWebinarRemindersDeps {
  config?: WebinarConfig;
  store: WebinarReminderStore;
  mailer?: Mailer;
  siteUrl?: () => string;
  now?: () => Date;
  dry?: boolean;
  maxPerRun?: number;
  pauseMs?: number;
  maxRuntimeMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface WebinarRemindersRunResult {
  reminder: WebinarReminderKey | null;
  due: number;
  sent: number;
  failed: number;
  remaining: number;
}

/** Derive natural subject phrasing from config.timeLabel (e.g. "12:00 PM Eastern" -> "noon Eastern"). */
function naturalTimeLabel(timeLabel: string | null): string | null {
  if (!timeLabel) return null;
  const trimmed = timeLabel.trim();
  if (!trimmed) return null;
  if (/^12:00\s*pm\b/i.test(trimmed)) return trimmed.replace(/^12:00\s*pm\b/i, "noon");
  if (/^12:00\s*am\b/i.test(trimmed)) return trimmed.replace(/^12:00\s*am\b/i, "midnight");
  return trimmed;
}

const SIGN_OFF = "Rob";
const BUTTON_OPEN_PAGE = "Open your briefing page \u2192";
const BUTTON_JOIN_NOW = "Join the briefing now \u2192";

/** The title without its quote marks, for subject lines ('The "Second Paycheck" Protocol' -> "The Second Paycheck Protocol"). */
function subjectTitle(config: WebinarConfig): string {
  return config.title.replace(/["\u201C\u201D]/g, "").replace(/\s+/g, " ").trim();
}

/** " at 12:00 PM Eastern" from config.timeLabel, or "" when the time is not set. */
function atTimeLabel(config: WebinarConfig): string {
  return config.timeLabel ? ` at ${config.timeLabel}` : "";
}

export const WEBINAR_REMINDERS: readonly WebinarReminderDefinition[] = [
  {
    key: "day_before",
    hoursBefore: 24,
    offsetBeforeMs: 24 * HOUR_MS,
    includeCalendar: true,
    buildCopy: (config, firstName) => {
      const natural = naturalTimeLabel(config.timeLabel);
      return {
        subject: natural
          ? `Tomorrow at ${natural}: ${subjectTitle(config)}`
          : `Tomorrow: ${subjectTitle(config)}`,
        preview: "Here's your personal link for tomorrow.",
        greeting: `Hi ${firstName},`,
        beforeButton: [
          [{ bold: config.title }, ` premieres tomorrow${atTimeLabel(config)}.`],
          ["Here's your personal link. Keep it handy!"],
        ],
        buttonLabel: BUTTON_OPEN_PAGE,
        afterButton: [["I'll see you tomorrow!"]],
        signOff: SIGN_OFF,
      };
    },
  },
  {
    key: "morning_of",
    hoursBefore: 4,
    offsetBeforeMs: 4 * HOUR_MS,
    includeCalendar: false,
    buildCopy: (config, firstName) => {
      const natural = naturalTimeLabel(config.timeLabel);
      return {
        subject: natural ? `I'll see you at ${natural}.` : "I'll see you today.",
        preview: "Here's your link to today's briefing.",
        greeting: `Good morning, ${firstName}!`,
        beforeButton: [
          ["I've got something pretty cool to show you today."],
          [{ bold: config.title }, ` premieres${atTimeLabel(config)}.`],
        ],
        buttonLabel: BUTTON_OPEN_PAGE,
        afterButton: [["See you in a few hours!"]],
        signOff: SIGN_OFF,
      };
    },
  },
  {
    key: "hour_before",
    hoursBefore: 1,
    offsetBeforeMs: 1 * HOUR_MS,
    includeCalendar: false,
    buildCopy: (config, firstName) => {
      const natural = naturalTimeLabel(config.timeLabel);
      return {
        subject: "See you in an hour!",
        preview: natural ? `${subjectTitle(config)} starts at ${natural}.` : `${subjectTitle(config)} starts in one hour.`,
        greeting: `Hi ${firstName},`,
        beforeButton: [
          ["Just an hour to go until ", { bold: `${config.title}.` }],
          [natural ? `Here's your link for ${natural}:` : "Here's your link:"],
        ],
        buttonLabel: BUTTON_OPEN_PAGE,
        afterButton: [["See you shortly!"]],
        signOff: SIGN_OFF,
      };
    },
  },
  {
    key: "at_start",
    hoursBefore: 0,
    offsetBeforeMs: 0,
    includeCalendar: false,
    buildCopy: (config, firstName) => ({
      subject: `It's time! ${subjectTitle(config)}`,
      preview: "Come on in!",
      greeting: `Hi ${firstName},`,
      beforeButton: [
        [{ bold: config.title }, " is starting now."],
        ["Come on in!"],
      ],
      buttonLabel: BUTTON_JOIN_NOW,
      afterButton: [],
      signOff: SIGN_OFF,
    }),
  },
];

export function isWebinarReminderKey(value: unknown): value is WebinarReminderKey {
  return typeof value === "string" && (WEBINAR_REMINDER_KEYS as readonly string[]).includes(value);
}

export function getWebinarReminderDefinition(
  key: WebinarReminderKey,
): WebinarReminderDefinition {
  const found = WEBINAR_REMINDERS.find((item) => item.key === key);
  if (!found) throw new Error(`unknown_reminder_${key}`);
  return found;
}

/** Owner switch: reminder cron only sends when WEBINAR_REMINDERS is "on" (trim, lower-case). */
export function isWebinarRemindersEnabled(
  envValue: string | undefined = process.env.WEBINAR_REMINDERS,
): boolean {
  return typeof envValue === "string" && envValue.trim().toLowerCase() === "on";
}

/**
 * Compute each reminder's open window [dueAtMs, closesAtMs) from the webinar's startsAtIso.
 * Each reminder is open from its due time until the next reminder's due time (so hour_before
 * closes at start, and a run at exactly start time picks at_start). The last one, at_start, is
 * open from start until start + AT_START_SEND_WINDOW_MS and is never sent after that.
 */
export function getWebinarReminderWindows(
  config: Pick<WebinarConfig, "startsAtIso">,
): WebinarReminderWindow[] {
  if (!config.startsAtIso) return [];
  const startsAtMs = Date.parse(config.startsAtIso);
  if (!Number.isFinite(startsAtMs)) return [];

  const ordered = [...WEBINAR_REMINDERS].sort((a, b) => b.offsetBeforeMs - a.offsetBeforeMs);
  return ordered.map((definition, index) => {
    const dueAtMs = startsAtMs - definition.offsetBeforeMs;
    const closesAtMs =
      index + 1 < ordered.length
        ? startsAtMs - ordered[index + 1].offsetBeforeMs
        : startsAtMs + AT_START_SEND_WINDOW_MS;
    return {
      key: definition.key,
      definition,
      dueAtMs,
      dueAtIso: new Date(dueAtMs).toISOString(),
      closesAtMs,
      closesAtIso: new Date(closesAtMs).toISOString(),
    };
  });
}

/** Return reminders whose window [dueAtMs, closesAtMs) contains `now`. */
export function getActiveWebinarReminders(
  config: Pick<WebinarConfig, "startsAtIso">,
  now: Date = new Date(),
): WebinarReminderWindow[] {
  const nowMs = now.getTime();
  return getWebinarReminderWindows(config).filter(
    (window) => nowMs >= window.dueAtMs && nowMs < window.closesAtMs,
  );
}

export function buildWebinarReminderEmail(
  reminderKey: WebinarReminderKey,
  firstName: string,
  config: WebinarConfig,
  watchToken: string,
  siteUrl: () => string = chatUrl,
): Omit<Mail, "to"> {
  const definition = getWebinarReminderDefinition(reminderKey);
  const copy = definition.buildCopy(config, firstName);
  // The reminder key rides on the link so the admin page can count clicks per reminder.
  const personalUrl = buildWebinarTokenUrl(watchToken, siteUrl, reminderKey);
  const calendar = definition.includeCalendar
    ? buildWebinarCalendarLinks(config, buildWebinarWatchUrl(config, siteUrl), siteUrl())
    : null;

  const paragraphText = (paragraph: ReminderParagraph) =>
    paragraph.map((part) => (typeof part === "string" ? part : part.bold)).join("");
  const paragraphHtml = (paragraph: ReminderParagraph, marginBottom: number) => {
    const inner = paragraph
      .map((part) => (typeof part === "string" ? escapeHtml(part) : `<strong>${escapeHtml(part.bold)}</strong>`))
      .join("");
    return `<p style="margin:0 0 ${marginBottom}px;font-size:16px;line-height:1.6;font-family:Helvetica,Arial,sans-serif">${inner}</p>`;
  };
  const textBlock = (paragraphs: ReminderParagraph[]) =>
    paragraphs.flatMap((paragraph) => ["", paragraphText(paragraph)]);

  const text = [
    copy.greeting,
    ...textBlock(copy.beforeButton),
    "",
    `${copy.buttonLabel.replace(/\s*\u2192$/, "")}: ${personalUrl}`,
    ...(calendar
      ? ["", "Add it to your calendar:", `Apple: ${calendar.file}`, `Google: ${calendar.google}`, `Outlook: ${calendar.outlook}`]
      : []),
    ...textBlock(copy.afterButton),
    "",
    copy.signOff,
    "",
    WEBINAR_EMAIL_RISK_LINE,
  ].join("\n");

  const bodyHtml = copy.beforeButton
    .map((paragraph, index) => paragraphHtml(paragraph, index === copy.beforeButton.length - 1 ? 20 : 12))
    .join("\n");
  const afterButtonHtml = copy.afterButton
    .map((paragraph) => paragraphHtml(paragraph, 12))
    .join("\n");

  const html = renderWebinarEmailHtml({
    title: config.title,
    firstName,
    bodyHtml,
    buttonUrl: personalUrl,
    buttonLabel: copy.buttonLabel,
    calendar,
    calendarShowOther: false,
    preheader: copy.preview,
    greeting: copy.greeting,
    afterButtonHtml: afterButtonHtml || undefined,
    signOff: copy.signOff,
  });

  return { subject: copy.subject, text, html, tag: WEBINAR_REMINDER_MAIL_TAG, fromName: WEBINAR_EMAIL_FROM_NAME };
}

type CandidateDbRow = {
  id: string;
  first_name: string;
  email: string;
  watch_token: string | null;
  created_at: string;
};

type SendIdRow = {
  registration_id: string;
};

function sanitizeReminderError(raw: string): string {
  const cleaned = raw.replace(/\S+@\S+/g, "[redacted]").trim();
  return (cleaned || "send_failed").slice(0, 500);
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function supabaseWebinarReminderStore(db: SupabaseClient): WebinarReminderStore {
  return {
    async listUnsentEligible(webinarSlug, reminder, dueAtIso) {
      const dueAtMs = Date.parse(dueAtIso);
      const rows: CandidateDbRow[] = [];

      for (let offset = 0; ; offset += PAGE_SIZE) {
        const { data, error } = await db
          .from("webinar_registrations")
          .select("id, first_name, email, watch_token, created_at")
          .eq("webinar_slug", webinarSlug)
          .eq("flagged", false)
          .not("watch_token", "is", null)
          .lte("created_at", dueAtIso)
          .order("created_at", { ascending: true })
          .order("id", { ascending: true })
          .range(offset, offset + PAGE_SIZE - 1);
        if (error) throw new Error("reminder_candidates_read_failed");
        const page = Array.isArray(data) ? (data as CandidateDbRow[]) : [];
        rows.push(...page);
        if (page.length < PAGE_SIZE) break;
      }

      const eligible = rows.filter((row) => {
        if (!row.watch_token || !row.watch_token.trim()) return false;
        const createdMs = Date.parse(row.created_at);
        if (!Number.isFinite(createdMs) || createdMs > dueAtMs) return false;
        return true;
      });

      if (eligible.length === 0) return [];

      const alreadyRecorded = new Set<string>();
      for (let i = 0; i < eligible.length; i += SEND_LOOKUP_CHUNK_SIZE) {
        const chunkIds = eligible.slice(i, i + SEND_LOOKUP_CHUNK_SIZE).map((r) => r.id);
        const { data, error } = await db
          .from("webinar_reminder_sends")
          .select("registration_id")
          .eq("reminder", reminder)
          .in("registration_id", chunkIds);
        if (error) throw new Error("reminder_sends_read_failed");
        const found = Array.isArray(data) ? (data as SendIdRow[]) : [];
        for (const row of found) alreadyRecorded.add(row.registration_id);
      }

      return eligible
        .filter((row) => !alreadyRecorded.has(row.id))
        .map((row) => ({
          id: row.id,
          firstName: row.first_name,
          email: row.email,
          watchToken: row.watch_token as string,
          createdAt: row.created_at,
        }));
    },

    async claimSend(registrationId, reminder, sentAtIso) {
      const { data, error } = await db
        .from("webinar_reminder_sends")
        .upsert(
          {
            registration_id: registrationId,
            reminder,
            sent_at: sentAtIso,
            status: "sent",
            error: null,
          },
          { onConflict: "registration_id,reminder", ignoreDuplicates: true },
        )
        .select("registration_id");
      if (error) throw new Error("reminder_claim_failed");
      return Array.isArray(data) && data.length > 0;
    },

    async markSendFailed(registrationId, reminder, errorMessage) {
      const { error } = await db
        .from("webinar_reminder_sends")
        .update({ status: "failed", error: sanitizeReminderError(errorMessage) })
        .eq("registration_id", registrationId)
        .eq("reminder", reminder);
      if (error) throw new Error("reminder_mark_failed");
    },
  };
}

/** Run one batch of due webinar reminder sends (or dry-run count without writing or sending). */
export async function runWebinarReminders(
  deps: RunWebinarRemindersDeps,
): Promise<WebinarRemindersRunResult> {
  const config = deps.config ?? SECOND_PAYCHECK_WEBINAR;
  const nowFn = deps.now ?? (() => new Date());
  const startedAt = nowFn();
  const startedAtMs = startedAt.getTime();
  const activeWindows = getActiveWebinarReminders(config, startedAt);

  if (activeWindows.length === 0) {
    return { reminder: null, due: 0, sent: 0, failed: 0, remaining: 0 };
  }

  const dry = Boolean(deps.dry);
  const maxPerRun = Math.max(0, deps.maxPerRun ?? DEFAULT_MAX_SENDS_PER_RUN);
  const pauseMs = Math.max(0, deps.pauseMs ?? DEFAULT_SEND_PAUSE_MS);
  const maxRuntimeMs = Math.max(0, deps.maxRuntimeMs ?? DEFAULT_MAX_RUNTIME_MS);
  const sleep = deps.sleep ?? defaultSleep;
  const mailer = deps.mailer ?? resendMailer;
  const siteUrl = deps.siteUrl ?? chatUrl;

  let due = 0;
  let sent = 0;
  let failed = 0;
  let remaining = 0;
  let attempted = 0;
  let consecutiveFailures = 0;
  let stopRun = false;

  for (const window of activeWindows) {
    const candidates = await deps.store.listUnsentEligible(
      config.slug,
      window.key,
      window.dueAtIso,
    );
    due += candidates.length;

    if (dry) {
      remaining += candidates.length;
      continue;
    }

    for (let i = 0; i < candidates.length; i++) {
      const loopNowMs = nowFn().getTime();
      if (
        stopRun ||
        attempted >= maxPerRun ||
        loopNowMs - startedAtMs >= maxRuntimeMs ||
        // The window can close while a run is going: never start a send once the next reminder
        // is due or the briefing is about to start.
        loopNowMs < window.dueAtMs ||
        loopNowMs >= window.closesAtMs - SEND_CLOSE_GUARD_MS
      ) {
        remaining += candidates.length - i;
        break;
      }

      const candidate = candidates[i];
      const claimed = await deps.store.claimSend(
        candidate.id,
        window.key,
        nowFn().toISOString(),
      );
      if (!claimed) continue;

      attempted += 1;
      const mail = buildWebinarReminderEmail(
        window.key,
        candidate.firstName,
        config,
        candidate.watchToken,
        siteUrl,
      );

      let outcome: { ok: boolean; error?: string };
      try {
        outcome = await mailer({ to: candidate.email, ...mail });
      } catch (err) {
        outcome = {
          ok: false,
          error: err instanceof Error ? err.message : "send_failed",
        };
      }

      if (outcome.ok) {
        sent += 1;
        consecutiveFailures = 0;
      } else {
        failed += 1;
        consecutiveFailures += 1;
        // A refused or broken provider: stop here so the rest of the list is not burned as
        // failed. The people not yet claimed are picked up by the next run.
        if (outcome.error === RATE_LIMITED_ERROR || consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
          stopRun = true;
        }
        await deps.store
          .markSendFailed(
            candidate.id,
            window.key,
            sanitizeReminderError(outcome.error ?? "send_failed"),
          )
          .catch(() => {});
      }

      const hasMoreInWindow = i + 1 < candidates.length;
      if (
        pauseMs > 0 &&
        hasMoreInWindow &&
        !stopRun &&
        attempted < maxPerRun &&
        nowFn().getTime() - startedAtMs + pauseMs < maxRuntimeMs
      ) {
        await sleep(pauseMs);
      }
    }
  }

  return {
    reminder: activeWindows[0]?.key ?? null,
    due,
    sent,
    failed,
    remaining,
  };
}
