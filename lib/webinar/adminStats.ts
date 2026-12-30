import type { SupabaseClient } from "@supabase/supabase-js";
import type { WebinarEmailMetrics } from "@/lib/webinar/emailMetrics";
import type { WebinarChartData } from "@/lib/webinar/charts";
import type { WebinarSales } from "@/lib/webinar/sales";
import type { WebinarConfig } from "@/lib/webinar/secondPaycheck";

export const BOOKER_STOCK_CLUB_PRODUCT_KEY = "booker-stock-club";
export const PAID_PURCHASE_STATUSES = [
  "paid",
  "active",
  "trialing",
  "past_due",
  "canceled",
  "removed", // An add-on taken off a subscription was still a sale.
] as const;

const PAGE_SIZE = 1000;
const PERSON_CHUNK_SIZE = 100;
const MAX_BY_DAY_DAYS = 60;

/**
 * Explicit column projection for webinar_registrations.
 * Never includes watch_token: watch tokens are secrets and must never leave the database
 * through the admin page or admin API.
 */
export const WEBINAR_REGISTRATION_ADMIN_COLUMNS =
  "id,webinar_slug,first_name,email,utm_source,utm_medium,utm_campaign,utm_content,utm_term,referrer,flagged,confirmation_sent_at,created_at,updated_at,first_watched_at,last_watched_at,max_position_seconds,offer_clicked_at";

export interface WebinarRegistrationRow {
  id: string;
  webinar_slug: string;
  first_name: string;
  email: string;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  utm_content: string | null;
  utm_term: string | null;
  referrer: string | null;
  flagged: boolean;
  confirmation_sent_at: string | null;
  created_at: string;
  updated_at: string;
  first_watched_at: string | null;
  last_watched_at: string | null;
  max_position_seconds: number;
  offer_clicked_at: string | null;
}

export interface AdminRegistrantRow {
  id: string;
  firstName: string;
  email: string;
  createdAt: string;
  utmSource: string | null;
  utmCampaign: string | null;
  utmContent: string | null;
  referrer: string | null;
  flagged: boolean;
  confirmationSent: boolean;
  firstWatchedAt: string | null;
  lastWatchedAt: string | null;
  maxPositionSeconds: number;
  offerClickedAt: string | null;
  boughtAt: string | null;
}

export interface ClientRegistrantRow {
  id: string;
  firstName: string;
  email: string;
  createdAt: string;
  utmSource: string | null;
  flagged: boolean;
  maxPositionSeconds: number;
  firstWatchedAt: string | null;
  offerClickedAt: string | null;
  boughtAt: string | null;
}

export interface WebinarSummaryTotals {
  registered: number;
  flagged: number;
  confirmationSent: number;
  watched: number;
  reachedOffer: number | null;
  clickedOffer: number;
  bought: number;
}

export interface WebinarSummaryRates {
  confirmationSentOfRegistered: number | null;
  watchedOfRegistered: number | null;
  reachedOfferOfWatched: number | null;
  clickedOfferOfReachedOffer: number | null;
  clickedOfferOfWatched: number | null;
  boughtOfClickedOffer: number | null;
  boughtOfRegistered: number | null;
}

export interface WebinarDayCount {
  date: string;
  count: number;
}

export interface WebinarGroupStats {
  key: string;
  registered: number;
  watched: number;
  clickedOffer: number;
  bought: number;
}

export interface WebinarSummary {
  totals: WebinarSummaryTotals;
  rates: WebinarSummaryRates;
  byDay: WebinarDayCount[];
  bySource: WebinarGroupStats[];
  byCampaign: WebinarGroupStats[];
  byContent: WebinarGroupStats[];
}

export interface WebinarAdminPayload {
  webinar: {
    slug: string;
    title: string;
    startsAtIso: string | null;
  };
  summary: WebinarSummary;
  rows: AdminRegistrantRow[];
}

export interface WebinarAdminClientPayload {
  webinar: {
    slug: string;
    title: string;
    startsAtIso: string | null;
  };
  summary: WebinarSummary;
  rows: ClientRegistrantRow[];
  /** Reminder and follow-up numbers (null when they could not be loaded). */
  emails?: WebinarEmailMetrics | null;
  /** Club and Inner Circle purchases since the premiere (null when they could not be loaded). */
  sales?: WebinarSales | null;
  /** Viewer retention and the offer point, for the charts (absent when not loaded). */
  charts?: WebinarChartData | null;
}

