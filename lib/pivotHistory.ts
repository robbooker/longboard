// Which hour bars the monthly pivots may be worked out from, when a ticker symbol has had more than
// one life. Shared: it belongs to no chat area (the Gainers Table's levels and the Booker Stock
// Club's levels both read their pivot history through it).
//
// Two things go wrong when a symbol is reused or a company changes its symbol:
//  - Polygon keeps the bars of the company that had the symbol before (AXNX was Axonics until
//    Nov 2024, then nothing for two years, then Axonex AI from Oct 2026). Those bars are another
//    company's prices, and a later split of the new company rescales them too.
//  - the company's own earlier history sits under its former symbol (Axonex AI traded as MIMI), and
//    Polygon doesn't adjust those bars for splits the new symbol has had since.
// So: bars before a long hole are dropped, and the former symbol's bars are put in front, scaled by
// the splits that came after them. Pure functions only (unit tested in lib/__tests__/pivotHistory.test.ts);
// the Polygon lookups are in lib/pivotHistoryServer.ts.
import { etDay, type AggBar } from "@/lib/monthlyPivots";

const DAY_MS = 86_400_000;

/**
 * A stretch with no hour bar at all this long (calendar days) means the bars before it belong to
 * another company. Hour bars include extended hours, so even a thinly traded stock prints most
 * weeks. A company's own halts are far shorter: an SEC trading suspension lasts 10 business days,
 * and an exchange halt over late filings ends in a resumption or a delisting within a few months.
 * 150 days is beyond nearly all of those, and far below the gap before a symbol is given to a new
 * company (AXNX: 23 months).
 */
export const HISTORY_HOLE_DAYS = 150;
/** The history counts as starting late when its first bar is this long after the start asked for. */
export const LATE_START_DAYS = HISTORY_HOLE_DAYS;
/** A former symbol must have been delisted within this many calendar days of the first bar kept. */
export const RENAME_WINDOW_DAYS = 10;
/** Only ordinary shares and depositary shares are followed back: funds share one CIK across many symbols. */
export const RENAME_TYPES: readonly string[] = ["CS", "ADRC", "OS"];

/** The former symbol's last price, scaled, must be within this many times the first kept bar's range. */
export const JOIN_MAX_RATIO = 3;

/** The bars after the last long hole (all of them when there is none). Bars in time order. */
export function barsAfterLastHole<T extends { t: number }>(bars: T[], holeDays = HISTORY_HOLE_DAYS): T[] {
  for (let i = bars.length - 1; i > 0; i--) {
    if (bars[i].t - bars[i - 1].t > holeDays * DAY_MS) return bars.slice(i);
  }
  return bars;
}

/** True when the kept bars begin long after the start that was asked for (a hole was cut, or a recent listing). */
export function startsLate(bars: { t: number }[], requestedStartMs: number, lateDays = LATE_START_DAYS): boolean {
  return bars.length > 0 && bars[0].t - requestedStartMs > lateDays * DAY_MS;
}

/** One listing of a company, as Polygon's ticker reference gives it. */
export type TickerListing = { ticker: string; type?: string | null; market?: string | null; delistedUtc?: string | null };

/**
 * The symbol the company traded under before `current`, or null when there is none or it isn't
 * certain: exactly one other delisted stock listing of the same kind, delisted within
 * RENAME_WINDOW_DAYS of `firstBarDay` (YYYY-MM-DD, the first bar kept). Two candidates is null.
 */
export function pickFormerTicker(current: { ticker: string; type?: string | null }, inactive: TickerListing[], firstBarDay: string): string | null {
  if (!current.type || !RENAME_TYPES.includes(current.type)) return null;
  const first = Date.parse(`${firstBarDay}T00:00:00Z`);
  if (!Number.isFinite(first)) return null;
  const found = new Set<string>();
  for (const row of inactive) {
    if (!row.ticker || row.ticker === current.ticker || !row.delistedUtc) continue;
    if (row.type !== current.type || (row.market && row.market !== "stocks")) continue;
    const delisted = Date.parse(`${row.delistedUtc.slice(0, 10)}T00:00:00Z`);
    if (!Number.isFinite(delisted) || Math.abs(delisted - first) > RENAME_WINDOW_DAYS * DAY_MS) continue;
    found.add(row.ticker);
  }
  return found.size === 1 ? [...found][0] : null;
}

/** One split from Polygon: `from` old shares became `to` new ones on `executionDate` (YYYY-MM-DD). */
export type TickerSplit = { executionDate: string; from: number; to: number };

/**
 * What to multiply the former symbol's prices by: the product of from/to over the current symbol's
 * splits executed after the former symbol's last bar (`afterDay`) and no later than `throughDay`.
 * A 5-for-2 reverse split (from 5, to 2) gives 2.5. Null when a split can't be read.
 */
export function splitFactorAfter(splits: TickerSplit[], afterDay: string, throughDay: string): number | null {
  let factor = 1;
  for (const split of splits) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(split.executionDate)) return null;
    if (split.executionDate <= afterDay || split.executionDate > throughDay) continue;
    if (!(split.from > 0) || !(split.to > 0) || !Number.isFinite(split.from / split.to)) return null;
    factor *= split.from / split.to;
  }
  return factor;
}

/** The bars with every price multiplied by `factor`. */
export function scaleBars<T extends AggBar & { o?: number }>(bars: T[], factor: number): T[] {
  if (factor === 1) return bars;
  return bars.map((bar) => ({ ...bar, h: bar.h * factor, l: bar.l * factor, c: bar.c * factor, ...(typeof bar.o === "number" ? { o: bar.o * factor } : {}) }));
}

/**
 * The former symbol's bars in front of the current symbol's (`kept`, already cut at its last hole),
 * scaled by the splits since. The former bars get the same hole rule, and so does the join: a long
 * hole between the two symbols drops the former one. The join must also be continuous: a former
 * last close, scaled, more than JOIN_MAX_RATIO times above the first kept bar's high or below its
 * low means the wrong symbol or the wrong scale, and the former bars are left out. Anything
 * unreadable returns `kept` as it is.
 */
export function stitchFormerBars<T extends AggBar & { o?: number }>(kept: T[], formerBars: T[], splits: TickerSplit[], day: string): T[] {
  if (!kept.length) return kept;
  const former = barsAfterLastHole(formerBars.filter((bar) => bar.t < kept[0].t));
  if (!former.length) return kept;
  const factor = splitFactorAfter(splits, etDay(former[former.length - 1].t), day);
  if (factor === null) return kept;
  const lastClose = former[former.length - 1].c * factor;
  if (!(lastClose > 0) || lastClose > kept[0].h * JOIN_MAX_RATIO || lastClose < kept[0].l / JOIN_MAX_RATIO) return kept;
  return barsAfterLastHole([...scaleBars(former, factor), ...kept]);
}
