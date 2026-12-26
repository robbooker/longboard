import { easternDay } from "@/lib/chatGainersFacts";
import {
  dayStatsFromTwoMinBars,
  latestBarDay,
  latestCloseFromBars,
  pickGainersLevels,
  prevCloseFromDailyBars,
  sma200FromTwoMinBars,
  vwapFromTwoMinBars,
  type GainersLevelsPayload,
} from "@/lib/gainersLevels";
import { polygonAggsAll } from "@/lib/polygon/client";
import { monthlyPivots, type AggBar, type MissedPivot } from "@/lib/monthlyPivots";
import { findFormerTicker, loadPivotHourBars, type FormerTickerLookup } from "@/lib/pivotHistoryServer";

export type GainersLevelsResult = GainersLevelsPayload | { ok: false };

export type GainersLevelsDailyPart = {
  cmp: number | null;
  missed: MissedPivot[];
  dailyBars: AggBar[];
};

export type AggsFetcher = typeof polygonAggsAll;

export type LoadGainersLevelsOptions = {
  fetchAggs?: AggsFetcher;
  onBackground?: (work: Promise<unknown>) => void;
};

/** In-memory cache duration per ticker on success (60 seconds). */
export const GAINERS_LEVELS_CACHE_TTL_MS = 60_000;
/** In-memory cache duration per ticker on failure (15 seconds). */
export const GAINERS_LEVELS_FAILURE_TTL_MS = 15_000;
/** In-memory cache duration for the daily/hourly part per ticker:day (60 minutes). */
export const GAINERS_LEVELS_DAILY_TTL_MS = 60 * 60_000;
/** Per-caller upstream lookup timeout (12 seconds). */
export const GAINERS_LEVELS_TIMEOUT_MS = 12_000;
/** Hard cap after which a hung in-flight entry is dropped (60 seconds). */
export const GAINERS_LEVELS_HARD_CAP_MS = 60_000;
/** Maximum entries kept in each in-memory cache map. */
export const GAINERS_LEVELS_MAX_CACHE_ENTRIES = 500;

/** Same hour-bar lookback as lib/stockClubServer.ts (monthly pivots). */
const HOUR_HISTORY_DAYS = 1130;
/** 7 calendar days of 2-minute extended-hours bars. */
export const TWO_MIN_HISTORY_DAYS = 7;
/** Enough calendar days to reliably find the prior session's regular-session close across holidays. */
const DAILY_HISTORY_DAYS = 14;

type CacheEntry = {
  data: GainersLevelsResult;
  day: string;
  expiresAt: number;
};

type DailyCacheEntry = {
  data: GainersLevelsDailyPart;
  day: string;
  expiresAt: number;
};

const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<GainersLevelsResult>>();
const dailyCache = new Map<string, DailyCacheEntry>();
const dailyInFlight = new Map<string, Promise<GainersLevelsDailyPart | null>>();
const capTimers = new Set<ReturnType<typeof setTimeout>>();

