import { randomUUID } from "node:crypto";
import {
  hasReachedOffer,
  matchBoughtAt,
  offerThresholdSeconds,
  type PurchaseTimeMap,
  type WebinarRegistrationRow,
} from "@/lib/webinar/adminStats";
import type { KitClient, KitResult } from "@/lib/webinar/kitClient";
import { SECOND_PAYCHECK_WEBINAR, type WebinarConfig } from "@/lib/webinar/secondPaycheck";

/**
 * After the webinar: tag each registrant in Kit by what they did, one tag at a time.
 *
 *   bought         a completed Booker Stock Club checkout by the same email at or after the start
 *   clicked_offer  clicked the offer button, did not buy
 *   reached_offer  watched to the offer point, did not click
 *   left_early     opened the watch page, left before the offer point
 *   no_show        never opened the watch page
 *
 * Flagged registrations are skipped, and so is anyone who was already a club member before the
 * start (a qualifying purchase created before it): they get no tag and no Kit call. A run only
 * touches people whose segment changed since the last tag it applied: it adds the new tag, then
 * removes the old one. Bought is final.
 */

export type WebinarKitSegment = "bought" | "clicked_offer" | "reached_offer" | "left_early" | "no_show";

/** Highest first: the first segment that fits a person wins. */
export const WEBINAR_KIT_SEGMENTS: readonly WebinarKitSegment[] = ["bought", "clicked_offer", "reached_offer", "left_early", "no_show"];

/** The Kit tag names. Rename here; the state table stores the segment keys, not the names. */
export const WEBINAR_KIT_TAG_NAMES: Readonly<Record<WebinarKitSegment, string>> = {
  bought: "SP Bought",
  clicked_offer: "SP Clicked offer",
  reached_offer: "SP Reached offer",
  left_early: "SP Left early",
  no_show: "SP No-show",
};

const HOUR_MS = 60 * 60 * 1000;
/** Tagging starts two hours after the start (the webinar runs 90 minutes) ... */
export const WEBINAR_KIT_OPENS_AFTER_MS = 2 * HOUR_MS;
/** ... and stops fourteen days after it. */
export const WEBINAR_KIT_CLOSES_AFTER_MS = 14 * 24 * HOUR_MS;

/**
 * Pace: assume Kit allows 120 requests per 60 s per API key. A 750 ms pause before every request
 * keeps a run at or under 80 a minute even if Kit answers instantly. A run stops after 4 minutes
 * or 280 requests, far inside the 30 minutes between runs, so runs never stack up on the limit.
 */
export const DEFAULT_KIT_PAUSE_MS = 750;
export const DEFAULT_KIT_MAX_RUNTIME_MS = 240_000;
export const DEFAULT_KIT_MAX_CALLS_PER_RUN = 280;
/** No new person is started this close to the end of the run budget (one request can take 10 s). */
export const KIT_PERSON_GUARD_MS = 35_000;
/** Stop the run after this many failed people in a row; the rest wait for the next run. */
export const KIT_MAX_CONSECUTIVE_FAILURES = 3;
/** A person whose Kit calls failed this many times is left alone (shown as "stuck"). */
export const KIT_MAX_FAILURES_PER_PERSON = 5;

export type WebinarKitSegmentCounts = Record<WebinarKitSegment, number>;

export interface WebinarKitTagState {
  registrationId: string;
  /** The segment whose tag is on the person in Kit now (null = none yet). */
  segment: WebinarKitSegment | null;
  subscriberSyncedAt: string | null;
  failures: number;
}