/**
 * Lower-cased email -> qualifying club purchase times. A purchase whose checkout came from a
 * registration's offer link (Stripe client_reference_id, member_purchases.webinar_registration_id)
 * is also listed under registrationPurchaseKey(id), so a buyer who paid with another email still
 * counts as bought. Emails always contain "@" and those keys never do, so the two cannot collide.
 */
export type PurchaseTimeMap = ReadonlyMap<string, readonly string[] | string>;

const REGISTRATION_KEY_PREFIX = "registration:";

/** The PurchaseTimeMap key for purchases linked to this registration through checkout. */
export function registrationPurchaseKey(registrationId: string): string {
  return `${REGISTRATION_KEY_PREFIX}${registrationId.trim().toLowerCase()}`;
}

export interface SummarizeWebinarOptions {
  offerAtSeconds?: number | null;
  nowIso?: string;
  premiereIso?: string | null;
}

const EASTERN_DATE_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function asNullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asNonNegativeInt(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function projectRawRegistration(row: Record<string, unknown>): WebinarRegistrationRow {
  return {
    id: String(row.id ?? ""),
    webinar_slug: String(row.webinar_slug ?? ""),
    first_name: String(row.first_name ?? ""),
    email: String(row.email ?? ""),
    utm_source: asNullableString(row.utm_source),
    utm_medium: asNullableString(row.utm_medium),
    utm_campaign: asNullableString(row.utm_campaign),
    utm_content: asNullableString(row.utm_content),
    utm_term: asNullableString(row.utm_term),
    referrer: asNullableString(row.referrer),
    flagged: Boolean(row.flagged),
    confirmation_sent_at: asNullableString(row.confirmation_sent_at),
    created_at: String(row.created_at ?? ""),
    updated_at: String(row.updated_at ?? ""),
    first_watched_at: asNullableString(row.first_watched_at),
    last_watched_at: asNullableString(row.last_watched_at),
    max_position_seconds: asNonNegativeInt(row.max_position_seconds),
    offer_clicked_at: asNullableString(row.offer_clicked_at),
  };
}

/**
 * Load all registrations for a webinar slug, paging in chunks of 1000 ordered by
 * created_at ascending then id ascending (so new sign-ups arriving mid-load append to the end),
 * deduplicating by id. Never selects or retains watch_token.
 */
export async function loadWebinarRegistrations(
  db: SupabaseClient,
  slug: string,
): Promise<WebinarRegistrationRow[]> {
  const out: WebinarRegistrationRow[] = [];
  const seenIds = new Set<string>();
  let offset = 0;

  while (true) {
    const { data, error } = await db
      .from("webinar_registrations")
      .select(WEBINAR_REGISTRATION_ADMIN_COLUMNS)
      .eq("webinar_slug", slug)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);

    if (error) {
      throw new Error(`load_webinar_registrations: ${error.message ?? "failed"}`);
    }

    const batch = (data ?? []) as unknown as Record<string, unknown>[];
    for (const row of batch) {
      const projected = projectRawRegistration(row);
      if (seenIds.has(projected.id)) continue;
      seenIds.add(projected.id);
      out.push(projected);
    }

    if (batch.length < PAGE_SIZE) {
      break;
    }
    offset += PAGE_SIZE;
  }

  return out;
}

/** Postgres "undefined column": the link column's migration is not applied yet. */
function isMissingLinkColumn(error: { code?: string; message?: string }): boolean {
  return error.code === "42703" || error.code === "PGRST204";
}

/**
 * Load lower-cased emails of people with an ever-paid, non-refunded, production-mode
 * booker-stock-club purchase created on or after sinceIso.
 * Returns a Map of lower-cased email -> all qualifying purchase created_at ISO timestamps
 * (sorted ascending). The same purchases are also listed under registrationPurchaseKey(id) when
 * their checkout carried a registration's id. Until that column exists, matching is by email only.
 */
