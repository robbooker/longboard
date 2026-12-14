import { nyClockToUtcMs, type PolygonAgg } from "@/lib/polygon/client";
import { etDay, type AggBar, type MissedPivot } from "@/lib/stockClubLevels";

export type GainersLevelKind = "missed" | "cmp" | "sma200" | "vwap" | "high" | "low" | "prevClose";

export type Level = {
  kind: GainersLevelKind;
  price: number;
  label: string;
  pct: number;
};

export type GainersLevelsInput = {
  price: number;
  missed?: readonly MissedPivot[] | null;
  cmp?: number | null;
  sma200?: number | null;
  vwap?: number | null;
  high?: number | null;
  low?: number | null;
  prevClose?: number | null;
};

export type GainersLevelsSelection = {
  above: Level[];
  below: Level[];
};

export type GainersLevelsPayload = {
  ok: true;
  ticker: string;
  price: number;
  asOf: string;
  above: Level[];
  below: Level[];
};

/** Levels within 0.1% of the current price are skipped. */
export const LEVEL_SKIP_RATIO = 0.001;
const SKIP_EPS = 1e-12;
const MAX_PER_SIDE = 2;

const STRICT_TICKER = /^[A-Z]{1,6}(\.[A-Z]{1,2})?$/;
const VALID_KINDS: ReadonlySet<string> = new Set<GainersLevelKind>([
  "missed",
  "cmp",
  "sma200",
  "vwap",
  "high",
  "low",
  "prevClose",
]);

const isRealPrice = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0;

const roundOneDecimal = (value: number): number =>
  (Math.sign(value) * Math.round(Math.abs(value) * 10)) / 10 || 0;

const roundFourDecimals = (value: number): number => Math.round(value * 10_000) / 10_000;

/** Strict ticker validation: 1 to 6 uppercase letters, optional dot share class of 1 to 2 letters. */
export function parseGainersLevelsTicker(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  return STRICT_TICKER.test(value) ? value : null;
}

/** Distance from current price in percent, signed, rounded to one decimal. */
export function levelDistancePct(levelPrice: number, price: number): number {
  return roundOneDecimal(((levelPrice - price) / price) * 100);
}

