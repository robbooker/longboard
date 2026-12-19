import { chatUrl, type Mailer } from "@/lib/members/welcome";
import { addCalendarDays } from "@/lib/webinarCalendar/ics";
import {
  MONDAY_DEFAULT_COPY,
  MONDAY_EMAIL_KEYS,
  MONDAY_EMAIL_LABEL,
  MONDAY_ROOM_PATH,
  approve,
  buildMondayEmail,
  change,
  copyWarnings,
  countSends,
  defaultSessionFor,
  displayStatus,
  easternDate,
  easternLabel,
  easternParts,
  easternToIso,
  emptyCounts,
  filledCopy,
  isFinished,
  isMondayReminderSendingOn,
  longDate,
  sessionStart,
  skip,
  spokenTime,
  templateFor,
  validDate,
  validTime,
  weekOfFor,
  type MondayActionError,
  type MondayChangeInput,
  type MondayCopy,
  type MondayDisplayStatus,
  type MondayEmailKey,
  type MondayReminderStore,
  type MondaySendCounts,
  type MondaySession,
  type MondayStatus,
} from "@/lib/club/mondayReminders";

/** What /admin/club-monday-reminders shows and does (shared by the page and its API route). */

export type MondayEmailView = {
  key: MondayEmailKey;
  label: string;
  subject: string;
  preview: string;
  html: string;
  sendAtIso: string;
  sendAtLabel: string;
  sendAt: { date: string; time: string };
  template: MondayCopy;
  edited: boolean;
  counts: MondaySendCounts[MondayEmailKey];
};

export type MondaySessionView = {
  id: string;
  weekOf: string;
  sessionDate: string;
  sessionTime: string;
  sessionLabel: string;
  status: MondayStatus;
  displayStatus: MondayDisplayStatus;
  version: number;
  approvedBy: string | null;
  approvedAtLabel: string | null;
  changedAfterApproval: boolean;
  skippedBy: string | null;
  approvalRequestedLabel: string | null;
  finished: boolean;
  emails: MondayEmailView[];
  warnings: string[];
};

export type MondayAdminView = { sending: boolean; audienceCount: number | null; next: MondaySessionView; recent: MondaySessionView[]; placeholders: string };

export const previewLink = () => `${chatUrl()}${MONDAY_ROOM_PATH}`;

export function sessionView(s: MondaySession, counts: MondaySendCounts, now: Date): MondaySessionView {
  return {
    id: s.id,
    weekOf: s.week_of,
    sessionDate: s.session_date,
    sessionTime: s.session_time,
    sessionLabel: `${longDate(s.session_date)} at ${spokenTime(s.session_time)} Eastern`,
    status: s.status,
    displayStatus: displayStatus(s, counts, now),
    version: s.version,
    approvedBy: s.status === "approved" ? s.approved_by : null,
    approvedAtLabel: s.status === "approved" && s.approved_at ? easternLabel(s.approved_at) : null,
    changedAfterApproval: s.status === "waiting" && Boolean(s.approved_at),
    skippedBy: s.status === "skipped" ? s.skipped_by : null,
    approvalRequestedLabel: s.approval_requested_at ? easternLabel(s.approval_requested_at) : null,
    finished: isFinished(s, now),
    emails: MONDAY_EMAIL_KEYS.map((key) => {
      const copy = filledCopy(s, key);
      const sendAtIso = key === "day_before" ? s.day_before_at : s.morning_of_at;
      return {
        key,
        label: MONDAY_EMAIL_LABEL[key],
        subject: copy.subject,
        preview: copy.preview,
        html: buildMondayEmail(s, key, { link: previewLink(), oneTap: true }).html,
        sendAtIso,
        sendAtLabel: `${easternLabel(sendAtIso)} Eastern`,
        sendAt: easternParts(sendAtIso),
        template: templateFor(s, key),
        edited: Boolean(s.copy?.[key]),
        counts: counts[key],
      };
    }),
    warnings: copyWarnings(s),
  };
}

/** The session the page is about: the first one not over yet (a rescheduled one can sit in another week), else this week's. */
export async function loadMondayAdminView(store: MondayReminderStore, now = new Date(), opts: { audience?: boolean } = {}): Promise<MondayAdminView> {
  const week = await store.ensureSession(defaultSessionFor(weekOfFor(now)));
  const today = easternDate(now);
  const around = await store.sessionsBetween(addCalendarDays(today, -7), addCalendarDays(today, 14));
  const open = around.filter((s) => !isFinished(s, now)).sort((a, b) => sessionStart(a).getTime() - sessionStart(b).getTime());
  const next = open[0] ?? week;
  const recent = (await store.recentSessions(8)).filter((s) => s.id !== next.id);
  const counts = countSends(await store.sends([next.id, ...recent.map((s) => s.id)]));
  let audienceCount: number | null = null;
  if (opts.audience !== false) audienceCount = await store.audience().then((list) => list.length).catch(() => null);
  return {
    sending: isMondayReminderSendingOn(),
    audienceCount,
    next: sessionView(next, counts.get(next.id) ?? emptyCounts(), now),
    recent: recent.map((s) => sessionView(s, counts.get(s.id) ?? emptyCounts(), now)),
    placeholders: "{day} = the session’s weekday, {time} = its start time (8 AM), {when} = tomorrow / today, {countdown} = time until it starts (15 minutes)",
  };
}