export interface WebinarKitTagStore {
  loadRegistrations(webinarSlug: string): Promise<WebinarRegistrationRow[]>;
  /** Lower-cased email -> every qualifying Booker Stock Club purchase time (before and after the start). */
  loadPurchases(): Promise<PurchaseTimeMap>;
  loadStates(registrationIds: readonly string[]): Promise<WebinarKitTagState[]>;
  /**
   * Atomically take the person for this run, only if the tag on record is still expectedSegment
   * and no other run holds them (a claim older than 15 minutes is treated as abandoned).
   */
  claim(registrationId: string, expectedSegment: WebinarKitSegment | null, claimId: string, nowIso: string): Promise<boolean>;
  markSubscriberSynced(registrationId: string, claimId: string, nowIso: string): Promise<void>;
  /** The new tag is on and the old one is off: record it and release the claim. */
  finish(registrationId: string, claimId: string, segment: WebinarKitSegment, nowIso: string): Promise<void>;
  /** Release the claim with a short error; the tag on record is unchanged. */
  fail(registrationId: string, claimId: string, error: string, failures: number, nowIso: string): Promise<void>;
}

export interface WebinarKitChange {
  registrationId: string;
  email: string;
  firstName: string;
  from: WebinarKitSegment | null;
  to: WebinarKitSegment;
  needsSubscriber: boolean;
  failures: number;
}

export interface WebinarKitPlan {
  segments: WebinarKitSegmentCounts;
  flaggedSkipped: number;
  alreadyMembers: number;
  unchanged: number;
  stuck: number;
  changes: WebinarKitChange[];
}

export interface RunWebinarKitTagsDeps {
  config?: Pick<WebinarConfig, "slug" | "startsAtIso">;
  offerAtSeconds: number | null | undefined;
  store: WebinarKitTagStore;
  kit?: KitClient | null;
  now?: () => Date;
  dry?: boolean;
  pauseMs?: number;
  maxRuntimeMs?: number;
  maxCallsPerRun?: number;
  sleep?: (ms: number) => Promise<void>;
  newClaimId?: () => string;
}

export type WebinarKitStop = "outside_window" | "offer_time_not_set" | "kit_not_configured" | "rate_limited" | "failures" | "budget" | null;

/** Counts only: never an email address or a name. */
export interface WebinarKitTagsRunResult {
  inWindow: boolean;
  offerTimeSet: boolean;
  segments: WebinarKitSegmentCounts;
  flaggedSkipped: number;
  /** Club members before the start: never tagged. */
  alreadyMembers: number;
  unchanged: number;
  stuck: number;
  /** People whose tag should change. */
  due: number;
  /** "none>no_show", "no_show>left_early", ...: how many people would make each move. */
  moves: Record<string, number>;
  newSubscribers: number;
  done: number;
  failed: number;
  skippedClaimed: number;
  remaining: number;
  kitCalls: number;
  stopped: WebinarKitStop;
}

export function emptySegmentCounts(): WebinarKitSegmentCounts {
  return { bought: 0, clicked_offer: 0, reached_offer: 0, left_early: 0, no_show: 0 };
}

export function isWebinarKitSegment(value: unknown): value is WebinarKitSegment {
  return typeof value === "string" && (WEBINAR_KIT_SEGMENTS as readonly string[]).includes(value);
}

/** Owner switch: the job only talks to Kit when WEBINAR_KIT_TAGS is "on" (trim, lower-case). */
export function isWebinarKitTagsEnabled(envValue: string | undefined = process.env.WEBINAR_KIT_TAGS): boolean {
  return typeof envValue === "string" && envValue.trim().toLowerCase() === "on";
}

/** [opensAtMs, closesAtMs): start + 2 hours until start + 14 days. Null without a start time. */
export function getWebinarKitTagWindow(config: Pick<WebinarConfig, "startsAtIso">): { opensAtMs: number; closesAtMs: number } | null {
  if (!config.startsAtIso) return null;
  const startsAtMs = Date.parse(config.startsAtIso);
  if (!Number.isFinite(startsAtMs)) return null;
  return { opensAtMs: startsAtMs + WEBINAR_KIT_OPENS_AFTER_MS, closesAtMs: startsAtMs + WEBINAR_KIT_CLOSES_AFTER_MS };
}

export function isInWebinarKitTagWindow(config: Pick<WebinarConfig, "startsAtIso">, now: Date): boolean {
  const window = getWebinarKitTagWindow(config);
  const nowMs = now.getTime();
  return window !== null && nowMs >= window.opensAtMs && nowMs < window.closesAtMs;
}

