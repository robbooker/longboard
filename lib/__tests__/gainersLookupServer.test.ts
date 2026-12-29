import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GainersBorrowInput } from "../chatGainersBorrow";
import type { GainersFactsInput } from "../chatGainersFacts";
import type { GainersIb, GainersIbInput } from "../chatGainersIb";
import type { GainersLookupLists } from "../chatGainersLookup";
import { ftpGetNode } from "../gainersIbFtp";
import { LEASE_SECONDS, runGainersLookup } from "../gainersLookupServer";
import { BORROW_CLAIM_MS, IB_ALIVE_MS, SERVER_ALIVE_MS, createLookupStore, pageFallbackNeeds, serverHandOver, serverLookupEnv, serverLookupParts, type LookupState, type LookupStore, type LookupWork } from "../gainersLookupStore";

// #664: the Gainers Table lookups as a server job. A fake database, a fake clock, a fake DilutionTracker,
// a fake TradeZero and a fake Interactive Brokers: no network, no real key, no real request.
const DT_KEY = "synthetic-dt-key";
const ENV = {
  GAINERS_LOOKUP_ON_SERVER: "1",
  GAINERS_DT_API_KEY: DT_KEY,
  GAINERS_TZ_API_KEY_ID: "synthetic-key-id",
  GAINERS_TZ_API_SECRET_KEY: "synthetic-secret",
  GAINERS_TZ_ACCOUNT_ID: "TESTACCT1",
};
const OPEN = Date.parse("2026-11-06T15:00:00Z"); // a Friday, 10 AM in New York
const DAY = "2026-11-06";

function fakeStore() {
  const state: LookupState = { lastRunAt: null, dtPausedUntil: null, ibMd5: null, ibFileTime: null, ibCheckedAt: null, ibOkAt: null, borrowServerDay: null, borrowDesktopDay: null };
  const rows = new Map<string, LookupWork & { day: string }>();
  let holder: string | null = null;
  const writes: string[] = [];
  const id = (day: string, kind: string, ticker: string) => `${day}|${kind}|${ticker}`;
  const blank = (day: string, kind: LookupWork["kind"], ticker: string) => ({ day, kind, ticker, tries: 0, nextTryAt: null, lastTriedAt: null, done: false, result: null, posted: false });
  const store: LookupStore & { rows: typeof rows; state: () => Promise<LookupState>; peek: LookupState; writes: string[]; leases: number[]; clock: () => number } = {
    rows,
    peek: state,
    writes,
    leases: [],
    clock: () => 0,
    async lease(who, seconds) {
      if (holder) return false;
      holder = who;
      store.leases.push(seconds);
      state.lastRunAt = store.clock();
      return true;
    },
    async release(who) {
      if (holder === who) holder = null;
    },
    state: async () => ({ ...state }),
    async saveState(patch) {
      Object.assign(state, patch);
    },
    async claimBorrowDay(day) {
      if (state.borrowDesktopDay === day) return false;
      state.borrowServerDay = day;
      return true;
    },
    async handBackBorrow(day, ifNoRunSince) {
      if (ifNoRunSince !== null && state.lastRunAt !== null && state.lastRunAt >= ifNoRunSince) return false;
      state.borrowDesktopDay = day;
      return true;
    },
    work: async (day) => [...rows.values()].filter((row) => row.day === day).map((row) => ({ ...row })),
    async claim(day, kind, ticker, fields = {}) {
      if (rows.has(id(day, kind, ticker))) throw new Error("already claimed by another run");
      rows.set(id(day, kind, ticker), { ...blank(day, kind, ticker), ...fields });
      writes.push(`claim ${kind} ${ticker}`);
    },
    async saveWork(day, kind, ticker, fields) {
      rows.set(id(day, kind, ticker), { ...(rows.get(id(day, kind, ticker)) ?? blank(day, kind, ticker)), ...fields });
      writes.push(`save ${kind} ${ticker}`);
    },
  };
  return store;
}

