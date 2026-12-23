// Superstar Shorts: pure shaping, tiering, sorting, meter math, and display formatting.
// Zero server-only imports so both server routes and client UI (and unit tests) can import cleanly.
import { BORROW_LIMIT, BORROW_STATUSES, borrowPrice, type BorrowStatus } from "@/lib/chatGainersBorrow";
import type { ClubPick } from "@/lib/stockClub";
import type { LevelAbove } from "@/lib/stockClubLevels";

export type SuperstarTier = "superstar" | "watch" | "other";

export type SuperstarBorrow = {
  etb: boolean | null;
  status: BorrowStatus;
  pricePerShare?: number | null;
};

export type SuperstarMissedPivot = {
  price: number;
  label: string;
};

export type SuperstarSnapshot = {
  lastPrice: number | null;
  priceAt?: string | null;
  dayHigh?: number | null;
  dayLow?: number | null;
};

export type SuperstarFreshFacts = {
  country?: string | null;
  borrow?: unknown;
};

export type ClubPickDbRow = {
  id?: string | null;
  message_id?: string | null;
  day?: string | null;
  ticker?: string | null;
  source?: string | null;
  data?: unknown;
  created_at?: string | null;
};

export type SuperstarCard = {
  id?: string;
  /** The alert's message in the Stock Club room. Sent only to accounts that can open that room. */
  messageId?: string;
  ticker: string;
  name: string;
  alertAt: string | null;
  alertPrice: number | null;
  upAtAlertPct: number | null;
  tier: SuperstarTier;
  priceNow: number | null;
  priceAt: string | null;
  changeFromAlertPct: number | null;
  highOfDay?: number;
  lowOfDay?: number;
  stopPrice: number | null;
  firstMissedPivotAbove: SuperstarMissedPivot | null;
  borrow: SuperstarBorrow | null;
  country: string | null;
};

export type SuperstarResponse = {
  ok: true;
  day: string;
  isToday: boolean;
  asOf: string;
  cards: SuperstarCard[];
};

export const METER_MIN_PCT = -50;
export const METER_MAX_PCT = 100;
/** Prices older than this (or missing a timestamp) show as "Last price" instead of "Price now". */
export const PRICE_FRESH_MAX_AGE_MS = 2 * 60_000;

/** Matches the Gainers Table and chat_club_picks ticker pattern. */
export const SUPERSTAR_TICKER_RE = /^[A-Z][A-Z. ]{0,11}$/;

const TIER_ORDER: Record<SuperstarTier, number> = {
  superstar: 0,
  watch: 1,
  other: 2,
};

function finiteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function positiveNumber(value: unknown): number | null {
  const n = finiteNumber(value);
  return n !== null && n > 0 ? n : null;
}

function cleanString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function roundPrice(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

/** Symmetric half-away-from-zero rounding to one decimal place (avoids -0 and IEEE-754 half drift). */
export function roundOneDecimal(value: number): number {
  const scaled = Number((Math.abs(value) * 10).toPrecision(12));
  const rounded = (Math.sign(value) * Math.round(scaled)) / 10;
  return rounded === 0 ? 0 : rounded;
}

/** Tier from % up at alert: >= 200 is "superstar", >= 100 is "watch", otherwise "other". */
export function classifyTier(upAtAlertPct: number | null | undefined): SuperstarTier {
  if (typeof upAtAlertPct !== "number" || !Number.isFinite(upAtAlertPct)) return "other";
  if (upAtAlertPct >= 200) return "superstar";
  if (upAtAlertPct >= 100) return "watch";
  return "other";
}

/** Signed % change from alertPrice to priceNow, rounded to one decimal, or null if either is unavailable. */
export function computeChangeFromAlertPct(
  alertPrice: number | null | undefined,
  priceNow: number | null | undefined,
): number | null {
  if (
    typeof alertPrice !== "number" ||
    !Number.isFinite(alertPrice) ||
    alertPrice <= 0 ||
    typeof priceNow !== "number" ||
    !Number.isFinite(priceNow) ||
    priceNow <= 0
  ) {
    return null;
  }
  return roundOneDecimal(((priceNow - alertPrice) / alertPrice) * 100);
}

/** Stop level is alertPrice x 2 (+100% above alert price). */
export function computeStopPrice(alertPrice: number | null | undefined): number | null {
  if (typeof alertPrice !== "number" || !Number.isFinite(alertPrice) || alertPrice <= 0) {
    return null;
  }
  return roundPrice(alertPrice * 2);
}

/** Lowest level of kind "missed" strictly above alertPrice; ignores cmp, sma200, and levels at/below alertPrice. */
export function selectFirstMissedPivotAbove(
  levels: unknown,
  alertPrice: number | null | undefined,
): SuperstarMissedPivot | null {
  if (!Array.isArray(levels)) return null;
  if (typeof alertPrice !== "number" || !Number.isFinite(alertPrice) || alertPrice <= 0) return null;

  let best: SuperstarMissedPivot | null = null;
  for (const item of levels) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Partial<LevelAbove>;
    if (rec.kind !== "missed") continue;
    const price = positiveNumber(rec.price);
    if (price === null || price <= alertPrice) continue;
    const label = cleanString(rec.label) ?? "Missed pivot";
    if (!best || price < best.price) {
      best = { price, label };
    }
  }
  return best;
}