export async function loadClubPurchaseEmails(
  db: SupabaseClient,
  sinceIso: string,
): Promise<Map<string, string[]>> {
  const purchases: { id: string; person_id: string; created_at: string; registration_id: string | null }[] = [];
  const seenPurchaseIds = new Set<string>();
  let offset = 0;
  let withLink = true;

  while (true) {
    const { data, error } = await db
      .from("member_purchases")
      .select(withLink ? "id,person_id,created_at,webinar_registration_id" : "id,person_id,created_at")
      .eq("product_key", BOOKER_STOCK_CLUB_PRODUCT_KEY)
      .eq("refunded", false)
      .eq("livemode", true)
      .in("status", [...PAID_PURCHASE_STATUSES])
      .gte("created_at", sinceIso)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);

    if (error && withLink && isMissingLinkColumn(error)) {
      withLink = false;
      continue;
    }
    if (error) {
      throw new Error(`load_club_purchases: ${error.message ?? "failed"}`);
    }

    const batch = (data ?? []) as unknown as Record<string, unknown>[];
    for (const row of batch) {
      if (typeof row.person_id === "string" && typeof row.created_at === "string") {
        const purchaseId = typeof row.id === "string" ? row.id : `${row.person_id}:${row.created_at}`;
        if (seenPurchaseIds.has(purchaseId)) continue;
        seenPurchaseIds.add(purchaseId);
        const registrationId = typeof row.webinar_registration_id === "string" && row.webinar_registration_id ? row.webinar_registration_id : null;
        purchases.push({ id: purchaseId, person_id: row.person_id, created_at: row.created_at, registration_id: registrationId });
      }
    }

    if (batch.length < PAGE_SIZE) {
      break;
    }
    offset += PAGE_SIZE;
  }

  if (purchases.length === 0) {
    return new Map();
  }

  const uniquePersonIds = Array.from(new Set(purchases.map((p) => p.person_id)));
  const personEmailById = new Map<string, string>();

  for (let i = 0; i < uniquePersonIds.length; i += PERSON_CHUNK_SIZE) {
    const chunk = uniquePersonIds.slice(i, i + PERSON_CHUNK_SIZE);
    const { data, error } = await db
      .from("member_people")
      .select("id,email")
      .in("id", chunk);

    if (error) {
      throw new Error(`load_club_purchase_people: ${error.message ?? "failed"}`);
    }

    for (const row of (data ?? []) as unknown as Record<string, unknown>[]) {
      if (typeof row.id === "string" && typeof row.email === "string") {
        const normalized = row.email.trim().toLowerCase();
        if (normalized) {
          personEmailById.set(row.id, normalized);
        }
      }
    }
  }

  const purchasesByEmail = new Map<string, string[]>();
  const add = (key: string, createdAt: string) => {
    let list = purchasesByEmail.get(key);
    if (!list) {
      list = [];
      purchasesByEmail.set(key, list);
    }
    list.push(createdAt);
  };
  for (const purchase of purchases) {
    const email = personEmailById.get(purchase.person_id);
    if (email) add(email, purchase.created_at);
    if (purchase.registration_id) add(registrationPurchaseKey(purchase.registration_id), purchase.created_at);
  }

  for (const list of purchasesByEmail.values()) {
    list.sort((a, b) => Date.parse(a) - Date.parse(b));
  }

  return purchasesByEmail;
}

/** Convert an ISO timestamp to YYYY-MM-DD in America/New_York. */
export function toEasternDateKey(iso: string): string | null {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const parts = EASTERN_DATE_FMT.formatToParts(new Date(ms));
  const year = parts.find((p) => p.type === "year")?.value;
  const month = parts.find((p) => p.type === "month")?.value;
  const day = parts.find((p) => p.type === "day")?.value;
  if (!year || !month || !day) return null;
  return `${year}-${month}-${day}`;
}

