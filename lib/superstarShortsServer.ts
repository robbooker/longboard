// Superstar Shorts: server loader, 15-second shared cache with single-flight, and route handler.
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { requireChatUser, type ChatAuthResult } from "@/lib/chatAuth";
import type { GainersBorrow } from "@/lib/chatGainersBorrow";
import { borrowForDay } from "@/lib/chatGainersBorrowDb";
import { easternDay } from "@/lib/chatGainersFacts";
import type { ChatEntitlements } from "@/lib/chatAccess";
import { canUseCrossword } from "@/lib/crosswordAccess";
import { fetchSingleSnapshot, type RawSnapshot } from "@/lib/morning-email/polygon";
import { readFacts } from "@/lib/stockClubServer";
import {
  extractRowTicker,
  shapeSuperstarCards,
  type ClubPickDbRow,
  type SuperstarFreshFacts,
  type SuperstarResponse,
  type SuperstarSnapshot,
} from "@/lib/superstarShorts";

export const SUPERSTAR_CACHE_TTL_MS = 15_000;
/** After a failed load, nobody retries for this long: a failing database is not asked once per request. */
export const SUPERSTAR_FAILURE_HOLD_MS = 5_000;
const SNAPSHOT_TIMEOUT_MS = 5_000;

export type SuperstarPicksLoader = (today: string) => Promise<{
  day: string;
  isToday: boolean;
  rows: ClubPickDbRow[];
}>;

export type SuperstarSnapshotLoader = (ticker: string) => Promise<RawSnapshot | null>;

export type SuperstarFreshLoader = (
  day: string,
  tickers: string[],
) => Promise<ReadonlyMap<string, SuperstarFreshFacts> | null>;

export type SuperstarLoaderDeps = {
  now?: () => number;
  loadPicks?: SuperstarPicksLoader;
  loadSnapshot?: SuperstarSnapshotLoader;
  loadFresh?: SuperstarFreshLoader;
  db?: SupabaseClient | null;
};

export type SuperstarRouteDeps = {
  requireUser?: (request: NextRequest) => Promise<ChatAuthResult>;
  load?: () => Promise<SuperstarResponse>;
};

export type SuperstarAccessAuth = { ok?: true; access: ChatEntitlements } | { ok: false };

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

function withTimeout<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  return Promise.race([work.catch(() => fallback), timeout]).finally(() => clearTimeout(timer));
}

/**
 * Who may open Superstar Shorts: every member. One rule for the sidebar (chatAppsFor), the
 * standalone page (/chat/superstar), the API (/api/chat/superstar), the pop-up alert and the Helper.
 * It is the Crossword's rule (canUseCrossword, itself the Reader's): any signed-in account with a
 * real membership or entitlement; never bots, public-webinar-only guests or signed-out visitors.
 */
export function canAccessSuperstarShorts(auth: SuperstarAccessAuth): boolean {
  if (!auth || ("ok" in auth && auth.ok === false)) return false;
  return canUseCrossword({ access: (auth as { access: ChatEntitlements }).access });
}

/** Read posted Booker Stock Club picks for `today`, or the most recent earlier day that has any. */
export async function readClubPicksForDayOrLatest(
  db: SupabaseClient,
  today: string,
): Promise<{ day: string; isToday: boolean; rows: ClubPickDbRow[] }> {
  const { data: todayRows, error: todayError } = await db
    .from("chat_club_picks")
    .select("id, message_id, day, ticker, source, data, created_at")
    .eq("day", today)
    .not("message_id", "is", null)
    .order("created_at", { ascending: false });

  if (todayError) throw new Error("superstar_picks_unavailable");

  const postedToday = (todayRows ?? []) as ClubPickDbRow[];
  if (postedToday.length > 0) {
    return { day: today, isToday: true, rows: postedToday };
  }

  const { data: latestRow, error: latestError } = await db
    .from("chat_club_picks")
    .select("day")
    .lt("day", today)
    .not("message_id", "is", null)
    .order("day", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (latestError) throw new Error("superstar_picks_unavailable");

  const latestDay =
    typeof latestRow?.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(latestRow.day.slice(0, 10))
      ? latestRow.day.slice(0, 10)
      : null;

  if (!latestDay) {
    return { day: today, isToday: true, rows: [] };
  }

  const { data: prevRows, error: prevError } = await db
    .from("chat_club_picks")
    .select("id, message_id, day, ticker, source, data, created_at")
    .eq("day", latestDay)
    .not("message_id", "is", null)
    .order("created_at", { ascending: false });

  if (prevError) throw new Error("superstar_picks_unavailable");

  return {
    day: latestDay,
    isToday: false,
    rows: (prevRows ?? []) as ClubPickDbRow[],
  };
}

function uniqueTickersFromRows(rows: readonly ClubPickDbRow[]): string[] {
  const out = new Set<string>();
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    if (typeof row.message_id !== "string" || !row.message_id.trim()) continue;
    const ticker = extractRowTicker(row);
    if (ticker) out.add(ticker);
  }
  return [...out];
}

function toSuperstarSnapshot(raw: RawSnapshot | null): SuperstarSnapshot | null {
  if (!raw) return null;
  const lastPrice =
    typeof raw.lastPrice === "number" && Number.isFinite(raw.lastPrice) && raw.lastPrice > 0
      ? raw.lastPrice
      : null;
  const dayHigh =
    typeof raw.dayHigh === "number" && Number.isFinite(raw.dayHigh) && raw.dayHigh > 0
      ? raw.dayHigh
      : null;
  const dayLow =
    typeof raw.dayLow === "number" && Number.isFinite(raw.dayLow) && raw.dayLow > 0
      ? raw.dayLow
      : null;
  const priceAt = typeof raw.providerUpdatedAt === "string" ? raw.providerUpdatedAt : null;
  if (lastPrice === null && dayHigh === null && dayLow === null) return null;
  return { lastPrice, priceAt, dayHigh, dayLow };
}

