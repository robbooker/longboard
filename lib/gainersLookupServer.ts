// #664 Gainers Table: the lookups as a server job (run every minute by /api/cron/gainers-lookup), so
// they no longer depend on Rob's computer being on. One run does, in order:
//   1. company facts from the DilutionTracker API (scripts/gainers-lookup/dt-api.mjs),
//   2. Interactive Brokers' short stock file, every 5 minutes (ib.mjs),
//   3. the TradeZero borrow cost (tradezero.mjs, through the same borrowRound the desktop runs).
// The DilutionTracker News tab read (#387) needs a signed-in browser and stays on the desktop, as does
// reading a company's page when the API can't answer for it.
// With GAINERS_NEWS_ON_SERVER set ("shadow" or "1"; off by default) a run also asks for each ticker's
// press releases from a source that needs no browser, last of all (lib/gainersLookupServerNews.ts). That
// is beside the desktop's News tab read, never instead of it.
//
// Every limit of the desktop program holds here, with its memory kept in the database (gainersLookupStore):
//  * One run at a time: a run takes the lease or does nothing, so two runs can never both ask TradeZero.
//  * TradeZero (HARD RULE: ask only; this code can't place, accept, change or cancel anything; the client
//    has three requests and refuses any other address): each ticker once per New York day, claimed in the
//    database BEFORE its check goes out; a 429 on a quote ends TradeZero for the day ("limit"); at most
//    one request a second and quotes 2 s apart (the client), plus a pause at the start of a run for the
//    run before it.
//  * DilutionTracker API: one ticker at a time, half a second apart, never the same ticker twice within
//    5 minutes; a failed try waits 5, 10, 20 minutes, then the ticker is left until tomorrow (the desktop
//    then reads its page); a refused key pauses the API 30 minutes, a busy answer 3, across runs.
//  * TradeZero belongs to the job or to the desktop program for a whole New York day, never both
//    (borrowIsOurs): the job takes a day only at its start, and gives it up for good if it stops running.
//  * 4 AM to 8 PM New York time on weekdays only, and no new work is started after RUN_BUDGET_MS.
// Unlike the desktop's page reads (#472) there is no "no catching up" here: the lists already say
// exactly which of today's tickers have no answer yet, and the job works through all of them.
import { randomUUID } from "node:crypto";
import type { GainersIb } from "@/lib/chatGainersIb";
import { parseGainersIb, type GainersIbInput } from "@/lib/chatGainersIb";
import { parseGainersBorrow, type GainersBorrowInput } from "@/lib/chatGainersBorrow";
import { parseGainersFacts, type GainersFactsInput } from "@/lib/chatGainersFacts";
import type { GainersLookupLists } from "@/lib/chatGainersLookup";
import type { GainersNewsItemInput } from "@/lib/chatGainersNews";
import { NEWS_CAP_MS, newsPart, serverNewsEnv } from "@/lib/gainersLookupServerNews";
import { BORROW_CLAIM_MS, SERVER_ALIVE_MS, dayJustStarted, serverLookupEnv, type LookupState, type LookupStore, type LookupWork } from "@/lib/gainersLookupStore";
import { createDtApi } from "../scripts/gainers-lookup/dt-api.mjs";
import { createIbReader, ibPosts, ibRowsFor, ibUnsent } from "../scripts/gainers-lookup/ib.mjs";
import { factsPayload } from "../scripts/gainers-lookup/parse.mjs";
import { API_GAP_MS, BORROW_MIN_GAP_MS, LOOKUP_TRIES, RETRY_FIRST_MS, borrowBody, borrowRound, describe, easternDay, marketHours, tickersOf } from "../scripts/gainers-lookup/rounds.mjs";
import { checkBorrow, createTradeZeroClient } from "../scripts/gainers-lookup/tradezero.mjs";

