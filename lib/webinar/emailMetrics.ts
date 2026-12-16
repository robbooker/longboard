import type { SupabaseClient } from "@supabase/supabase-js";
import { offerThresholdSeconds, type AdminRegistrantRow, type PurchaseTimeMap } from "@/lib/webinar/adminStats";
import {
  chooseFollowupForPerson,
  countFollowupHolds,
  decideFollowup,
  followupBlockReason,
  followupCanBeDue,
  getFollowupState,
  isDraftFollowup,
  isFollowupQuietHours,
  isWebinarFollowupsEnabled,
  personAtFollowupLimit,
  toReceivedMap,
  triggerDueAtMs,
  type FollowupBlockReason,
  type FollowupPerson,
  type FollowupState,
} from "@/lib/webinar/followupEngine";
import {
  FOLLOWUP_CLICKED_OFFER_EXTRA,
  FOLLOWUP_MAX_PER_DAY,
  FOLLOWUP_QUIET_END_HOUR_ET,
  FOLLOWUP_QUIET_START_HOUR_ET,
  FOLLOWUP_TRIGGER_DELAY_MINUTES,
  WEBINAR_FOLLOWUPS,
  WEBINAR_FOLLOWUP_MAX_PER_PERSON,
  type WebinarFollowupDefinition,
} from "@/lib/webinar/followups";
import { WEBINAR_REMINDER_KEYS, getWebinarReminderWindows, isWebinarRemindersEnabled } from "@/lib/webinar/reminders";
import type { WebinarConfig } from "@/lib/webinar/secondPaycheck";
import {
  WEBINAR_SEGMENTS,
  WEBINAR_SEGMENT_LABELS,
  countSegments,
  loadAllClubPurchases,
  segmentForRegistration,
  type WebinarSegment,
  type WebinarSegmentContext,
} from "@/lib/webinar/segments";

/**
 * The "Emails" numbers on the registrations admin page: for each reminder and follow-up, how many
 * went out and failed; for follow-ups also whether they are open, how many people would get one
 * if a run happened now, who is skipped or held (watching, quiet hours, limits), and who clicked
 * its link and watched after; the current segment counts; unsubscribes; watch statistics (page
 * opens, visits, watch time); and which emails each person got. Server-only (the client
 * component imports types from here, nothing else).
 */

export const WEBINAR_REMINDER_LABELS: Readonly<Record<string, string>> = {
  day_before: "Reminder: day before",
  morning_of: "Reminder: morning of",
  hour_before: "Reminder: hour before",
  at_start: "Reminder: at the start",
};

export interface WebinarEmailMetricRow {
  kind: "reminder" | "followup";
  key: string;
  label: string;
  /** Who it goes to, in plain words. */
  audience: string;
  sendAtIso: string | null;
  sent: number;
  failed: number;
  /** Follow-ups only (null for reminders). */
  state: FollowupState | null;
  draft: boolean;
  blocked: FollowupBlockReason | null;
  /** Follow-ups only: people who would get it if a run happened now (null once closed). */
  wouldGetNow: number | null;
  /** Follow-ups only: people skipped for it because they were watching within the hour before its send time (or since). */
  skippedWatching: number;
  /** Follow-ups only: the group's first email, also sent about an hour after someone moves up into the group. */
  trigger: boolean;
  /** Follow-ups only: the last-chance deadline email (outside the per-person limit). */
  deadline: boolean;
  /** Follow-ups only: people who would get it now but it is quiet hours (they get it at 8 AM Eastern). */
  heldQuietHours: number;
  /** Follow-ups only: people who would get it but have had the most follow-ups. */
  heldLimit: number;
  /** Follow-ups only: people who would get it but already had a follow-up today (Eastern). */
  heldToday: number;
  /** People who opened the briefing page from this email's link (unique); null when not tracked (reminders) or not available. */
  clicked: number | null;
  /** Of those, people who watched (a saved watch position) at or after their click. */
  watchedAfterClick: number | null;
}