function shiftDay(day: string, days: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function pruneMap<T extends { day: string; expiresAt: number }>(
  map: Map<string, T>,
  now: number,
  currentDay: string,
) {
  for (const [key, entry] of map) {
    if (now >= entry.expiresAt || entry.day !== currentDay) {
      map.delete(key);
    }
  }
  if (map.size >= GAINERS_LEVELS_MAX_CACHE_ENTRIES) {
    const excess = map.size - GAINERS_LEVELS_MAX_CACHE_ENTRIES + 1;
    let removed = 0;
    for (const key of map.keys()) {
      map.delete(key);
      removed += 1;
      if (removed >= excess) break;
    }
  }
}

function trackCapTimer(callback: () => void, ms: number): ReturnType<typeof setTimeout> {
  const timer = setTimeout(() => {
    capTimers.delete(timer);
    callback();
  }, ms);
  capTimers.add(timer);
  return timer;
}

function clearCapTimer(timer: ReturnType<typeof setTimeout> | undefined) {
  if (timer === undefined) return;
  clearTimeout(timer);
  capTimers.delete(timer);
}

function capBackgroundWork(work: Promise<unknown>, capMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cap = new Promise<void>((resolve) => {
    timer = trackCapTimer(resolve, capMs);
  });
  return Promise.race([work.then(() => undefined, () => undefined), cap]).finally(() => {
    clearCapTimer(timer);
  });
}

/**
 * Loads the slow-changing daily/hourly inputs (monthly pivots and daily bars for previous close)
 * with its own 60-minute cache and single-flight map keyed by `ticker:day`.
 *
 * The cache write is attached directly to the underlying work promise so a slow lookup still
 * fills the cache even if an earlier caller timed out. A hung entry is dropped from
 * `dailyInFlight` after GAINERS_LEVELS_HARD_CAP_MS (60 seconds).
 */
export function loadDailyPart(
  ticker: string,
  day: string,
  fetchAggs: AggsFetcher = polygonAggsAll,
  findFormer: FormerTickerLookup = findFormerTicker,
): Promise<GainersLevelsDailyPart | null> {
  const key = `${ticker}:${day}`;
  const now = Date.now();

  const cached = dailyCache.get(key);
  if (cached && now < cached.expiresAt) {
    return Promise.resolve(cached.data);
  }

  const existing = dailyInFlight.get(key);
  if (existing) {
    return existing;
  }

  let capTimer: ReturnType<typeof setTimeout> | undefined;
  let work: Promise<GainersLevelsDailyPart | null> | undefined;
  const created = (async (): Promise<GainersLevelsDailyPart | null> => {
    try {
      const [hours, dailyBars] = await Promise.all([
        // A reused or renamed symbol: another company's bars dropped, the former symbol's put in front.
        loadPivotHourBars(ticker, shiftDay(day, -HOUR_HISTORY_DAYS), day, fetchAggs, findFormer),
        fetchAggs(ticker, 1, "day", shiftDay(day, -DAILY_HISTORY_DAYS), day),
      ]);
      const pivots = monthlyPivots(hours, day);
      const part: GainersLevelsDailyPart = {
        cmp: pivots.cmp,
        missed: pivots.missed,
        dailyBars,
      };
      const storedAt = Date.now();
      if (!dailyCache.has(key) && dailyCache.size >= GAINERS_LEVELS_MAX_CACHE_ENTRIES) {
        pruneMap(dailyCache, storedAt, day);
      }
      dailyCache.set(key, {
        data: part,
        day,
        expiresAt: storedAt + GAINERS_LEVELS_DAILY_TTL_MS,
      });
      return part;
    } catch (error) {
      console.error(
        "[gainers/levels] daily part lookup failed for",
        ticker,
        error instanceof Error ? error.message : String(error),
      );
      return null;
    } finally {
      clearCapTimer(capTimer);
      if (dailyInFlight.get(key) === work) dailyInFlight.delete(key);
    }
  })();
  work = created;

  capTimer = trackCapTimer(() => {
    if (dailyInFlight.get(key) === work) dailyInFlight.delete(key);
  }, GAINERS_LEVELS_HARD_CAP_MS);

  dailyInFlight.set(key, created);
  return created;
}

async function fetchLevelsFromUpstream(
  ticker: string,
  day: string,
  fetchAggs: AggsFetcher,
): Promise<GainersLevelsResult> {
  try {
    const [dailyPart, twoMin] = await Promise.all([
      loadDailyPart(ticker, day, fetchAggs),
      fetchAggs(ticker, 2, "minute", shiftDay(day, -TWO_MIN_HISTORY_DAYS), day),
    ]);

    if (!dailyPart) {
      return { ok: false };
    }

    const sessionDay = latestBarDay(twoMin) ?? day;
    const { high, low, price: sessionPrice } = dayStatsFromTwoMinBars(twoMin, sessionDay);
    const price = sessionPrice ?? latestCloseFromBars(twoMin);
    if (price === null) {
      console.error("[gainers/levels] no 2-minute bars available for", ticker);
      return { ok: false };
    }

    const sma200 = sma200FromTwoMinBars(twoMin);
    const vwap = vwapFromTwoMinBars(twoMin, sessionDay);
    const prevClose = prevCloseFromDailyBars(dailyPart.dailyBars, sessionDay);

    const { above, below } = pickGainersLevels({
      price,
      missed: dailyPart.missed,
      cmp: dailyPart.cmp,
      sma200,
      vwap,
      high,
      low,
      prevClose,
    });

    return {
      ok: true,
      ticker,
      price,
      asOf: new Date(Date.now()).toISOString(),
      above,
      below,
    };
  } catch (error) {
    console.error(
      "[gainers/levels] upstream lookup failed for",
      ticker,
      error instanceof Error ? error.message : String(error),
    );
    return { ok: false };
  }
}

function storeCacheResult(key: string, day: string, result: GainersLevelsResult) {
  const storedAt = Date.now();
  if (!cache.has(key) && cache.size >= GAINERS_LEVELS_MAX_CACHE_ENTRIES) {
    pruneMap(cache, storedAt, day);
  }
  const ttl = result.ok ? GAINERS_LEVELS_CACHE_TTL_MS : GAINERS_LEVELS_FAILURE_TTL_MS;
  cache.set(key, {
    data: result,
    day,
    expiresAt: storedAt + ttl,
  });
}

function resolveOptions(arg?: AggsFetcher | LoadGainersLevelsOptions): LoadGainersLevelsOptions {
  if (typeof arg === "function") return { fetchAggs: arg };
  return arg ?? {};
}

/**
 * Loads price levels for one ticker with a 60-second success cache (15-second failure cache),
 * a 60-minute cache for the hourly/daily part, single-flight deduplication per ticker, and a
 * per-caller 12-second timeout. Slow daily loads continue in the background to populate the
 * cache (with a 60-second hard cap for hung entries). Never throws.
 */
export async function loadGainersLevels(
  ticker: string,
  fetchAggsOrOptions?: AggsFetcher | LoadGainersLevelsOptions,
): Promise<GainersLevelsResult> {
  const { fetchAggs = polygonAggsAll, onBackground } = resolveOptions(fetchAggsOrOptions);
  const now = Date.now();
  const day = easternDay(now);
  const key = `${ticker}:${day}`;

  const cached = cache.get(key);
  if (cached && now < cached.expiresAt) {
    return cached.data;
  }

  let sharedWork = inFlight.get(key);
  if (!sharedWork) {
    let capTimer: ReturnType<typeof setTimeout> | undefined;
    const work = fetchLevelsFromUpstream(ticker, day, fetchAggs)
      .then((result) => {
        // Always cache successful completions (even after a caller timed out);
        // only cache failures if this work is still the active entry.
        if (result.ok || inFlight.get(key) === work) {
          storeCacheResult(key, day, result);
        }
        return result;
      })
      .catch((error) => {
        console.error(
          "[gainers/levels] unexpected error for",
          ticker,
          error instanceof Error ? error.message : String(error),
        );
        const fail = { ok: false } as const;
        if (inFlight.get(key) === work) storeCacheResult(key, day, fail);
        return fail;
      })
      .finally(() => {
        clearCapTimer(capTimer);
        if (inFlight.get(key) === work) inFlight.delete(key);
      });

    capTimer = trackCapTimer(() => {
      if (inFlight.get(key) === work) inFlight.delete(key);
    }, GAINERS_LEVELS_HARD_CAP_MS);

    inFlight.set(key, work);
    sharedWork = work;
  }

  const activeWork = sharedWork;
  let callerTimer: ReturnType<typeof setTimeout> | undefined;
  const TIMEOUT_SENTINEL = Symbol("timeout");

  const raced = await Promise.race([
    activeWork,
    new Promise<typeof TIMEOUT_SENTINEL>((resolve) => {
      callerTimer = setTimeout(() => resolve(TIMEOUT_SENTINEL), GAINERS_LEVELS_TIMEOUT_MS);
    }),
  ]).finally(() => {
    if (callerTimer !== undefined) clearTimeout(callerTimer);
  });

  if (raced !== TIMEOUT_SENTINEL) {
    return raced;
  }

  console.error("[gainers/levels] upstream lookup timed out for", ticker);
  const dailyStillInFlight = dailyInFlight.has(key);

  if (dailyStillInFlight) {
    // Do not cache a 15-second failure while the daily load is still in flight;
    // keep the instance alive so the daily load finishes and fills the cache.
    onBackground?.(capBackgroundWork(activeWork, GAINERS_LEVELS_HARD_CAP_MS));
  } else {
    // Only the 2-minute fetch hung: cache the failure briefly and release inFlight.
    if (inFlight.get(key) === activeWork) inFlight.delete(key);
    storeCacheResult(key, day, { ok: false });
  }

  return { ok: false };
}

/** Clears both in-memory caches, in-flight maps, and hard-cap timers (for unit tests). */
export function resetGainersLevelsCache() {
  cache.clear();
  inFlight.clear();
  dailyCache.clear();
  dailyInFlight.clear();
  for (const timer of capTimers) clearTimeout(timer);
  capTimers.clear();
}

/** Exposes current cache/in-flight sizes (for unit tests). */
export function gainersLevelsCacheStats() {
  return {
    cacheSize: cache.size,
    inFlightSize: inFlight.size,
    dailyCacheSize: dailyCache.size,
    dailyInFlightSize: dailyInFlight.size,
  };
}
