// #664 Gainers Table lookups on the server: the switch, the keys' names, and what the job keeps in the
// database between runs (supabase/migrations/20270129120000_chat_gainers_lookup_server.sql). Each run
// of /api/cron/gainers-lookup is a fresh process, so the lease, the pauses, Interactive Brokers' last
// file and today's checked list all live there. No key or secret is ever stored or logged.
//
// The server's own environment:
//   GAINERS_LOOKUP_ON_SERVER   "1" turns the job on. Anything else: the job does nothing and the
//                              lookup program on Rob's computer does everything, as before #664.
//   GAINERS_DT_API_KEY         the DilutionTracker API key (company facts).
//   GAINERS_TZ_API_KEY_ID, GAINERS_TZ_API_SECRET_KEY, GAINERS_TZ_ACCOUNT_ID
//                              Rob's own TradeZero key for ASKING what a borrow costs. These names are
//                              on purpose not the Trading Desk's (TZ_CLIENT_SECRET, TRADEZERO_RELAY_*):
//                              that is members' own sign-in, and this key must never be mixed with it.
// A part whose key is missing is skipped (one log line) and stays with the desktop program.
import type { SupabaseClient } from "@supabase/supabase-js";
import { DT_API_TICKER } from "../scripts/gainers-lookup/dt-api.mjs";
import { LOOKUP_TRIES, marketHours } from "../scripts/gainers-lookup/rounds.mjs";

type Env = Record<string, string | undefined>;
export type ServerLookupEnv = { on: boolean; dtKey: string | null; tz: { keyId: string; secret: string; accountId: string } | null };

/** The switch and the keys, from the environment. Never logged. */
export function serverLookupEnv(env: Env = process.env): ServerLookupEnv {
  const value = (name: string) => (env[name] ?? "").trim();
  const dtKey = value("GAINERS_DT_API_KEY");
  const keyId = value("GAINERS_TZ_API_KEY_ID");
  const secret = value("GAINERS_TZ_API_SECRET_KEY");
  const accountId = value("GAINERS_TZ_ACCOUNT_ID");
  return {
    on: value("GAINERS_LOOKUP_ON_SERVER") === "1",
    dtKey: dtKey && !/\s/.test(dtKey) ? dtKey : null,
    tz: keyId && secret && accountId ? { keyId, secret, accountId } : null,
  };
}

/** Which lookups the server job does with this environment; null when the switch is off. */
export type ServerLookupParts = { facts: boolean; borrow: boolean; ib: boolean };
export function serverLookupParts(env: Env = process.env): ServerLookupParts | null {
  const config = serverLookupEnv(env);
  return config.on ? { facts: !!config.dtKey, borrow: !!config.tz, ib: true } : null;
}

export type LookupState = {
  /** When a run last took the lease (ms); null: never. */
  lastRunAt: number | null;
  /** The DilutionTracker API isn't asked before this (ms). */
  dtPausedUntil: number | null;
  ibMd5: string | null;
  /** When IB wrote the last file read (ISO). */
  ibFileTime: string | null;
  ibCheckedAt: number | null;
  /** When IB last answered (a file read, or its MD5 seen unchanged) (ms). */
  ibOkAt: number | null;
  /** The New York day (YYYY-MM-DD) on which the job does the TradeZero checks. */
  borrowServerDay: string | null;
  /** The New York day on which the TradeZero checks were handed back to the desktop program. */
  borrowDesktopDay: string | null;
};
/** "news": the server's own press-release asks (lib/gainersLookupServerNews.ts; needs the 20270208120000 migration). */
export type LookupWorkKind = "facts" | "borrow" | "news";
export type LookupWork = {
  kind: LookupWorkKind;
  ticker: string;
  tries: number;
  nextTryAt: number | null;
  lastTriedAt: number | null;
  done: boolean;
  result: Record<string, unknown> | null;
  posted: boolean;
};
export type LookupWorkFields = Partial<Omit<LookupWork, "kind" | "ticker">>;