/** The follow-up limits, for the limits line (the client cannot import the settings). */
export interface WebinarFollowupLimits {
  maxPerPerson: number;
  perDay: number;
  clickedOfferExtra: number;
  quietStartHourEt: number;
  quietEndHourEt: number;
  triggerDelayMinutes: number;
}

/** Watch statistics from the briefing page (null when its columns are not there yet). */
export interface WebinarWatchStatsTotals {
  /** People who opened the briefing page with their own link at least once. */
  openedPage: number;
  /** All openings added up. */
  pageOpens: number;
  /** People who opened the page but never played the main video. */
  openedNotWatched: number;
  /** People who came back on a separate visit (30 minutes or more apart) at least once. */
  returnVisitors: number;
  /** All return visits added up (visits after the first). */
  returnVisits: number;
  /** Seconds of the main video really played, everyone added up. */
  watchSecondsTotal: number;
  /** People with any watch time. */
  watchers: number;
}

export interface WebinarPersonWatchStats {
  opens: number;
  visits: number;
  watchSeconds: number;
}

export type WebinarWatchStatsRow = { id: string; pageOpenedAt: string | null; pageOpenCount: number; visitCount: number; watchSecondsTotal: number };
export type WebinarEmailClickRecord = { registrationId: string; key: string; clickedAt: string };

export interface WebinarEmailMetrics {
  emails: WebinarEmailMetricRow[];
  segments: Array<{ key: WebinarSegment; label: string; count: number }>;
  flaggedSkipped: number;
  alreadyMembers: number;
  unsubscribed: number;
  /** The most non-deadline follow-ups one person can get, and how many people have had that many. */
  maxPerPerson: number;
  atLimit: number;
  limits: WebinarFollowupLimits;
  /** True when it is quiet hours (9 PM to 8 AM Eastern) right now. */
  quietHoursNow: boolean;
  watchStats: WebinarWatchStatsTotals | null;
  /** Registration id -> page opens, visits and watch seconds (empty when watch statistics are not available). */
  personStats: Record<string, WebinarPersonWatchStats>;
  offerTimeSet: boolean;
  followupsOn: boolean;
  remindersOn: boolean;
  /** Registration id -> keys of the emails they got (sent) and the ones that failed. */
  people: Record<string, { sent: string[]; failed: string[] }>;
}

export type EmailSendRecord = { registrationId: string; key: string; status: "sent" | "failed"; sentAt?: string | null };

export interface SummarizeWebinarEmailsInput {
  webinar: Pick<WebinarConfig, "startsAtIso">;
  rows: readonly AdminRegistrantRow[];
  purchases: PurchaseTimeMap;
  reminderSends: readonly EmailSendRecord[];
  followupSends: readonly EmailSendRecord[];
  /** Registration id -> unsubscribed_at. */
  unsubscribedAt: ReadonlyMap<string, string>;
  offerAtSeconds: number | null | undefined;
  offerUrl: string | null | undefined;
  now: Date;
  definitions?: readonly WebinarFollowupDefinition[];
  followupsOn?: boolean;
  remindersOn?: boolean;
  /** Watch statistics per registration (null or left out: not available). */
  watchStats?: readonly WebinarWatchStatsRow[] | null;
  /** Email link clicks (null or left out: not available). */
  clicks?: readonly WebinarEmailClickRecord[] | null;
  config?: Pick<WebinarConfig, "closesAtIso">;
}

function toPerson(row: AdminRegistrantRow, unsubscribedAt: ReadonlyMap<string, string>): FollowupPerson {
  return {
    id: row.id,
    first_name: row.firstName,
    email: row.email,
    watch_token: "",
    flagged: row.flagged,
    created_at: row.createdAt,
    first_watched_at: row.firstWatchedAt,
    last_watched_at: row.lastWatchedAt,
    max_position_seconds: row.maxPositionSeconds,
    offer_clicked_at: row.offerClickedAt,
    unsubscribed_at: unsubscribedAt.get(row.id) ?? null,
  };
}