type TzReply = { status?: number; body?: unknown };
function world({ needs = [] as string[], borrow = [] as string[], tickers = [] as string[], env = ENV as Record<string, string | undefined> } = {}) {
  const clock = { now: OPEN };
  const store = fakeStore();
  store.clock = () => clock.now;
  // A day the job made its own at 4 AM and has run through since (the TradeZero rule, tested below).
  store.peek.borrowServerDay = DAY;
  store.peek.lastRunAt = OPEN - 60_000;
  const lists: GainersLookupLists = { needs: needs.map((ticker) => ({ ticker, fields: ["country"] })), borrow: borrow.map((ticker) => ({ ticker })), tickers, news: [], borrowLimitReached: false };
  const calls: { method: string; url: string; at: number; headers: Record<string, string> }[] = [];
  const dt: Record<string, number | "ok"> = {}; // ticker -> a status to answer, or "ok"
  const tz: { etb: Record<string, boolean>; quote: TzReply; price: number } = { etb: {}, quote: { body: { locateQuoteSent: "true" } }, price: 0.04 };
  const quoteIds: string[] = [];
  const onRequest: ((url: string) => void)[] = [];
  const fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ method: init.method ?? "GET", url, at: clock.now, headers: (init.headers ?? {}) as Record<string, string> });
    for (const hook of onRequest) hook(url);
    const { host, pathname } = new URL(url);
    const reply = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });
    if (host === "api.dilutiontracker.com") {
      const ticker = pathname.split("/").pop() as string;
      const answer = dt[ticker] ?? "ok";
      if (answer !== "ok") return reply(answer);
      if (pathname.includes("/company/profile/")) return reply(200, { symbol: ticker, country: "China", inDtCoverage: true });
      if (pathname.includes("/cash-position/")) return reply(200, { hasEstCurrentCash: true, estCurrentCash: 12.5, monthsCashRunway: 9, quarterlyOperatingCashflow: -4 });
      if (pathname.includes("/institutional-ownership/")) return reply(200, { totalInstOwnPct: 3.2 });
      return reply(200, { float: 14.74 });
    }
    if (host === "webapi.tradezero.com") {
      if (pathname.includes("/is-easy-to-borrow/")) return reply(200, { isEasyToBorrow: tz.etb[pathname.split("/").pop() as string] ?? false });
      if (pathname.endsWith("/quote")) {
        if ((tz.quote.status ?? 200) === 200) quoteIds.push(JSON.parse(String(init.body)).quoteReqID);
        return reply(tz.quote.status ?? 200, tz.quote.body);
      }
      if (pathname.endsWith("/history")) return reply(200, quoteIds.map((quoteReqID) => ({ quoteReqID, locateStatus: 65, locatePrice: tz.price, locateType: 1 })));
    }
    return reply(404);
  }) as typeof globalThis.fetch;
  const saved = { facts: [] as GainersFactsInput[], borrow: [] as GainersBorrowInput[], ib: [] as GainersIbInput[] };
  const ibHave = new Map<string, GainersIb>();
  const ib = { file: ibFile("2026.11.06|09:42:10", ["ABCD|USD|A CO|1|X|1.5|12.25|70000|F|"]), gets: [] as string[], fails: false };
  const lines: string[] = [];
  const run = (over: Record<string, string | undefined> = env) =>
    runGainersLookup({
      store,
      lists: async () => lists,
      saveFacts: async (facts) => (saved.facts.push(facts), true),
      saveBorrow: async (_day, b) => (saved.borrow.push(b), true),
      saveIb: async (rows) => {
        saved.ib.push(rows);
        for (const row of rows.rows) ibHave.set(row.ticker, { feePct: row.feePct, rebatePct: row.rebatePct, available: row.available, availableMore: row.availableMore, fileTime: rows.fileTime });
        return rows.rows.length;
      },
      ibFor: async () => ibHave,
      ftpGet: async (name) => {
        ib.gets.push(name);
        if (ib.fails) throw new Error("IB download failed");
        return name.endsWith(".md5") ? Buffer.from(`${createHash("md5").update(ib.file).digest("hex")}  usa.txt\n`) : Buffer.from(ib.file);
      },
      fetch,
      now: () => clock.now,
      sleep: async (ms) => void (clock.now += ms),
      say: (line) => lines.push(line),
      env: over,
    });
  const to = (host: string) => calls.filter((call) => new URL(call.url).host === host);
  return { clock, store, lists, calls, dt, tz, saved, ib, ibHave, lines, run, to, onRequest };
}

function ibFile(stamp: string, rows: string[]) {
  return [`#BOF|${stamp}`, "#SYM|CUR|NAME|CON|ISIN|REBATERATE|FEERATE|AVAILABLE|FIGI|", ...rows, `#EOF|${rows.length}`, ""].join("\r\n");
}

describe("the switch and the keys (#664)", () => {
  it("is off unless GAINERS_LOOKUP_ON_SERVER is 1, and a part without its key isn't the server's", () => {
    expect(serverLookupParts({})).toBeNull();
    expect(serverLookupParts({ ...ENV, GAINERS_LOOKUP_ON_SERVER: "true" })).toBeNull();
    expect(serverLookupParts(ENV)).toEqual({ facts: true, borrow: true, ib: true });
    expect(serverLookupParts({ GAINERS_LOOKUP_ON_SERVER: "1" })).toEqual({ facts: false, borrow: false, ib: true });
    expect(serverLookupParts({ ...ENV, GAINERS_TZ_ACCOUNT_ID: " " })).toEqual({ facts: true, borrow: false, ib: true });
  });
  it("never reads the Trading Desk's TradeZero names or the desktop file's names", () => {
    const other = { GAINERS_LOOKUP_ON_SERVER: "1", TRADEZERO_API_KEY_ID: "a", TRADEZERO_API_SECRET_KEY: "b", TRADEZERO_ACCOUNT_ID: "c", TZ_CLIENT_SECRET: "d", TZ_API_KEY_ID: "e", DILUTIONTRACKER_API_KEY: "f" };
    expect(serverLookupEnv(other)).toEqual({ on: true, dtKey: null, tz: null });
  });
  it("does nothing with the switch off, outside 4 AM to 8 PM New York time, or at a weekend", async () => {
    const w = world({ needs: ["WETO"], borrow: ["WETO"], tickers: ["WETO"] });
    expect(await w.run({ ...ENV, GAINERS_LOOKUP_ON_SERVER: "0" })).toEqual({ ran: false, why: "off" });
    for (const at of ["2026-11-06T08:59:00Z", "2026-11-07T01:00:00Z", "2026-11-07T15:00:00Z"]) {
      w.clock.now = Date.parse(at);
      expect(await w.run()).toEqual({ ran: false, why: "closed" });
    }
    expect(w.calls).toEqual([]);
    expect(w.store.leases).toEqual([]);
    expect(w.ib.gets).toEqual([]);
  });
  it("a part whose key is missing is skipped with one line, and the rest still runs", async () => {
    const w = world({ needs: ["WETO"], borrow: ["WETO"], tickers: ["ABCD"] });
    expect(await w.run({ GAINERS_LOOKUP_ON_SERVER: "1" })).toEqual({ ran: true, facts: 0, ib: 1, borrow: 0 });
    expect(w.calls).toEqual([]);
    expect(w.lines.filter((line) => /skipped/.test(line))).toHaveLength(2);
    expect(w.lines.join("\n")).not.toMatch(/synthetic/);
  });
});