/** The lease outlasts the longest a run can live (the route's maxDuration, 300 s). */
export const LEASE_SECONDS = 330;
/** No new ticker is started after this long; what is in flight finishes. */
export const RUN_BUDGET_MS = 45_000;
/** Facts stop starting new tickers here, so IB and borrow get their turn in the same run. */
export const FACTS_BUDGET_MS = 20_000;
export const IB_POLL_MS = 5 * 60_000;
/** Before a run's first TradeZero request: keeps the gaps to the run before it. */
export const TZ_RUN_GAP_MS = 2_000;
const IB_MD5_TIMEOUT_S = 20;
const IB_FILE_TIMEOUT_S = 60;

export type GainersLookupDeps = {
  store: LookupStore;
  /** Today's lists (lib/chatGainersLookup.ts); null when they can't be read. */
  lists: (day: string, now: number) => Promise<GainersLookupLists | null>;
  saveFacts: (facts: GainersFactsInput) => Promise<boolean>;
  saveBorrow: (day: string, borrow: GainersBorrowInput) => Promise<boolean>;
  saveIb: (ib: GainersIbInput) => Promise<number | null>;
  ibFor: (tickers: string[]) => Promise<Map<string, GainersIb> | null>;
  /** The server's press releases for one ticker, saved WITHOUT marking it read for the day (GAINERS_NEWS_ON_SERVER=1 only). */
  saveNews?: (ticker: string, items: GainersNewsItemInput[]) => Promise<number | null>;
  /** #436: the newest release under the stock's first alert today, after a save. */
  postHeadline?: (day: string, ticker: string) => Promise<unknown>;
  /** One file from IB's FTP server (lib/gainersIbFtp.ts). */
  ftpGet: (name: string, options?: { timeout?: number }) => Promise<Buffer>;
  fetch?: typeof globalThis.fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<unknown>;
  say?: (line: string) => void;
  env?: Record<string, string | undefined>;
};

export type GainersLookupResult = {
  ran: boolean;
  /** Why nothing ran: "off", "closed" (outside 4 AM to 8 PM New York, weekdays), "busy" (another run holds the lease), "unavailable". */
  why?: "off" | "closed" | "busy" | "unavailable";
  facts?: number;
  ib?: number;
  borrow?: number;
  /** Tickers asked for press releases this run (only with GAINERS_NEWS_ON_SERVER set). */
  news?: number;
};

const message = (error: unknown) => (error instanceof Error ? error.message : "failed");

/**
 * The day's TradeZero list for borrowRound, kept in the database (the desktop keeps it in a file,
 * createBorrowDay in lookup.mjs). A ticker is claimed (a new row; a second claim is refused) before its
 * check goes out. A row an earlier run left without a result was cut short: it counts as checked, is
 * saved as an error and is never asked again.
 */
export function createDbBorrowDay({ store, day, work, limitReached = false }: { store: LookupStore; day: string; work: LookupWork[]; limitReached?: boolean }) {
  type Entry = { result: Record<string, unknown>; posted: boolean };
  const tickers = new Map<string, Entry | null>();
  for (const row of work) {
    if (row.kind !== "borrow") continue;
    tickers.set(row.ticker, { result: row.result ?? { ...borrowBody(row.ticker, "error"), reason: "cut short by an earlier run" }, posted: row.result ? row.posted : false });
  }
  let limit = limitReached || [...tickers.values()].some((entry) => entry?.result.status === "limit");
  let asked = 0;
  return {
    /** How many tickers this run asked TradeZero about. */
    get asked() {
      return asked;
    },
    checked: (ticker: string) => tickers.has(ticker),
    limitReached: () => limit,
    async start(ticker: string) {
      await store.claim(day, "borrow", ticker);
      tickers.set(ticker, null);
      asked++;
    },
    async finish(ticker: string, result: Record<string, unknown>) {
      tickers.set(ticker, { result, posted: false });
      if (result.status === "limit") limit = true;
      await store.saveWork(day, "borrow", ticker, { result, posted: false, done: true });
    },
    async posted(ticker: string) {
      const entry = tickers.get(ticker);
      if (!entry) return;
      entry.posted = true;
      await store.saveWork(day, "borrow", ticker, { result: entry.result, posted: true, done: true });
    },
    unposted: () => [...tickers].flatMap(([ticker, entry]) => (entry && !entry.posted ? [[ticker, entry.result] as [string, Record<string, unknown>]] : [])),
  };
}

