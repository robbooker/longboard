// The hour bars the monthly pivots are worked out from, for the Gainers Table's levels and the
// Booker Stock Club's levels (shared: it belongs to no chat area), and the same rule for the
// scanner's daily bars (lib/scanners/monthlyPivots.ts, through withFormerHistory). Reads the bars, drops another
// company's (a long hole, lib/pivotHistory.ts) and, only when what is left starts late, looks up
// whether the company traded under a former symbol and puts that history in front.
//
// Polygon calls: a ticker whose history reaches back to the start asked for costs nothing extra.
// One that starts late (its first bar more than 150 days after the start asked for: a symbol with
// a hole cut, and equally any stock listed inside the window) costs 2 reference calls (ticker details, delisted tickers with the same
// CIK); when exactly one former symbol is found, 2 more (the current symbol's splits, the former
// symbol's hour bars). The reference answer is kept per ticker for the New York day, in memory
// ("no former symbol" for a stock whose first bar is only days old is kept 30 minutes: Polygon may
// not have marked the old symbol delisted yet).
//
// The extra reads never hold the levels up: they get a few seconds, and when they run out, fail or
// aren't certain, the ticker's own bars are used and the next request tries again.
import { etDay, type AggBar } from "@/lib/monthlyPivots";
import { barsAfterLastHole, pickFormerTicker, startsLate, stitchFormerBars, RENAME_WINDOW_DAYS, type TickerListing, type TickerSplit } from "@/lib/pivotHistory";
import { polygonAggsAll, polygonGet, type PolygonAgg } from "@/lib/polygon/client";

export type PivotAggsFetcher = typeof polygonAggsAll;
/** The former symbol and the current symbol's splits, or null when there is no certain former symbol. */
export type FormerTicker = { ticker: string; splits: TickerSplit[] };
export type FormerTickerLookup = (ticker: string, firstBarDay: string, day: string) => Promise<FormerTicker | null>;

/** How long the reference lookups (details, delisted tickers, splits) may take together. */
export const FORMER_LOOKUP_TIMEOUT_MS = 4_000;
/** How long the whole former-symbol step (lookups and the former symbol's bars) may take. */
export const FORMER_HISTORY_TIMEOUT_MS = 5_000;
/** How long "no former symbol" is believed for a stock whose first bar is within RENAME_WINDOW_DAYS. */
export const RECENT_NULL_TTL_MS = 30 * 60_000;

const MAX_LOOKUPS_KEPT = 500;
const DAY_MS = 86_400_000;
type LookupEntry = { work: Promise<FormerTicker | null>; expiresAt: number };
const lookups = new Map<string, LookupEntry>();

type DetailsResponse = { results?: { cik?: string; type?: string } };
type ListResponse = { results?: { ticker?: string; type?: string; market?: string; delisted_utc?: string }[]; next_url?: string };
type SplitsResponse = { results?: { execution_date?: string; split_from?: number; split_to?: number }[]; next_url?: string };

class TimedOut extends Error {}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimedOut("timed out")), ms);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

/** Why a read failed, safe to log: never an address or a key. */
function reasonOf(error: unknown): string {
  if (error instanceof TimedOut) return "timed out";
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/apiKey=[^&\s]+/gi, "apiKey=…").slice(0, 120);
}

async function readFormerTicker(ticker: string, firstBarDay: string): Promise<FormerTicker | null> {
  const details = await polygonGet<DetailsResponse>(`/v3/reference/tickers/${encodeURIComponent(ticker)}`);
  const cik = details.results?.cik;
  if (!cik || !/^\d+$/.test(cik)) return null;
  const list = await polygonGet<ListResponse>(`/v3/reference/tickers?cik=${cik}&active=false&market=stocks&limit=100`);
  // More delisted symbols than one page: a fund family or similar, not a simple rename.
  if (list.next_url) return null;
  const inactive: TickerListing[] = (list.results ?? []).map((row) => ({ ticker: row.ticker ?? "", type: row.type, market: row.market, delistedUtc: row.delisted_utc }));
  const former = pickFormerTicker({ ticker, type: details.results?.type }, inactive, firstBarDay);
  if (!former) return null;
  const splits = await polygonGet<SplitsResponse>(`/v3/reference/splits?ticker=${encodeURIComponent(ticker)}&limit=1000`);
  if (splits.next_url) return null;
  return {
    ticker: former,
    splits: (splits.results ?? []).map((row) => ({ executionDate: row.execution_date ?? "", from: row.split_from ?? NaN, to: row.split_to ?? NaN })),
  };
}