describe("one run at a time (#664)", () => {
  it("a run that can't take the lease asks nobody anything", async () => {
    const w = world({ needs: ["WETO"], borrow: ["WETO"], tickers: ["WETO"] });
    await w.store.lease("another-run", LEASE_SECONDS);
    expect(await w.run()).toEqual({ ran: false, why: "busy" });
    expect(w.calls).toEqual([]);
    expect(w.ib.gets).toEqual([]);
    expect(w.store.writes).toEqual([]);
  });
  it("two runs started together: only one works, and the lease is given back after", async () => {
    const w = world({ borrow: ["ABCD", "EFGH"] });
    const [a, b] = await Promise.all([w.run(), w.run()]);
    expect([a.ran, b.ran].sort()).toEqual([false, true]);
    expect(w.to("webapi.tradezero.com").filter((call) => call.method === "POST")).toHaveLength(2);
    expect((await w.run()).ran).toBe(true);
    expect(LEASE_SECONDS).toBeGreaterThan(300); // longer than the route may live
  });
  it("answers unavailable (and asks nobody) when the lease can't be asked for, as before the migration", async () => {
    const w = world({ needs: ["WETO"], borrow: ["WETO"] });
    w.store.lease = async () => {
      throw new Error("the lease can't be asked for");
    };
    expect(await w.run()).toEqual({ ran: false, why: "unavailable" });
    expect(w.calls).toEqual([]);
  });
});

describe("company facts from the DilutionTracker API (#664)", () => {
  it("looks up every ticker of today with no answer yet, half a second apart, and never twice", async () => {
    const w = world({ needs: ["WETO", "NEXT", "BRK B"] });
    expect(await w.run()).toMatchObject({ ran: true, facts: 2 });
    expect(w.saved.facts.map((f) => f.ticker)).toEqual(["WETO", "NEXT"]);
    expect(w.saved.facts[0]).toEqual({ ticker: "WETO", notFound: false, country: "China", cashUsd: 12_500_000, cashMonthsLeft: 9, cashFlowPositive: false, instOwnPct: 3.2, floatShares: 14_740_000 });
    const profiles = w.to("api.dilutiontracker.com").filter((call) => call.url.includes("/company/profile/"));
    expect(profiles.map((call) => call.url.split("/").pop())).toEqual(["WETO", "NEXT"]); // "BRK B" is the page's
    expect(profiles[1].at - profiles[0].at).toBe(500);
    expect(w.to("api.dilutiontracker.com").every((call) => call.headers["x-api-key"] === DT_KEY)).toBe(true);
    // Still listed (say the float couldn't be saved): done today, not asked again.
    w.clock.now += 6 * 60_000;
    expect(await w.run()).toMatchObject({ facts: 0 });
    expect(w.to("api.dilutiontracker.com").filter((call) => call.url.includes("/company/profile/"))).toHaveLength(2);
    expect(`${w.lines.join("\n")}${JSON.stringify([...w.store.rows.values()])}`).not.toContain(DT_KEY);
  });
  it("a ticker listed again for stale cash but already done today is skipped: one read a day at most", async () => {
    const w = world({ needs: ["JUNS", "NEXT"] });
    w.lists.needs[0].fields = ["cash"];
    await w.store.saveWork(DAY, "facts", "JUNS", { tries: 1, nextTryAt: null, lastTriedAt: OPEN - 3 * 3_600_000, done: true });
    expect(await w.run()).toMatchObject({ ran: true, facts: 1 });
    expect(w.saved.facts.map((f) => f.ticker)).toEqual(["NEXT"]);
    expect(w.to("api.dilutiontracker.com").some((call) => call.url.endsWith("/JUNS"))).toBe(false);
  });
  it("a failed try waits 5, 10, 20 minutes, then the ticker is left until tomorrow (the page's fallback)", async () => {
    const w = world({ needs: ["ODDS"] });
    w.dt.ODDS = 418; // an answer that isn't a pause
    const asked = () => w.to("api.dilutiontracker.com").length;
    const waits = [0, 5, 10, 20];
    for (let i = 0; i < waits.length; i++) {
      if (i) {
        w.clock.now += waits[i] * 60_000 - 1_000;
        await w.run();
        expect(asked()).toBe(i); // a second too early: not asked
        w.clock.now += 1_000;
      }
      await w.run();
      expect(asked()).toBe(i + 1);
    }
    w.clock.now += 3 * 3_600_000;
    await w.run();
    expect(asked()).toBe(4);
    expect(w.saved.facts).toEqual([]);
    const owns = await serverHandOver(w.store, DAY, w.clock.now, ENV);
    expect([...(owns?.gaveUp ?? [])]).toEqual(["ODDS"]);
  });
  it("a refused key pauses the API 30 minutes and a busy answer 3, across runs", async () => {
    for (const [status, minutes] of [[401, 30], [429, 3], [503, 3]] as const) {
      const w = world({ needs: ["WETO", "NEXT"] });
      w.dt.WETO = status;
      await w.run();
      expect(w.to("api.dilutiontracker.com")).toHaveLength(1); // NEXT isn't asked after the refusal
      expect(w.store.peek.dtPausedUntil).toBe(OPEN + minutes * 60_000);
      w.dt.WETO = "ok";
      w.clock.now = OPEN + minutes * 60_000 - 1_000;
      await w.run();
      expect(w.to("api.dilutiontracker.com")).toHaveLength(1);
      w.clock.now = OPEN + minutes * 60_000;
      await w.run();
      expect(w.saved.facts.map((f) => f.ticker)).toContain("NEXT");
    }
  });
  it("stops starting tickers at its share of the run and picks up next minute", async () => {
    const w = world({ needs: Array.from({ length: 80 }, (_, i) => `T${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))}`) });
    const first = await w.run();
    expect(first.facts).toBeGreaterThan(10);
    expect(first.facts).toBeLessThan(80);
    w.clock.now += 60_000;
    const second = await w.run();
    expect((first.facts ?? 0) + (second.facts ?? 0)).toBe(80);
    expect(new Set(w.saved.facts.map((f) => f.ticker)).size).toBe(80);
  });
});