function parseBorrow(raw: unknown): SuperstarBorrow | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const status =
    typeof rec.status === "string" && (BORROW_STATUSES as readonly string[]).includes(rec.status)
      ? (rec.status as BorrowStatus)
      : null;
  if (!status) return null;
  const etb = typeof rec.etb === "boolean" ? rec.etb : null;
  const pricePerShare = positiveNumber(rec.pricePerShare);
  return pricePerShare !== null ? { etb, status, pricePerShare } : { etb, status };
}

function parsePickData(raw: unknown): Partial<ClubPick> | null {
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
      return parsed as Partial<ClubPick>;
    } catch {
      return null;
    }
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  return raw as Partial<ClubPick>;
}

function parseIsoTimestamp(value: unknown): string | null {
  const str = cleanString(value);
  if (!str) return null;
  const ms = Date.parse(str);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** Extract normalized ticker from a chat_club_picks row, preferring row.ticker before data.ticker. */
export function extractRowTicker(row: ClubPickDbRow | null | undefined): string | null {
  if (!row || typeof row !== "object") return null;
  const fromRow = cleanString(row.ticker);
  if (fromRow) return fromRow.toUpperCase();
  const data = parsePickData(row.data);
  const fromData = data ? cleanString(data.ticker) : null;
  return fromData ? fromData.toUpperCase() : null;
}

/** Shape one chat_club_picks row plus optional live snapshot and fresh facts into a SuperstarCard, or null if unposted/malformed. */
export function shapeSuperstarCard(
  row: ClubPickDbRow,
  snapshot: SuperstarSnapshot | null | undefined,
  opts: { includeDayRange?: boolean; fresh?: SuperstarFreshFacts | null } = {},
): SuperstarCard | null {
  if (!row || typeof row !== "object") return null;
  // Only rows with message_id not null were actually posted.
  const messageId = cleanString(row.message_id);
  if (!messageId) return null;

  const data = parsePickData(row.data);
  if (!data) return null;

  const rawTicker = cleanString(row.ticker) ?? cleanString(data.ticker);
  const ticker = rawTicker ? rawTicker.toUpperCase() : null;
  if (!ticker || !SUPERSTAR_TICKER_RE.test(ticker)) return null;

  const name = cleanString(data.name) ?? "";
  const alertAt = parseIsoTimestamp(data.at) ?? parseIsoTimestamp(row.created_at);
  const alertPrice = positiveNumber(data.price);
  const upAtAlertPct = finiteNumber(data.changePct);
  const tier = classifyTier(upAtAlertPct);

  const priceNow = positiveNumber(snapshot?.lastPrice);
  const priceAt = priceNow !== null ? parseIsoTimestamp(snapshot?.priceAt) : null;
  const changeFromAlertPct = computeChangeFromAlertPct(alertPrice, priceNow);
  const stopPrice = computeStopPrice(alertPrice);
  const firstMissedPivotAbove = selectFirstMissedPivotAbove(data.levels, alertPrice);
  // A fresh answer replaces the saved one only when it is a real answer: a failed or rate-limited
  // check today must not hide what was known at the alert.
  const freshBorrow = parseBorrow(opts.fresh?.borrow);
  const freshBorrowUsable = freshBorrow !== null && (freshBorrow.etb === true || freshBorrow.status === "offered" || freshBorrow.status === "none");
  const borrow = (freshBorrowUsable ? freshBorrow : null) ?? parseBorrow(data.borrow) ?? freshBorrow;
  const country = cleanString(opts.fresh?.country) ?? cleanString(data.country);

  const rowId = cleanString(row.id);
  const card: SuperstarCard = {
    ...(rowId ? { id: rowId } : {}),
    messageId,
    ticker,
    name,
    alertAt,
    alertPrice,
    upAtAlertPct,
    tier,
    priceNow,
    priceAt,
    changeFromAlertPct,
    stopPrice,
    firstMissedPivotAbove,
    borrow,
    country,
  };

  if (opts.includeDayRange) {
    const highOfDay = positiveNumber(snapshot?.dayHigh);
    const lowOfDay = positiveNumber(snapshot?.dayLow);
    if (highOfDay !== null) card.highOfDay = highOfDay;
    if (lowOfDay !== null) card.lowOfDay = lowOfDay;
  }

  return card;
}

/** Sort cards: superstar tier first, then watch, then other; inside a tier, newest alert first. */
export function sortSuperstarCards(cards: readonly SuperstarCard[]): SuperstarCard[] {
  return [...cards].sort((a, b) => {
    const tierDiff = TIER_ORDER[a.tier] - TIER_ORDER[b.tier];
    if (tierDiff !== 0) return tierDiff;
    const aMs = a.alertAt ? Date.parse(a.alertAt) : Number.NEGATIVE_INFINITY;
    const bMs = b.alertAt ? Date.parse(b.alertAt) : Number.NEGATIVE_INFINITY;
    const safeAMs = Number.isFinite(aMs) ? aMs : Number.NEGATIVE_INFINITY;
    const safeBMs = Number.isFinite(bMs) ? bMs : Number.NEGATIVE_INFINITY;
    if (safeBMs !== safeAMs) return safeBMs - safeAMs;
    return a.ticker.localeCompare(b.ticker);
  });
}

/** Shape and sort a list of chat_club_picks rows with snapshot and optional fresh facts lookups. */
export function shapeSuperstarCards(
  rows: readonly ClubPickDbRow[],
  snapshots: ReadonlyMap<string, SuperstarSnapshot | null>,
  opts: {
    includeDayRange?: boolean;
    freshByTicker?: ReadonlyMap<string, SuperstarFreshFacts>;
  } = {},
): SuperstarCard[] {
  const cards: SuperstarCard[] = [];
  for (const row of rows) {
    const key = extractRowTicker(row);
    const snap = key ? snapshots.get(key) ?? null : null;
    const fresh = key ? opts.freshByTicker?.get(key) ?? null : null;
    const card = shapeSuperstarCard(row, snap, {
      includeDayRange: opts.includeDayRange,
      fresh,
    });
    if (card) cards.push(card);
  }
  return sortSuperstarCards(cards);
}

// --- Display helpers (no em dashes anywhere in user-facing text).

export function formatDollarPrice(price: number | null | undefined): string {
  if (typeof price !== "number" || !Number.isFinite(price) || price <= 0) return "-";
  const digits = price < 1 ? 4 : 2;
  return `$${price.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

/**
 * Format exact % up at alert so badge and figure always agree:
 * when rounding would cross 100 or 200, floor to one decimal (e.g. 199.96 -> "199.9%", 99.96 -> "99.9%").
 */
export function formatUpAtAlertPct(pct: number | null | undefined): string | null {
  if (typeof pct !== "number" || !Number.isFinite(pct)) return null;
  const roundedOne = roundOneDecimal(pct);
  const crossesOneDec =
    (pct < 100 && roundedOne >= 100) ||
    (pct < 200 && roundedOne >= 200);
  if (crossesOneDec) {
    const floored = Math.floor(pct * 10) / 10;
    return `${floored.toFixed(1)}%`;
  }
  const roundedInt = Math.round(pct);
  const crossesInt =
    (pct < 100 && roundedInt >= 100) ||
    (pct < 200 && roundedInt >= 200);
  if (!crossesInt && Math.abs(pct - roundedInt) < 0.05) {
    return `${roundedInt}%`;
  }
  return Number.isInteger(roundedOne) ? `${roundedOne}%` : `${roundedOne.toFixed(1)}%`;
}

/** Format alert timestamp in New York time, e.g. "9:15 AM ET". */
export function formatAlertTimeEt(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const formatted = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(new Date(ms));
  return `${formatted} ET`;
}

/** Format header "Updated" timestamp in New York time with seconds, e.g. "9:15:30 AM ET". */
export function formatUpdatedTimeEt(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const formatted = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  }).format(new Date(ms));
  return `${formatted} ET`;
}

/** Format stale price timestamp in New York time with weekday, e.g. "4:00 PM ET Fri". */
export function formatPriceAtEt(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const date = new Date(ms);
  const time = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(date);
  const weekday = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
  }).format(date);
  return `${time} ET ${weekday}`;
}

export type PriceLabelInfo = {
  label: "Price now" | "Last price";
  timeLabel: string | null;
};

/**
 * Honest price label: "Price now" only when priceAt is present and <= 2 minutes old.
 * Otherwise "Last price" with its ET time ("4:00 PM ET Fri") when priceAt is known.
 */
export function describePriceLabel(
  priceAt: string | null | undefined,
  nowMs: number,
): PriceLabelInfo {
  if (!priceAt) return { label: "Last price", timeLabel: null };
  const atMs = Date.parse(priceAt);
  if (!Number.isFinite(atMs)) return { label: "Last price", timeLabel: null };
  if (nowMs - atMs <= PRICE_FRESH_MAX_AGE_MS) {
    return { label: "Price now", timeLabel: null };
  }
  return { label: "Last price", timeLabel: formatPriceAtEt(priceAt) };
}

/** Format YYYY-MM-DD as readable date, e.g. "Mon, Dec 14, 2026". */
export function formatTradingDay(day: string | null | undefined): string {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return day ?? "";
  const [y, m, d] = day.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(Date.UTC(y, m - 1, d, 12, 0, 0)));
}

/** Format borrow state using clear labels aligned with Gainers Table states (no em dashes). */
export function formatSuperstarBorrow(borrow: SuperstarBorrow | null | undefined): string {
  if (!borrow) return "-";
  if (borrow.status === "etb" || borrow.etb === true) return "Easy to borrow";
  if (borrow.status === "offered") {
    return borrow.pricePerShare && borrow.pricePerShare > 0
      ? `Borrow offered (${borrowPrice(borrow.pricePerShare)})`
      : "Borrow offered";
  }
  if (borrow.status === "none") return "No borrow found";
  if (borrow.status === "limit") return BORROW_LIMIT;
  return "-";
}

/** Meter status text underneath the gauge. */
export function formatMeterStatusText(changeFromAlertPct: number | null | undefined): string {
  if (typeof changeFromAlertPct !== "number" || !Number.isFinite(changeFromAlertPct)) {
    return "Current price unavailable";
  }
  if (changeFromAlertPct > 0) {
    return `${changeFromAlertPct.toFixed(1)}% above the alert price`;
  }
  if (changeFromAlertPct < 0) {
    return `${Math.abs(changeFromAlertPct).toFixed(1)}% below the alert price`;
  }
  return "At the alert price (0.0%)";
}

/**
 * Maps changeFromAlertPct (clamped to [-50, +100]) to a semicircle angle in degrees
 * where 180 = left (-50%), 90 = top center (0%, alert price), 0 = right (+100%, stop level).
 */
export function meterAngleDeg(changeFromAlertPct: number): number {
  const clamped = Math.max(METER_MIN_PCT, Math.min(METER_MAX_PCT, changeFromAlertPct));
  if (clamped >= 0) {
    return 90 - (clamped / METER_MAX_PCT) * 90;
  }
  return 90 + (Math.abs(clamped) / Math.abs(METER_MIN_PCT)) * 90;
}

/** Clamp changeFromAlertPct to [-50, 100] for meter aria-valuenow and visual position. */
export function clampMeterPct(changeFromAlertPct: number): number {
  return Math.max(METER_MIN_PCT, Math.min(METER_MAX_PCT, changeFromAlertPct));
}