function tally(sends: readonly EmailSendRecord[]): Map<string, { sent: number; failed: number }> {
  const out = new Map<string, { sent: number; failed: number }>();
  for (const send of sends) {
    const entry = out.get(send.key) ?? { sent: 0, failed: 0 };
    if (send.status === "failed") entry.failed += 1;
    else entry.sent += 1;
    out.set(send.key, entry);
  }
  return out;
}

/** Pure: every number on the admin page's Emails section. */
export function summarizeWebinarEmails(input: SummarizeWebinarEmailsInput): WebinarEmailMetrics {
  const definitions = input.definitions ?? WEBINAR_FOLLOWUPS;
  const offerThreshold = offerThresholdSeconds(input.offerAtSeconds);
  const people = input.rows.map((row) => toPerson(row, input.unsubscribedAt));
  const startsAtIso = input.webinar.startsAtIso;
  const context: WebinarSegmentContext | null = startsAtIso ? { startsAtIso, offerThreshold, purchases: input.purchases } : null;
  const received = toReceivedMap(input.followupSends.map((s) => ({ registrationId: s.registrationId, emailKey: s.key, status: s.status, sentAt: s.sentAt ?? null })));
  const reminderTally = tally(input.reminderSends);
  const followupTally = tally(input.followupSends);

  const nowMs = input.now.getTime();
  const clicksByKey = new Map<string, WebinarEmailClickRecord[]>();
  for (const click of input.clicks ?? []) {
    const list = clicksByKey.get(click.key) ?? [];
    list.push(click);
    clicksByKey.set(click.key, list);
  }
  const lastWatched = new Map(input.rows.map((r) => [r.id, r.lastWatchedAt ? Date.parse(r.lastWatchedAt) : Number.NaN]));
  const clickNumbers = (key: string) => {
    if (!input.clicks) return { clicked: null, watchedAfterClick: null };
    const list = clicksByKey.get(key) ?? [];
    let watchedAfterClick = 0;
    for (const click of list) {
      const watchedMs = lastWatched.get(click.registrationId) ?? Number.NaN;
      if (Number.isFinite(watchedMs) && watchedMs >= Date.parse(click.clickedAt)) watchedAfterClick += 1;
    }
    return { clicked: list.length, watchedAfterClick };
  };

  const reminderTimes = new Map(getWebinarReminderWindows(input.webinar).map((w) => [w.key as string, w.dueAtIso]));
  const emails: WebinarEmailMetricRow[] = WEBINAR_REMINDER_KEYS.map((key) => ({
    kind: "reminder",
    key,
    label: WEBINAR_REMINDER_LABELS[key] ?? key,
    audience: "Everyone signed up",
    sendAtIso: reminderTimes.get(key) ?? null,
    sent: reminderTally.get(key)?.sent ?? 0,
    failed: reminderTally.get(key)?.failed ?? 0,
    state: null,
    draft: false,
    blocked: null,
    wouldGetNow: null,
    skippedWatching: 0,
    trigger: false,
    deadline: false,
    heldQuietHours: 0,
    heldLimit: 0,
    heldToday: 0,
    // Reminder links do not say which reminder they came from yet: not counted per email.
    clicked: null,
    watchedAfterClick: null,
  }));

  const segmentOf = new Map(people.map((p) => [p.id, context ? segmentForRegistration(p, context) : null]));
  const dueNow = definitions.filter((d) => followupCanBeDue(d, input.now, input.config));
  for (const definition of definitions) {
    const state = getFollowupState(definition, input.now);
    const sendMs = Date.parse(definition.sendAtIso);
    const canBeDue = dueNow.includes(definition);
    // Upcoming emails are counted as at their send time, if nothing changes until then.
    const atMs = state === "upcoming" && Number.isFinite(sendMs) ? sendMs : nowMs;
    let wouldGetNow: number | null = null;
    if (context && (state === "upcoming" || canBeDue)) {
      wouldGetNow = 0;
      for (const person of people) {
        let fits: boolean;
        if (canBeDue) {
          fits = chooseFollowupForPerson(person, context, received, dueNow, definitions, nowMs, input.config)?.definition.key === definition.key;
        } else {
          // A first email that is not open yet: counted as at the moment it would be due for them
          // (an hour after they stop, if that is later); waiting for 8 AM still counts.
          const at = definition.trigger ? Math.max(atMs, triggerDueAtMs(person, definition)) : atMs;
          const decision = decideFollowup(person, segmentOf.get(person.id) ?? null, definition, received, definitions, at, { config: input.config });
          fits = decision.due || (definition.trigger === true && decision.reason === "quiet_hours");
        }
        if (fits) wouldGetNow += 1;
      }
    }
    const holds = context
      ? countFollowupHolds(people, context, definition, received, definitions, atMs, input.config)
      : { skippedWatching: 0, heldQuietHours: 0, heldLimit: 0, heldToday: 0 };
    emails.push({
      kind: "followup",
      key: definition.key,
      label: definition.label,
      audience: definition.segments.map((s) => WEBINAR_SEGMENT_LABELS[s]).join(", "),
      sendAtIso: definition.sendAtIso,
      sent: followupTally.get(definition.key)?.sent ?? 0,
      failed: followupTally.get(definition.key)?.failed ?? 0,
      state,
      draft: isDraftFollowup(definition),
      blocked: followupBlockReason(definition, { offerThreshold, offerUrl: input.offerUrl }),
      wouldGetNow,
      ...holds,
      trigger: Boolean(definition.trigger),
      deadline: Boolean(definition.deadline),
      ...clickNumbers(definition.key),
    });
  }

  let watchStats: WebinarWatchStatsTotals | null = null;
  const personStats: Record<string, WebinarPersonWatchStats> = {};
  if (input.watchStats) {
    const flagged = new Set(input.rows.filter((r) => r.flagged).map((r) => r.id));
    const watchedIds = new Set(input.rows.filter((r) => r.firstWatchedAt).map((r) => r.id));
    watchStats = { openedPage: 0, pageOpens: 0, openedNotWatched: 0, returnVisitors: 0, returnVisits: 0, watchSecondsTotal: 0, watchers: 0 };
    for (const stat of input.watchStats) {
      personStats[stat.id] = { opens: stat.pageOpenCount, visits: stat.visitCount, watchSeconds: stat.watchSecondsTotal };
      if (flagged.has(stat.id)) continue;
      if (stat.pageOpenedAt || stat.pageOpenCount > 0) {
        watchStats.openedPage += 1;
        if (!watchedIds.has(stat.id)) watchStats.openedNotWatched += 1;
      }
      watchStats.pageOpens += stat.pageOpenCount;
      if (stat.visitCount > 1) {
        watchStats.returnVisitors += 1;
        watchStats.returnVisits += stat.visitCount - 1;
      }
      watchStats.watchSecondsTotal += stat.watchSecondsTotal;
      if (stat.watchSecondsTotal > 0) watchStats.watchers += 1;
    }
  }

  const counts = context ? countSegments(people, context) : null;
  const byPerson: Record<string, { sent: string[]; failed: string[] }> = {};
  const order = new Map(emails.map((e, i) => [e.key, i]));
  for (const send of [...input.reminderSends, ...input.followupSends]) {
    const entry = (byPerson[send.registrationId] ??= { sent: [], failed: [] });
    (send.status === "failed" ? entry.failed : entry.sent).push(send.key);
  }
  for (const entry of Object.values(byPerson)) {
    entry.sent.sort((a, b) => (order.get(a) ?? 99) - (order.get(b) ?? 99));
    entry.failed.sort((a, b) => (order.get(a) ?? 99) - (order.get(b) ?? 99));
  }

  return {
    emails,
    segments: WEBINAR_SEGMENTS.map((key) => ({ key, label: WEBINAR_SEGMENT_LABELS[key], count: counts?.segments[key] ?? 0 })),
    flaggedSkipped: counts?.flaggedSkipped ?? people.filter((p) => p.flagged).length,
    alreadyMembers: counts?.alreadyMembers ?? 0,
    unsubscribed: people.filter((p) => p.unsubscribed_at).length,
    maxPerPerson: WEBINAR_FOLLOWUP_MAX_PER_PERSON,
    atLimit: people.filter((p) => personAtFollowupLimit(p.id, received, definitions)).length,
    limits: {
      maxPerPerson: WEBINAR_FOLLOWUP_MAX_PER_PERSON,
      perDay: FOLLOWUP_MAX_PER_DAY,
      clickedOfferExtra: FOLLOWUP_CLICKED_OFFER_EXTRA,
      quietStartHourEt: FOLLOWUP_QUIET_START_HOUR_ET,
      quietEndHourEt: FOLLOWUP_QUIET_END_HOUR_ET,
      triggerDelayMinutes: FOLLOWUP_TRIGGER_DELAY_MINUTES,
    },
    quietHoursNow: isFollowupQuietHours(nowMs),
    watchStats,
    personStats,
    offerTimeSet: offerThreshold !== null,
    followupsOn: input.followupsOn ?? isWebinarFollowupsEnabled(),
    remindersOn: input.remindersOn ?? isWebinarRemindersEnabled(),
    people: byPerson,
  };
}