describe("TradeZero borrow cost on the server (#664)", () => {
  const ALLOWED = [/^GET \/v1\/api\/accounts\/TESTACCT1\/is-easy-to-borrow\/symbol\/[A-Z.]+$/, /^POST \/v1\/api\/accounts\/locates\/quote$/, /^GET \/v1\/api\/accounts\/TESTACCT1\/locates\/history$/];
  const tzPaths = (w: ReturnType<typeof world>) => w.to("webapi.tradezero.com").map((call) => `${call.method} ${new URL(call.url).pathname}`);

  it("checks each ticker once, writing it to the database BEFORE anything is asked, and only ever asks", async () => {
    const w = world({ borrow: ["ABCD", "EASY"] });
    w.tz.etb.EASY = true;
    const claimedFirst: boolean[] = [];
    w.onRequest.push((url) => {
      if (!url.includes("webapi.tradezero.com")) return;
      const symbol = /symbol\/([A-Z]+)$/.exec(url)?.[1];
      if (symbol) claimedFirst.push(w.store.rows.has(`${DAY}|borrow|${symbol}`));
    });
    expect(await w.run()).toMatchObject({ ran: true, borrow: 2 });
    expect(claimedFirst).toEqual([true, true]);
    expect(w.saved.borrow).toEqual([
      { ticker: "ABCD", status: "offered", etb: false, pricePerShare: 0.04, locateType: "Locate" },
      { ticker: "EASY", status: "etb", etb: true, pricePerShare: null, locateType: null },
    ]);
    for (const path of tzPaths(w)) expect(ALLOWED.some((re) => re.test(path)), path).toBe(true);
    expect(tzPaths(w).join("\n")).not.toMatch(/accept|cancel|order|sell|buy/i);
    // At most one request a second, and none before the pause for the run before this one.
    const at = w.to("webapi.tradezero.com").map((call) => call.at);
    expect(at[0] - OPEN).toBeGreaterThanOrEqual(2_000);
    for (let i = 1; i < at.length; i++) expect(at[i] - at[i - 1]).toBeGreaterThanOrEqual(1_000);
    expect(JSON.stringify([...w.store.rows.values()]) + w.lines.join("\n")).not.toMatch(/synthetic-secret|synthetic-key-id|TESTACCT1/);
  });
  it("never asks again that day: not on a later run, a later listing, or after a run was cut short", async () => {
    const w = world({ borrow: ["ABCD"] });
    await w.run();
    const asked = w.to("webapi.tradezero.com").length;
    w.clock.now += 60_000;
    await w.run(); // the chat still lists it (say its save hasn't shown yet)
    expect(w.to("webapi.tradezero.com")).toHaveLength(asked);
    // A run died after claiming CUTT and before its answer: an error for the day, TradeZero not asked.
    await w.store.claim(DAY, "borrow", "CUTT");
    w.lists.borrow.push({ ticker: "CUTT" });
    w.clock.now += 60_000;
    await w.run();
    expect(w.to("webapi.tradezero.com")).toHaveLength(asked);
    expect(w.saved.borrow.at(-1)).toEqual({ ticker: "CUTT", status: "error", etb: null, pricePerShare: null, locateType: null });
    expect(w.store.rows.get(`${DAY}|borrow|CUTT`)).toMatchObject({ posted: true });
    w.clock.now += 60_000;
    await w.run();
    expect(w.saved.borrow.filter((b) => b.ticker === "CUTT")).toHaveLength(1);
  });
  it("a result the table didn't save is saved again next run without asking TradeZero", async () => {
    const w = world({ borrow: ["ABCD"] });
    let refuse = true;
    const run = () =>
      runGainersLookup({
        store: w.store,
        lists: async () => w.lists,
        saveFacts: async () => true,
        saveBorrow: async (_day, b) => (refuse ? false : (w.saved.borrow.push(b), true)),
        saveIb: async () => 0,
        ibFor: async () => new Map(),
        ftpGet: async () => Buffer.from(""),
        fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
          w.calls.push({ method: init?.method ?? "GET", url: String(input), at: w.clock.now, headers: {} });
          return new Response(JSON.stringify({ isEasyToBorrow: true }), { status: 200 });
        }) as typeof globalThis.fetch,
        now: () => w.clock.now,
        sleep: async (ms) => void (w.clock.now += ms),
        say: (line) => w.lines.push(line),
        env: ENV,
      });
    await run();
    expect(w.calls).toHaveLength(1);
    expect(w.saved.borrow).toEqual([]);
    refuse = false;
    w.clock.now += 60_000;
    await run();
    expect(w.calls).toHaveLength(1);
    expect(w.saved.borrow).toEqual([{ ticker: "ABCD", status: "etb", etb: true, pricePerShare: null, locateType: null }]);
  });
  it("#480: a 429 on a quote ends TradeZero for the day; the rest are saved as the daily limit, unasked", async () => {
    const w = world({ borrow: ["AAAA", "BBBB", "CCCC"] });
    w.tz.quote = { status: 429 };
    await w.run();
    expect(tzPaths(w)).toEqual(["GET /v1/api/accounts/TESTACCT1/is-easy-to-borrow/symbol/AAAA", "POST /v1/api/accounts/locates/quote"]);
    expect(w.saved.borrow.map((b) => [b.ticker, b.status])).toEqual([["AAAA", "limit"], ["BBBB", "limit"], ["CCCC", "limit"]]);
    w.tz.quote = { body: {} };
    w.lists.borrow.push({ ticker: "DDDD" });
    w.clock.now += 60_000;
    await w.run();
    expect(tzPaths(w)).toHaveLength(2);
    expect(w.saved.borrow.at(-1)).toMatchObject({ ticker: "DDDD", status: "limit" });
  });
  it("#480: asks TradeZero nothing when the table already shows the daily limit (say the desktop reached it)", async () => {
    const w = world({ borrow: ["AAAA"] });
    w.lists.borrowLimitReached = true;
    await w.run();
    expect(w.to("webapi.tradezero.com")).toEqual([]);
    expect(w.saved.borrow).toEqual([{ ticker: "AAAA", status: "limit", etb: null, pricePerShare: null, locateType: null }]);
  });
  it("asks TradeZero nothing when today's list can't be written", async () => {
    const w = world({ borrow: ["AAAA"] });
    w.store.claim = async () => {
      throw new Error("today's list can't be written");
    };
    await w.run();
    expect(w.to("webapi.tradezero.com")).toEqual([]);
    expect(w.saved.borrow).toEqual([]);
  });
  it("starts no new check after the run's 45 seconds", async () => {
    const w = world({ borrow: Array.from({ length: 40 }, (_, i) => `B${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))}`) });
    const first = await w.run();
    expect(first.borrow).toBeGreaterThan(2);
    expect(first.borrow).toBeLessThan(40);
    expect(w.clock.now - OPEN).toBeLessThan(60_000);
  });
  it("the server's code holds no TradeZero address of its own", () => {
    for (const file of ["lib/gainersLookupServer.ts", "lib/gainersLookupStore.ts", "lib/chatGainersLookup.ts", "lib/gainersIbFtp.ts", "app/api/cron/gainers-lookup/route.ts", "scripts/gainers-lookup/rounds.mjs"])
      expect(readFileSync(file, "utf8"), file).not.toMatch(/locates\/|webapi\.tradezero|TZ-API|\/v1\/api/i);
  });
});