async function readFreshTodayFacts(
  db: SupabaseClient,
  day: string,
  tickers: string[],
): Promise<Map<string, SuperstarFreshFacts>> {
  const [facts, borrows] = await Promise.all([
    readFacts(db, tickers).catch(() => null),
    borrowForDay(db, day).catch((): Map<string, GainersBorrow> | null => null),
  ]);
  const out = new Map<string, SuperstarFreshFacts>();
  for (const ticker of tickers) {
    const country = facts?.get(ticker)?.country ?? null;
    const borrow = borrows?.get(ticker) ?? null;
    if (country !== null || borrow !== null) {
      out.set(ticker, { country, borrow });
    }
  }
  return out;
}

/** Uncached load of Superstar Shorts data. */
export async function loadSuperstarShorts(deps: SuperstarLoaderDeps = {}): Promise<SuperstarResponse> {
  const nowFn = deps.now ?? Date.now;
  const nowMs = nowFn();
  const today = easternDay(nowMs);

  let db: SupabaseClient | null = null;
  let picks: { day: string; isToday: boolean; rows: ClubPickDbRow[] };
  if (deps.loadPicks) {
    picks = await deps.loadPicks(today);
    db = deps.db ?? null;
  } else {
    db = deps.db !== undefined ? deps.db : createChatAdminClient();
    if (!db) throw new Error("superstar_unavailable");
    picks = await readClubPicksForDayOrLatest(db, today);
  }

  const tickers = uniqueTickersFromRows(picks.rows);
  const loadSnapshot = deps.loadSnapshot ?? fetchSingleSnapshot;

  const freshPromise: Promise<ReadonlyMap<string, SuperstarFreshFacts> | null> =
    picks.isToday && tickers.length > 0
      ? deps.loadFresh
        ? Promise.resolve()
            .then(() => deps.loadFresh!(picks.day, tickers))
            .catch(() => null)
        : db
          ? readFreshTodayFacts(db, picks.day, tickers).catch(() => null)
          : Promise.resolve(null)
      : Promise.resolve(null);

  const [snapshotEntries, freshByTicker] = await Promise.all([
    Promise.all(
      tickers.map(async (ticker): Promise<[string, SuperstarSnapshot | null]> => {
        const snap = await withTimeout(
          Promise.resolve().then(() => loadSnapshot(ticker)),
          SNAPSHOT_TIMEOUT_MS,
          null,
        );
        return [ticker, toSuperstarSnapshot(snap)];
      }),
    ),
    freshPromise,
  ]);

  const snapshots = new Map<string, SuperstarSnapshot | null>(snapshotEntries);
  const cards = shapeSuperstarCards(picks.rows, snapshots, {
    includeDayRange: picks.isToday,
    freshByTicker: freshByTicker ?? undefined,
  });

  return {
    ok: true,
    day: picks.day,
    isToday: picks.isToday,
    asOf: new Date(nowFn()).toISOString(),
    cards,
  };
}

// --- Shared 15-second server cache with single-flight deduplication.
// One copy per server instance, shared by every member: however many people poll, an instance
// loads at most once per SUPERSTAR_CACHE_TTL_MS (at most 3 database reads per load).
type CacheEntry = {
  at: number;
  value: SuperstarResponse;
};

let sharedCache: CacheEntry | null = null;
let sharedInflight: Promise<SuperstarResponse> | null = null;
let sharedFailure: { at: number; error: unknown } | null = null;

/** Load Superstar Shorts with a 15-second shared server cache and single-flight deduplication. */
export async function loadSuperstarShortsCached(deps: SuperstarLoaderDeps = {}): Promise<SuperstarResponse> {
  const nowFn = deps.now ?? Date.now;
  const nowMs = nowFn();
  if (sharedCache && nowMs - sharedCache.at < SUPERSTAR_CACHE_TTL_MS) {
    return sharedCache.value;
  }
  if (sharedInflight) {
    return sharedInflight;
  }
  // A load that just failed is not tried again by every caller: they get the same failure
  // until the hold is over.
  if (sharedFailure && nowMs - sharedFailure.at < SUPERSTAR_FAILURE_HOLD_MS) {
    throw sharedFailure.error;
  }
  const work = loadSuperstarShorts(deps)
    .then(
      (value) => {
        sharedCache = { at: nowFn(), value };
        sharedFailure = null;
        return value;
      },
      (error: unknown) => {
        sharedFailure = { at: nowFn(), error };
        throw error;
      },
    )
    .finally(() => {
      sharedInflight = null;
    });
  sharedInflight = work;
  return work;
}

/** Reset shared server cache (for unit/route tests). */
export function resetSuperstarCache() {
  sharedCache = null;
  sharedInflight = null;
  sharedFailure = null;
}

/** GET /api/chat/superstar implementation with injectable loaders for testing. Never throws. */
export async function handleSuperstarGet(
  request: NextRequest,
  deps: SuperstarRouteDeps = {},
): Promise<NextResponse> {
  try {
    const requireUser = deps.requireUser ?? requireChatUser;
    const auth = await requireUser(request);
    if (!auth.ok) {
      return json({ ok: false, error: auth.error }, auth.status);
    }
    if (!canAccessSuperstarShorts(auth)) {
      return json({ ok: false, error: "members_only" }, 403);
    }
    const load = deps.load ?? (() => loadSuperstarShortsCached());
    const data = await load();
    return json(data, 200);
  } catch {
    return json({ ok: false, error: "superstar_unavailable" }, 503);
  }
}