/** 1. Company facts from the DilutionTracker API. Returns how many tickers were saved. */
async function factsPart(deps: Required<Pick<GainersLookupDeps, "now" | "sleep" | "say">> & GainersLookupDeps, key: string, day: string, lists: GainersLookupLists, state: LookupState, work: LookupWork[], deadline: number) {
  const { store, now, sleep, say } = deps;
  const api = createDtApi({ key, fetch: deps.fetch, now, say: (line) => say(line.replace("using the browser tab for facts", "not asking it")), pausedUntil: state.dtPausedUntil ?? 0 });
  const known = new Map(work.filter((w) => w.kind === "facts").map((w) => [w.ticker, w]));
  let saved = 0,
    calls = 0;
  for (const ticker of new Set<string>(tickersOf(lists.needs))) {
    if (now() >= deadline || !api.available(now())) break;
    if (!api.fits(ticker)) continue; // "BRK.B": the desktop reads its page
    const row = known.get(ticker);
    if (row && (row.done || row.tries >= LOOKUP_TRIES)) continue;
    if (row && ((row.nextTryAt !== null && now() < row.nextTryAt) || (row.lastTriedAt !== null && now() - row.lastTriedAt < BORROW_MIN_GAP_MS))) continue;
    if (calls++) await sleep(API_GAP_MS);
    // The try is written down first (as a failed one, with its wait), so a run that dies can't ask again early.
    const tries = (row?.tries ?? 0) + 1;
    const at = now();
    await store.saveWork(day, "facts", ticker, { tries, nextTryAt: at + RETRY_FIRST_MS * 2 ** (tries - 1), lastTriedAt: at, done: false });
    const last = tries >= LOOKUP_TRIES ? "; not asked again until tomorrow" : "";
    const result = await api.facts(ticker);
    if (!result.ok) {
      say(`${ticker}: (API) no answer: ${result.reason} (try ${tries}${last})`);
      if (api.pausedUntil() > Math.max(now(), state.dtPausedUntil ?? 0)) await store.saveState({ dtPausedUntil: api.pausedUntil() });
      continue;
    }
    const facts = parseGainersFacts(factsPayload(ticker, result.parsed));
    if (!facts || !(await deps.saveFacts(facts))) {
      say(`${ticker}: couldn't save its facts (try ${tries}${last})`);
      continue;
    }
    await store.saveWork(day, "facts", ticker, { done: true, nextTryAt: null });
    say(`${ticker}: ${describe(result.parsed, "API")}`);
    saved++;
  }
  return saved;
}

/** 2. Interactive Brokers' file, at most every IB_POLL_MS: downloaded only when IB wrote a new one or a ticker has no row from it. */
async function ibPart(deps: Required<Pick<GainersLookupDeps, "now" | "say">> & GainersLookupDeps, lists: GainersLookupLists, state: LookupState) {
  const { store, now, say } = deps;
  if (state.ibCheckedAt !== null && now() - state.ibCheckedAt < IB_POLL_MS) return 0;
  let saved = 0;
  try {
    // With no ticker in today's table yet only the MD5 is asked for: it shows IB still answers (ibOkAt).
    const have = lists.tickers.length ? await deps.ibFor(lists.tickers) : new Map<string, GainersIb>();
    if (!have) throw new Error("the saved rows can't be read");
    const upToDate = (fileTime: string | null) => !!fileTime && lists.tickers.every((ticker) => have.get(ticker)?.fileTime === fileTime);
    const reader = createIbReader({ get: (name: string, options?: { timeout?: number }) => deps.ftpGet(name, { timeout: Math.min(options?.timeout ?? IB_FILE_TIMEOUT_S, name.endsWith(".md5") ? IB_MD5_TIMEOUT_S : IB_FILE_TIMEOUT_S) }) });
    const { parsed, md5 } = await reader.check({ skipIf: (sum) => !lists.tickers.length || (sum === state.ibMd5 && upToDate(state.ibFileTime)) });
    if (!parsed) {
      await store.saveState({ ibCheckedAt: now(), ibOkAt: now() });
      return 0;
    }
    const sent = new Map([...have].map(([ticker, ib]) => [ticker, ib.fileTime]));
    for (const body of ibPosts(parsed.fileTime, ibUnsent(ibRowsFor(parsed, lists.tickers), parsed.fileTime, sent))) {
      const ib = parseGainersIb(body, now());
      if (!ib || (await deps.saveIb(ib)) === null) throw new Error("the rows couldn't be saved");
      saved += ib.rows.length;
    }
    await store.saveState({ ibMd5: md5, ibFileTime: parsed.fileTime, ibCheckedAt: now(), ibOkAt: now() });
    if (saved) say(`IB: saved ${saved} stocks (file ${parsed.fileTime})`);
  } catch (error) {
    say(`IB: ${message(error)}; trying again in ${IB_POLL_MS / 60_000} minutes`);
    await store.saveState({ ibCheckedAt: now() }).catch(() => {});
  }
  return saved;
}