describe("Interactive Brokers' file on the server (#664)", () => {
  it("downloads the file only when IB wrote a new one or a ticker has no row from it, every 5 minutes", async () => {
    const w = world({ tickers: ["ABCD", "NONE"] });
    expect(await w.run()).toMatchObject({ ib: 2 });
    expect(w.ib.gets).toEqual(["usa.txt.md5", "usa.txt"]);
    expect(w.saved.ib[0].rows).toEqual([
      { ticker: "ABCD", feePct: 12.25, rebatePct: 1.5, available: 70000, availableMore: false },
      { ticker: "NONE", feePct: null, rebatePct: null, available: 0, availableMore: false },
    ]);
    w.clock.now += 60_000;
    await w.run();
    expect(w.ib.gets).toHaveLength(2); // within 5 minutes: IB isn't asked
    w.clock.now += 5 * 60_000;
    await w.run();
    expect(w.ib.gets).toEqual(["usa.txt.md5", "usa.txt", "usa.txt.md5"]); // the same file: only its MD5
    w.lists.tickers.push("LATE");
    w.clock.now += 5 * 60_000;
    expect(await w.run()).toMatchObject({ ib: 1 }); // a new ticker: the file again, and only its row
    expect(w.saved.ib.at(-1)?.rows.map((row) => row.ticker)).toEqual(["LATE"]);
    w.ib.file = ibFile("2026.11.06|09:57:10", ["ABCD|USD|A CO|1|X|1.5|14|50000|F|"]);
    w.clock.now += 5 * 60_000;
    expect(await w.run()).toMatchObject({ ib: 3 });
  });
  it("a failed download is one line and waits 5 minutes", async () => {
    const w = world({ tickers: ["ABCD"] });
    w.ib.fails = true;
    expect(await w.run()).toMatchObject({ ran: true, ib: 0 });
    w.clock.now += 60_000;
    await w.run();
    expect(w.ib.gets).toEqual(["usa.txt.md5"]);
    expect(w.lines.filter((line) => line.startsWith("IB:"))).toHaveLength(1);
  });
});

describe("TradeZero belongs to the job or the desktop for a whole day, never both (#664)", () => {
  const FOUR = Date.parse("2026-11-06T09:00:00Z"); // 4 AM in New York
  const fresh = (over: { borrow?: string[] } = {}) => {
    const w = world({ borrow: over.borrow ?? ["ABCD"] });
    w.store.peek.borrowServerDay = null;
    w.store.peek.lastRunAt = Date.parse("2026-11-06T00:59:00Z"); // last evening
    return w;
  };
  it("the job takes a day only in the first 5 minutes after 4 AM New York time", async () => {
    const w = fresh();
    w.clock.now = FOUR + BORROW_CLAIM_MS - 1_000;
    expect(await w.run()).toMatchObject({ borrow: 1 });
    expect(w.store.peek.borrowServerDay).toBe(DAY);
  });
  it("switched on later in the day, it asks TradeZero nothing until the next morning", async () => {
    const w = fresh();
    for (const at of [FOUR + BORROW_CLAIM_MS, OPEN, OPEN + 60_000]) {
      w.clock.now = at;
      expect(await w.run()).toMatchObject({ ran: true, borrow: 0 });
    }
    expect(w.to("webapi.tradezero.com")).toEqual([]);
    expect(w.saved.borrow).toEqual([]);
    expect(w.store.peek.borrowServerDay).toBeNull();
    // Facts and IB don't wait for the morning.
    expect(w.ib.gets.length).toBeGreaterThan(0);
  });
  it("asks TradeZero nothing more on a day that was handed back to the desktop", async () => {
    const w = world({ borrow: ["ABCD"] });
    w.store.peek.borrowDesktopDay = DAY;
    expect(await w.run()).toMatchObject({ ran: true, borrow: 0 });
    expect(w.to("webapi.tradezero.com")).toEqual([]);
    // A new day at 4 AM is the job's again.
    w.clock.now = Date.parse("2026-11-09T09:01:00Z");
    expect(await w.run()).toMatchObject({ borrow: 1 });
    expect(w.store.peek.borrowServerDay).toBe("2026-11-09");
  });
  it("coming back after more than 10 minutes away, it gives the day up itself and asks nothing", async () => {
    const w = world({ borrow: ["ABCD"] });
    w.store.peek.lastRunAt = OPEN - SERVER_ALIVE_MS - 1_000;
    expect(await w.run()).toMatchObject({ ran: true, borrow: 0 });
    expect(w.store.peek.borrowDesktopDay).toBe(DAY);
    w.clock.now += 60_000;
    await w.run();
    expect(w.to("webapi.tradezero.com")).toEqual([]);
  });
  it("still saves a result an earlier run couldn't, without asking TradeZero, on a day that isn't its own", async () => {
    const w = world({ borrow: ["ABCD", "CUTT"] });
    await w.store.claim(DAY, "borrow", "CUTT");
    w.store.peek.borrowDesktopDay = DAY;
    await w.run();
    expect(w.to("webapi.tradezero.com")).toEqual([]);
    expect(w.saved.borrow).toEqual([{ ticker: "CUTT", status: "error", etb: null, pricePerShare: null, locateType: null }]);
  });
  it("asks TradeZero nothing when the day can't be written down", async () => {
    const w = fresh();
    w.clock.now = FOUR + 60_000;
    w.store.claimBorrowDay = async () => {
      throw new Error("the lookup state can't be saved");
    };
    expect(await w.run()).toMatchObject({ ran: true, borrow: 0 });
    expect(w.to("webapi.tradezero.com")).toEqual([]);
  });
});