/** Everything the job reads and writes between runs. Writes throw when they can't be made. */
export type LookupStore = {
  /** Takes the lease for `seconds`; false when another run holds it. Throws when it can't be asked. */
  lease(holder: string, seconds: number): Promise<boolean>;
  release(holder: string): Promise<void>;
  state(): Promise<LookupState | null>;
  saveState(patch: Partial<Omit<LookupState, "lastRunAt" | "borrowServerDay" | "borrowDesktopDay">>): Promise<void>;
  /** Makes `day` the job's TradeZero day; false when that day was already handed back to the desktop. */
  claimBorrowDay(day: string): Promise<boolean>;
  /**
   * Hands `day`'s TradeZero checks back to the desktop program for the rest of the day. With
   * `ifNoRunSince` (ms) only when no run took the lease since then; false when one did (the job is back).
   */
  handBackBorrow(day: string, ifNoRunSince: number | null): Promise<boolean>;
  /** That day's rows; null when they can't be read. */
  work(day: string): Promise<LookupWork[] | null>;
  /** A new row; throws when the ticker already has one for that day and kind. */
  claim(day: string, kind: LookupWorkKind, ticker: string, fields?: LookupWorkFields): Promise<void>;
  saveWork(day: string, kind: LookupWorkKind, ticker: string, fields: LookupWorkFields): Promise<void>;
};

const ms = (value: unknown) => {
  const at = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(at) ? at : null;
};
const DAY = /^\d{4}-\d\d-\d\d$/;
const iso = (value: number | null | undefined) => (value === null || value === undefined ? null : new Date(value).toISOString());

function workColumns(fields: LookupWorkFields) {
  const out: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (fields.tries !== undefined) out.tries = fields.tries;
  if (fields.nextTryAt !== undefined) out.next_try_at = iso(fields.nextTryAt);
  if (fields.lastTriedAt !== undefined) out.last_tried_at = iso(fields.lastTriedAt);
  if (fields.done !== undefined) out.done = fields.done;
  if (fields.result !== undefined) out.result = fields.result;
  if (fields.posted !== undefined) out.posted = fields.posted;
  return out;
}