/**
 * 3. TradeZero borrow cost: the desktop's own round (rounds.mjs) against the database's list. Returns
 * how many tickers TradeZero was asked about. With `tz` null (no key, or today's checks aren't the
 * job's: see borrowIsOurs) TradeZero is asked nothing: only results an earlier run couldn't save are saved.
 */
async function borrowPart(deps: Required<Pick<GainersLookupDeps, "now" | "sleep" | "say">> & GainersLookupDeps, tz: { keyId: string; secret: string; accountId: string } | null, day: string, lists: GainersLookupLists, work: LookupWork[], deadline: number) {
  const { store, now, sleep, say } = deps;
  const today = createDbBorrowDay({ store, day, work, limitReached: lists.borrowLimitReached });
  const list = tz ? lists.borrow : [];
  const due = tickersOf(list).some((ticker: string) => !today.checked(ticker));
  if (!due && !today.unposted().length) return 0;
  if (now() >= deadline) return 0;
  if (tz) await sleep(TZ_RUN_GAP_MS);
  const client = tz ? createTradeZeroClient({ ...tz, fetch: deps.fetch, now, sleep }) : null;
  await borrowRound({
    list,
    client,
    day: today,
    post: async (body: unknown) => {
      const borrow = parseGainersBorrow(body);
      if (!borrow || !(await deps.saveBorrow(day, borrow))) throw new Error("the Gainers Table didn't take it");
    },
    say,
    check: (c: ReturnType<typeof createTradeZeroClient>, ticker: string) => checkBorrow(c, ticker, { now, sleep }),
    now,
    isStopping: () => now() >= deadline,
  });
  return today.asked;
}

/**
 * Whether today's TradeZero checks are this job's. One-way per New York day, so the job and the desktop
 * program never both ask TradeZero about a ticker:
 *  * The job makes a day its own only in the first BORROW_CLAIM_MS after 4 AM New York time. Switched on
 *    later in the day, it leaves that day's checks to the desktop and starts the next morning.
 *  * Once the day was handed back to the desktop (GET /api/chat/gainers/facts writes that down when the
 *    job has stopped running), or this run finds the job itself was away for SERVER_ALIVE_MS, the job
 *    asks TradeZero nothing more that day.
 * `before` is the state read before this run took the lease (its lastRunAt is the run before this one).
 */
export async function borrowIsOurs({ store, day, now, before, state }: { store: LookupStore; day: string; now: number; before: LookupState | null; state: LookupState }): Promise<boolean> {
  if (state.borrowDesktopDay === day) return false;
  if (state.borrowServerDay !== day) return dayJustStarted(now, BORROW_CLAIM_MS) ? store.claimBorrowDay(day) : false;
  if (dayJustStarted(now, BORROW_CLAIM_MS)) return true;
  if (before && before.lastRunAt !== null && now - before.lastRunAt <= SERVER_ALIVE_MS) return true;
  await store.handBackBorrow(day, null);
  return false;
}