describe("the hand-over to the desktop program (#664)", () => {
  const FOUR = Date.parse("2026-11-06T09:00:00Z");
  const work = (ticker: string, tries: number, done = false): LookupWork => ({ kind: "facts", ticker, tries, nextTryAt: null, lastTriedAt: null, done, result: null, posted: false });
  const running = () => {
    const store = fakeStore();
    Object.assign(store.peek, { lastRunAt: OPEN - 60_000, ibOkAt: OPEN - 60_000, borrowServerDay: DAY });
    return store;
  };
  const parts = async (store: LookupStore, now = OPEN, env: Record<string, string | undefined> = ENV) => {
    const hand = await serverHandOver(store, DAY, now, env);
    return hand && { facts: hand.facts, borrow: hand.borrow, ib: hand.ib };
  };
  it("the server has the work only while its job is on and running", async () => {
    const store = running();
    expect(await serverHandOver(store, DAY, OPEN, {})).toBeNull(); // the switch is off: nothing is even read
    expect(await parts(store)).toEqual({ facts: true, borrow: true, ib: true });
    expect(await parts(store, OPEN, { GAINERS_LOOKUP_ON_SERVER: "1" })).toEqual({ facts: false, borrow: false, ib: true });
    // Outside the job's hours nothing is handed over.
    expect(await parts(store, Date.parse("2026-11-07T01:00:00Z"))).toEqual({ facts: false, borrow: false, ib: false });
    // ...and with the server's TradeZero key set no borrow check is listed then (a desktop clock a
    // little ahead can't start on the list just before 4 AM); without the key the desktop's list is whole.
    for (const at of ["2026-11-06T08:59:59Z", "2026-11-07T01:00:00Z", "2026-11-07T15:00:00Z"]) {
      expect((await serverHandOver(store, DAY, Date.parse(at), ENV))?.claimed).toBeNull();
      expect((await serverHandOver(store, DAY, Date.parse(at), { GAINERS_LOOKUP_ON_SERVER: "1", GAINERS_DT_API_KEY: DT_KEY }))?.claimed).toEqual(new Set());
    }
    // The job stopped running: everything goes back.
    store.peek.lastRunAt = OPEN - SERVER_ALIVE_MS - 1;
    expect(await parts(store)).toEqual({ facts: false, borrow: false, ib: false });
  });
  it("the first minutes after 4 AM New York time count as running, so both never start the day at once", async () => {
    const store = fakeStore();
    store.peek.lastRunAt = Date.parse("2026-11-06T00:59:00Z"); // last evening; today's first run is late
    expect(await parts(store, FOUR + 5 * 60_000)).toEqual({ facts: true, borrow: true, ib: true });
    expect(await parts(store, FOUR + SERVER_ALIVE_MS)).toEqual({ facts: false, borrow: false, ib: false });
    expect(store.peek.borrowDesktopDay).toBeNull(); // the job never took today, so nothing to hand back
  });
  it("1: facts go back to the desktop while the job's DilutionTracker API is paused", async () => {
    const store = running();
    store.peek.dtPausedUntil = OPEN + 1;
    expect(await parts(store)).toEqual({ facts: false, borrow: true, ib: true });
    store.peek.dtPausedUntil = OPEN;
    expect(await parts(store)).toEqual({ facts: true, borrow: true, ib: true });
  });
  it("1: a refused key on the server hands facts back for as long as the pause runs", async () => {
    const w = world({ needs: ["WETO", "NEXT"] });
    w.dt.WETO = 401;
    await w.run();
    expect((await serverHandOver(w.store, DAY, w.clock.now, ENV))?.facts).toBe(false);
    expect((await serverHandOver(w.store, DAY, OPEN + 30 * 60_000 - 1, ENV))?.facts).toBe(false);
  });
  it("2: the IB rows go back to the desktop when IB hasn't answered the job for 15 minutes", async () => {
    const store = running();
    store.peek.ibOkAt = OPEN - IB_ALIVE_MS;
    expect(await parts(store)).toEqual({ facts: true, borrow: true, ib: true });
    store.peek.ibOkAt = OPEN - IB_ALIVE_MS - 1;
    expect(await parts(store)).toEqual({ facts: true, borrow: true, ib: false });
    store.peek.ibOkAt = null; // switched on a moment ago: the desktop keeps IB until the job's first read
    expect(await parts(store)).toEqual({ facts: true, borrow: true, ib: false });
    // The first 15 minutes of the day count as answering.
    Object.assign(store.peek, { lastRunAt: FOUR + 13 * 60_000, ibOkAt: Date.parse("2026-11-06T00:59:00Z") });
    expect((await parts(store, FOUR + 14 * 60_000))?.ib).toBe(true);
    Object.assign(store.peek, { lastRunAt: FOUR + 15 * 60_000 });
    expect((await parts(store, FOUR + IB_ALIVE_MS))?.ib).toBe(false);
  });
  it("2: the job notes an answer from IB (a file read, or its MD5 unchanged), never a failure", async () => {
    const w = world({ tickers: ["ABCD"] });
    await w.run();
    expect(w.store.peek.ibOkAt).toBe(w.clock.now);
    w.clock.now += 5 * 60_000;
    await w.run(); // the same file: only the MD5, still an answer
    expect(w.store.peek.ibOkAt).toBe(w.clock.now);
    const ok = w.clock.now;
    w.ib.fails = true;
    for (let i = 0; i < 4; i++) {
      w.clock.now += 5 * 60_000;
      await w.run();
    }
    expect(w.store.peek.ibOkAt).toBe(ok);
    expect((await serverHandOver(w.store, DAY, w.clock.now, ENV))?.ib).toBe(false);
    w.ib.fails = false;
    w.clock.now += 5 * 60_000;
    await w.run();
    expect((await serverHandOver(w.store, DAY, w.clock.now, ENV))?.ib).toBe(true);
  });
  it("2: with no ticker in today's table yet the job still asks IB for the MD5 (only), to know it answers", async () => {
    const w = world();
    await w.run();
    expect(w.ib.gets).toEqual(["usa.txt.md5"]);
    expect(w.store.peek.ibOkAt).toBe(w.clock.now);
    expect(w.saved.ib).toEqual([]);
  });
  it("3a: a ticker the job wrote down for a TradeZero check is never the desktop's, whoever has the rest", async () => {
    const store = running();
    await store.claim(DAY, "borrow", "CUTT"); // claimed, then the run died
    await store.saveWork(DAY, "borrow", "DONE", { result: { status: "etb" }, posted: true, done: true });
    await store.saveWork(DAY, "facts", "FACT", { tries: 1 });
    for (const lastRunAt of [OPEN - 60_000, OPEN - 3_600_000]) {
      store.peek.lastRunAt = lastRunAt;
      expect([...((await serverHandOver(store, DAY, OPEN, ENV))?.claimed ?? [])].sort()).toEqual(["CUTT", "DONE"]);
    }
    // The list can't be read: null, and the route then lists no ticker for a borrow check at all.
    store.work = async () => null;
    expect(await serverHandOver(store, DAY, OPEN, ENV)).toMatchObject({ facts: false, borrow: false, ib: false, claimed: null });
    store.work = async () => {
      throw new Error("down");
    };
    expect(await serverHandOver(store, DAY, OPEN, ENV)).toMatchObject({ borrow: false, claimed: null });
    // The same when the state row can't be read: who has TradeZero isn't known.
    const blind = running();
    blind.state = (async () => null) as unknown as typeof blind.state;
    expect(await serverHandOver(blind, DAY, OPEN, ENV)).toMatchObject({ facts: false, borrow: false, ib: false, claimed: null });
  });
  it("3b: when the job stops, TradeZero is handed back once, written down at that moment, for the rest of the day", async () => {
    const w = world({ borrow: ["ABCD", "EFGH"] });
    await w.run();
    w.lists.borrow.push({ ticker: "LATE" });
    // No run for over 10 minutes: the desktop gets TradeZero, and that is written down.
    w.clock.now += SERVER_ALIVE_MS + 5 * 60_000;
    expect(await serverHandOver(w.store, DAY, w.clock.now, ENV)).toMatchObject({ borrow: false });
    expect(w.store.peek.borrowDesktopDay).toBe(DAY);
    // The job comes back while the desktop is working through its list: it asks TradeZero nothing.
    const asked = w.to("webapi.tradezero.com").length;
    for (let i = 0; i < 3; i++) {
      w.clock.now += 60_000;
      expect(await w.run()).toMatchObject({ ran: true, borrow: 0 });
      // ...and the desktop keeps being given the list, though the job is running again.
      expect(await serverHandOver(w.store, DAY, w.clock.now, ENV)).toMatchObject({ facts: true, borrow: false });
    }
    expect(w.to("webapi.tradezero.com")).toHaveLength(asked);
    expect(w.saved.borrow.map((b) => b.ticker)).toEqual(["ABCD", "EFGH"]);
  });
  it("3b: if the job came back in the very moment of the hand-back, the desktop is given nothing", async () => {
    const store = running();
    store.peek.lastRunAt = OPEN - SERVER_ALIVE_MS - 1;
    store.handBackBorrow = async () => false; // a run took the lease since
    expect(await serverHandOver(store, DAY, OPEN, ENV)).toMatchObject({ borrow: true });
    store.handBackBorrow = async () => {
      throw new Error("the lookup state can't be saved");
    };
    expect(await serverHandOver(store, DAY, OPEN, ENV)).toMatchObject({ borrow: false, claimed: null });
  });
  it("3b: on a day the job didn't take at 4 AM (switched on mid-day), TradeZero stays the desktop's", async () => {
    const store = running();
    store.peek.borrowServerDay = "2026-11-05";
    expect(await parts(store)).toEqual({ facts: true, borrow: false, ib: true });
    expect(store.peek.borrowDesktopDay).toBeNull();
  });
  it("the page is the fallback only for tickers the API can't do", () => {
    const needs = ["WETO", "BRK B", "GAVE", "TRYS"].map((ticker) => ({ ticker, fields: ["country"] }));
    const gaveUp = new Set([work("GAVE", 4), work("TRYS", 3), work("WETO", 4, true)].filter((w) => !w.done && w.tries >= 4).map((w) => w.ticker));
    expect(pageFallbackNeeds(needs, gaveUp).map((need) => need.ticker)).toEqual(["BRK B", "GAVE"]);
  });
});