/** Format a signed percentage distance like "+12.4%" or "-3.1%". Returns "" for non-finite input. */
export function formatLevelPct(pct: number): string {
  if (!Number.isFinite(pct)) return "";
  const rounded = roundOneDecimal(pct);
  const abs = Math.abs(rounded).toLocaleString("en-US", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  if (rounded > 0) return `+${abs}%`;
  if (rounded < 0) return `-${abs}%`;
  return "0.0%";
}

function isWithinSkipBand(levelPrice: number, price: number): boolean {
  return Math.abs(levelPrice - price) / price <= LEVEL_SKIP_RATIO + SKIP_EPS;
}

function makeLevel(kind: GainersLevelKind, levelPrice: number, label: string, price: number): Level {
  const roundedPrice = roundFourDecimals(levelPrice);
  return {
    kind,
    price: roundedPrice,
    label,
    pct: levelDistancePct(roundedPrice, price),
  };
}

/**
 * Selects up to two resistance levels above the current price and up to two support levels below it.
 *
 * Above (resistance): nearest missed pivots above price first (up to two), then fallbacks in priority
 * order: cmp, sma200, high, vwap. Returned sorted nearest first (lowest price first).
 *
 * Below (support): cmp and sma200 first if below price, then fallbacks in priority order: vwap,
 * nearest missed pivot below, prevClose, low (and a second missed pivot below only if still short).
 * Returned sorted nearest first (highest price first).
 */
export function pickGainersLevels(input: GainersLevelsInput): GainersLevelsSelection {
  if (!isRealPrice(input.price)) return { above: [], below: [] };
  const { price } = input;

  const isAbove = (p: number | null | undefined): p is number =>
    isRealPrice(p) && p > price && !isWithinSkipBand(p, price);
  const isBelow = (p: number | null | undefined): p is number =>
    isRealPrice(p) && p < price && !isWithinSkipBand(p, price);

  const hasSessionRange =
    isRealPrice(input.low) && isRealPrice(input.high) && input.low <= input.high;

  const missedValid: Level[] = [];
  for (const m of input.missed ?? []) {
    if (!m || !isRealPrice(m.price) || typeof m.month !== "string" || !m.month.trim()) continue;
    if (hasSessionRange && m.price >= input.low! && m.price <= input.high!) continue;
    if (isWithinSkipBand(m.price, price)) continue;
    missedValid.push(makeLevel("missed", m.price, `Missed pivot · ${m.month.trim()}`, price));
  }

  // --- Above (resistance) ---
  const missedAbove = missedValid
    .filter((m) => m.price > price)
    .sort((a, b) => a.price - b.price);

  const above: Level[] = missedAbove.slice(0, MAX_PER_SIDE);
  const aboveFallbacks: Array<[GainersLevelKind, number | null | undefined, string]> = [
    ["cmp", input.cmp, "Monthly pivot"],
    ["sma200", input.sma200, "200 SMA (2 min)"],
    ["high", input.high, "High of day"],
    ["vwap", input.vwap, "VWAP"],
  ];
  for (const [kind, val, label] of aboveFallbacks) {
    if (above.length >= MAX_PER_SIDE) break;
    if (isAbove(val)) above.push(makeLevel(kind, val, label, price));
  }
  above.sort((a, b) => a.price - b.price);

  // --- Below (support) ---
  const missedBelow = missedValid
    .filter((m) => m.price < price)
    .sort((a, b) => b.price - a.price);

  const below: Level[] = [];
  if (isBelow(input.cmp)) below.push(makeLevel("cmp", input.cmp, "Monthly pivot", price));
  if (isBelow(input.sma200)) below.push(makeLevel("sma200", input.sma200, "200 SMA (2 min)", price));

  let usedMissedBelow = 0;
  if (below.length < MAX_PER_SIDE && isBelow(input.vwap)) {
    below.push(makeLevel("vwap", input.vwap, "VWAP", price));
  }
  if (below.length < MAX_PER_SIDE && missedBelow.length > 0) {
    below.push(missedBelow[0]);
    usedMissedBelow = 1;
  }
  if (below.length < MAX_PER_SIDE && isBelow(input.prevClose)) {
    below.push(makeLevel("prevClose", input.prevClose, "Previous close", price));
  }
  if (below.length < MAX_PER_SIDE && isBelow(input.low)) {
    below.push(makeLevel("low", input.low, "Low of day", price));
  }
  while (below.length < MAX_PER_SIDE && usedMissedBelow < missedBelow.length) {
    below.push(missedBelow[usedMissedBelow]);
    usedMissedBelow += 1;
  }
  below.sort((a, b) => b.price - a.price);

  return { above, below };
}

/** Average of the last 200 two-minute closes (extended hours); null if fewer than 200 bars. */
export function sma200FromTwoMinBars(bars: readonly Pick<AggBar, "c">[]): number | null {
  if (bars.length < 200) return null;
  const last = bars.slice(-200);
  let sum = 0;
  for (const bar of last) {
    if (!isRealPrice(bar.c)) return null;
    sum += bar.c;
  }
  return roundFourDecimals(sum / 200);
}

/** VWAP for `day` (YYYY-MM-DD) from 4:00 AM New York using typical price x volume. */
export function vwapFromTwoMinBars(bars: readonly PolygonAgg[], day: string): number | null {
  const [y, m, d] = day.split("-").map(Number);
  const start = nyClockToUtcMs(y, m, d, 4, 0);
  let tpv = 0;
  let vol = 0;
  for (const bar of bars) {
    if (etDay(bar.t) !== day || bar.t < start) continue;
    if (!(typeof bar.v === "number" && Number.isFinite(bar.v) && bar.v > 0)) continue;
    if (!Number.isFinite(bar.h) || !Number.isFinite(bar.l) || !Number.isFinite(bar.c)) continue;
    const typical = (bar.h + bar.l + bar.c) / 3;
    tpv += typical * bar.v;
    vol += bar.v;
  }
  if (!(vol > 0)) return null;
  return roundFourDecimals(tpv / vol);
}

/** Today's extended-hours high, low, and latest 2-minute close (from 4:00 AM New York). */
export function dayStatsFromTwoMinBars(
  bars: readonly PolygonAgg[],
  day: string,
): { high: number | null; low: number | null; price: number | null } {
  const [y, m, d] = day.split("-").map(Number);
  const start = nyClockToUtcMs(y, m, d, 4, 0);
  let high = -Infinity;
  let low = Infinity;
  let price: number | null = null;
  for (const bar of bars) {
    if (etDay(bar.t) !== day || bar.t < start) continue;
    if (isRealPrice(bar.h) && bar.h > high) high = bar.h;
    if (isRealPrice(bar.l) && bar.l < low) low = bar.l;
    if (isRealPrice(bar.c)) price = bar.c;
  }
  return {
    high: Number.isFinite(high) ? high : null,
    low: Number.isFinite(low) ? low : null,
    price,
  };
}

/** New York date (YYYY-MM-DD) of the newest bar, or null when no bar has a valid timestamp. */
export function latestBarDay(bars: readonly Pick<AggBar, "t">[]): string | null {
  let maxT = -Infinity;
  for (const bar of bars) {
    if (typeof bar.t === "number" && Number.isFinite(bar.t) && bar.t > maxT) {
      maxT = bar.t;
    }
  }
  return Number.isFinite(maxT) ? etDay(maxT) : null;
}

/** Latest positive close from sorted 2-minute bars, or null when none exist. */
export function latestCloseFromBars(bars: readonly Pick<AggBar, "c">[]): number | null {
  for (let i = bars.length - 1; i >= 0; i--) {
    if (isRealPrice(bars[i].c)) return bars[i].c;
  }
  return null;
}

/** Previous session's regular close: the last daily bar before `day`. */
export function prevCloseFromDailyBars(daily: readonly AggBar[], day: string): number | null {
  let prev: number | null = null;
  for (const bar of daily) {
    if (etDay(bar.t) < day && isRealPrice(bar.c)) prev = bar.c;
  }
  return prev;
}

/** Pure membership check: whether `ticker` is present in the current Gainers Table rows. */
export function isTickerOnGainersTable(rows: unknown, ticker: string): boolean {
  if (!Array.isArray(rows)) return false;
  const wanted = parseGainersLevelsTicker(ticker);
  if (!wanted) return false;
  for (const raw of rows) {
    if (!raw || typeof raw !== "object") continue;
    const rowTicker = (raw as { ticker?: unknown }).ticker;
    if (typeof rowTicker === "string" && rowTicker.trim().toUpperCase() === wanted) {
      return true;
    }
  }
  return false;
}

function parseLevelItem(value: unknown): Level | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  if (typeof item.kind !== "string" || !VALID_KINDS.has(item.kind)) return null;
  if (!isRealPrice(item.price)) return null;
  if (typeof item.label !== "string" || !item.label.trim()) return null;
  if (typeof item.pct !== "number" || !Number.isFinite(item.pct)) return null;
  return {
    kind: item.kind as GainersLevelKind,
    price: item.price,
    label: item.label,
    pct: item.pct,
  };
}

/** Validates the /api/chat/gainers/levels response on the client. */
export function parseGainersLevelsData(value: unknown, ticker: string): GainersLevelsPayload | null {
  if (!value || typeof value !== "object") return null;
  const body = value as Record<string, unknown>;
  if (body.ok !== true || body.ticker !== ticker) return null;
  if (!isRealPrice(body.price)) return null;
  if (typeof body.asOf !== "string" || !Number.isFinite(Date.parse(body.asOf))) return null;
  if (!Array.isArray(body.above) || !Array.isArray(body.below)) return null;
  const above = body.above.map(parseLevelItem);
  const below = body.below.map(parseLevelItem);
  if (above.some((item) => item === null) || below.some((item) => item === null)) return null;
  return {
    ok: true,
    ticker,
    price: body.price,
    asOf: body.asOf,
    above: (above as Level[]).slice(0, MAX_PER_SIDE),
    below: (below as Level[]).slice(0, MAX_PER_SIDE),
  };
}