/**
 * The former symbol of `ticker`, read from Polygon once per ticker per New York day. A read that
 * fails or takes longer than FORMER_LOOKUP_TIMEOUT_MS rejects and is forgotten, so the next call
 * reads again; "none" for a stock that only just started trading is read again after 30 minutes.
 */
export const findFormerTicker: FormerTickerLookup = (ticker, firstBarDay, day) => {
  const key = `${ticker}:${day}:${firstBarDay}`;
  const known = lookups.get(key);
  if (known && Date.now() < known.expiresAt) return known.work;
  if (lookups.size >= MAX_LOOKUPS_KEPT) {
    for (const old of lookups.keys()) if (!old.includes(`:${day}:`)) lookups.delete(old);
    if (lookups.size >= MAX_LOOKUPS_KEPT) lookups.clear();
  }
  const entry: LookupEntry = { work: withTimeout(readFormerTicker(ticker, firstBarDay), FORMER_LOOKUP_TIMEOUT_MS), expiresAt: Infinity };
  lookups.set(key, entry);
  const justListed = Date.parse(`${day}T00:00:00Z`) - Date.parse(`${firstBarDay}T00:00:00Z`) <= RENAME_WINDOW_DAYS * DAY_MS;
  entry.work.then(
    (former) => {
      if (!former && justListed) entry.expiresAt = Date.now() + RECENT_NULL_TTL_MS;
    },
    () => {
      if (lookups.get(key) === entry) lookups.delete(key);
    },
  );
  return entry.work;
};

/**
 * A ticker's own bars (any bar size, in time order, asked for from `requestedStartMs`) made safe
 * for monthly pivots on `day` (YYYY-MM-DD): another company's bars dropped, the former symbol's
 * history in front when there is one. `fetchFormerBars` reads the former symbol's bars of the same
 * size up to `firstBarDay`. A lookup that fails, takes longer than FORMER_HISTORY_TIMEOUT_MS, or
 * isn't certain, leaves the current symbol's own bars: never a level from a doubtful source, and
 * never no levels because of the extra reads. `lookupFailed` is true when the former symbol could
 * not be read (an error or the time limit), so the answer may be missing history a later try would
 * find; a definite "no former symbol" (or one whose bars don't join up) is false.
 */
export type FormerHistory<T> = { bars: T[]; lookupFailed: boolean };

export async function withFormerHistory<T extends AggBar & { o?: number }>(
  ticker: string,
  ownBars: T[],
  requestedStartMs: number,
  day: string,
  fetchFormerBars: (formerTicker: string, firstBarDay: string) => Promise<T[]>,
  findFormer: FormerTickerLookup = findFormerTicker,
): Promise<FormerHistory<T>> {
  const kept = barsAfterLastHole(ownBars);
  if (!startsLate(kept, requestedStartMs)) return { bars: kept, lookupFailed: false };
  const firstBarDay = etDay(kept[0].t);
  const stitch = async (): Promise<T[]> => {
    const former = await findFormer(ticker, firstBarDay, day);
    if (!former || former.ticker === ticker) return kept;
    const formerBars = await fetchFormerBars(former.ticker, firstBarDay);
    const stitched = stitchFormerBars(kept, formerBars, former.splits, day);
    if (stitched === kept) console.warn("[pivot-history]", ticker, "own bars only: former symbol", former.ticker, "bars not usable");
    return stitched;
  };
  try {
    return { bars: await withTimeout(stitch(), FORMER_HISTORY_TIMEOUT_MS), lookupFailed: false };
  } catch (error) {
    console.warn("[pivot-history]", ticker, "own bars only: former symbol lookup", reasonOf(error));
    return { bars: kept, lookupFailed: true };
  }
}

/**
 * The hour bars for a ticker's monthly pivots on `day`, from `fromDay` (both YYYY-MM-DD), through
 * withFormerHistory above.
 */
export async function loadPivotHourBars(ticker: string, fromDay: string, day: string, fetchAggs: PivotAggsFetcher = polygonAggsAll, findFormer: FormerTickerLookup = findFormerTicker): Promise<PolygonAgg[]> {
  const own = await fetchAggs(ticker, 1, "hour", fromDay, day);
  const history = await withFormerHistory(ticker, own, Date.parse(`${fromDay}T00:00:00Z`), day, (former, firstBarDay) => fetchAggs(former, 1, "hour", fromDay, firstBarDay), findFormer);
  return history.bars;
}

/** Forgets the day's former-symbol answers (for unit tests). */
export function resetPivotHistoryLookups() {
  lookups.clear();
}