/** Up to 100 people per request, each request paged, so the 1000-row limit never cuts it short. */
const CHUNK = 100;
const PAGE = 1000;
const EPOCH = "1970-01-01T00:00:00.000Z";

async function loadSends(db: SupabaseClient, table: string, keyColumn: string, ids: readonly string[]): Promise<EmailSendRecord[]> {
  const out: EmailSendRecord[] = [];
  for (let i = 0; i < ids.length; i += CHUNK) {
    for (let offset = 0; ; offset += PAGE) {
      const { data, error } = await db
        .from(table)
        .select(`registration_id,${keyColumn},status,sent_at`)
        .in("registration_id", ids.slice(i, i + CHUNK))
        .order("registration_id", { ascending: true })
        .order(keyColumn, { ascending: true })
        .range(offset, offset + PAGE - 1);
      if (error) throw new Error(`load_${table}: ${error.message ?? "failed"}`);
      const batch = (data ?? []) as unknown as Record<string, unknown>[];
      for (const row of batch) {
        if (typeof row.registration_id !== "string" || typeof row[keyColumn] !== "string") continue;
        out.push({
          registrationId: row.registration_id,
          key: row[keyColumn] as string,
          status: row.status === "failed" ? "failed" : "sent",
          sentAt: typeof row.sent_at === "string" ? row.sent_at : null,
        });
      }
      if (batch.length < PAGE) break;
    }
  }
  return out;
}