type SegmentContext = { startsAtIso: string; offerThreshold: number | null; purchases: PurchaseTimeMap };

/** True when this email has a qualifying club purchase created before the start. */
export function wasMemberBeforeStart(email: string, startsAtIso: string, purchases: PurchaseTimeMap): boolean {
  const entry = purchases.get(email.trim().toLowerCase());
  const startMs = Date.parse(startsAtIso);
  if (!entry || !Number.isFinite(startMs)) return false;
  const times = typeof entry === "string" ? [entry] : entry;
  return times.some((iso) => {
    const ms = Date.parse(iso);
    return Number.isFinite(ms) && ms < startMs;
  });
}

/** Why a registration is left out entirely, or null when it gets a segment. */
export function skipReasonForRegistration(row: Pick<WebinarRegistrationRow, "email" | "flagged">, context: SegmentContext): "flagged" | "member" | null {
  if (row.flagged) return "flagged";
  if (wasMemberBeforeStart(row.email, context.startsAtIso, context.purchases)) return "member";
  return null;
}

/**
 * The one segment for a registration, or null when it is skipped entirely (flagged, or already
 * a club member before the start).
 * Bought = a purchase by the same email (case-insensitive) at or after the webinar start.
 * Reached offer uses the admin page's rule (furthest position at or past the offer point).
 */
export function segmentForRegistration(
  row: Pick<WebinarRegistrationRow, "email" | "flagged" | "first_watched_at" | "max_position_seconds" | "offer_clicked_at">,
  context: SegmentContext,
): WebinarKitSegment | null {
  if (skipReasonForRegistration(row, context) !== null) return null;
  if (matchBoughtAt(row.email, context.startsAtIso, context.purchases) !== null) return "bought";
  if (row.offer_clicked_at) return "clicked_offer";
  if (hasReachedOffer(row.max_position_seconds, context.offerThreshold)) return "reached_offer";
  if (row.first_watched_at) return "left_early";
  return "no_show";
}

/** Work out every person's segment and who needs a change in Kit. Pure. */
export function planWebinarKitChanges(
  rows: readonly WebinarRegistrationRow[],
  states: ReadonlyMap<string, WebinarKitTagState>,
  context: SegmentContext,
): WebinarKitPlan {
  const segments = emptySegmentCounts();
  let flaggedSkipped = 0;
  let alreadyMembers = 0;
  let unchanged = 0;
  let stuck = 0;
  const changes: WebinarKitChange[] = [];

  for (const row of rows) {
    const skip = skipReasonForRegistration(row, context);
    if (skip === "flagged") flaggedSkipped += 1;
    if (skip === "member") alreadyMembers += 1;
    const segment = segmentForRegistration(row, context);
    if (segment === null) continue;
    segments[segment] += 1;
    const state = states.get(row.id);
    const from = state?.segment ?? null;
    // Bought never moves back (a refund later does not take the tag off).
    if (from === segment || from === "bought") {
      unchanged += 1;
      continue;
    }
    const failures = state?.failures ?? 0;
    if (failures >= KIT_MAX_FAILURES_PER_PERSON) {
      stuck += 1;
      continue;
    }
    changes.push({
      registrationId: row.id,
      email: row.email,
      firstName: row.first_name,
      from,
      to: segment,
      needsSubscriber: !state?.subscriberSyncedAt,
      failures,
    });
  }

  // Buyers first, then the rest in segment order; the list from the store is already oldest first.
  const rank = (s: WebinarKitSegment) => WEBINAR_KIT_SEGMENTS.indexOf(s);
  changes.sort((a, b) => rank(a.to) - rank(b.to));
  return { segments, flaggedSkipped, alreadyMembers, unchanged, stuck, changes };
}

export function moveKey(from: WebinarKitSegment | null, to: WebinarKitSegment): string {
  return `${from ?? "none"}>${to}`;
}

function countMoves(changes: readonly WebinarKitChange[]): Record<string, number> {
  const moves: Record<string, number> = {};
  for (const change of changes) {
    const key = moveKey(change.from, change.to);
    moves[key] = (moves[key] ?? 0) + 1;
  }
  return moves;
}

