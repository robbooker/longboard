import type { SupabaseClient } from "@supabase/supabase-js";
import { offerThresholdSeconds, type AdminRegistrantRow, type PurchaseTimeMap } from "@/lib/webinar/adminStats";
import {
  chooseFollowupForPerson,
  countSkippedForWatching,
  followupBlockReason,
  getFollowupState,
  isDraftFollowup,
  isWebinarFollowupsEnabled,
  personAtFollowupLimit,
  personQualifiesForFollowup,
  toReceivedMap,
  type FollowupBlockReason,
  type FollowupPerson,
  type FollowupState,
} from "@/lib/webinar/followupEngine";
import { WEBINAR_FOLLOWUPS, WEBINAR_FOLLOWUP_MAX_PER_PERSON, type WebinarFollowupDefinition } from "@/lib/webinar/followups";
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
 * went out and failed; for follow-ups also whether they are open and how many people would get
 * one if it went out now; the current segment counts; unsubscribes; and which emails each person
 * got. Server-only (the client component imports types from here, nothing else).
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
}

export interface WebinarEmailMetrics {
  emails: WebinarEmailMetricRow[];
  segments: Array<{ key: WebinarSegment; label: string; count: number }>;
  flaggedSkipped: number;
  alreadyMembers: number;
  unsubscribed: number;
  /** The most non-deadline follow-ups one person can get, and how many people have had that many. */
  maxPerPerson: number;
  atLimit: number;
  offerTimeSet: boolean;
  followupsOn: boolean;
  remindersOn: boolean;
  /** Registration id -> keys of the emails they got (sent) and the ones that failed. */
  people: Record<string, { sent: string[]; failed: string[] }>;
}

export type EmailSendRecord = { registrationId: string; key: string; status: "sent" | "failed" };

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
  const received = toReceivedMap(input.followupSends.map((s) => ({ registrationId: s.registrationId, emailKey: s.key, status: s.status })));
  const reminderTally = tally(input.reminderSends);
  const followupTally = tally(input.followupSends);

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
  }));

  const open = definitions.filter((d) => getFollowupState(d, input.now) === "open");
  const segmentOf = new Map(people.map((p) => [p.id, context ? segmentForRegistration(p, context) : null]));
  for (const definition of definitions) {
    const state = getFollowupState(definition, input.now);
    let wouldGetNow: number | null = null;
    if (context && state !== "closed") {
      wouldGetNow = 0;
      for (const person of people) {
        const fits =
          state === "open"
            ? chooseFollowupForPerson(person, context, received, open, definitions)?.key === definition.key
            : personQualifiesForFollowup(person, segmentOf.get(person.id) ?? null, definition, received, definitions);
        if (fits) wouldGetNow += 1;
      }
    }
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
      skippedWatching: context ? countSkippedForWatching(people, context, definition, received, definitions) : 0,
    });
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
        .select(`registration_id,${keyColumn},status`)
        .in("registration_id", ids.slice(i, i + CHUNK))
        .order("registration_id", { ascending: true })
        .order(keyColumn, { ascending: true })
        .range(offset, offset + PAGE - 1);
      if (error) throw new Error(`load_${table}: ${error.message ?? "failed"}`);
      const batch = (data ?? []) as unknown as Record<string, unknown>[];
      for (const row of batch) {
        if (typeof row.registration_id !== "string" || typeof row[keyColumn] !== "string") continue;
        out.push({ registrationId: row.registration_id, key: row[keyColumn] as string, status: row.status === "failed" ? "failed" : "sent" });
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
 * Load and summarize. Kept apart from loadWebinarAdminData so the page still shows sign-ups if
 * this part fails (for example before its migration is applied).
 */
export async function loadWebinarEmailMetrics(
  db: SupabaseClient,
  webinar: Pick<WebinarConfig, "slug" | "startsAtIso">,
  rows: readonly AdminRegistrantRow[],
  options: { offerAtSeconds: number | null | undefined; offerUrl: string | null | undefined; now?: Date },
): Promise<WebinarEmailMetrics> {
  const ids = rows.map((r) => r.id);
  const [reminderSends, followupSends, unsubscribedAt, purchases] = await Promise.all([
    loadSends(db, "webinar_reminder_sends", "reminder", ids),
    loadSends(db, "webinar_followup_sends", "email_key", ids),
    loadUnsubscribes(db, webinar.slug),
    loadAllClubPurchases(db),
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
  });
}