async function loadUnsubscribes(db: SupabaseClient, slug: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await db
      .from("webinar_registrations")
      .select("id,unsubscribed_at")
      .eq("webinar_slug", slug)
      .gte("unsubscribed_at", EPOCH)
      .order("id", { ascending: true })
      .range(offset, offset + PAGE - 1);
    if (error) throw new Error(`load_unsubscribes: ${error.message ?? "failed"}`);
    const batch = (data ?? []) as unknown as Record<string, unknown>[];
    for (const row of batch) {
      if (typeof row.id === "string" && typeof row.unsubscribed_at === "string") out.set(row.id, row.unsubscribed_at);
    }
    if (batch.length < PAGE) break;
  }
  return out;
}

/**
 * Page opens, visits and watch time per registration. Best effort: null (shown as "not available
 * yet") when the columns are not there, for example before the watch-stats migration is applied.
 */
async function loadWatchStats(db: SupabaseClient, slug: string): Promise<WebinarWatchStatsRow[] | null> {
  const out: WebinarWatchStatsRow[] = [];
  try {
    for (let offset = 0; ; offset += PAGE) {
      const { data, error } = await db
        .from("webinar_registrations")
        .select("id,page_opened_at,page_open_count,visit_count,watch_seconds_total")
        .eq("webinar_slug", slug)
        .order("id", { ascending: true })
        .range(offset, offset + PAGE - 1);
      if (error) return null;
      const batch = (data ?? []) as unknown as Record<string, unknown>[];
      for (const row of batch) {
        if (typeof row.id !== "string") continue;
        out.push({
          id: row.id,
          pageOpenedAt: typeof row.page_opened_at === "string" ? row.page_opened_at : null,
          pageOpenCount: Number(row.page_open_count) || 0,
          visitCount: Number(row.visit_count) || 0,
          watchSecondsTotal: Number(row.watch_seconds_total) || 0,
        });
      }
      if (batch.length < PAGE) break;
    }
  } catch {
    return null;
  }
  return out;
}