/** Keep stored errors short and free of anything personal. */
export function sanitizeKitError(raw: string): string {
  const cleaned = raw.replace(/\S*@\S*/g, "").replace(/[^a-z0-9_]/gi, "_").slice(0, 60);
  return cleaned || "kit_failed";
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** One run: plan, then (unless dry) apply the changes in Kit, paced and claimed. */
export async function runWebinarKitTags(deps: RunWebinarKitTagsDeps): Promise<WebinarKitTagsRunResult> {
  const config = deps.config ?? SECOND_PAYCHECK_WEBINAR;
  const nowFn = deps.now ?? (() => new Date());
  const startedAt = nowFn();
  const startedAtMs = startedAt.getTime();
  const dry = Boolean(deps.dry);
  const offerThreshold = offerThresholdSeconds(deps.offerAtSeconds);
  const inWindow = isInWebinarKitTagWindow(config, startedAt);

  const result: WebinarKitTagsRunResult = {
    inWindow,
    offerTimeSet: offerThreshold !== null,
    segments: emptySegmentCounts(),
    flaggedSkipped: 0,
    alreadyMembers: 0,
    unchanged: 0,
    stuck: 0,
    due: 0,
    moves: {},
    newSubscribers: 0,
    done: 0,
    failed: 0,
    skippedClaimed: 0,
    remaining: 0,
    kitCalls: 0,
    stopped: null,
  };

  // A live run does nothing at all outside the window. A dry run still counts, to preview.
  if ((!inWindow && !dry) || !config.startsAtIso) {
    result.stopped = "outside_window";
    return result;
  }

  const rows = await deps.store.loadRegistrations(config.slug);
  const purchases = await deps.store.loadPurchases();
  const stateList = await deps.store.loadStates(rows.map((row) => row.id));
  const states = new Map(stateList.map((state) => [state.registrationId, state]));
  const plan = planWebinarKitChanges(rows, states, { startsAtIso: config.startsAtIso, offerThreshold, purchases });

  result.segments = plan.segments;
  result.flaggedSkipped = plan.flaggedSkipped;
  result.alreadyMembers = plan.alreadyMembers;
  result.unchanged = plan.unchanged;
  result.stuck = plan.stuck;
  result.due = plan.changes.length;
  result.moves = countMoves(plan.changes);
  result.newSubscribers = plan.changes.filter((c) => c.needsSubscriber).length;
  result.remaining = plan.changes.length;

  if (dry || plan.changes.length === 0) {
    if (!inWindow) result.stopped = "outside_window";
    return result;
  }
  // Without the offer time, "reached the offer" cannot be told apart from "left early":
  // tag nobody rather than tag people wrongly and move them later.
  if (offerThreshold === null) {
    result.stopped = "offer_time_not_set";
    return result;
  }
  const kit = deps.kit;
  if (!kit) {
    result.stopped = "kit_not_configured";
    return result;
  }

  const pauseMs = Math.max(0, deps.pauseMs ?? DEFAULT_KIT_PAUSE_MS);
  const maxRuntimeMs = Math.max(0, deps.maxRuntimeMs ?? DEFAULT_KIT_MAX_RUNTIME_MS);
  const maxCalls = Math.max(0, deps.maxCallsPerRun ?? DEFAULT_KIT_MAX_CALLS_PER_RUN);
  const sleep = deps.sleep ?? defaultSleep;
  const newClaimId = deps.newClaimId ?? randomUUID;
  const elapsed = () => nowFn().getTime() - startedAtMs;

  // Every Kit request goes through here: a pause before each one but the first.
  const call = async <T>(fn: () => Promise<KitResult<T>>): Promise<KitResult<T>> => {
    if (result.kitCalls > 0 && pauseMs > 0) await sleep(pauseMs);
    result.kitCalls += 1;
    try {
      return await fn();
    } catch {
      return { ok: false, status: 0, error: "kit_failed" };
    }
  };

  // Tag ids by lower-cased name, read once per run; a missing tag is created when first needed.
  const tags: { ids: Map<string, number> | null } = { ids: null };
  const loadTags = async (): Promise<KitResult<null>> => {
    const found = new Map<string, number>();
    let cursor: string | null = null;
    for (let page = 0; page < 50; page++) {
      const res = await call(() => kit.listTags(cursor));
      if (!res.ok) return res;
      for (const tag of res.value.tags) {
        const key = tag.name.trim().toLowerCase();
        if (!found.has(key)) found.set(key, tag.id);
      }
      cursor = res.value.nextCursor;
      if (!cursor) break;
    }
    tags.ids = found;
    return { ok: true, value: null };
  };
  const tagIdFor = async (segment: WebinarKitSegment, create: boolean): Promise<KitResult<number | null>> => {
    const name = WEBINAR_KIT_TAG_NAMES[segment];
    const key = name.trim().toLowerCase();
    const known = tags.ids?.get(key);
    if (known !== undefined) return { ok: true, value: known };
    if (!create) return { ok: true, value: null };
    const res = await call(() => kit.createTag(name));
    if (!res.ok) return res;
    tags.ids?.set(key, res.value.id);
    return { ok: true, value: res.value.id };
  };

  const applyChange = async (c: WebinarKitChange, claimId: string): Promise<KitResult<null>> => {
    if (!tags.ids) {
      const loaded = await loadTags();
      if (!loaded.ok) return loaded;
    }
    if (c.needsSubscriber) {
      const upserted = await call(() => kit.upsertSubscriber(c.email, c.firstName));
      if (!upserted.ok) return upserted;
      // Only saves a repeat upsert next time; a failed write here is harmless.
      await deps.store.markSubscriberSynced(c.registrationId, claimId, nowFn().toISOString()).catch(() => {});
    }
    const newTag = await tagIdFor(c.to, true);
    if (!newTag.ok) return newTag;
    const added = await call(() => kit.tagSubscriber(newTag.value as number, c.email));
    if (!added.ok) return added;
    if (c.from !== null) {
      const oldTag = await tagIdFor(c.from, false);
      if (!oldTag.ok) return oldTag;
      // No tag by that name in Kit (renamed or deleted there): nothing to take off.
      if (oldTag.value !== null) {
        const removed = await call(() => kit.untagSubscriber(oldTag.value as number, c.email));
        if (!removed.ok) return removed;
      }
    }
    return { ok: true, value: null };
  };

  let consecutiveFailures = 0;

  for (let i = 0; i < plan.changes.length; i++) {
    const change = plan.changes[i];
    // The most requests this person can take: tags list (first time), subscriber, create tag, add, remove.
    const worstCase = (tags.ids ? 0 : 1) + (change.needsSubscriber ? 1 : 0) + 3;
    if (result.kitCalls + worstCase > maxCalls || elapsed() >= maxRuntimeMs - KIT_PERSON_GUARD_MS) {
      result.stopped = "budget";
      break;
    }

    const claimId = newClaimId();
    const claimed = await deps.store.claim(change.registrationId, change.from, claimId, nowFn().toISOString());
    result.remaining -= 1;
    if (!claimed) {
      result.skippedClaimed += 1;
      continue;
    }

    const outcome = await applyChange(change, claimId);
    if (outcome.ok) {
      await deps.store.finish(change.registrationId, claimId, change.to, nowFn().toISOString());
      result.done += 1;
      consecutiveFailures = 0;
      continue;
    }

    const rateLimited = outcome.status === 429;
    // A 429 is Kit asking us to slow down, not this person's fault: release without counting it.
    const failures = rateLimited ? change.failures : change.failures + 1;
    await deps.store
      .fail(change.registrationId, claimId, sanitizeKitError(outcome.error), failures, nowFn().toISOString())
      .catch(() => {});
    if (rateLimited) {
      // Stop: this person and everyone after them are left for the next run.
      result.remaining += 1;
      result.stopped = "rate_limited";
      break;
    }
    result.failed += 1;
    consecutiveFailures += 1;
    if (consecutiveFailures >= KIT_MAX_CONSECUTIVE_FAILURES) {
      result.stopped = "failures";
      break;
    }
  }

  return result;
}