export type MondayAdminAction =
  | { action: "approve" | "skip"; sessionId: string; version: number }
  | { action: "change"; sessionId: string; version: number; change: MondayChangeInput }
  | { action: "test"; key?: MondayEmailKey; sessionId?: string };

export const ACTION_ERROR_TEXT: Record<MondayActionError | "not_found" | "invalid_request", string> = {
  stale: "Someone changed this session a moment ago. The page has been refreshed: please check it again.",
  finished: "This session’s emails are over; it can’t be changed now.",
  skipped: "This week is skipped. Change it to bring it back first.",
  already_approved: "Already approved.",
  invalid_date: "Pick a session date within the same week.",
  invalid_time: "Pick a session time.",
  invalid_send_times: "Reminder 01 must go before Reminder 02, and Reminder 02 before the session starts.",
  invalid_copy: "Every email needs a subject, preview, at least one paragraph and button words (one line each).",
  no_change: "Nothing changed.",
  not_found: "That session wasn’t found.",
  invalid_request: "That request wasn’t understood.",
};

const intOf = (v: unknown) => (typeof v === "number" && Number.isInteger(v) ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : NaN);
const isKey = (v: unknown): v is MondayEmailKey => v === "day_before" || v === "morning_of";

/** The request body, checked. Send times come as Eastern {date, time} (null: follow the session). */
export function parseMondayAction(body: unknown): MondayAdminAction | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (b.action === "test") return { action: "test", ...(isKey(b.key) ? { key: b.key } : {}), ...(typeof b.sessionId === "string" ? { sessionId: b.sessionId } : {}) };
  const sessionId = typeof b.sessionId === "string" ? b.sessionId : "";
  const version = intOf(b.version);
  if (!sessionId || !Number.isFinite(version)) return null;
  if (b.action === "approve" || b.action === "skip") return { action: b.action, sessionId, version };
  if (b.action !== "change") return null;
  const c = (b.change ?? {}) as Record<string, unknown>;
  const input: MondayChangeInput = {};
  if (c.sessionDate !== undefined) {
    if (!validDate(c.sessionDate)) return null;
    input.sessionDate = c.sessionDate;
  }
  if (c.sessionTime !== undefined) {
    if (!validTime(c.sessionTime)) return null;
    input.sessionTime = c.sessionTime;
  }
  for (const [field, target] of [["dayBefore", "dayBeforeAt"], ["morningOf", "morningOfAt"]] as const) {
    const v = c[field];
    if (v === undefined) continue;
    if (v === null) {
      input[target] = null;
      continue;
    }
    const at = v as Record<string, unknown>;
    if (!validDate(at.date) || !validTime(at.time)) return null;
    input[target] = easternToIso(at.date, at.time);
  }
  if (c.copy && typeof c.copy === "object") {
    input.copy = {};
    for (const key of MONDAY_EMAIL_KEYS) {
      if (!(key in (c.copy as object))) continue;
      input.copy[key] = (c.copy as Record<string, unknown>)[key] as MondayCopy | null;
    }
  }
  return { action: "change", sessionId, version, change: input };
}

export type MondayActionOutcome = { ok: true; message: string } | { ok: false; status: number; error: string; message: string };

/** Apply an approve / change / skip, atomically on the version the admin saw. */
export async function applyMondayAction(store: MondayReminderStore, action: Exclude<MondayAdminAction, { action: "test" }>, by: string, now = new Date()): Promise<MondayActionOutcome> {
  const s = await store.session(action.sessionId);
  if (!s) return { ok: false, status: 404, error: "not_found", message: ACTION_ERROR_TEXT.not_found };
  const result =
    action.action === "change" ? change(s, action.version, action.change, by, now) : action.action === "approve" ? approve(s, action.version, by, now) : skip(s, action.version, by, now);
  if (!result.ok) return { ok: false, status: result.error === "stale" ? 409 : 400, error: result.error, message: ACTION_ERROR_TEXT[result.error] };
  const saved = await store.updateSession(s.id, s.version, result.patch);
  if (!saved) return { ok: false, status: 409, error: "stale", message: ACTION_ERROR_TEXT.stale };
  const message =
    action.action === "approve"
      ? "Approved. Both emails will go at their send times."
      : action.action === "skip"
        ? "Skipped. Nothing more goes out for this session."
        : "Saved. The emails need your approval again before anything more goes out.";
  return { ok: true, message };
}

/** "Send a test to me": the email(s) for this session, "[TEST] " in the subject, the button opening the room (no sign-in token, no tracking). */
export async function sendMondayTest(store: MondayReminderStore, mailer: Mailer, to: string, opts: { key?: MondayEmailKey; sessionId?: string } = {}, now = new Date()) {
  const s = (opts.sessionId ? await store.session(opts.sessionId) : null) ?? (await store.ensureSession(defaultSessionFor(weekOfFor(now))));
  const keys = opts.key ? [opts.key] : [...MONDAY_EMAIL_KEYS];
  const results: { key: MondayEmailKey; ok: boolean }[] = [];
  for (const key of keys) {
    const mail = buildMondayEmail(s, key, { link: previewLink() });
    const sent = await mailer({ ...mail, to, subject: `[TEST] ${mail.subject}`, tag: `${mail.tag}-test` }).catch(() => ({ ok: false }));
    results.push({ key, ok: sent.ok });
  }
  return results;
}

export { MONDAY_DEFAULT_COPY };
