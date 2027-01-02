import { gainersRowLeftOff, isUsCountry, tableRow, type GainersQuote, type GainersTableDbRow, type GainersTableRow } from "@/lib/chatGainersFacts";
import type { GainersBorrow } from "@/lib/chatGainersBorrow";
import { borrowForDay } from "@/lib/chatGainersBorrowDb";
import type { GainersIb } from "@/lib/chatGainersIb";
import { ibForTickers } from "@/lib/chatGainersIbDb";
import { gainersNexus, type GainersNexus } from "@/lib/chatGainersNexus";
import { isTickerOnGainersTable } from "@/lib/gainersLevels";
import { gainersSnapshots, type GainersSnapshot } from "@/lib/marketQuotes";
import { gainersShares } from "@/lib/marketShares";
import { createShortLivedShare } from "@/lib/shortLivedShare";

// The Gainers Table's answer is the same for every member who may see it: it is built from the day
// and nothing else (no member id, no access level). Members' screens ask for it every 15 seconds,
// so it is built once and shared here for a few seconds instead of once per member per poll.
//
// THE ACCESS CHECK IS NOT IN THIS FILE. Each route checks the member on every request (signed in,
// may open the gainers room) and only then calls in here; a refused member never reaches it.

/**
 * How long one built table is shared: 5 seconds. Short next to the 15 seconds between a screen's
 * reads (and the 15 seconds prices are already shared for), so a new alert or a fresh price shows
 * at most 5 seconds later than it would have; long enough that members reading together share one
 * build.
 */
export const GAINERS_TABLE_SHARE_MS = 5_000;
/** One entry per Eastern day; room for the turn of the day. */
const SHARE_MAX_DAYS = 4;

type RpcClient = { rpc: (name: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }> };

type BuiltRow = GainersTableRow & { quote: GainersQuote | null; borrow: GainersBorrow | null; ib: GainersIb | null; sharesOutstanding: number | null; nexus: GainersNexus | null };
/** What /api/chat/gainers/table sends. */
export type GainersTableAnswer = { day: string; rows: BuiltRow[] };
type Built = { answer: GainersTableAnswer; complete: boolean };

/** The database could not give the day's table. Not kept; the route answers 503. */
export class GainersTableUnavailable extends Error {
  constructor() {
    super("gainers table unavailable");
    this.name = "GainersTableUnavailable";
  }
}

// A table that came back without prices, shares or the overseas check (that lookup failed) is
// shared with the callers already waiting on it, but not kept: the next read tries again, as before.
const tableShare = createShortLivedShare<Built>({ ttlMs: GAINERS_TABLE_SHARE_MS, maxEntries: SHARE_MAX_DAYS, keep: (built) => built.complete });
// The day's rows as the database gave them (every stock that alerted, including the ones the table
// leaves off), for the "is this ticker on today's table" check.
const rowsShare = createShortLivedShare<unknown>({ ttlMs: GAINERS_TABLE_SHARE_MS, maxEntries: SHARE_MAX_DAYS });

async function readRows(db: RpcClient, day: string): Promise<unknown> {
  const startedAt = Date.now();
  const { data, error } = await db.rpc("chat_gainers_table", { p_day: day });
  if (error) throw new GainersTableUnavailable();
  rowsShare.put(day, data, startedAt);
  return data;
}

async function build(db: RpcClient, day: string): Promise<Built> {
  const dbRows = ((await readRows(db, day)) ?? []) as GainersTableDbRow[];
  const tickers = dbRows.map((row) => row.ticker);
  const usTickers = dbRows.filter((row) => row.country && isUsCountry(row.country)).map((row) => row.ticker);
  let complete = true;
  const failed = <T>(fallback: T) => () => {
    complete = false;
    return fallback;
  };
  const [snapshots, borrows, ibs, shares, nexus] = dbRows.length
    ? await Promise.all([
        // The table without prices beats no table.
        gainersSnapshots(tickers).catch(failed(new Map<string, GainersSnapshot>())),
        borrowForDay(db, day),
        ibForTickers(db, tickers),
        gainersShares(tickers).catch(failed(new Map<string, number | null>())),
        gainersNexus(usTickers).catch(failed(new Map<string, GainersNexus>())),
      ])
    : [new Map<string, GainersSnapshot>(), null, null, new Map<string, number | null>(), new Map<string, GainersNexus>()];
  const rows = dbRows.filter((row) => !gainersRowLeftOff(row, snapshots.get(row.ticker)?.prevClose)).map(tableRow);
  return {
    complete,
    answer: {
      day,
      rows: rows.map((row) => ({ ...row, quote: snapshots.get(row.sym)?.quote ?? null, borrow: borrows?.get(row.sym) ?? null,
        ib: ibs?.get(row.sym) ?? null, sharesOutstanding: shares.get(row.sym) ?? null,
        nexus: nexus.get(row.sym) ?? null,
      })),
    },
  };
}

/**
 * The Gainers Table for this Eastern day, built at most once per GAINERS_TABLE_SHARE_MS on this
 * server; callers that ask together share one build. Throws (and keeps nothing) when the table
 * can't be read. Call it only after the member's access check.
 */
export async function sharedGainersTable(db: RpcClient, day: string): Promise<GainersTableAnswer> {
  return (await tableShare.get(day, () => build(db, day))).answer;
}

/**
 * Whether this ticker alerted today (is among the day's rows in the database), for the row levels.
 * A "yes" may come from the rows a table build read in the last GAINERS_TABLE_SHARE_MS (a stock
 * that alerted today stays on that day's rows). A "no" is never taken from a kept copy: it always
 * comes from a new read of the database, exactly as before. Throws when that read fails.
 */
export async function onSharedGainersTable(db: RpcClient, day: string, ticker: string): Promise<boolean> {
  const kept = rowsShare.peek(day);
  if (kept && isTickerOnGainersTable(kept.value, ticker)) return true;
  return isTickerOnGainersTable(await readRows(db, day), ticker);
}

/** Forgets the shared table and rows (for tests). */
export function resetGainersTableShare() {
  tableShare.clear();
  rowsShare.clear();
  savedRead = null;
}

// The chart cards ask every 15 seconds, one per open chart: they share one read of the day's rows for that long,
// and callers arriving while a read is under way wait for it instead of starting their own.
const SAVED_ROWS_MS = 15_000;
let savedRead: { day: string; at: number; rows: Promise<unknown> } | null = null;
function savedRows(db: RpcClient, day: string): Promise<unknown> {
  if (savedRead && savedRead.day === day && Date.now() - savedRead.at < SAVED_ROWS_MS) return savedRead.rows;
  const mine = { day, at: Date.now(), rows: readRows(db, day) };
  savedRead = mine;
  // A failed read is not kept: the next caller tries again.
  mine.rows.catch(() => { if (savedRead === mine) savedRead = null; });
  return mine.rows;
}

/** Read the database rows alone. Building the full table can start external lookups. */
export async function savedGainersRow(db: RpcClient, day: string, ticker: string) {
  const rows = rowsShare.peek(day)?.value ?? await savedRows(db, day);
  return (rows as GainersTableDbRow[] | null)?.find((row) => row.ticker === ticker);
}