function shiftDateKey(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split("-").map(Number);
  const shifted = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}-${String(shifted.getUTCDate()).padStart(2, "0")}`;
}

function normalizeGroupKey(value: string | null | undefined, emptyLabel = "(direct)"): string {
  const trimmed = typeof value === "string" ? value.trim().toLowerCase() : "";
  return trimmed || emptyLabel;
}

function ratio(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  return Math.min(1, Math.max(0, numerator / denominator));
}

/**
 * Return the EARLIEST purchase timestamp at or after the registration time for that email,
 * or null if none qualifies.
 */
export function matchBoughtAt(
  email: string,
  createdAt: string,
  purchases: PurchaseTimeMap,
): string | null {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return null;
  const entry = purchases.get(normalized);
  if (!entry) return null;

  const regMs = Date.parse(createdAt);
  if (!Number.isFinite(regMs)) return null;

  const times = typeof entry === "string" ? [entry] : entry;
  let earliestIso: string | null = null;
  let earliestMs = Number.POSITIVE_INFINITY;

  for (const iso of times) {
    const ms = Date.parse(iso);
    if (Number.isFinite(ms) && ms >= regMs && ms < earliestMs) {
      earliestMs = ms;
      earliestIso = iso;
    }
  }

  return earliestIso;
}

function earliestTime(times: readonly string[] | string | undefined): string | null {
  if (!times) return null;
  let best: string | null = null;
  let bestMs = Number.POSITIVE_INFINITY;
  for (const iso of typeof times === "string" ? [times] : times) {
    const ms = Date.parse(iso);
    if (Number.isFinite(ms) && ms < bestMs) {
      bestMs = ms;
      best = iso;
    }
  }
  return best;
}

/**
 * When this registration bought: the earliest of a purchase by the same email at or after
 * sinceIso (matchBoughtAt) and a purchase whose checkout came from this registration's own offer
 * link (any time: the link proves it), or null when neither qualifies.
 */
export function matchRegistrationBoughtAt(
  row: { id?: string | null; email: string },
  sinceIso: string,
  purchases: PurchaseTimeMap,
): string | null {
  const byEmail = matchBoughtAt(row.email, sinceIso, purchases);
  const linked = row.id ? earliestTime(purchases.get(registrationPurchaseKey(row.id))) : null;
  if (!byEmail || !linked) return byEmail ?? linked;
  return Date.parse(linked) < Date.parse(byEmail) ? linked : byEmail;
}

/**
 * What the summary counts as a briefing purchase (Liz, 12-17): only purchases on or after the
 * premiere (and after this person registered), so test and pre-launch purchases stay out of the
 * conversion numbers. The per-person list still shows every matched purchase.
 */
export function briefingBoughtAt(
  row: { id?: string | null; email: string; created_at: string },
  premiereIso: string | null | undefined,
  purchases: PurchaseTimeMap,
): string | null {
  const premiereMs = premiereIso ? Date.parse(premiereIso) : Number.NaN;
  if (!premiereIso || !Number.isFinite(premiereMs)) return matchRegistrationBoughtAt(row, row.created_at, purchases);
  const since = Date.parse(row.created_at) > premiereMs ? row.created_at : premiereIso;
  const byEmail = matchBoughtAt(row.email, since, purchases);
  const linkedTimes = row.id ? purchases.get(registrationPurchaseKey(row.id)) : undefined;
  const linkedList = typeof linkedTimes === "string" ? [linkedTimes] : (linkedTimes ?? []);
  const linked = earliestTime(linkedList.filter((iso) => Date.parse(iso) >= premiereMs));
  if (!byEmail || !linked) return byEmail ?? linked;
  return Date.parse(linked) < Date.parse(byEmail) ? linked : byEmail;
}

/**
 * The offer point in seconds, or null when it is not set (null, not a number, or <= 0).
 * With no offer point, "reached the offer" cannot be told and is reported as unknown.
 */
export function offerThresholdSeconds(offerAtSeconds: number | null | undefined): number | null {
  return typeof offerAtSeconds === "number" && Number.isFinite(offerAtSeconds) && offerAtSeconds > 0
    ? offerAtSeconds
    : null;
}

/** A viewer reached the offer when their furthest position is at or past the offer point. */
export function hasReachedOffer(maxPositionSeconds: number, threshold: number | null): boolean {
  return threshold !== null && maxPositionSeconds >= threshold;
}

/** Pure summary computation over webinar registration rows and club purchases. */
export function summarizeWebinar(
  rows: readonly WebinarRegistrationRow[],
  purchases: PurchaseTimeMap,
  options: SummarizeWebinarOptions,
): WebinarSummary {
  const offerThreshold = offerThresholdSeconds(options.offerAtSeconds);

  let registered = 0;
  let flagged = 0;
  let confirmationSent = 0;
  let watched = 0;
  let reachedOfferCount = 0;
  let clickedOffer = 0;
  let bought = 0;

  const dayCounts = new Map<string, number>();
  const sourceMap = new Map<string, WebinarGroupStats>();
  const campaignMap = new Map<string, WebinarGroupStats>();
  const contentMap = new Map<string, WebinarGroupStats>();

  const bumpGroup = (
    map: Map<string, WebinarGroupStats>,
    key: string,
    didWatch: boolean,
    didClick: boolean,
    didBuy: boolean,
  ) => {
    let entry = map.get(key);
    if (!entry) {
      entry = { key, registered: 0, watched: 0, clickedOffer: 0, bought: 0 };
      map.set(key, entry);
    }
    entry.registered += 1;
    if (didWatch) entry.watched += 1;
    if (didClick) entry.clickedOffer += 1;
    if (didBuy) entry.bought += 1;
  };

  for (const row of rows) {
    if (row.flagged) {
      flagged += 1;
      continue;
    }

    registered += 1;
    if (row.confirmation_sent_at) confirmationSent += 1;

    const didWatch = Boolean(row.first_watched_at);
    if (didWatch) watched += 1;

    if (hasReachedOffer(row.max_position_seconds, offerThreshold)) {
      reachedOfferCount += 1;
    }

    const didClick = Boolean(row.offer_clicked_at);
    if (didClick) clickedOffer += 1;

    const didBuy = briefingBoughtAt(row, options.premiereIso, purchases) !== null;
    if (didBuy) bought += 1;

    const dayKey = toEasternDateKey(row.created_at);
    if (dayKey) {
      dayCounts.set(dayKey, (dayCounts.get(dayKey) ?? 0) + 1);
    }

    bumpGroup(sourceMap, normalizeGroupKey(row.utm_source), didWatch, didClick, didBuy);
    bumpGroup(campaignMap, normalizeGroupKey(row.utm_campaign), didWatch, didClick, didBuy);
    bumpGroup(contentMap, normalizeGroupKey(row.utm_content, "(none)"), didWatch, didClick, didBuy);
  }

  const byDay: WebinarDayCount[] = [];
  if (dayCounts.size > 0) {
    const sortedKeys = Array.from(dayCounts.keys()).sort();
    const minDay = sortedKeys[0];
    const lastSignupDay = sortedKeys[sortedKeys.length - 1];
    const premiereDay = options.premiereIso ? toEasternDateKey(options.premiereIso) : null;
    const maxDay = premiereDay && premiereDay > lastSignupDay ? premiereDay : lastSignupDay;

    const earliestWindowDay = shiftDateKey(maxDay, -(MAX_BY_DAY_DAYS - 1));
    const startDay = minDay < earliestWindowDay ? earliestWindowDay : minDay;

    let cursor = startDay;
    while (cursor <= maxDay) {
      byDay.push({ date: cursor, count: dayCounts.get(cursor) ?? 0 });
      cursor = shiftDateKey(cursor, 1);
    }
  }

  const sortGroups = (map: Map<string, WebinarGroupStats>) =>
    Array.from(map.values()).sort((a, b) => b.registered - a.registered || a.key.localeCompare(b.key));

  const reachedOffer = offerThreshold !== null ? reachedOfferCount : null;

  return {
    totals: {
      registered,
      flagged,
      confirmationSent,
      watched,
      reachedOffer,
      clickedOffer,
      bought,
    },
    rates: {
      confirmationSentOfRegistered: ratio(confirmationSent, registered),
      watchedOfRegistered: ratio(watched, registered),
      reachedOfferOfWatched: reachedOffer === null ? null : ratio(reachedOffer, watched),
      clickedOfferOfReachedOffer:
        reachedOffer === null ? null : ratio(clickedOffer, reachedOffer),
      clickedOfferOfWatched: ratio(clickedOffer, watched),
      boughtOfClickedOffer: ratio(bought, clickedOffer),
      boughtOfRegistered: ratio(bought, registered),
    },
    byDay,
    bySource: sortGroups(sourceMap),
    byCampaign: sortGroups(campaignMap),
    byContent: sortGroups(contentMap),
  };
}

/** Build the safe, newest-first full admin row list (for CSV; omits any token fields). */
export function buildAdminRows(
  rows: readonly WebinarRegistrationRow[],
  purchases: PurchaseTimeMap,
): AdminRegistrantRow[] {
  return [...rows]
    .sort((a, b) => {
      const diff = Date.parse(b.created_at) - Date.parse(a.created_at);
      if (Number.isFinite(diff) && diff !== 0) return diff;
      return b.id.localeCompare(a.id);
    })
    .map((row) => ({
      id: row.id,
      firstName: row.first_name,
      email: row.email,
      createdAt: row.created_at,
      utmSource: row.utm_source,
      utmCampaign: row.utm_campaign,
      utmContent: row.utm_content,
      referrer: row.referrer,
      flagged: Boolean(row.flagged),
      confirmationSent: Boolean(row.confirmation_sent_at),
      firstWatchedAt: row.first_watched_at,
      lastWatchedAt: row.last_watched_at,
      maxPositionSeconds: row.max_position_seconds,
      offerClickedAt: row.offer_clicked_at,
      boughtAt: matchRegistrationBoughtAt(row, row.created_at, purchases),
    }));
}

/** Trim rows to only the fields displayed or searched by the admin browser UI. */
export function toClientRows(rows: readonly AdminRegistrantRow[]): ClientRegistrantRow[] {
  return rows.map((row) => ({
    id: row.id,
    firstName: row.firstName,
    email: row.email,
    createdAt: row.createdAt,
    utmSource: row.utmSource,
    flagged: row.flagged,
    maxPositionSeconds: row.maxPositionSeconds,
    firstWatchedAt: row.firstWatchedAt,
    offerClickedAt: row.offerClickedAt,
    boughtAt: row.boughtAt,
  }));
}

/** Build the browser payload with trimmed registrant rows. */
export function toClientPayload(payload: WebinarAdminPayload): WebinarAdminClientPayload {
  return {
    webinar: payload.webinar,
    summary: payload.summary,
    rows: toClientRows(payload.rows),
  };
}

/** Shared server loader used by both the admin page and the admin API route. */
export async function loadWebinarAdminData(
  db: SupabaseClient,
  webinar: Pick<WebinarConfig, "slug" | "title" | "startsAtIso">,
  options: { offerAtSeconds?: number | null; nowIso?: string } = {},
): Promise<WebinarAdminPayload> {
  const nowIso = options.nowIso ?? new Date().toISOString();
  const rawRows = await loadWebinarRegistrations(db, webinar.slug);

  let earliestIso: string | null = null;
  let earliestMs = Number.POSITIVE_INFINITY;
  for (const row of rawRows) {
    const ms = Date.parse(row.created_at);
    if (Number.isFinite(ms) && ms < earliestMs) {
      earliestMs = ms;
      earliestIso = row.created_at;
    }
  }

  const purchases = earliestIso
    ? await loadClubPurchaseEmails(db, earliestIso)
    : new Map<string, string[]>();

  const summary = summarizeWebinar(rawRows, purchases, {
    offerAtSeconds: options.offerAtSeconds ?? null,
    nowIso,
    premiereIso: webinar.startsAtIso,
  });
  const rows = buildAdminRows(rawRows, purchases);

  return {
    webinar: {
      slug: webinar.slug,
      title: webinar.title,
      startsAtIso: webinar.startsAtIso,
    },
    summary,
    rows,
  };
}

const CSV_HEADERS = [
  "id",
  "first_name",
  "email",
  "created_at",
  "utm_source",
  "utm_campaign",
  "utm_content",
  "referrer",
  "flagged",
  "confirmation_sent",
  "first_watched_at",
  "last_watched_at",
  "max_position_seconds",
  "offer_clicked_at",
  "bought_at",
] as const;

const FORMULA_TRIGGER = /^(?:\s*[=+\-@]|[\t\r])/;
const NEEDS_CSV_QUOTES = /[",\n\r]/;
const UTF8_BOM = "\uFEFF";

/** Escape a single CSV cell and defuse spreadsheet formulas (including after leading whitespace). */
export function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return "";
  let str = String(value);
  if (FORMULA_TRIGGER.test(str)) {
    str = `'${str}`;
  }
  if (NEEDS_CSV_QUOTES.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/** Serialize admin registrant rows to an RFC 4180 CSV string with UTF-8 BOM and formula defusing. */
export function toCsv(rows: readonly AdminRegistrantRow[]): string {
  const lines: string[] = [CSV_HEADERS.join(",")];
  for (const row of rows) {
    const cells = [
      row.id,
      row.firstName,
      row.email,
      row.createdAt,
      row.utmSource,
      row.utmCampaign,
      row.utmContent,
      row.referrer,
      row.flagged,
      row.confirmationSent,
      row.firstWatchedAt,
      row.lastWatchedAt,
      row.maxPositionSeconds,
      row.offerClickedAt,
      row.boughtAt,
    ];
    lines.push(cells.map(escapeCsvCell).join(","));
  }
  return `${UTF8_BOM}${lines.join("\r\n")}\r\n`;
}

/** Format furthest watched position as mm:ss, or "-" when not watched. */
export function formatWatchedPosition(
  maxPositionSeconds: number,
  firstWatchedAt: string | null,
): string {
  if (!firstWatchedAt && maxPositionSeconds <= 0) return "-";
  const total = Math.max(0, Math.floor(maxPositionSeconds));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}