export function createLookupStore(db: SupabaseClient): LookupStore {
  return {
    async lease(holder, seconds) {
      const { data, error } = await db.rpc("chat_gainers_lookup_lease", { p_holder: holder, p_seconds: seconds });
      if (error) throw new Error("the lease can't be asked for");
      return data === true;
    },
    async release(holder) {
      await db.rpc("chat_gainers_lookup_release", { p_holder: holder });
    },
    async state() {
      const { data, error } = await db
        .from("chat_gainers_lookup_state")
        .select("last_run_at, dt_paused_until, ib_md5, ib_file_time, ib_checked_at, ib_ok_at, borrow_server_day, borrow_desktop_day")
        .eq("id", true)
        .maybeSingle();
      if (error || !data) return null;
      const fileAt = ms(data.ib_file_time);
      return {
        lastRunAt: ms(data.last_run_at),
        dtPausedUntil: ms(data.dt_paused_until),
        ibMd5: typeof data.ib_md5 === "string" ? data.ib_md5 : null,
        ibFileTime: iso(fileAt),
        ibCheckedAt: ms(data.ib_checked_at),
        ibOkAt: ms(data.ib_ok_at),
        borrowServerDay: typeof data.borrow_server_day === "string" ? data.borrow_server_day : null,
        borrowDesktopDay: typeof data.borrow_desktop_day === "string" ? data.borrow_desktop_day : null,
      };
    },
    async saveState(patch) {
      const row: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (patch.dtPausedUntil !== undefined) row.dt_paused_until = iso(patch.dtPausedUntil);
      if (patch.ibMd5 !== undefined) row.ib_md5 = patch.ibMd5;
      if (patch.ibFileTime !== undefined) row.ib_file_time = patch.ibFileTime;
      if (patch.ibCheckedAt !== undefined) row.ib_checked_at = iso(patch.ibCheckedAt);
      if (patch.ibOkAt !== undefined) row.ib_ok_at = iso(patch.ibOkAt);
      const { error } = await db.from("chat_gainers_lookup_state").update(row).eq("id", true);
      if (error) throw new Error("the lookup state can't be saved");
    },
    async claimBorrowDay(day) {
      if (!DAY.test(day)) throw new Error("bad day");
      const { data, error } = await db
        .from("chat_gainers_lookup_state")
        .update({ borrow_server_day: day, updated_at: new Date().toISOString() })
        .eq("id", true)
        .or(`borrow_desktop_day.is.null,borrow_desktop_day.neq.${day}`)
        .select("id");
      if (error) throw new Error("the lookup state can't be saved");
      return Array.isArray(data) && data.length > 0;
    },
    async handBackBorrow(day, ifNoRunSince) {
      if (!DAY.test(day)) throw new Error("bad day");
      let query = db.from("chat_gainers_lookup_state").update({ borrow_desktop_day: day, updated_at: new Date().toISOString() }).eq("id", true);
      // One statement: a run that takes the lease just before this sees no rows changed here, and one
      // that takes it just after reads the hand-back. Never both.
      if (ifNoRunSince !== null) query = query.or(`last_run_at.is.null,last_run_at.lt.${new Date(ifNoRunSince).toISOString()}`);
      const { data, error } = await query.select("id");
      if (error) throw new Error("the lookup state can't be saved");
      return Array.isArray(data) && data.length > 0;
    },
    async work(day) {
      const { data, error } = await db
        .from("chat_gainers_lookup_work")
        .select("kind, ticker, tries, next_try_at, last_tried_at, done, result, posted")
        .eq("day", day)
        .limit(5000);
      if (error || !Array.isArray(data)) return null;
      return data.map((row) => ({
        kind: row.kind as LookupWorkKind,
        ticker: String(row.ticker),
        tries: Number(row.tries) || 0,
        nextTryAt: ms(row.next_try_at),
        lastTriedAt: ms(row.last_tried_at),
        done: row.done === true,
        result: row.result && typeof row.result === "object" && !Array.isArray(row.result) ? (row.result as Record<string, unknown>) : null,
        posted: row.posted === true,
      }));
    },
    async claim(day, kind, ticker, fields = {}) {
      const { error } = await db.from("chat_gainers_lookup_work").insert({ day, kind, ticker, ...workColumns(fields) });
      if (error) throw new Error(error.code === "23505" ? "already claimed by another run" : "today's list can't be written");
    },
    async saveWork(day, kind, ticker, fields) {
      const { error } = await db.from("chat_gainers_lookup_work").upsert({ day, kind, ticker, ...workColumns(fields) }, { onConflict: "day,kind,ticker" });
      if (error) throw new Error("today's list can't be written");
    },
  };
}

/** A run within this long means the job is alive; without one the desktop program takes the work back. */
export const SERVER_ALIVE_MS = 10 * 60_000;
/** Without an answer from Interactive Brokers for this long, the IB rows go back to the desktop program. */
export const IB_ALIVE_MS = 15 * 60_000;
/** The job makes a day its TradeZero day only in this long after 4 AM New York time (shorter than SERVER_ALIVE_MS on purpose). */
export const BORROW_CLAIM_MS = 5 * 60_000;

/** True in the first `ms` after the job's hours start (4 AM New York time on a weekday). */
export const dayJustStarted = (now: number, ms: number) => marketHours(now) && !marketHours(now - ms);

export type ServerHandOver = ServerLookupParts & {
  /** Tickers whose facts the server can't get from the API (asked 4 times today): the page is the fallback. */
  gaveUp: Set<string>;
  /**
   * Tickers the job has written down for a TradeZero check today, whatever became of it: never listed
   * for the desktop program, even when the job has stopped. null: no ticker is listed for a borrow
   * check at all (the job's tables can't be read, or it is outside the job's hours).
   */
  claimed: Set<string> | null;
};