/** Unique email link clicks for these registrations. Best effort: null when the table is not there yet. */
async function loadEmailClicks(db: SupabaseClient, ids: readonly string[]): Promise<WebinarEmailClickRecord[] | null> {
  const out: WebinarEmailClickRecord[] = [];
  try {
    for (let i = 0; i < ids.length; i += CHUNK) {
      for (let offset = 0; ; offset += PAGE) {
        const { data, error } = await db
          .from("webinar_email_clicks")
          .select("registration_id,email_key,clicked_at")
          .in("registration_id", ids.slice(i, i + CHUNK))
          .order("registration_id", { ascending: true })
          .order("email_key", { ascending: true })
          .range(offset, offset + PAGE - 1);
        if (error) return null;
        const batch = (data ?? []) as unknown as Record<string, unknown>[];
        for (const row of batch) {
          if (typeof row.registration_id !== "string" || typeof row.email_key !== "string" || typeof row.clicked_at !== "string") continue;
          out.push({ registrationId: row.registration_id, key: row.email_key, clickedAt: row.clicked_at });
        }
        if (batch.length < PAGE) break;
      }
    }
  } catch {
    return null;
  }
  return out;
}

/**
 * Load and summarize. Kept apart from loadWebinarAdminData so the page still shows sign-ups if
 * this part fails (for example before its migration is applied).
 */
export async function loadWebinarEmailMetrics(
  db: SupabaseClient,
  webinar: Pick<WebinarConfig, "slug" | "startsAtIso" | "closesAtIso">,
  rows: readonly AdminRegistrantRow[],
  options: { offerAtSeconds: number | null | undefined; offerUrl: string | null | undefined; now?: Date },
): Promise<WebinarEmailMetrics> {
  const ids = rows.map((r) => r.id);
  const [reminderSends, followupSends, unsubscribedAt, purchases, watchStats, clicks] = await Promise.all([
    loadSends(db, "webinar_reminder_sends", "reminder", ids),
    loadSends(db, "webinar_followup_sends", "email_key", ids),
    loadUnsubscribes(db, webinar.slug),
    loadAllClubPurchases(db),
    loadWatchStats(db, webinar.slug),
    loadEmailClicks(db, ids),
  ]);
  return summarizeWebinarEmails({
    webinar,
    rows,
    purchases,
    reminderSends,
    followupSends,
    unsubscribedAt,
    offerAtSeconds: options.offerAtSeconds,
    offerUrl: options.offerUrl,
    now: options.now ?? new Date(),
    watchStats,
    clicks,
    config: webinar,
  });
}