describe("the job's database store (#664)", () => {
  type Step = { table: string; op: string; args: unknown[] };
  function fakeDb(answer: { data?: unknown; error?: { code?: string; message?: string } | null }) {
    const steps: Step[] = [];
    const chain = (table: string): Record<string, unknown> => {
      const self: Record<string, unknown> = {};
      for (const op of ["insert", "upsert", "update", "select", "eq", "or", "limit"])
        self[op] = (...args: unknown[]) => {
          steps.push({ table, op, args });
          return self;
        };
      self.then = (resolve: (value: unknown) => unknown) => resolve({ data: answer.data ?? null, error: answer.error ?? null });
      return self;
    };
    return { db: { from: chain } as unknown as Parameters<typeof createLookupStore>[0], steps };
  }
  it("a second claim of a ticker (unique violation 23505) is refused as already claimed", async () => {
    const taken = fakeDb({ error: { code: "23505", message: "duplicate key value" } });
    await expect(createLookupStore(taken.db).claim(DAY, "borrow", "ABCD")).rejects.toThrow("already claimed by another run");
    expect(taken.steps[0]).toMatchObject({ table: "chat_gainers_lookup_work", op: "insert" });
    expect(taken.steps[0].args[0]).toMatchObject({ day: DAY, kind: "borrow", ticker: "ABCD" });
    await expect(createLookupStore(fakeDb({ error: { code: "42P01" } }).db).claim(DAY, "borrow", "ABCD")).rejects.toThrow("today's list can't be written");
    await expect(createLookupStore(fakeDb({}).db).claim(DAY, "borrow", "ABCD")).resolves.toBeUndefined();
  });
  it("the hand-back is one statement that only lands when no run took the lease since", async () => {
    const landed = fakeDb({ data: [{ id: true }] });
    expect(await createLookupStore(landed.db).handBackBorrow(DAY, OPEN - SERVER_ALIVE_MS)).toBe(true);
    expect(landed.steps.map((step) => step.op)).toEqual(["update", "eq", "or", "select"]);
    expect(landed.steps[0].args[0]).toMatchObject({ borrow_desktop_day: DAY });
    expect(landed.steps[2].args[0]).toBe(`last_run_at.is.null,last_run_at.lt.${new Date(OPEN - SERVER_ALIVE_MS).toISOString()}`);
    expect(await createLookupStore(fakeDb({ data: [] }).db).handBackBorrow(DAY, OPEN)).toBe(false);
    // The job takes a day only when it wasn't handed back.
    const claim = fakeDb({ data: [] });
    expect(await createLookupStore(claim.db).claimBorrowDay(DAY)).toBe(false);
    expect(claim.steps[2].args[0]).toBe(`borrow_desktop_day.is.null,borrow_desktop_day.neq.${DAY}`);
    await expect(createLookupStore(claim.db).claimBorrowDay("2026-11-06,id.eq.true")).rejects.toThrow("bad day");
  });
});