/**
 * Who does what right now, for GET /api/chat/gainers/facts. null: the switch is off, and the answer is
 * exactly as before #664 (nothing is read). Otherwise each part is true while the server job has it:
 *  * Nothing is the server's outside its hours, when its tables can't be read (the migration isn't
 *    applied; no borrow check is listed for anyone then), or when no run took the lease for SERVER_ALIVE_MS (the first minutes after 4 AM New York
 *    time count as alive, so both never start the day at once).
 *  * facts: not while the DilutionTracker API is paused for the job (a refused key, a busy answer): the
 *    desktop program then reads them, API first and the page after, as before.
 *  * ib: only while Interactive Brokers answered the job within IB_ALIVE_MS.
 *  * borrow (TradeZero) is one-way per New York day, so the two never both ask about a ticker: it is
 *    the server's only on a day the job made its own in the first minutes after 4 AM, and once it is
 *    handed back to the desktop (the job stopped running) it stays the desktop's for the rest of that
 *    day. The hand-back is written down here, at the moment it happens, and the job reads it.
 */
export async function serverHandOver(store: LookupStore, day: string, now: number, env: Env = process.env): Promise<ServerHandOver | null> {
  const parts = serverLookupParts(env);
  if (!parts) return null;
  const none = (claimed: Set<string> | null): ServerHandOver => ({ facts: false, borrow: false, ib: false, gaveUp: new Set(), claimed });
  let state: LookupState | null = null;
  let work: LookupWork[] | null = null;
  try {
    work = await store.work(day);
    state = await store.state();
  } catch {
    return none(null);
  }
  // Either can't be read: who has TradeZero isn't known, so no ticker is listed for a borrow check.
  if (!state || !work) return none(null);
  const claimed = new Set(work.filter((w) => w.kind === "borrow").map((w) => w.ticker));
  // Outside the job's hours nobody checks a borrow. With the server's TradeZero key set the list stays
  // empty then, so a desktop clock a little ahead of the server's can't start on it just before 4 AM.
  if (!marketHours(now)) return none(parts.borrow ? null : claimed);
  const fresh = state.lastRunAt !== null && now - state.lastRunAt <= SERVER_ALIVE_MS;
  const starting = dayJustStarted(now, SERVER_ALIVE_MS);
  let borrow = false;
  if (parts.borrow && state.borrowDesktopDay !== day) {
    if (starting) borrow = true; // the job may still make today its own
    else if (state.borrowServerDay === day) {
      if (fresh) borrow = true;
      else {
        // The job stopped: hand today's TradeZero checks back, for good. If a run came back in this
        // very moment (or the hand-back can't be written) nothing is listed for the desktop.
        try {
          borrow = !(await store.handBackBorrow(day, now - SERVER_ALIVE_MS));
        } catch {
          return { ...none(null), claimed: null };
        }
      }
    }
  }
  if (!fresh && !starting) return { ...none(claimed), borrow };
  return {
    facts: parts.facts && !(state.dtPausedUntil !== null && state.dtPausedUntil > now),
    borrow,
    ib: parts.ib && ((state.ibOkAt !== null && now - state.ibOkAt <= IB_ALIVE_MS) || dayJustStarted(now, IB_ALIVE_MS)),
    gaveUp: new Set(work.filter((w) => w.kind === "facts" && !w.done && w.tries >= LOOKUP_TRIES).map((w) => w.ticker)),
    claimed,
  };
}

/** The facts the desktop program still reads from the company page when the server owns facts. */
export function pageFallbackNeeds<T extends { ticker: string }>(needs: T[], gaveUp: ReadonlySet<string>): T[] {
  return needs.filter((need) => !DT_API_TICKER.test(need.ticker) || gaveUp.has(need.ticker));
}
