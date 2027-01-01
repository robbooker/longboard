// #664 Gainers Table: what a lookup still has to do today, and how each kind of result is saved. Shared
// by /api/chat/gainers/facts (the lookup program on Rob's computer asks and posts over HTTP) and the
// server job (/api/cron/gainers-lookup, lib/gainersLookupServer.ts), so both read the same lists and
// save through the same database functions.
import type { SupabaseClient } from "@supabase/supabase-js";
import { borrowNeeded, type GainersBorrow, type GainersBorrowInput } from "@/lib/chatGainersBorrow";
import { borrowForDay } from "@/lib/chatGainersBorrowDb";
import { factsNeeded, type GainersFactsInput, type GainersTableDbRow } from "@/lib/chatGainersFacts";
import type { GainersIbInput } from "@/lib/chatGainersIb";
import { newsCheckedForDay, newsNeeded, type GainersNewsItemInput } from "@/lib/chatGainersNews";
import { clubLookupNeeds } from "@/lib/stockClubLookupNeeds";

export type GainersLookupLists = {
  /** Tickers that still need company facts (Gainers' own, then the Stock Club's candidates). */
  needs: { ticker: string; fields: string[] }[];
  /** Tickers with no TradeZero answer yet today (#480: one check per stock per day). */
  borrow: { ticker: string }[];
  /** Every ticker in today's table (the Interactive Brokers rows to send). */
  tickers: string[];
  /** Tickers whose DilutionTracker News tab hasn't been read yet today. */
  news: { ticker: string }[];
  /** #480: some ticker was already saved today as "TZ daily limit reached". */
  borrowLimitReached: boolean;
};

/**
 * Today's (Eastern) lookup lists, newest alert first; null when the table can't be read.
 * #373: `borrow` is empty without the borrow table. #387: `news` is empty without the news tables.
 * #386: needs and borrow also list the Booker Stock Club candidates (see clubLookupNeeds).
 * #466: `float`: a ticker whose float was never read (or is over a week old) is listed for it too.
 * Cash is listed again by how fragile the saved figure is (cashStaleDays: a day for $0 or under 6
 * months left, a week otherwise), here and for the club's candidates alike.
 */
export async function gainersLookupLists(db: SupabaseClient, day: string, now: number, { float = false } = {}): Promise<GainersLookupLists | null> {
  const { data, error } = await db.rpc("chat_gainers_table", { p_day: day });
  if (error) return null;
  const rows = (data ?? []) as GainersTableDbRow[];
  const needs = rows.flatMap((row) => {
    const fields = factsNeeded(row, now, { float });
    return fields ? [{ ticker: row.ticker, fields }] : [];
  });
  const borrows: Map<string, GainersBorrow> | null = await borrowForDay(db, day);
  const borrow = borrows ? rows.filter((row) => borrowNeeded(borrows.get(row.ticker))).map((row) => ({ ticker: row.ticker })) : [];
  const tickers = rows.map((row) => row.ticker);
  // #387: the tickers whose DilutionTracker news hasn't been read yet today (once a day each).
  const checked = rows.length ? await newsCheckedForDay(db, day) : null;
  const news = checked ? newsNeeded(tickers, checked) : [];
  // #386: and the Booker Stock Club's candidates that never alerted in Gainers, after Gainers' own.
  const club = await clubLookupNeeds(db, day, new Set(tickers), borrows, now, float);
  return {
    needs: [...needs, ...club.needs],
    borrow: [...borrow, ...club.borrow],
    tickers,
    news,
    borrowLimitReached: borrows ? [...borrows.values()].some((b) => b.status === "limit") : false,
  };
}

/** Saves one ticker's facts (never replacing a known value with an empty one), then its float (#466). */
export async function saveGainersFacts(db: SupabaseClient, facts: GainersFactsInput): Promise<{ saved: boolean; float?: "saved" | "unavailable" }> {
  const { error } = await db.rpc("save_chat_gainers_facts", {
    p_ticker: facts.ticker,
    p_country: facts.country,
    p_cash_usd: facts.cashUsd,
    p_cash_months_left: facts.cashMonthsLeft,
    p_cash_flow_positive: facts.cashFlowPositive,
    p_inst_own_pct: facts.instOwnPct,
    p_not_found: facts.notFound,
  });
  if (error) return { saved: false };
  if (facts.floatShares === undefined) return { saved: true };
  const float = await db.rpc("save_chat_gainers_float", { p_ticker: facts.ticker, p_float_shares: facts.floatShares });
  return { saved: true, float: float.error ? "unavailable" : "saved" };
}

/** #373: saves one TradeZero borrow check for `day`. False when it couldn't be saved. */
export async function saveGainersBorrow(db: SupabaseClient, day: string, borrow: GainersBorrowInput): Promise<boolean> {
  const { error } = await db.rpc("save_chat_gainers_borrow", {
    p_day: day,
    p_ticker: borrow.ticker,
    p_status: borrow.status,
    p_etb: borrow.etb,
    p_price_per_share: borrow.pricePerShare,
    p_locate_type: borrow.locateType,
  });
  return !error;
}

/** #376: saves one Interactive Brokers file's rows. The number saved, or null when it couldn't be. */
export async function saveGainersIb(db: SupabaseClient, ib: GainersIbInput): Promise<number | null> {
  const { data, error } = await db.rpc("save_chat_gainers_ib", {
    p_file_time: ib.fileTime,
    p_rows: ib.rows.map((row) => ({
      ticker: row.ticker,
      fee_pct: row.feePct,
      rebate_pct: row.rebatePct,
      available: row.available,
      available_more: row.availableMore,
    })),
  });
  if (error) return null;
  return typeof data === "number" ? data : ib.rows.length;
}

/**
 * The server job's press releases for one ticker (lib/gainersLookupServerNews.ts). Unlike a desktop read
 * (save_chat_gainers_news) this never marks the ticker read for the day, so the desktop's
 * DilutionTracker read still happens; an empty list writes nothing at all. Returns how many rows were
 * added or changed, or null when it couldn't be saved (the migration isn't applied yet included).
 */
export async function saveGainersNewsServer(db: SupabaseClient, ticker: string, items: GainersNewsItemInput[]): Promise<number | null> {
  if (!items.length) return 0;
  const { data, error } = await db.rpc("save_chat_gainers_news_server", { p_ticker: ticker, p_items: items });
  if (error) return null;
  return typeof data === "number" ? data : items.length;
}

/**
 * After the desktop saved its DilutionTracker read: removes the server's copy of any release the
 * desktop saved with a link of its own, so a release is never two rows. Run after every desktop read,
 * whatever GAINERS_NEWS_ON_SERVER says now (rows saved while it was on are still there after it is
 * turned off); with no server rows it changes nothing. Never throws. "none": the function isn't there
 * yet (the migration isn't applied, so there are no server rows); "failed" is logged.
 */
export async function dropServerNewsCopies(db: SupabaseClient, ticker: string, say: (line: string) => void = (line) => console.warn(line)): Promise<number | "none" | "failed"> {
  try {
    const { data, error } = await db.rpc("chat_gainers_news_drop_server_copies", { p_ticker: ticker });
    if (!error) return typeof data === "number" ? data : 0;
    const code = (error as { code?: unknown }).code;
    if (code === "PGRST202" || code === "42883") return "none";
  } catch {
    // Logged below.
  }
  say(`gainers-lookup: ${ticker} news: the clean-up of the server's copies failed; a release may be listed twice until the next read`);
  return "failed";
}
