import type { SupabaseClient } from "@supabase/supabase-js";
import { chatUrl, resendMailer, type Mail, type Mailer } from "@/lib/members/welcome";
import { offerThresholdSeconds, type PurchaseTimeMap } from "@/lib/webinar/adminStats";
import {
  FOLLOWUP_CLICKED_OFFER_EXTRA,
  FOLLOWUP_MAX_PER_DAY,
  FOLLOWUP_QUIET_END_HOUR_ET,
  FOLLOWUP_QUIET_START_HOUR_ET,
  FOLLOWUP_SEND_WINDOW_HOURS,
  FOLLOWUP_TRIGGER_DELAY_MINUTES,
  FOLLOWUP_TRIGGER_VALID_HOURS,
  FOLLOWUP_WATCHING_SKIP_MINUTES,
  WEBINAR_FOLLOWUPS,
  WEBINAR_FOLLOWUP_MAX_PER_PERSON,
  type WebinarFollowupDefinition,
} from "@/lib/webinar/followups";
import { offerUrlForRegistration } from "@/lib/webinar/offerLink";
import { WEBINAR_EMAIL_FROM_NAME, WEBINAR_EMAIL_RISK_TEXT, buildWebinarTokenUrl, escapeHtml, renderWebinarEmailHtml } from "@/lib/webinar/register";
import { SECOND_PAYCHECK_WEBINAR, type WebinarConfig } from "@/lib/webinar/secondPaycheck";
import {
  countSegments,
  loadAllClubPurchases,
  segmentForRegistration,
  type WebinarSegment,
  type WebinarSegmentContext,
  type WebinarSegmentCounts,
} from "@/lib/webinar/segments";
import { buildWebinarUnsubscribeOneClickUrl, buildWebinarUnsubscribeUrl, webinarUnsubscribeToken } from "@/lib/webinar/unsubscribe";

/**
 * Sends the after-webinar follow-ups defined in lib/webinar/followups.ts. The same safety rails as
 * the reminders (lib/webinar/reminders.ts): owner switch, claim before send (one row per person
 * and email, so an email never goes twice), about one send a second, a run budget, a stop after
 * failures, and a refused send is never retried.
 */

export const WEBINAR_FOLLOWUP_MAIL_TAG = "webinar-followup";
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
/** An email can go out from its send time until this long after it, never later. */
export const FOLLOWUP_SEND_WINDOW_MS = FOLLOWUP_SEND_WINDOW_HOURS * HOUR_MS;
/** See lib/webinar/reminders.ts: 600 ms pause plus the request is about one send a second. */
export const DEFAULT_FOLLOWUP_MAX_SENDS_PER_RUN = 200;
export const DEFAULT_FOLLOWUP_PAUSE_MS = 600;
export const DEFAULT_FOLLOWUP_MAX_RUNTIME_MS = 240_000;
/** Anyone with watch activity this close before a calendar email's send time (or later) is skipped for that email. */
export const FOLLOWUP_WATCHING_SKIP_MS = FOLLOWUP_WATCHING_SKIP_MINUTES * MINUTE_MS;
/** A group's first email goes once the person has had no watch activity for this long. */
export const FOLLOWUP_TRIGGER_DELAY_MS = FOLLOWUP_TRIGGER_DELAY_MINUTES * MINUTE_MS;
/** A triggered email can go out until this long after it became due. */
export const FOLLOWUP_TRIGGER_VALID_MS = FOLLOWUP_TRIGGER_VALID_HOURS * HOUR_MS;
/** No new send is started this close to the end of an email's window (a send can take 8 s). */
export const FOLLOWUP_SEND_CLOSE_GUARD_MS = 30_000;
/** Stop the run after this many failed sends in a row; the people left are tried by the next run. */
export const FOLLOWUP_MAX_CONSECUTIVE_FAILURES = 3;
/** During a run, purchases and unsubscribes are read again this often, so a buyer stops at once. */
export const FOLLOWUP_REFRESH_MS = 60_000;
const RATE_LIMITED_ERROR = "resend_429";
const PAGE_SIZE = 1000;
/** Up to 100 people per request, and each request paged, so no row limit can cut the list short. */
const LOOKUP_CHUNK_SIZE = 100;
const KEY_RE = /^[a-z0-9_]{1,60}$/;

export type FollowupState = "upcoming" | "open" | "closed";
export type FollowupBlockReason = "draft" | "offer_time_not_set" | "offer_url_missing";

/** What the sender needs about one registration (the watch token makes the personal link). */
export interface FollowupPerson {
  id: string;
  first_name: string;
  email: string;
  watch_token: string;
  flagged: boolean;
  created_at: string;
  first_watched_at: string | null;
  /** Updated on every saved watch position (lib/webinar/watch.ts recordProgress). */
  last_watched_at: string | null;
  max_position_seconds: number;
  offer_clicked_at: string | null;
  unsubscribed_at: string | null;
}

export type FollowupSendStatus = "sent" | "failed";

/** One recorded follow-up for one person: sent or failed, and when it was claimed (null when unknown). */
export interface FollowupSendRecord {
  status: FollowupSendStatus;
  sentAtMs: number | null;
}

/** Registration id -> each follow-up recorded for them (key -> record). */
export type FollowupReceived = ReadonlyMap<string, ReadonlyMap<string, FollowupSendRecord>>;

/** One recorded follow-up row. A row with no status counts as sent (the table's default). */
export type FollowupReceivedRow = { registrationId: string; emailKey: string; status?: FollowupSendStatus; sentAt?: string | null };