describe("IB's file over Node's own sockets (#664)", () => {
  let server: Server;
  let data: Server;
  const commands: string[] = [];
  const file = Buffer.from(ibFile("2026.11.06|09:42:10", ["ABCD|USD|A CO|1|X|1.5|12.25|70000|F|"]));
  let epsv = true;
  beforeEach(async () => {
    commands.length = 0;
    let waitingData: ((socket: Socket) => void) | null = null;
    data = createServer((socket) => {
      socket.on("error", () => {});
      waitingData?.(socket);
    });
    await new Promise<void>((resolve) => data.listen(0, "127.0.0.1", resolve));
    const dataPort = (data.address() as { port: number }).port;
    server = createServer((socket) => {
      // The reader hangs up when it has what it needs; that is not an error here.
      socket.on("error", () => {});
      socket.setEncoding("latin1");
      socket.write("220-IB short stock\r\n220 ready\r\n");
      socket.on("data", (chunk: string) => {
        for (const line of chunk.split("\r\n").filter(Boolean)) {
          commands.push(line);
          const [verb, arg] = line.split(" ");
          if (verb === "USER") socket.write("331 password please\r\n");
          else if (verb === "PASS") socket.write("230 hello\r\n");
          else if (verb === "TYPE") socket.write("200 binary\r\n");
          else if (verb === "EPSV") socket.write(epsv ? `229 Entering Extended Passive Mode (|||${dataPort}|)\r\n` : "500 no\r\n");
          else if (verb === "PASV") socket.write(`227 Entering Passive Mode (10,9,8,7,${dataPort >> 8},${dataPort & 255})\r\n`);
          else if (verb === "RETR") {
            if (arg !== "usa.txt") socket.write("550 no such file\r\n");
            else {
              waitingData = (peer) => {
                peer.end(file);
                socket.write("226 done\r\n");
              };
              socket.write("150 here it comes\r\n");
            }
          } else if (verb === "QUIT") socket.end("221 bye\r\n");
          else socket.write("502 no\r\n");
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  });
  afterEach(() => {
    server.close();
    data.close();
    vi.useRealTimers();
  });
  const at = () => ({ host: "127.0.0.1", port: (server.address() as { port: number }).port, timeout: 5 });

  it("signs in as IB's public user, reads one file in passive mode and only ever reads", async () => {
    expect((await ftpGetNode("usa.txt", at())).equals(file)).toBe(true);
    await vi.waitFor(() => expect(commands).toEqual(["USER shortstock", "PASS ", "TYPE I", "EPSV", "RETR usa.txt", "QUIT"]));
    epsv = false;
    commands.length = 0;
    expect((await ftpGetNode("usa.txt", at())).equals(file)).toBe(true); // the data goes to the same host, not the one PASV names
    await vi.waitFor(() => expect(commands).toEqual(["USER shortstock", "PASS ", "TYPE I", "EPSV", "PASV", "RETR usa.txt", "QUIT"]));
    epsv = true;
  });
  it("fails cleanly on a missing file, a file that is too big and a bad name", async () => {
    await expect(ftpGetNode("other.txt", at())).rejects.toThrow("IB download of other.txt failed: the server answered 550");
    await expect(ftpGetNode("usa.txt", { ...at(), maxBytes: 10 })).rejects.toThrow("too big");
    await expect(ftpGetNode("../etc/passwd", at())).rejects.toThrow("bad IB file name");
    await expect(ftpGetNode("usa.txt; DELE usa.txt", at())).rejects.toThrow("bad IB file name");
  });
});
