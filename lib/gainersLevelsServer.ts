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
import { monthlyPivots, type AggBar, type MissedPivot } from "@/lib/stockClubLevels";

export type GainersLevelsResult = GainersLevelsPayload | { ok: false };

export type GainersLevelsDailyPart = {
  cmp: number | null;
  missed: MissedPivot[];
  dailyBars: AggBar[];
};

export type AggsFetcher = typeof polygonAggsAll;

/** In-memory cache duration per ticker on success (60 seconds). */
export const GAINERS_LEVELS_CACHE_TTL_MS = 60_000;
/** In-memory cache duration per ticker on failure (15 seconds). */
export const GAINERS_LEVELS_FAILURE_TTL_MS = 15_000;
/** In-memory cache duration for the daily/hourly part per ticker:day (60 minutes). */
export const GAINERS_LEVELS_DAILY_TTL_MS = 60 * 60_000;
/** Upstream lookup timeout (12 seconds). */
export const GAINERS_LEVELS_TIMEOUT_MS = 12_000;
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

function raceTimeout<T>(work: Promise<T>, timeoutMs: number, onTimeout: () => T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(onTimeout()), timeoutMs);
  });
  work.catch(() => {});
  return Promise.race([work, timeoutPromise]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

/**
 * Loads the slow-changing daily/hourly inputs (monthly pivots and daily bars for previous close)
 * with its own 60-minute cache and single-flight map keyed by `ticker:day`.
 * Returns `null` on failure or timeout and does not cache failed results for the hour.
 */
export async function loadDailyPart(
  ticker: string,
  day: string,
  fetchAggs: AggsFetcher = polygonAggsAll,
): Promise<GainersLevelsDailyPart | null> {
  const key = `${ticker}:${day}`;
  const now = Date.now();

  const cached = dailyCache.get(key);
  if (cached && now < cached.expiresAt) {
    return cached.data;
  }

  const existing = dailyInFlight.get(key);
  if (existing) {
    return existing;
  }

  const work = (async (): Promise<GainersLevelsDailyPart | null> => {
    try {
      const [hours, dailyBars] = await Promise.all([
        fetchAggs(ticker, 1, "hour", shiftDay(day, -HOUR_HISTORY_DAYS), day),
        fetchAggs(ticker, 1, "day", shiftDay(day, -DAILY_HISTORY_DAYS), day),
      ]);
      const pivots = monthlyPivots(hours, day);
      return {
        cmp: pivots.cmp,
        missed: pivots.missed,
        dailyBars,
      };
    } catch (error) {
      console.error(
        "[gainers/levels] daily part lookup failed for",
        ticker,
        error instanceof Error ? error.message : String(error),
      );
      return null;
    }
  })();

  const request = raceTimeout(work, GAINERS_LEVELS_TIMEOUT_MS, () => {
    console.error("[gainers/levels] daily part lookup timed out for", ticker);
    return null;
  })
    .then((part) => {
      if (part) {
        const storedAt = Date.now();
        if (!dailyCache.has(key) && dailyCache.size >= GAINERS_LEVELS_MAX_CACHE_ENTRIES) {
          pruneMap(dailyCache, storedAt, day);
        }
        dailyCache.set(key, {
          data: part,
          day,
          expiresAt: storedAt + GAINERS_LEVELS_DAILY_TTL_MS,
        });
      }
      return part;
    })
    .finally(() => {
      if (dailyInFlight.get(key) === request) dailyInFlight.delete(key);
    });

  dailyInFlight.set(key, request);
  return request;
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

/**
 * Loads price levels for one ticker with a 60-second success cache (15-second failure cache),
 * a 60-minute cache for the hourly/daily part, single-flight deduplication per ticker, and a
 * 12-second timeout. Never throws; returns `{ ok: false }` on any upstream error.
 */
export async function loadGainersLevels(
  ticker: string,
  fetchAggs: AggsFetcher = polygonAggsAll,
): Promise<GainersLevelsResult> {
  const now = Date.now();
  const day = easternDay(now);
  const key = `${ticker}:${day}`;

  const cached = cache.get(key);
  if (cached && now < cached.expiresAt) {
    return cached.data;
  }

  const existing = inFlight.get(key);
  if (existing) {
    return existing;
  }

  const work = fetchLevelsFromUpstream(ticker, day, fetchAggs);
  const request = raceTimeout(work, GAINERS_LEVELS_TIMEOUT_MS, () => {
    console.error("[gainers/levels] upstream lookup timed out for", ticker);
    return { ok: false } as const;
  })
    .then((result) => {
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
      return result;
    })
    .catch((error) => {
      console.error(
        "[gainers/levels] unexpected error for",
        ticker,
        error instanceof Error ? error.message : String(error),
      );
      return { ok: false } as const;
    })
    .finally(() => {
      if (inFlight.get(key) === request) inFlight.delete(key);
    });

  inFlight.set(key, request);
  return request;
}

/** Clears both in-memory caches and in-flight maps (for unit tests). */
export function resetGainersLevelsCache() {
  cache.clear();
  inFlight.clear();
  dailyCache.clear();
  dailyInFlight.clear();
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
