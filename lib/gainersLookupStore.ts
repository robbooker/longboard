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
};
export type LookupWorkKind = "facts" | "borrow";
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
  saveState(patch: Partial<Omit<LookupState, "lastRunAt">>): Promise<void>;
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
        .select("last_run_at, dt_paused_until, ib_md5, ib_file_time, ib_checked_at")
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
      };
    },
    async saveState(patch) {
      const row: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (patch.dtPausedUntil !== undefined) row.dt_paused_until = iso(patch.dtPausedUntil);
      if (patch.ibMd5 !== undefined) row.ib_md5 = patch.ibMd5;
      if (patch.ibFileTime !== undefined) row.ib_file_time = patch.ibFileTime;
      if (patch.ibCheckedAt !== undefined) row.ib_checked_at = iso(patch.ibCheckedAt);
      const { error } = await db.from("chat_gainers_lookup_state").update(row).eq("id", true);
      if (error) throw new Error("the lookup state can't be saved");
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

export type ServerLookupOwns = ServerLookupParts & {
  /** Tickers whose facts the server can't get from the API (asked 4 times today): the page is the fallback. */
  gaveUp: Set<string>;
};

/**
 * What the server job is doing right now, for the hand-over in GET /api/chat/gainers/facts; null when
 * the desktop program should do everything, exactly as before #664: the switch is off, the job's tables
 * can't be read (the migration isn't applied), or the job hasn't run for SERVER_ALIVE_MS during its
 * hours (the first minutes after 4 AM New York time count as alive, so both never start the day at once).
 * Outside the job's hours nothing is handed over: the desktop program's own facts lookups carry on.
 */
export async function serverLookupOwns(store: LookupStore, day: string, now: number, env: Env = process.env): Promise<ServerLookupOwns | null> {
  const parts = serverLookupParts(env);
  if (!parts || !marketHours(now)) return null;
  try {
    const state = await store.state();
    if (!state) return null;
    const alive = (state.lastRunAt !== null && now - state.lastRunAt <= SERVER_ALIVE_MS) || !marketHours(now - SERVER_ALIVE_MS);
    if (!alive) return null;
    const work = await store.work(day);
    if (!work) return null;
    return { ...parts, gaveUp: new Set(work.filter((w) => w.kind === "facts" && !w.done && w.tries >= LOOKUP_TRIES).map((w) => w.ticker)) };
  } catch {
    return null;
  }
}

/** The facts the desktop program still reads from the company page when the server owns facts. */
export function pageFallbackNeeds<T extends { ticker: string }>(needs: T[], gaveUp: ReadonlySet<string>): T[] {
  return needs.filter((need) => !DT_API_TICKER.test(need.ticker) || gaveUp.has(need.ticker));
}