export interface WebinarFollowupStore {
  loadPeople(webinarSlug: string): Promise<FollowupPerson[]>;
  /** Lower-cased email -> every qualifying club purchase time (before and after the start). */
  loadPurchases(): Promise<PurchaseTimeMap>;
  loadReceived(registrationIds: readonly string[]): Promise<FollowupReceivedRow[]>;
  claimSend(registrationId: string, emailKey: string, sentAtIso: string): Promise<boolean>;
  markSendFailed(registrationId: string, emailKey: string, error: string): Promise<void>;
}

export interface RunWebinarFollowupsDeps {
  config?: Pick<WebinarConfig, "slug" | "title" | "startsAtIso" | "closesAtIso">;
  definitions?: readonly WebinarFollowupDefinition[];
  offerAtSeconds: number | null | undefined;
  offerUrl: string | null | undefined;
  store: WebinarFollowupStore;
  mailer?: Mailer;
  siteUrl?: () => string;
  /** Secret behind the unsubscribe links (default SUPABASE_SERVICE_ROLE_KEY). */
  unsubscribeSecret?: string;
  now?: () => Date;
  dry?: boolean;
  maxPerRun?: number;
  pauseMs?: number;
  maxRuntimeMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** Counts only: never an email address or a name. */
export interface WebinarFollowupEmailResult {
  key: string;
  due: number;
  sent: number;
  failed: number;
  remaining: number;
  /** Of `due`, how many were triggered (a group's first email after its calendar time). */
  triggered: number;
  /** Why a live run sent none of it (a dry run reports it too, but still counts). */
  refused: FollowupBlockReason | null;
  /** Calendar emails: people who would have got it but were watching within the hour before its send time (or since): skipped for good. */
  skippedWatching: number;
  /** People due it now but held until 8 AM Eastern (quiet hours). */
  heldQuietHours: number;
  /** People who would get it but have had the most follow-ups (the per-person limit). */
  heldLimit: number;
  /** People who would get it but already had a follow-up today (Eastern). */
  heldToday: number;
}

export type WebinarFollowupStop = "no_start_time" | "unsubscribe_not_configured" | "rate_limited" | "failures" | "budget" | null;

export interface WebinarFollowupsRunResult {
  /** Emails that can be due now: calendar emails in their window, and first emails that can be triggered. */
  open: string[];
  offerTimeSet: boolean;
  /** True when it is quiet hours in Eastern time: nothing is sent. */
  quietHours: boolean;
  segments: WebinarSegmentCounts | null;
  flaggedSkipped: number;
  alreadyMembers: number;
  unsubscribed: number;
  /** The most non-deadline follow-ups one person can get (WEBINAR_FOLLOWUP_MAX_PER_PERSON). */
  maxPerPerson: number;
  /** People who have already been sent that many, so get no more (except the deadline email and the clicked-offer extra). */
  atLimit: number;
  emails: WebinarFollowupEmailResult[];
  due: number;
  sent: number;
  failed: number;
  remaining: number;
  /** People due an email a live run would not send (draft, offer time, offer link). */
  refused: number;
  /** People who stopped qualifying during the run (bought, unsubscribed, watched, quiet hours began). */
  dropped: number;
  stopped: WebinarFollowupStop;
  /** Plain-words notes for whoever reads the answer. */
  notes: string[];
}

export function isWebinarFollowupsEnabled(envValue: string | undefined = process.env.WEBINAR_FOLLOWUPS): boolean {
  return typeof envValue === "string" && envValue.trim().toLowerCase() === "on";
}

export function isValidFollowupKey(key: unknown): key is string {
  return typeof key === "string" && KEY_RE.test(key);
}

/** Words that mark copy as not ready: "[DRAFT]" or "Placeholder" anywhere a reader would see (any case). */
const NOT_READY_RE = /\[draft\]|placeholder/i;

type FollowupCopy = Pick<WebinarFollowupDefinition, "subject" | "preview" | "greeting" | "body" | "buttonLabel" | "afterButton" | "signOff">;

/** True when any words a reader would see still say "[DRAFT]" or "Placeholder". */
export function isDraftFollowup(definition: FollowupCopy): boolean {
  const words = [
    definition.subject,
    definition.preview,
    definition.greeting,
    ...definition.body,
    definition.buttonLabel,
    ...definition.afterButton,
    definition.signOff,
  ];
  return words.some((text) => NOT_READY_RE.test(text));
}

/** True when an email goes to reached_offer or left_early but not both: it needs the offer time. */
export function followupNeedsOfferTime(definition: Pick<WebinarFollowupDefinition, "segments">): boolean {
  return definition.segments.includes("reached_offer") !== definition.segments.includes("left_early");
}

/** Why a live run must not send this email right now, or null when it may. */
export function followupBlockReason(
  definition: WebinarFollowupDefinition,
  options: { offerThreshold: number | null; offerUrl: string | null | undefined },
): FollowupBlockReason | null {
  if (isDraftFollowup(definition)) return "draft";
  if (options.offerThreshold === null && followupNeedsOfferTime(definition)) return "offer_time_not_set";
  if (definition.buttonTarget === "offer" && !options.offerUrl) return "offer_url_missing";
  return null;
}

/** A calendar email's window: from its send time for FOLLOWUP_SEND_WINDOW_HOURS. */
export function getFollowupWindow(definition: Pick<WebinarFollowupDefinition, "sendAtIso">): { opensAtMs: number; closesAtMs: number } | null {
  const opensAtMs = Date.parse(definition.sendAtIso);
  if (!Number.isFinite(opensAtMs)) return null;
  return { opensAtMs, closesAtMs: opensAtMs + FOLLOWUP_SEND_WINDOW_MS };
}

/** The calendar state of an email (a first email can still be triggered after its window closes: see followupCanBeDue). */
export function getFollowupState(definition: Pick<WebinarFollowupDefinition, "sendAtIso">, now: Date): FollowupState {
  const window = getFollowupWindow(definition);
  const nowMs = now.getTime();
  if (!window || nowMs >= window.closesAtMs) return "closed";
  return nowMs < window.opensAtMs ? "upcoming" : "open";
}

/** True when the briefing has closed (config.closesAtIso): no follow-up is sent from then on. */
function briefingClosedAt(config: Pick<WebinarConfig, "closesAtIso"> | undefined, nowMs: number): boolean {
  const closeMs = config?.closesAtIso ? Date.parse(config.closesAtIso) : Number.NaN;
  return Number.isFinite(closeMs) && nowMs >= closeMs;
}

/**
 * True when this email can be due for someone right now: a calendar email inside its window, or
 * a group's first email any time after its calendar time (until the briefing closes).
 */
export function followupCanBeDue(
  definition: Pick<WebinarFollowupDefinition, "sendAtIso" | "trigger">,
  now: Date,
  config?: Pick<WebinarConfig, "closesAtIso">,
): boolean {
  if (briefingClosedAt(config, now.getTime())) return false;
  const state = getFollowupState(definition, now);
  if (state === "open") return true;
  return Boolean(definition.trigger) && state === "closed" && Number.isFinite(Date.parse(definition.sendAtIso));
}

export function getFollowupDefinition(key: string, definitions: readonly WebinarFollowupDefinition[] = WEBINAR_FOLLOWUPS): WebinarFollowupDefinition | null {
  return definitions.find((d) => d.key === key) ?? null;
}

const EASTERN_DATE_FMT = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
const EASTERN_HOUR_FMT = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" });

/** The Eastern calendar day (YYYY-MM-DD) of a moment. */
export function easternDayOf(ms: number): string {
  return EASTERN_DATE_FMT.format(new Date(ms));
}

/** The Eastern calendar day (YYYY-MM-DD) an email is scheduled for: the date of its send time in New York. */
export function followupEasternDay(definition: Pick<WebinarFollowupDefinition, "sendAtIso">): string | null {
  const ms = Date.parse(definition.sendAtIso);
  return Number.isFinite(ms) ? easternDayOf(ms) : null;
}

/** True from 9 PM until 8 AM Eastern (FOLLOWUP_QUIET_START_HOUR_ET / FOLLOWUP_QUIET_END_HOUR_ET). */
export function isFollowupQuietHours(nowMs: number): boolean {
  const hour = Number(EASTERN_HOUR_FMT.format(new Date(nowMs))) % 24;
  return FOLLOWUP_QUIET_START_HOUR_ET > FOLLOWUP_QUIET_END_HOUR_ET
    ? hour >= FOLLOWUP_QUIET_START_HOUR_ET || hour < FOLLOWUP_QUIET_END_HOUR_ET
    : hour >= FOLLOWUP_QUIET_START_HOUR_ET && hour < FOLLOWUP_QUIET_END_HOUR_ET;
}

/**
 * How many follow-ups that count toward the per-person limit this person was really sent:
 * failed sends do not count, and neither does the deadline email. A recorded key that is not
 * in the definitions counts (safer to count it).
 */
export function sentFollowupCount(
  got: ReadonlyMap<string, FollowupSendRecord> | undefined,
  definitions: readonly WebinarFollowupDefinition[] = WEBINAR_FOLLOWUPS,
): number {
  if (!got) return 0;
  let n = 0;
  for (const [key, record] of got) {
    if (record.status === "failed") continue;
    if (definitions.find((d) => d.key === key)?.deadline) continue;
    n += 1;
  }
  return n;
}

/** How many follow-ups this person was really sent on this Eastern day (by the time each went; deadline included). */
export function sentFollowupsOnDay(
  got: ReadonlyMap<string, FollowupSendRecord> | undefined,
  day: string,
  definitions: readonly WebinarFollowupDefinition[] = WEBINAR_FOLLOWUPS,
): number {
  if (!got) return 0;
  let n = 0;
  for (const [key, record] of got) {
    if (record.status === "failed") continue;
    // A record without a time (none from the table: sent_at is never empty) falls back to the scheduled day.
    const sentDay = record.sentAtMs !== null ? easternDayOf(record.sentAtMs) : followupEasternDay(definitions.find((d) => d.key === key) ?? { sendAtIso: "" });
    if (sentDay === day) n += 1;
  }
  return n;
}

/** True when this person has been sent the most (non-deadline) follow-ups one person can get. */
export function personAtFollowupLimit(
  personId: string,
  received: FollowupReceived,
  definitions: readonly WebinarFollowupDefinition[] = WEBINAR_FOLLOWUPS,
  maxPerPerson: number = WEBINAR_FOLLOWUP_MAX_PER_PERSON,
): boolean {
  return sentFollowupCount(received.get(personId), definitions) >= maxPerPerson;
}

/** The latest watch activity on record: last saved position, first watch or offer click. */
export function lastWatchActivityMs(person: Pick<FollowupPerson, "first_watched_at" | "last_watched_at" | "offer_clicked_at">): number | null {
  let latest: number | null = null;
  for (const iso of [person.last_watched_at, person.first_watched_at, person.offer_clicked_at]) {
    const ms = iso ? Date.parse(iso) : Number.NaN;
    if (Number.isFinite(ms) && (latest === null || ms > latest)) latest = ms;
  }
  return latest;
}

/**
 * Calendar emails: true when this person was watching close to this email's send time: any watch
 * activity at or after (send time minus 60 minutes). They are skipped for this email for good,
 * not sent it later: the rule is tied to the scheduled send time, so it gives the same answer all
 * through the window (watch activity only moves forward).
 */
export function skippedForWatching(
  person: Pick<FollowupPerson, "first_watched_at" | "last_watched_at" | "offer_clicked_at">,
  definition: Pick<WebinarFollowupDefinition, "sendAtIso">,
): boolean {
  const sendMs = Date.parse(definition.sendAtIso);
  const activity = lastWatchActivityMs(person);
  return Number.isFinite(sendMs) && activity !== null && activity >= sendMs - FOLLOWUP_WATCHING_SKIP_MS;
}

/**
 * A group's first email: when it becomes due for this person, the later of its calendar time and
 * one hour after their last watch activity.
 */
export function triggerDueAtMs(
  person: Pick<FollowupPerson, "first_watched_at" | "last_watched_at" | "offer_clicked_at">,
  definition: Pick<WebinarFollowupDefinition, "sendAtIso">,
): number {
  const sendMs = Date.parse(definition.sendAtIso);
  const activity = lastWatchActivityMs(person);
  return activity === null ? sendMs : Math.max(sendMs, activity + FOLLOWUP_TRIGGER_DELAY_MS);
}

/** Why a person does not get an email right now (or "due" when they do). */
export type FollowupDecision =
  | { due: true; triggered: boolean }
  | { due: false; reason: FollowupHoldReason };

export type FollowupHoldReason =
  /** Not in a group this email goes to (or skipped entirely: flagged, member before the start). */
  | "not_for_group"
  | "unsubscribed"
  /** Already has a record of it (sent or failed): each email at most once. */
  | "has_it"
  | "signed_up_later"
  | "upcoming"
  /** Calendar email past its window, or a triggered email past FOLLOWUP_TRIGGER_VALID_HOURS. */
  | "closed"
  /** Calendar email: watching within the hour before its send time (or since): skipped for good. */
  | "watching"
  /** Triggered email: still watching (or stopped less than an hour ago). */
  | "waiting_inactive"
  /** A group's first email after a later email of the same group already went. */
  | "superseded"
  | "limit"
  | "today"
  | "deadline_day"
  | "quiet_hours"
  | "briefing_closed";

/**
 * May this person get this email at `nowMs`? Pure. Checks in this order: group, unsubscribed,
 * already had it, timing (calendar window and sign-up time, or the trigger), watching, the
 * per-person limit, the per-day limit, the deadline day, quiet hours. See lib/webinar/followups.ts.
 * `ignoreWatching` leaves out the watching rule (to count how many were skipped for it).
 */
export function decideFollowup(
  person: Pick<FollowupPerson, "id" | "created_at" | "unsubscribed_at" | "first_watched_at" | "last_watched_at" | "offer_clicked_at">,
  segment: WebinarSegment | null,
  definition: WebinarFollowupDefinition,
  received: FollowupReceived,
  definitions: readonly WebinarFollowupDefinition[],
  nowMs: number,
  options: { ignoreWatching?: boolean; config?: Pick<WebinarConfig, "closesAtIso"> } = {},
): FollowupDecision {
  const hold = (reason: FollowupHoldReason): FollowupDecision => ({ due: false, reason });
  if (segment === null || !definition.segments.includes(segment)) return hold("not_for_group");
  if (person.unsubscribed_at) return hold("unsubscribed");
  const got = received.get(person.id);
  if (got?.has(definition.key)) return hold("has_it");
  const sendMs = Date.parse(definition.sendAtIso);
  if (!Number.isFinite(sendMs)) return hold("closed");
  if (briefingClosedAt(options.config, nowMs)) return hold("briefing_closed");

  let triggered = false;
  if (definition.trigger) {
    if (nowMs < sendMs) return hold("upcoming");
    const dueAt = triggerDueAtMs(person, definition);
    if (nowMs < dueAt) return hold("waiting_inactive");
    if (nowMs >= dueAt + FOLLOWUP_TRIGGER_VALID_MS) return hold("closed");
    triggered = dueAt > sendMs || nowMs >= sendMs + FOLLOWUP_SEND_WINDOW_MS;
    for (const [key, record] of got ?? []) {
      if (record.status === "failed") continue;
      const other = definitions.find((d) => d.key === key);
      if (other && !other.deadline && other.segments.includes(segment) && Date.parse(other.sendAtIso) > sendMs) return hold("superseded");
    }
  } else {
    const createdMs = Date.parse(person.created_at);
    if (!Number.isFinite(createdMs) || createdMs > sendMs) return hold("signed_up_later");
    if (nowMs < sendMs) return hold("upcoming");
    if (nowMs >= sendMs + FOLLOWUP_SEND_WINDOW_MS) return hold("closed");
    if (!options.ignoreWatching && skippedForWatching(person, definition)) return hold("watching");
  }

  if (!definition.deadline) {
    const limit = WEBINAR_FOLLOWUP_MAX_PER_PERSON + (definition.overCapOnce ? FOLLOWUP_CLICKED_OFFER_EXTRA : 0);
    if (sentFollowupCount(got, definitions) >= limit) return hold("limit");
  }
  const today = easternDayOf(nowMs);
  if (sentFollowupsOnDay(got, today, definitions) >= FOLLOWUP_MAX_PER_DAY) return hold("today");
  if (!definition.deadline) {
    for (const other of definitions) {
      if (!other.deadline || other.key === definition.key || !other.segments.includes(segment) || got?.has(other.key)) continue;
      const otherMs = Date.parse(other.sendAtIso);
      if (followupEasternDay(other) === today && nowMs < otherMs + FOLLOWUP_SEND_WINDOW_MS) return hold("deadline_day");
    }
  }
  if (isFollowupQuietHours(nowMs)) return hold("quiet_hours");
  return { due: true, triggered };
}

/** The one email this person should get now, or null. The deadline email first, then the group's first email, then the newest. */
export function chooseFollowupForPerson(
  person: FollowupPerson,
  context: WebinarSegmentContext,
  received: FollowupReceived,
  candidates: readonly WebinarFollowupDefinition[],
  definitions: readonly WebinarFollowupDefinition[],
  nowMs: number,
  config?: Pick<WebinarConfig, "closesAtIso">,
): { definition: WebinarFollowupDefinition; triggered: boolean } | null {
  const segment = segmentForRegistration(person, context);
  const rank = (d: WebinarFollowupDefinition) => (d.deadline ? 2 : d.trigger ? 1 : 0);
  let best: { definition: WebinarFollowupDefinition; triggered: boolean } | null = null;
  for (const definition of candidates) {
    const decision = decideFollowup(person, segment, definition, received, definitions, nowMs, { config });
    if (!decision.due) continue;
    if (
      !best ||
      rank(definition) > rank(best.definition) ||
      (rank(definition) === rank(best.definition) && Date.parse(definition.sendAtIso) > Date.parse(best.definition.sendAtIso))
    ) {
      best = { definition, triggered: decision.triggered };
    }
  }
  return best;
}

/** Who gets which email now, in sign-up order. Pure. */
export function planWebinarFollowups(
  people: readonly FollowupPerson[],
  context: WebinarSegmentContext,
  received: FollowupReceived,
  candidates: readonly WebinarFollowupDefinition[],
  definitions: readonly WebinarFollowupDefinition[],
  nowMs: number,
  config?: Pick<WebinarConfig, "closesAtIso">,
): Map<string, Array<{ person: FollowupPerson; triggered: boolean }>> {
  const plan = new Map<string, Array<{ person: FollowupPerson; triggered: boolean }>>(candidates.map((d) => [d.key, []]));
  for (const person of people) {
    const chosen = chooseFollowupForPerson(person, context, received, candidates, definitions, nowMs, config);
    if (chosen) plan.get(chosen.definition.key)?.push({ person, triggered: chosen.triggered });
  }
  return plan;
}

export interface FollowupHoldCounts {
  /** Calendar emails: skipped for good for watching near the send time. */
  skippedWatching: number;
  heldQuietHours: number;
  heldLimit: number;
  heldToday: number;
}

/**
 * For one email at `nowMs`: how many people in its groups are skipped for watching, held by quiet
 * hours, the per-person limit, or the per-day limit. Skipped-for-watching is counted whatever the
 * time (it is for good); the held counts are for people who would otherwise get it at `nowMs`.
 */
export function countFollowupHolds(
  people: readonly FollowupPerson[],
  context: WebinarSegmentContext,
  definition: WebinarFollowupDefinition,
  received: FollowupReceived,
  definitions: readonly WebinarFollowupDefinition[],
  nowMs: number,
  config?: Pick<WebinarConfig, "closesAtIso">,
): FollowupHoldCounts {
  const out: FollowupHoldCounts = { skippedWatching: 0, heldQuietHours: 0, heldLimit: 0, heldToday: 0 };
  const sendMs = Date.parse(definition.sendAtIso);
  for (const person of people) {
    const segment = segmentForRegistration(person, context);
    if (segment === null || !definition.segments.includes(segment)) continue;
    if (!definition.trigger && skippedForWatching(person, definition)) {
      // Counted as for the moment it was skipped: in the window, without the time-of-day limits.
      const at = Number.isFinite(sendMs) ? Math.min(Math.max(nowMs, sendMs), sendMs + FOLLOWUP_SEND_WINDOW_MS - 1) : nowMs;
      const decision = decideFollowup(person, segment, definition, received, definitions, at, { ignoreWatching: true, config });
      if (decision.due || ["limit", "today", "deadline_day", "quiet_hours"].includes(decision.reason)) out.skippedWatching += 1;
      continue;
    }
    const decision = decideFollowup(person, segment, definition, received, definitions, nowMs, { config });
    if (decision.due) continue;
    if (decision.reason === "quiet_hours") out.heldQuietHours += 1;
    else if (decision.reason === "limit") out.heldLimit += 1;
    else if (decision.reason === "today") out.heldToday += 1;
  }
  return out;
}

export function toReceivedMap(rows: readonly FollowupReceivedRow[]): Map<string, Map<string, FollowupSendRecord>> {
  const out = new Map<string, Map<string, FollowupSendRecord>>();
  for (const row of rows) {
    let keys = out.get(row.registrationId);
    if (!keys) {
      keys = new Map();
      out.set(row.registrationId, keys);
    }
    const sentAtMs = row.sentAt ? Date.parse(row.sentAt) : Number.NaN;
    keys.set(row.emailKey, { status: row.status === "failed" ? "failed" : "sent", sentAtMs: Number.isFinite(sentAtMs) ? sentAtMs : null });
  }
  return out;
}

type TextPart = string | { bold: string };

/** "{firstName}" filled in, "**words**" in bold. */
function parseCopy(text: string, firstName: string): TextPart[] {
  const filled = text.replace(/\{firstName\}/g, firstName);
  const parts: TextPart[] = [];
  const re = /\*\*(.+?)\*\*/g;
  let last = 0;
  for (let match = re.exec(filled); match; match = re.exec(filled)) {
    if (match.index > last) parts.push(filled.slice(last, match.index));
    parts.push({ bold: match[1] });
    last = match.index + match[0].length;
  }
  if (last < filled.length) parts.push(filled.slice(last));
  return parts;
}

const plainText = (parts: TextPart[]) => parts.map((p) => (typeof p === "string" ? p : p.bold)).join("");
const paragraphHtml = (parts: TextPart[], marginBottom: number) =>
  `<p style="margin:0 0 ${marginBottom}px;font-size:16px;line-height:1.6;font-family:Helvetica,Arial,sans-serif">${parts
    .map((p) => (typeof p === "string" ? escapeHtml(p) : `<strong>${escapeHtml(p.bold)}</strong>`))
    .join("")}</p>`;

export interface BuildFollowupEmailInput {
  firstName: string;
  watchToken: string;
  unsubscribeToken: string;
  config: Pick<WebinarConfig, "title">;
  offerUrl: string | null | undefined;
  /** The registration's id: an offer button's Stripe link carries it (lib/webinar/offerLink.ts). */
  registrationId?: string;
  siteUrl?: () => string;
}

/** One follow-up email for one person, with the unsubscribe line and List-Unsubscribe headers. */
export function buildWebinarFollowupEmail(definition: WebinarFollowupDefinition, input: BuildFollowupEmailInput): Omit<Mail, "to"> {
  const siteUrl = input.siteUrl ?? chatUrl;
  // The personal link carries the email's key, so opening the page from it counts as a click on
  // this email (lib/webinar/emailClicks.ts). The offer link is Stripe's page: it only gets the
  // registration's id, so a buyer who pays with another email still counts as bought.
  const buttonUrl = definition.buttonTarget === "offer" ? offerUrlForRegistration(input.offerUrl, input.registrationId) : buildWebinarTokenUrl(input.watchToken, siteUrl, definition.key);
  if (!buttonUrl) throw new Error("followup_offer_url_missing");
  const unsubscribeUrl = buildWebinarUnsubscribeUrl(input.unsubscribeToken, siteUrl);
  const oneClickUrl = buildWebinarUnsubscribeOneClickUrl(input.unsubscribeToken, siteUrl);
  const greeting = plainText(parseCopy(definition.greeting, input.firstName));
  const body = definition.body.map((p) => parseCopy(p, input.firstName));
  const after = definition.afterButton.map((p) => parseCopy(p, input.firstName));
  const footerText = "You're getting this because you signed up for this briefing.";

  const text = [
    ...(greeting ? [greeting, ""] : []),
    ...body.flatMap((p, i) => (i === 0 ? [plainText(p)] : ["", plainText(p)])),
    "",
    `${definition.buttonLabel}: ${buttonUrl}`,
    ...after.flatMap((p) => ["", plainText(p)]),
    "",
    definition.signOff,
    "",
    WEBINAR_EMAIL_RISK_TEXT,
    "",
    `${footerText} Unsubscribe: ${unsubscribeUrl}`,
  ].join("\n");

  const html = renderWebinarEmailHtml({
    title: input.config.title,
    firstName: input.firstName,
    bodyHtml: body.map((p, i) => paragraphHtml(p, i === body.length - 1 ? 20 : 12)).join("\n"),
    buttonUrl,
    buttonLabel: definition.buttonLabel,
    calendar: null,
    preheader: definition.preview,
    greeting,
    afterButtonHtml: after.map((p) => paragraphHtml(p, 12)).join("\n") || undefined,
    signOff: definition.signOff,
    style: "note",
    footerHtml: `<p style="margin:10px 0 0;font-size:11px;line-height:1.55;color:#4b5651;font-family:Helvetica,Arial,sans-serif">${escapeHtml(footerText)} <a href="${escapeHtml(unsubscribeUrl)}" style="color:#4b5651">Unsubscribe</a></p>`,
  });

  return {
    subject: definition.subject,
    text,
    html,
    tag: WEBINAR_FOLLOWUP_MAIL_TAG,
    fromName: WEBINAR_EMAIL_FROM_NAME,
    headers: { "List-Unsubscribe": `<${oneClickUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  };
}

function sanitizeFollowupError(raw: string): string {
  const cleaned = raw.replace(/\S+@\S+/g, "[redacted]").trim();
  return (cleaned || "send_failed").slice(0, 500);
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type PersonDbRow = Omit<FollowupPerson, "max_position_seconds"> & { max_position_seconds: number | null };

export function supabaseWebinarFollowupStore(db: SupabaseClient): WebinarFollowupStore {
  return {
    async loadPeople(webinarSlug) {
      const out: FollowupPerson[] = [];
      const seen = new Set<string>();
      for (let offset = 0; ; offset += PAGE_SIZE) {
        const { data, error } = await db
          .from("webinar_registrations")
          .select("id, first_name, email, watch_token, flagged, created_at, first_watched_at, last_watched_at, max_position_seconds, offer_clicked_at, unsubscribed_at")
          .eq("webinar_slug", webinarSlug)
          .order("created_at", { ascending: true })
          .order("id", { ascending: true })
          .range(offset, offset + PAGE_SIZE - 1);
        if (error) throw new Error("followup_people_read_failed");
        const page = Array.isArray(data) ? (data as PersonDbRow[]) : [];
        for (const row of page) {
          if (seen.has(row.id) || !row.watch_token) continue;
          seen.add(row.id);
          out.push({ ...row, flagged: Boolean(row.flagged), max_position_seconds: Number(row.max_position_seconds) || 0 });
        }
        if (page.length < PAGE_SIZE) break;
      }
      return out;
    },

    loadPurchases: () => loadAllClubPurchases(db),

    async loadReceived(registrationIds) {
      const out: FollowupReceivedRow[] = [];
      for (let i = 0; i < registrationIds.length; i += LOOKUP_CHUNK_SIZE) {
        const chunk = registrationIds.slice(i, i + LOOKUP_CHUNK_SIZE);
        for (let offset = 0; ; offset += PAGE_SIZE) {
          const { data, error } = await db
            .from("webinar_followup_sends")
            .select("registration_id, email_key, status, sent_at")
            .in("registration_id", chunk)
            .order("registration_id", { ascending: true })
            .order("email_key", { ascending: true })
            .range(offset, offset + PAGE_SIZE - 1);
          if (error) throw new Error("followup_sends_read_failed");
          const page = (data ?? []) as Array<{ registration_id: string; email_key: string; status: string | null; sent_at: string | null }>;
          for (const row of page) {
            out.push({ registrationId: row.registration_id, emailKey: row.email_key, status: row.status === "failed" ? "failed" : "sent", sentAt: row.sent_at ?? null });
          }
          if (page.length < PAGE_SIZE) break;
        }
      }
      return out;
    },

    async claimSend(registrationId, emailKey, sentAtIso) {
      const { data, error } = await db
        .from("webinar_followup_sends")
        .upsert(
          { registration_id: registrationId, email_key: emailKey, sent_at: sentAtIso, status: "sent", error: null },
          { onConflict: "registration_id,email_key", ignoreDuplicates: true },
        )
        .select("registration_id");
      if (error) throw new Error("followup_claim_failed");
      return Array.isArray(data) && data.length > 0;
    },

    async markSendFailed(registrationId, emailKey, errorMessage) {
      const { error } = await db
        .from("webinar_followup_sends")
        .update({ status: "failed", error: sanitizeFollowupError(errorMessage) })
        .eq("registration_id", registrationId)
        .eq("email_key", emailKey);
      if (error) throw new Error("followup_mark_failed");
    },
  };
}

const NOTE_OFFER_TIME =
  "The offer time is not set, so people who reached the offer cannot be told from people who left early. Emails for only one of those two groups were not sent.";
const NOTE_DRAFT = 'Emails still marked [DRAFT] or with "Placeholder" in them were not sent.';
const NOTE_OFFER_URL = "The offer link is not set, so emails with an offer button were not sent.";

const NOTE_QUIET = "Quiet hours (9 PM to 8 AM Eastern): nothing is sent until 8 AM.";

/** One run: work out who gets which email now, then (unless dry) send, paced and claimed. */
export async function runWebinarFollowups(deps: RunWebinarFollowupsDeps): Promise<WebinarFollowupsRunResult> {
  const config = deps.config ?? SECOND_PAYCHECK_WEBINAR;
  const definitions = deps.definitions ?? WEBINAR_FOLLOWUPS;
  const nowFn = deps.now ?? (() => new Date());
  const startedAt = nowFn();
  const startedAtMs = startedAt.getTime();
  const dry = Boolean(deps.dry);
  const offerThreshold = offerThresholdSeconds(deps.offerAtSeconds);
  const open = definitions
    .filter((d) => isValidFollowupKey(d.key) && followupCanBeDue(d, startedAt, config))
    .sort((a, b) => Date.parse(a.sendAtIso) - Date.parse(b.sendAtIso));
  const quietHours = isFollowupQuietHours(startedAtMs);

  const result: WebinarFollowupsRunResult = {
    open: open.map((d) => d.key),
    offerTimeSet: offerThreshold !== null,
    quietHours,
    segments: null,
    flaggedSkipped: 0,
    alreadyMembers: 0,
    unsubscribed: 0,
    maxPerPerson: WEBINAR_FOLLOWUP_MAX_PER_PERSON,
    atLimit: 0,
    emails: [],
    due: 0,
    sent: 0,
    failed: 0,
    remaining: 0,
    refused: 0,
    dropped: 0,
    stopped: null,
    notes: [],
  };

  if (open.length === 0) return result;
  // Quiet hours: a live run has nothing to do (a dry run still counts who is waiting).
  if (quietHours && !dry) {
    result.notes.push(NOTE_QUIET);
    return result;
  }
  const startsAtIso = config.startsAtIso;
  if (!startsAtIso) {
    result.stopped = "no_start_time";
    return result;
  }
  const unsubscribeSecret = deps.unsubscribeSecret ?? process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!dry && !webinarUnsubscribeToken("00000000-0000-4000-8000-000000000000", unsubscribeSecret)) {
    result.stopped = "unsubscribe_not_configured";
    return result;
  }

  const load = async () => {
    const people = await deps.store.loadPeople(config.slug);
    const purchases = await deps.store.loadPurchases();
    const received = toReceivedMap(await deps.store.loadReceived(people.map((p) => p.id)));
    const context: WebinarSegmentContext = { startsAtIso, offerThreshold, purchases };
    return { at: nowFn().getTime(), people, byId: new Map(people.map((p) => [p.id, p])), context, received };
  };
  let snapshot = await load();

  const counts = countSegments(snapshot.people, snapshot.context);
  result.segments = counts.segments;
  result.flaggedSkipped = counts.flaggedSkipped;
  result.alreadyMembers = counts.alreadyMembers;
  result.unsubscribed = snapshot.people.filter((p) => p.unsubscribed_at).length;
  result.atLimit = snapshot.people.filter((p) => personAtFollowupLimit(p.id, snapshot.received, definitions)).length;

  const plan = planWebinarFollowups(snapshot.people, snapshot.context, snapshot.received, open, definitions, startedAtMs, config);
  const maxPerRun = Math.max(0, deps.maxPerRun ?? DEFAULT_FOLLOWUP_MAX_SENDS_PER_RUN);
  const pauseMs = Math.max(0, deps.pauseMs ?? DEFAULT_FOLLOWUP_PAUSE_MS);
  const maxRuntimeMs = Math.max(0, deps.maxRuntimeMs ?? DEFAULT_FOLLOWUP_MAX_RUNTIME_MS);
  const sleep = deps.sleep ?? defaultSleep;
  const mailer = deps.mailer ?? resendMailer;
  const siteUrl = deps.siteUrl ?? chatUrl;
  const reasons = new Set<FollowupBlockReason>();

  let attempted = 0;
  let consecutiveFailures = 0;

  for (const definition of open) {
    const candidates = plan.get(definition.key) ?? [];
    const window = getFollowupWindow(definition)!;
    const refused = followupBlockReason(definition, { offerThreshold, offerUrl: deps.offerUrl });
    const holds = countFollowupHolds(snapshot.people, snapshot.context, definition, snapshot.received, definitions, startedAtMs, config);
    const email: WebinarFollowupEmailResult = {
      key: definition.key,
      due: candidates.length,
      sent: 0,
      failed: 0,
      remaining: 0,
      triggered: candidates.filter((c) => c.triggered).length,
      refused,
      ...holds,
    };
    result.emails.push(email);
    result.due += candidates.length;
    if (refused) reasons.add(refused);
    // Said even when the email is also held for another reason (e.g. still a draft).
    if (offerThreshold === null && followupNeedsOfferTime(definition)) reasons.add("offer_time_not_set");

    if (dry) {
      email.remaining = candidates.length;
      continue;
    }
    if (refused) {
      result.refused += candidates.length;
      continue;
    }

    for (let i = 0; i < candidates.length; i++) {
      const loopNowMs = nowFn().getTime();
      // A calendar email starts no send in the last moments of its window.
      const calendarWindowEnding = !candidates[i].triggered && loopNowMs >= window.closesAtMs - FOLLOWUP_SEND_CLOSE_GUARD_MS;
      if (result.stopped !== null || attempted >= maxPerRun || loopNowMs - startedAtMs >= maxRuntimeMs || calendarWindowEnding) {
        if (result.stopped === null && (attempted >= maxPerRun || loopNowMs - startedAtMs >= maxRuntimeMs)) result.stopped = "budget";
        email.remaining += candidates.length - i;
        break;
      }

      // Purchases, unsubscribes and watch activity are read again now and then, so someone who
      // bought, unsubscribed or started watching a minute ago is not sent this email.
      if (loopNowMs - snapshot.at >= FOLLOWUP_REFRESH_MS) snapshot = await load();
      const person = snapshot.byId.get(candidates[i].person.id);
      const again = person ? chooseFollowupForPerson(person, snapshot.context, snapshot.received, open, definitions, loopNowMs, config) : null;
      if (!person || again?.definition.key !== definition.key) {
        result.dropped += 1;
        continue;
      }

      const claimed = await deps.store.claimSend(person.id, definition.key, nowFn().toISOString());
      if (!claimed) continue;
      attempted += 1;

      let outcome: { ok: boolean; error?: string };
      try {
        const unsubscribeToken = webinarUnsubscribeToken(person.id, unsubscribeSecret);
        if (!unsubscribeToken) throw new Error("unsubscribe_not_configured");
        const mail = buildWebinarFollowupEmail(definition, {
          firstName: person.first_name,
          watchToken: person.watch_token,
          unsubscribeToken,
          config,
          offerUrl: deps.offerUrl,
          registrationId: person.id,
          siteUrl,
        });
        outcome = await mailer({ to: person.email, ...mail });
      } catch (err) {
        outcome = { ok: false, error: err instanceof Error ? err.message : "send_failed" };
      }

      if (outcome.ok) {
        email.sent += 1;
        consecutiveFailures = 0;
      } else {
        email.failed += 1;
        consecutiveFailures += 1;
        // A refused or broken provider: stop here so the rest of the list is not burned as
        // failed. The people not yet claimed are picked up by the next run.
        if (outcome.error === RATE_LIMITED_ERROR) result.stopped = "rate_limited";
        else if (consecutiveFailures >= FOLLOWUP_MAX_CONSECUTIVE_FAILURES) result.stopped = "failures";
        await deps.store
          .markSendFailed(person.id, definition.key, sanitizeFollowupError(outcome.error ?? "send_failed"))
          .catch(() => {});
      }

      if (
        pauseMs > 0 &&
        i + 1 < candidates.length &&
        result.stopped === null &&
        attempted < maxPerRun &&
        nowFn().getTime() - startedAtMs + pauseMs < maxRuntimeMs
      ) {
        await sleep(pauseMs);
      }
    }
  }

  for (const email of result.emails) {
    result.sent += email.sent;
    result.failed += email.failed;
    result.remaining += email.remaining;
  }
  if (quietHours) result.notes.push(NOTE_QUIET);
  if (reasons.has("draft")) result.notes.push(NOTE_DRAFT);
  if (reasons.has("offer_time_not_set")) result.notes.push(NOTE_OFFER_TIME);
  if (reasons.has("offer_url_missing")) result.notes.push(NOTE_OFFER_URL);
  return result;
}