/**
 * One run of the job. Never throws: a part that fails says so in one line and the others carry on.
 * Does nothing unless GAINERS_LOOKUP_ON_SERVER is "1", it is 4 AM to 8 PM New York time on a weekday,
 * and this run could take the lease.
 */
export async function runGainersLookup(given: GainersLookupDeps): Promise<GainersLookupResult> {
  const deps = {
    ...given,
    // Never a cached answer (Next.js wraps fetch on the server).
    fetch: given.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, { ...init, cache: "no-store" })),
    now: given.now ?? Date.now,
    sleep: given.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms))),
    say: given.say ?? ((line: string) => console.log(`gainers-lookup: ${line}`)),
  };
  const { store, now, say } = deps;
  const env = serverLookupEnv(given.env);
  if (!env.on) return { ran: false, why: "off" };
  const started = now();
  if (!marketHours(started)) return { ran: false, why: "closed" };
  const holder = randomUUID();
  // Read before the lease is taken: when the run before this one was.
  const before = await store.state().catch(() => null);
  try {
    if (!(await store.lease(holder, LEASE_SECONDS))) return { ran: false, why: "busy" };
  } catch (error) {
    say(`${message(error)} (is the #664 migration applied?); nothing looked up`);
    return { ran: false, why: "unavailable" };
  }
  const result: GainersLookupResult = { ran: true, facts: 0, ib: 0, borrow: 0 };
  try {
    const day = easternDay(started);
    const [lists, state, work] = await Promise.all([deps.lists(day, started), store.state(), store.work(day)]);
    if (!lists || !state || !work) {
      say("today's lists can't be read; nothing looked up");
      return { ran: false, why: "unavailable" };
    }
    if (!env.dtKey) say("facts skipped: GAINERS_DT_API_KEY isn't set");
    else
      result.facts = await factsPart(deps, env.dtKey, day, lists, state, work, started + FACTS_BUDGET_MS).catch((error) => {
        say(`facts: ${message(error)}`);
        return 0;
      });
    if (now() < started + RUN_BUDGET_MS) result.ib = await ibPart(deps, lists, state);
    if (!env.tz) say("borrow checks skipped: GAINERS_TZ_API_KEY_ID, GAINERS_TZ_API_SECRET_KEY and GAINERS_TZ_ACCOUNT_ID aren't all set");
    result.borrow = await (async () => {
      // Anything unsure (the state can't be written) means TradeZero isn't asked.
      const ours = !!env.tz && (await borrowIsOurs({ store, day, now: started, before, state }));
      return borrowPart(deps, ours ? env.tz : null, day, lists, work, started + RUN_BUDGET_MS);
    })().catch((error) => {
      say(`borrow: ${message(error)}`);
      return 0;
    });
    // Press releases (off unless GAINERS_NEWS_ON_SERVER is "shadow" or "1"): beside the desktop's read, never
    // instead of it. Last, so the borrow checks never wait for it: in what is left of the run, NEWS_CAP_MS at most.
    const news = serverNewsEnv(given.env);
    if (news.mode !== "off") {
      const saveNews = deps.saveNews;
      if (!news.fmpKey) say("news skipped: FMP_API_KEY isn't set");
      else if (news.mode === "on" && !saveNews) say("news skipped: it can't be saved here");
      else if (now() < started + RUN_BUDGET_MS)
        result.news = await newsPart({ store, mode: news.mode, key: news.fmpKey, fetch: deps.fetch, now, sleep: deps.sleep, say, saveNews: saveNews ?? (async () => null), postHeadline: deps.postHeadline }, day, lists, work, Math.min(started + RUN_BUDGET_MS, now() + NEWS_CAP_MS)).catch((error) => {
          say(`news: ${message(error)} (is the 20270208120000 migration applied?); nothing more asked this run`);
          return 0;
        });
    }
    return result;
  } catch (error) {
    say(`run failed: ${message(error)}`);
    return { ran: false, why: "unavailable" };
  } finally {
    await store.release(holder).catch(() => {});
  }
}
