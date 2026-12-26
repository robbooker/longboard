import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { ChatAuthResult } from "@/lib/chatAuth";
import { GAINERS_TABLE_SHARE_MS, resetGainersTableShare } from "@/lib/chatGainersTableShared";

const NOW = Date.parse("2026-11-06T15:00:00Z");
const row = (ticker: string, extra: Record<string, unknown> = {}) => ({
  ticker,
  last_alert_at: "2026-11-06T14:30:00+00:00",
  alerts: 2,
  country: null,
  country_checked_at: null,
  cash_usd: null,
  cash_months_left: null,
  cash_flow_positive: false,
  cash_checked_at: null,
  inst_own_pct: null,
  inst_own_checked_at: null,
  not_found: false,
  checked_at: null,
  ...extra,
});
const fresh = "2026-11-01T12:00:00Z";
let rows = [
  row("NEWT"),
  row("SEED", { country: "China", country_checked_at: fresh, checked_at: fresh }),
  row("DONE", { country: "U.S.", country_checked_at: fresh, cash_usd: "31500000", cash_months_left: "304.7", cash_checked_at: fresh, inst_own_pct: "12.5", inst_own_checked_at: fresh, float_shares: "16460000", float_checked_at: fresh }),
  row("OLDC", { country: "U.S.", country_checked_at: fresh, cash_checked_at: "2026-10-01T12:00:00Z", inst_own_checked_at: fresh }),
  row("GONE", { not_found: true, checked_at: "2026-11-06T13:00:00Z" }),
  row("GONE2", { not_found: true, checked_at: "2026-11-06T08:00:00Z" }),
];
// #373: today's borrow checks. NEWT and SEED have none yet; DONE was checked 20 minutes ago and is
// still alerting (30 minutes ago); OLDC was checked 5 minutes ago; GONE errored 6 minutes ago.
const borrowRows = [
  { ticker: "DONE", status: "offered", etb: false, price_per_share: "0.0400", locate_type: "PreBorrow", checked_at: "2026-11-06T14:40:00+00:00", attempted_at: "2026-11-06T14:40:00+00:00" },
  { ticker: "OLDC", status: "etb", etb: true, price_per_share: null, locate_type: null, checked_at: "2026-11-06T14:55:00+00:00", attempted_at: "2026-11-06T14:55:00+00:00" },
  { ticker: "GONE", status: "error", etb: null, price_per_share: null, locate_type: null, checked_at: null, attempted_at: "2026-11-06T14:54:00+00:00" },
  { ticker: "GONE2", status: "none", etb: false, price_per_share: null, locate_type: null, checked_at: "2026-11-06T14:59:00+00:00", attempted_at: "2026-11-06T14:59:00+00:00" },
];
// #376: Interactive Brokers' latest rate for DONE (none to lend at OLDC).
const ibRows = [
  { ticker: "DONE", fee_pct: "1390.3435", rebate_pct: "-1386.4635", available: "70000", available_more: false, file_time: "2026-11-06T14:42:10+00:00", updated_at: "2026-11-06T14:45:00+00:00" },
  { ticker: "OLDC", fee_pct: null, rebate_pct: null, available: "0", available_more: false, file_time: "2026-11-06T14:42:10+00:00", updated_at: "2026-11-06T14:45:00+00:00" },
];
let borrowFails = false;
let ibFails = false;
let newsFails = false;
// #436: what post_chat_gainers_alert_news answers (null: the function isn't there yet).
let alertNews: { data: unknown; error: unknown } = { data: null, error: { message: "function does not exist" } };
// #466: save_chat_gainers_float before the migration is applied.
let floatFails = false;
const rpc = vi.fn(async (name: string, args?: Record<string, unknown>) => {
  if (name === "post_chat_gainers_alert_news") return alertNews;
  if (name === "save_chat_gainers_float") return floatFails ? { data: null, error: { message: "function does not exist" } } : { data: null, error: null };
  if (name === "chat_gainers_news_checked")
    return newsFails ? { data: null, error: { message: "function does not exist" } } : { data: [{ ticker: "DONE" }, { ticker: "GONE" }], error: null };
  if (name === "save_chat_gainers_news") return { data: (args?.p_items as unknown[]).length, error: null };
  if (name === "chat_gainers_ib_for")
    return ibFails ? { data: null, error: { message: "function does not exist" } } : { data: ibRows, error: null };
  if (name === "save_chat_gainers_ib") return { data: (args?.p_rows as unknown[]).length, error: null };
  if (name === "chat_gainers_borrow_day")
    return borrowFails ? { data: null, error: { message: "relation does not exist" } } : { data: borrowRows, error: null };
  return name === "chat_gainers_table" ? { data: rows, error: null } : { data: null, error: null };
});
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: () => ({ rpc }) }));
// #664: what the server job keeps in the database (null: the real store, which this rpc-only stand-in
// can't serve, as before the migration is applied).
let serverStore: { state: () => Promise<unknown>; work: () => Promise<unknown>; handBackBorrow: (day: string, since: number | null) => Promise<boolean> } | null = null;
vi.mock("@/lib/gainersLookupStore", async (original) => {
  const real = await original<typeof import("@/lib/gainersLookupStore")>();
  return { ...real, createLookupStore: (db: Parameters<typeof real.createLookupStore>[0]) => serverStore ?? real.createLookupStore(db) };
});
const publishRoomEventAfterResponse = vi.fn();
vi.mock("@/lib/chatRealtimePublish", () => ({ publishRoomEventAfterResponse: (...args: unknown[]) => publishRoomEventAfterResponse(...args) }));
let auth: ChatAuthResult = { ok: false, status: 401, error: "unauthenticated" };
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: async () => auth }));
// #372: the table route's snapshot, never the real Polygon here.
// #433: and yesterday's close from that same snapshot (PREV has the tickers Polygon answered for).
const PREV: Record<string, number> = { FOSL: 8.06, BMGL: 5.4, ALGS: 3.95, FADE: 10, BOTH: 5.4 };
const gainersSnapshots = vi.fn(async (tickers: string[]) => new Map(tickers.map((t) => [t, { quote: t === "DONE" ? { price: 2.5, changePct: 52.3, volume: 1_200_000 } : null, prevClose: PREV[t] ?? null }])));
vi.mock("@/lib/marketQuotes", () => ({ gainersSnapshots: (tickers: string[]) => gainersSnapshots(tickers) }));
// #442: shares outstanding from Polygon's ticker details, never the real Polygon here.
const gainersShares = vi.fn(async (tickers: string[]) => new Map(tickers.map((t) => [t, t === "DONE" ? 4_960_000 : null])));
vi.mock("@/lib/marketShares", () => ({ gainersShares: (tickers: string[]) => gainersShares(tickers) }));
// #458: Short Check's overseas answer, never the real feed here: DONE operates overseas.
const DONE_NEXUS = { countries: ["Taiwan"], reason: "Filings tie operations to Taiwan.", evidenceUrl: "https://www.sec.gov/x", asOf: "2026-11-10" };
const gainersNexus = vi.fn(async (tickers: string[]) => new Map(tickers.filter((t) => t === "DONE").map((t) => [t, DONE_NEXUS])));
vi.mock("@/lib/chatGainersNexus", () => ({ gainersNexus: (tickers: string[]) => gainersNexus(tickers) }));

const TOKEN = "l".repeat(40);
const good = { ticker: "NEWT", notFound: false, country: "U.S.", cashUsd: 31_500_000, cashMonthsLeft: 304.7, cashFlowPositive: false, instOwnPct: 12.5 };
const post = (body: unknown, token: string | null = TOKEN, type = "application/json") =>
  new NextRequest("http://x/api/chat/gainers/facts", {
    method: "POST",
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": type },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const get = (token: string | null = TOKEN, query = "") =>
  new NextRequest(`http://x/api/chat/gainers/facts${query}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });

describe("/api/chat/gainers/facts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    borrowFails = false;
    newsFails = false;
    floatFails = false;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    process.env.CHAT_GAINERS_LOOKUP_TOKEN = TOKEN;
  });
  afterEach(() => {
    vi.useRealTimers();
    delete process.env.CHAT_GAINERS_LOOKUP_TOKEN;
  });
  it("fails closed when the token isn't set or is short", async () => {
    const { GET, POST } = await import("@/app/api/chat/gainers/facts/route");
    delete process.env.CHAT_GAINERS_LOOKUP_TOKEN;
    expect((await GET(get())).status).toBe(503);
    expect((await POST(post(good))).status).toBe(503);
    process.env.CHAT_GAINERS_LOOKUP_TOKEN = "short";
    expect((await POST(post(good, "short"))).status).toBe(503);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("refuses a wrong or missing token, and other tokens", async () => {
    const { GET, POST } = await import("@/app/api/chat/gainers/facts/route");
    process.env.CHAT_GAINERS_DAILY_TOKEN = "d".repeat(40);
    expect((await POST(post(good, "x".repeat(40)))).status).toBe(401);
    expect((await POST(post(good, "d".repeat(40)))).status).toBe(401);
    expect((await POST(post(good, null))).status).toBe(401);
    expect((await GET(get(null))).status).toBe(401);
    expect((await GET(get("x".repeat(40)))).status).toBe(401);
    delete process.env.CHAT_GAINERS_DAILY_TOKEN;
    expect(rpc).not.toHaveBeenCalled();
  });
  it("refuses bad bodies", async () => {
    const { POST } = await import("@/app/api/chat/gainers/facts/route");
    expect((await POST(post(good, TOKEN, "text/plain"))).status).toBe(415);
    expect((await POST(post("{"))).status).toBe(400);
    expect((await POST(post({ ...good, ticker: "lower" }))).status).toBe(400);
    expect((await POST(post({ ...good, cashUsd: -1 }))).status).toBe(400);
    expect((await POST(post({ ...good, extra: 1 }))).status).toBe(400);
    const { instOwnPct, ...missing } = good;
    void instOwnPct;
    expect((await POST(post(missing))).status).toBe(400);
    expect((await POST(post("x".repeat(40_000)))).status).toBe(413);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("saves one lookup", async () => {
    const { POST } = await import("@/app/api/chat/gainers/facts/route");
    const response = await POST(post(good));
    expect(await response.json()).toEqual({ saved: true, ticker: "NEWT" });
    expect(rpc).toHaveBeenCalledWith("save_chat_gainers_facts", {
      p_ticker: "NEWT",
      p_country: "U.S.",
      p_cash_usd: 31_500_000,
      p_cash_months_left: 304.7,
      p_cash_flow_positive: false,
      p_inst_own_pct: 12.5,
      p_not_found: false,
    });
    await POST(post({ ...good, ticker: "ZZZQ", notFound: true }));
    expect(rpc).toHaveBeenLastCalledWith("save_chat_gainers_facts", expect.objectContaining({ p_ticker: "ZZZQ", p_not_found: true, p_country: null, p_cash_usd: null }));
  });
  it("saves the float a lookup read, after the facts (#466)", async () => {
    const { POST } = await import("@/app/api/chat/gainers/facts/route");
    expect(await (await POST(post({ ...good, floatShares: 550_000 }))).json()).toEqual({ saved: true, ticker: "NEWT", float: "saved" });
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(["save_chat_gainers_facts", "save_chat_gainers_float"]);
    // The facts call is as before: the float goes in its own call.
    expect(rpc.mock.calls[0][1]).not.toHaveProperty("p_float_shares");
    expect(rpc).toHaveBeenLastCalledWith("save_chat_gainers_float", { p_ticker: "NEWT", p_float_shares: 550_000 });
    await POST(post({ ...good, floatShares: null }));
    expect(rpc).toHaveBeenLastCalledWith("save_chat_gainers_float", { p_ticker: "NEWT", p_float_shares: null });
    // Before the migration: the facts are still saved.
    floatFails = true;
    const before = await POST(post({ ...good, floatShares: 550_000 }));
    expect(before.status).toBe(200);
    expect(await before.json()).toEqual({ saved: true, ticker: "NEWT", float: "unavailable" });
    // A lookup from before the float, and a ticker DilutionTracker doesn't know: no float call.
    rpc.mockClear();
    await POST(post(good));
    await POST(post({ ...good, notFound: true, floatShares: 5 }));
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(["save_chat_gainers_facts", "save_chat_gainers_facts"]);
    expect((await POST(post({ ...good, floatShares: -1 }))).status).toBe(400);
    expect((await POST(post({ ...good, floatShares: "550K" }))).status).toBe(400);
  });
  it("lists a float only for a lookup that reads it, once the columns exist (#466)", async () => {
    const { GET } = await import("@/app/api/chat/gainers/facts/route");
    // These rows have no float columns (before the migration): nothing more, even when asked.
    const plain = await (await GET(get(TOKEN, "?float=1"))).json();
    expect(plain.needs).toEqual((await (await GET(get())).json()).needs);
    const saved = rows;
    rows = rows.map((r) => ({ float_shares: null, float_checked_at: null, ...r }));
    try {
      const asked = await (await GET(get(TOKEN, "?float=1"))).json();
      expect(asked.needs).toEqual([
        { ticker: "NEWT", fields: ["country", "cash", "instOwn", "float"] },
        { ticker: "SEED", fields: ["cash", "instOwn", "float"] },
        { ticker: "OLDC", fields: ["cash", "float"] },
        { ticker: "GONE2", fields: ["country", "cash", "instOwn"] },
      ]);
      // An older lookup (no ?float=1) is never sent round for a float.
      expect((await (await GET(get())).json()).needs.flatMap((n: { fields: string[] }) => n.fields)).not.toContain("float");
    } finally {
      rows = saved;
    }
  });
  it("lists only today's tickers that still need a lookup", async () => {
    const { GET } = await import("@/app/api/chat/gainers/facts/route");
    const body = await (await GET(get())).json();
    expect(rpc).toHaveBeenCalledWith("chat_gainers_table", { p_day: "2026-11-06" });
    expect(body).toEqual({
      day: "2026-11-06",
      needs: [
        { ticker: "NEWT", fields: ["country", "cash", "instOwn"] },
        { ticker: "SEED", fields: ["cash", "instOwn"] },
        { ticker: "OLDC", fields: ["cash"] },
        { ticker: "GONE2", fields: ["country", "cash", "instOwn"] },
      ],
      // #373: first sight only (NEWT, SEED). #480: once a ticker has any answer today (DONE's price,
      // OLDC's ETB, GONE's error, GONE2's none) it is never listed again that day.
      borrow: [{ ticker: "NEWT" }, { ticker: "SEED" }],
      // #376: every ticker in today's table, for the Interactive Brokers rows.
      tickers: ["NEWT", "SEED", "DONE", "OLDC", "GONE", "GONE2"],
      // #387: every ticker whose news wasn't read yet today (DONE and GONE were).
      news: [{ ticker: "NEWT" }, { ticker: "SEED" }, { ticker: "OLDC" }, { ticker: "GONE2" }],
    });
  });
  describe("#664: while the server job does the lookups", () => {
    const KEYS = { GAINERS_LOOKUP_ON_SERVER: "1", GAINERS_DT_API_KEY: "synthetic-dt-key", GAINERS_TZ_API_KEY_ID: "synthetic-id", GAINERS_TZ_API_SECRET_KEY: "synthetic-secret", GAINERS_TZ_ACCOUNT_ID: "TESTACCT1" };
    const DAY = "2026-11-06";
    const state = (over: Record<string, unknown> = {}) => ({ lastRunAt: NOW - 60_000, dtPausedUntil: null, ibMd5: null, ibFileTime: null, ibCheckedAt: null, ibOkAt: NOW - 60_000, borrowServerDay: DAY, borrowDesktopDay: null, ...over });
    const facts = (ticker: string, tries: number, done = false) => ({ kind: "facts", ticker, tries, nextTryAt: null, lastTriedAt: null, done, result: null, posted: false });
    const claimed = (ticker: string) => ({ kind: "borrow", ticker, tries: 0, nextTryAt: null, lastTriedAt: null, done: false, result: null, posted: false });
    const handBackBorrow = vi.fn(async () => true);
    const store = (s: Record<string, unknown>, work: unknown[] | null = []) => ({ state: async () => s, work: async () => work, handBackBorrow });
    const before = async () => {
      const { GET } = await import("@/app/api/chat/gainers/facts/route");
      return (await GET(get(TOKEN, "?float=1"))).json();
    };
    afterEach(() => {
      for (const name of Object.keys(KEYS)) delete process.env[name];
      serverStore = null;
      rows = rows.filter((r) => r.ticker !== "BRK B");
    });
    it("leaves the server's work out of the lists: only news, and facts the API can't give", async () => {
      rows = [...rows, row("BRK B")];
      const off = await before();
      Object.assign(process.env, KEYS);
      // SEED was asked 4 times today without an answer; OLDC only twice.
      serverStore = store(state(), [facts("SEED", 4), facts("OLDC", 2), facts("NEWT", 4, true)]);
      const on = await before();
      expect(on).toEqual({
        day: DAY,
        needs: [
          { ticker: "SEED", fields: ["cash", "instOwn"] },
          // Not tickers the API takes (1 to 5 letters): always the page's.
          { ticker: "GONE2", fields: ["country", "cash", "instOwn"] },
          { ticker: "BRK B", fields: ["country", "cash", "instOwn"] },
        ],
        borrow: [],
        tickers: [],
        news: off.news,
        server: { facts: true, borrow: true, ib: true },
      });
      expect(JSON.stringify(on)).not.toMatch(/synthetic/);
    });
    it("a part the server has no key for stays with the desktop program", async () => {
      const off = await before();
      Object.assign(process.env, { GAINERS_LOOKUP_ON_SERVER: "1" });
      serverStore = store(state());
      expect(await before()).toEqual({ ...off, tickers: [], server: { facts: false, borrow: false, ib: true } });
    });
    it("answers exactly as before when the switch is off (and reads none of the job's tables)", async () => {
      const off = await before();
      expect(off.server).toBeUndefined();
      const read = vi.fn(async () => state());
      serverStore = { state: read, work: async () => [], handBackBorrow };
      expect(await before()).toEqual(off);
      expect(read).not.toHaveBeenCalled();
    });
    it("1: gives the facts back while the job's DilutionTracker API is paused or its key refused", async () => {
      const off = await before();
      Object.assign(process.env, KEYS);
      serverStore = store(state({ dtPausedUntil: NOW + 60_000 }));
      expect(await before()).toEqual({ ...off, borrow: [], tickers: [], server: { facts: false, borrow: true, ib: true } });
    });
    it("2: gives the IB rows back when IB hasn't answered the job for 15 minutes", async () => {
      const off = await before();
      Object.assign(process.env, KEYS);
      serverStore = store(state({ ibOkAt: NOW - 16 * 60_000 }));
      expect(await before()).toMatchObject({ tickers: off.tickers, borrow: [], server: { facts: true, borrow: true, ib: false } });
    });
    it("3a: never lists a ticker the job wrote down for a TradeZero check today, even after the job stopped", async () => {
      const off = await before();
      expect(off.borrow).toEqual([{ ticker: "NEWT" }, { ticker: "SEED" }]);
      Object.assign(process.env, KEYS);
      // No run for an hour; NEWT was claimed by a run that died.
      serverStore = store(state({ lastRunAt: NOW - 3_600_000 }), [claimed("NEWT")]);
      expect(await before()).toEqual({ ...off, borrow: [{ ticker: "SEED" }], server: { facts: false, borrow: false, ib: false } });
      expect(handBackBorrow).toHaveBeenCalledWith(DAY, NOW - 10 * 60_000); // 3b: written down as it is handed back
      // Handed back earlier today, the job running again: still the desktop's, still without NEWT.
      serverStore = store(state({ borrowDesktopDay: DAY }), [claimed("NEWT")]);
      expect(await before()).toMatchObject({ borrow: [{ ticker: "SEED" }], server: { facts: true, borrow: false, ib: true } });
    });
    it("3a: lists no borrow check at all when the job's list can't be read (as before the migration)", async () => {
      const off = await before();
      Object.assign(process.env, KEYS);
      serverStore = store(state(), null);
      expect(await before()).toEqual({ ...off, borrow: [], server: { facts: false, borrow: false, ib: false } });
      serverStore = null; // the real store on a database without the tables
      expect(await before()).toEqual({ ...off, borrow: [], server: { facts: false, borrow: false, ib: false } });
    });
    it("lists no borrow check at all when the job's state can't be read (who has TradeZero isn't known)", async () => {
      const off = await before();
      Object.assign(process.env, KEYS);
      serverStore = { state: async () => null, work: async () => [claimed("NEWT")], handBackBorrow };
      expect(await before()).toEqual({ ...off, borrow: [], server: { facts: false, borrow: false, ib: false } });
      serverStore = { state: async () => Promise.reject(new Error("down")), work: async () => [], handBackBorrow };
      expect(await before()).toEqual({ ...off, borrow: [], server: { facts: false, borrow: false, ib: false } });
      expect(handBackBorrow).not.toHaveBeenCalled();
    });
    it("lists no borrow check outside the job's hours while the server has its TradeZero key", async () => {
      const off = await before();
      Object.assign(process.env, KEYS);
      serverStore = store(state());
      vi.setSystemTime(Date.parse("2026-11-06T08:59:59Z")); // a second before 4 AM in New York
      const early = await before();
      expect(early.borrow).toEqual([]);
      expect(early.server).toEqual({ facts: false, borrow: false, ib: false });
      expect(early.tickers).toEqual(off.tickers); // the other lists are whole, as before
      expect(early.news).toEqual(off.news);
      // Without the server's key TradeZero is the desktop's, and its list is whole.
      delete process.env.GAINERS_TZ_ACCOUNT_ID;
      expect((await before()).borrow).toEqual(off.borrow);
    });
    it("3b: on a day the job didn't take at 4 AM the desktop keeps TradeZero; nothing is written", async () => {
      const off = await before();
      Object.assign(process.env, KEYS);
      serverStore = store(state({ borrowServerDay: "2026-11-05" }));
      expect(await before()).toMatchObject({ borrow: off.borrow, server: { facts: true, borrow: false, ib: true } });
      expect(handBackBorrow).not.toHaveBeenCalled();
    });
    it("3b: lists nothing for TradeZero if the job came back in the moment of the hand-back", async () => {
      Object.assign(process.env, KEYS);
      handBackBorrow.mockResolvedValueOnce(false);
      serverStore = store(state({ lastRunAt: NOW - 3_600_000 }));
      expect(await before()).toMatchObject({ borrow: [], server: { borrow: true } });
    });
  });
  it("lists no borrow checks while the borrow table isn't there yet (#373)", async () => {
    const { GET } = await import("@/app/api/chat/gainers/facts/route");
    borrowFails = true;
    const response = await GET(get());
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.needs).toHaveLength(4);
    expect(body.borrow).toEqual([]);
  });
  const borrow = { kind: "borrow", ticker: "NEWT", status: "offered", etb: false, pricePerShare: 0.0725, locateType: "SingleUse" };
  it("saves one borrow check for today (#373)", async () => {
    const { POST } = await import("@/app/api/chat/gainers/facts/route");
    const response = await POST(post(borrow));
    expect(await response.json()).toEqual({ saved: true, ticker: "NEWT", kind: "borrow" });
    expect(rpc).toHaveBeenCalledWith("save_chat_gainers_borrow", {
      p_day: "2026-11-06",
      p_ticker: "NEWT",
      p_status: "offered",
      p_etb: false,
      p_price_per_share: 0.0725,
      p_locate_type: "SingleUse",
    });
    await POST(post({ ...borrow, status: "etb", etb: true, pricePerShare: null, locateType: null }));
    expect(rpc).toHaveBeenLastCalledWith(
      "save_chat_gainers_borrow",
      expect.objectContaining({ p_status: "etb", p_etb: true, p_price_per_share: null }),
    );
    // #480: TradeZero's daily limit was reached before this ticker was checked.
    const limited = await POST(post({ ...borrow, status: "limit", etb: null, pricePerShare: null, locateType: null }));
    expect(await limited.json()).toEqual({ saved: true, ticker: "NEWT", kind: "borrow" });
    expect(rpc).toHaveBeenLastCalledWith("save_chat_gainers_borrow", {
      p_day: "2026-11-06",
      p_ticker: "NEWT",
      p_status: "limit",
      p_etb: null,
      p_price_per_share: null,
      p_locate_type: null,
    });
  });
  it("refuses a bad borrow check or the wrong token (#373)", async () => {
    const { POST } = await import("@/app/api/chat/gainers/facts/route");
    expect((await POST(post(borrow, "x".repeat(40)))).status).toBe(401);
    expect((await POST(post({ ...borrow, pricePerShare: -1 }))).status).toBe(400);
    expect((await POST(post({ ...borrow, status: "taken" }))).status).toBe(400);
    expect((await POST(post({ ...borrow, kind: "other" }))).status).toBe(400);
    expect((await POST(post({ ...good, kind: "borrow" }))).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });
  const ib = {
    kind: "ib",
    fileTime: "2026-11-06T14:42:10.000Z",
    rows: [
      { ticker: "NEWT", feePct: 1390.3435, rebatePct: -1386.4635, available: 70_000, availableMore: false },
      { ticker: "SEED", feePct: 0.25, rebatePct: 3.63, available: 10_000_000, availableMore: true },
      { ticker: "GONE", feePct: null, rebatePct: null, available: 0, availableMore: false },
    ],
  };
  it("saves one Interactive Brokers file's rows (#376)", async () => {
    const { POST } = await import("@/app/api/chat/gainers/facts/route");
    const response = await POST(post(ib));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ saved: 3, kind: "ib" });
    expect(rpc).toHaveBeenCalledWith("save_chat_gainers_ib", {
      p_file_time: "2026-11-06T14:42:10.000Z",
      p_rows: [
        { ticker: "NEWT", fee_pct: 1390.3435, rebate_pct: -1386.4635, available: 70_000, available_more: false },
        { ticker: "SEED", fee_pct: 0.25, rebate_pct: 3.63, available: 10_000_000, available_more: true },
        { ticker: "GONE", fee_pct: null, rebate_pct: null, available: 0, available_more: false },
      ],
    });
    // 200 rows fit in one post.
    const many = Array.from({ length: 200 }, (_, i) => ({ ...ib.rows[0], ticker: `T${"ABCDEFGHIJ"[i % 10]}${"ABCDEFGHIJKLMNOPQRST"[Math.floor(i / 10)]}` }));
    expect((await POST(post({ ...ib, rows: many }))).status).toBe(200);
  });
  it("refuses a bad Interactive Brokers post or the wrong token (#376)", async () => {
    const { POST } = await import("@/app/api/chat/gainers/facts/route");
    expect((await POST(post(ib, "x".repeat(40)))).status).toBe(401);
    expect((await POST(post(ib, null))).status).toBe(401);
    expect((await POST(post(ib, TOKEN, "text/plain"))).status).toBe(415);
    expect((await POST(post({ ...ib, rows: [] }))).status).toBe(400);
    expect((await POST(post({ ...ib, fileTime: "2026-11-06T20:00:00.000Z" }))).status).toBe(400);
    expect((await POST(post({ ...ib, rows: [{ ...ib.rows[0], available: -5 }] }))).status).toBe(400);
    expect((await POST(post({ ...ib, extra: true }))).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
    rpc.mockResolvedValueOnce({ data: null, error: { message: "function does not exist" } });
    expect((await POST(post(ib))).status).toBe(503);
  });
  it("answers 503 when a borrow check can't be saved (#373)", async () => {
    const { POST } = await import("@/app/api/chat/gainers/facts/route");
    rpc.mockResolvedValueOnce({ data: null, error: { message: "relation does not exist" } });
    expect((await POST(post(borrow))).status).toBe(503);
  });
});

describe("/api/chat/gainers/table", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // The table is shared for a few seconds (and the clock here stands still): each case starts without one.
    resetGainersTableShare();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
    borrowFails = false;
    ibFails = false;
  });
  const member = (access: Partial<{ longboard: boolean; shortscout: boolean; shortscoutMember: boolean; botRooms: string[] }>): ChatAuthResult => ({
    ok: true,
    user: { id: "u", email: "u@example.test", role: "user" },
    access: { longboard: false, shortscout: false, admin: false, ...access },
    serverSession: false,
  });
  const read = async () => {
    const { GET } = await import("@/app/api/chat/gainers/table/route");
    return GET(new NextRequest("http://x/api/chat/gainers/table"));
  };
  it("is for the members who can open the gainers room", async () => {
    auth = { ok: false, status: 401, error: "unauthenticated" };
    expect((await read()).status).toBe(401);
    auth = member({ botRooms: ["lb-review"] });
    expect((await read()).status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
    for (const access of [{ longboard: true }, { shortscout: true }, { shortscoutMember: true }]) {
      auth = member(access);
      expect((await read()).status).toBe(200);
    }
  });
  it("returns today's rows with their facts", async () => {
    auth = member({ longboard: true });
    const body = await (await read()).json();
    expect(body.day).toBe("2026-11-06");
    expect(body.rows.map((r: { sym: string }) => r.sym)).toEqual(["NEWT", "SEED", "DONE", "OLDC", "GONE", "GONE2"]);
    expect(body.rows[2]).toEqual({
      sym: "DONE",
      lastAlertAt: "2026-11-06T14:30:00.000Z",
      alerts: 2,
      country: "U.S.",
      countryChecked: true,
      cashUsd: 31_500_000,
      cashMonthsLeft: 304.7,
      cashFlowPositive: false,
      cashChecked: true,
      instOwnPct: 12.5,
      instOwnChecked: true,
      notFound: false,
      factsCheckedAt: null,
      lastAfterHours: false,
      quote: { price: 2.5, changePct: 52.3, volume: 1_200_000 },
      borrow: {
        status: "offered",
        etb: false,
        pricePerShare: 0.04,
        locateType: "PreBorrow",
        checkedAt: "2026-11-06T14:40:00.000Z",
        attemptedAt: "2026-11-06T14:40:00.000Z",
      },
      ib: { feePct: 1390.3435, rebatePct: -1386.4635, available: 70_000, availableMore: false, fileTime: "2026-11-06T14:42:10.000Z" },
      sharesOutstanding: 4_960_000,
      // #466: the float saved with the company facts.
      floatShares: 16_460_000,
      nexus: DONE_NEXUS,
    });
    expect(body.rows[0].floatShares).toBeNull();
    // #458: Short Check is asked only for the rows whose block is "US".
    expect(gainersNexus).toHaveBeenCalledWith(["DONE", "OLDC"]);
    expect(body.rows.filter((r: { nexus: unknown }) => r.nexus).map((r: { sym: string }) => r.sym)).toEqual(["DONE"]);
    // #442: shares for every row's ticker, null where Polygon has none.
    expect(gainersShares).toHaveBeenCalledWith(["NEWT", "SEED", "DONE", "OLDC", "GONE", "GONE2"]);
    expect(body.rows[0].sharesOutstanding).toBeNull();
    // #412: the facts lookup's time, for the Updated column.
    expect(body.rows[1].factsCheckedAt).toBe("2026-11-01T12:00:00.000Z");
    expect(rpc).toHaveBeenCalledWith("chat_gainers_ib_for", { p_tickers: ["NEWT", "SEED", "DONE", "OLDC", "GONE", "GONE2"] });
    expect(body.rows[3].ib).toMatchObject({ available: 0, feePct: null });
    expect(body.rows[0].ib).toBeNull();
    expect(rpc).toHaveBeenCalledWith("chat_gainers_borrow_day", { p_day: "2026-11-06" });
    expect(body.rows[0].borrow).toBeNull();
    expect(body.rows[3].borrow).toMatchObject({ status: "etb", etb: true });
    expect(gainersSnapshots).toHaveBeenCalledTimes(1);
    expect(gainersSnapshots).toHaveBeenCalledWith(["NEWT", "SEED", "DONE", "OLDC", "GONE", "GONE2"]);
    expect(body.rows[0].quote).toBeNull();
  });
  it("still returns the table when the snapshot fails (#372)", async () => {
    auth = member({ longboard: true });
    gainersSnapshots.mockRejectedValueOnce(new Error("polygon down"));
    const response = await read();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.rows).toHaveLength(6);
    expect(body.rows.every((r: { quote: unknown }) => r.quote === null)).toBe(true);
  });
  it("still returns the table when the shares lookup fails (#442)", async () => {
    auth = member({ longboard: true });
    gainersShares.mockRejectedValueOnce(new Error("polygon down"));
    const response = await read();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.rows).toHaveLength(6);
    expect(body.rows.every((r: { sharesOutstanding: unknown }) => r.sharesOutstanding === null)).toBe(true);
  });
  it("still returns the table when the overseas lookup fails (#458)", async () => {
    auth = member({ longboard: true });
    gainersNexus.mockRejectedValueOnce(new Error("short check down"));
    const response = await read();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.rows).toHaveLength(6);
    expect(body.rows.every((r: { nexus: unknown }) => r.nexus === null)).toBe(true);
  });
  it("still returns the table without the borrow checks (#373)", async () => {
    auth = member({ longboard: true });
    borrowFails = true;
    const response = await read();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.rows).toHaveLength(6);
    expect(body.rows.every((r: { borrow: unknown }) => r.borrow === null)).toBe(true);
    expect(body.rows[2].quote).not.toBeNull();
  });
  it("still returns the table without the Interactive Brokers rows (#376)", async () => {
    auth = member({ longboard: true });
    ibFails = true;
    const response = await read();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.rows.every((r: { ib: unknown }) => r.ib === null)).toBe(true);
    expect(body.rows[2].borrow).not.toBeNull();
  });
  describe("the built table is shared for a few seconds, after the access check", () => {
    const tableReads = () => rpc.mock.calls.filter(([name]) => name === "chat_gainers_table").length;
    const dbCalls = () => rpc.mock.calls.length;
    const all = rows;
    afterEach(() => {
      rows = all;
    });
    it("a second read inside 5 seconds makes no database or price call and gets the same answer", async () => {
      auth = member({ longboard: true });
      const first = await (await read()).json();
      expect(dbCalls()).toBe(3);
      // A different member, a different way in: the answer has nothing of the member in it.
      auth = { ...member({ shortscoutMember: true }), user: { id: "someone-else", email: "else@example.test", role: "user" } } as ChatAuthResult;
      vi.setSystemTime(NOW + GAINERS_TABLE_SHARE_MS - 1);
      const second = await read();
      expect(second.status).toBe(200);
      expect(second.headers.get("cache-control")).toBe("private, no-store");
      expect(await second.json()).toEqual(first);
      expect(dbCalls()).toBe(3);
      expect(gainersSnapshots).toHaveBeenCalledTimes(1);
      expect(gainersShares).toHaveBeenCalledTimes(1);
      expect(gainersNexus).toHaveBeenCalledTimes(1);
    });
    it("reads again once the shared table is 5 seconds old", async () => {
      auth = member({ longboard: true });
      expect((await (await read()).json()).rows).toHaveLength(6);
      rows = all.slice(0, 2);
      vi.setSystemTime(NOW + GAINERS_TABLE_SHARE_MS - 1);
      expect((await (await read()).json()).rows).toHaveLength(6);
      vi.setSystemTime(NOW + GAINERS_TABLE_SHARE_MS);
      expect((await (await read()).json()).rows).toHaveLength(2);
      expect(tableReads()).toBe(2);
    });
    it("members reading together share one build", async () => {
      auth = member({ longboard: true });
      const responses = await Promise.all(Array.from({ length: 12 }, () => read()));
      expect(responses.every((response) => response.status === 200)).toBe(true);
      const bodies = await Promise.all(responses.map((response) => response.json()));
      expect(bodies.every((body) => JSON.stringify(body) === JSON.stringify(bodies[0]))).toBe(true);
      expect(dbCalls()).toBe(3);
      expect(gainersSnapshots).toHaveBeenCalledTimes(1);
    });
    it("checks the member on every request, and a refused one gets no shared data", async () => {
      const { GET } = await import("@/app/api/chat/gainers/table/route");
      const chatAuth = await import("@/lib/chatAuth");
      const check = vi.spyOn(chatAuth, "requireChatUser");
      try {
        auth = member({ longboard: true });
        expect((await GET(new NextRequest("http://x/api/chat/gainers/table"))).status).toBe(200);
        expect((await GET(new NextRequest("http://x/api/chat/gainers/table"))).status).toBe(200);
        expect(check).toHaveBeenCalledTimes(2);
        const calls = dbCalls();
        // Signed out, then signed in without the gainers room: refused while the table is shared.
        auth = { ok: false, status: 401, error: "unauthenticated" };
        const signedOut = await GET(new NextRequest("http://x/api/chat/gainers/table"));
        expect(signedOut.status).toBe(401);
        expect(await signedOut.json()).toEqual({ error: "unauthenticated" });
        auth = member({ botRooms: ["lb-review"] });
        const noRoom = await GET(new NextRequest("http://x/api/chat/gainers/table"));
        expect(noRoom.status).toBe(403);
        expect(await noRoom.json()).toEqual({ error: "room_access_required" });
        expect(check).toHaveBeenCalledTimes(4);
        expect(dbCalls()).toBe(calls);
      } finally {
        check.mockRestore();
      }
    });
    it("a refused request arriving while a member's build is running does not get its answer", async () => {
      let release: () => void = () => undefined;
      gainersSnapshots.mockImplementationOnce((tickers: string[]) => new Promise((resolve) => { release = () => resolve(new Map(tickers.map((t) => [t, { quote: null, prevClose: 0 }]))); }));
      auth = member({ longboard: true });
      const building = read();
      await vi.waitFor(() => expect(gainersSnapshots).toHaveBeenCalledTimes(1));
      auth = member({ botRooms: ["lb-review"] });
      const refused = await read();
      expect(refused.status).toBe(403);
      expect(await refused.json()).toEqual({ error: "room_access_required" });
      release();
      expect((await building).status).toBe(200);
    });
    it("does not keep a failure: 503 once, then the next read tries the database again", async () => {
      auth = member({ longboard: true });
      rpc.mockImplementationOnce(async () => ({ data: null, error: { message: "down" } }));
      const failed = await read();
      expect(failed.status).toBe(503);
      expect(await failed.json()).toEqual({ error: "table_unavailable" });
      rpc.mockImplementationOnce(async () => {
        throw new Error("network");
      });
      expect((await read()).status).toBe(503);
      const response = await read();
      expect(response.status).toBe(200);
      expect((await response.json()).rows).toHaveLength(6);
    });
    it("does not keep a table that came back without prices: the next read asks for them again", async () => {
      auth = member({ longboard: true });
      gainersSnapshots.mockRejectedValueOnce(new Error("polygon down"));
      expect((await (await read()).json()).rows[2].quote).toBeNull();
      expect((await (await read()).json()).rows[2].quote).not.toBeNull();
      expect(tableReads()).toBe(2);
      await read();
      expect(tableReads()).toBe(2);
    });
    it("a new Eastern day gets its own table", async () => {
      auth = member({ longboard: true });
      vi.setSystemTime(Date.parse("2026-11-07T04:59:58Z"));
      expect((await (await read()).json()).day).toBe("2026-11-06");
      vi.setSystemTime(Date.parse("2026-11-07T05:00:01Z"));
      expect((await (await read()).json()).day).toBe("2026-11-07");
      expect(rpc).toHaveBeenCalledWith("chat_gainers_table", { p_day: "2026-11-07" });
    });
  });
  describe("#433: a stock below yesterday's close when it alerted is left off", () => {
    const all = rows;
    // 2026-11-10's stocks as chat_gainers_table returns them with the #433 columns. Yesterday's
    // closes are in PREV: FOSL 8.06, BMGL 5.40, ALGS 3.95. FADE alerted in regular hours and has
    // faded; BOTH alerted in regular hours and again after hours below yesterday's close; NOPX is
    // after hours only and Polygon has no answer for it.
    const day = [
      row("ALGS", { last_after_hours: true, any_not_after_hours: false, after_hours_high: "3.25" }),
      row("BMGL", { last_after_hours: true, any_not_after_hours: false, after_hours_high: "2.72" }),
      row("FOSL", { last_after_hours: true, any_not_after_hours: false, after_hours_high: "10.00" }),
      row("NOPX", { last_after_hours: true, any_not_after_hours: false, after_hours_high: "1.10" }),
      row("BOTH", { last_after_hours: true, any_not_after_hours: true, after_hours_high: "2.72" }),
      row("FADE", { any_not_after_hours: true, after_hours_high: null }),
    ];
    const syms = async () => {
      const response = await read();
      expect(response.status).toBe(200);
      return (await response.json()).rows as { sym: string }[];
    };
    beforeEach(() => {
      auth = member({ longboard: true });
      rows = day;
    });
    afterEach(() => {
      rows = all;
    });
    it("leaves off BMGL and ALGS; FOSL, the faded morning gainer and the rest stay", async () => {
      const body = await syms();
      expect(body.map((r) => r.sym)).toEqual(["FOSL", "NOPX", "BOTH", "FADE"]);
      // Every ticker is still asked for in the one snapshot read, and nothing internal is sent on.
      expect(gainersSnapshots).toHaveBeenCalledTimes(1);
      expect(gainersSnapshots).toHaveBeenCalledWith(["ALGS", "BMGL", "FOSL", "NOPX", "BOTH", "FADE"]);
      expect(Object.keys(body[0]).filter((key) => /prev|high|any/i.test(key))).toEqual([]);
      expect(body[0]).toMatchObject({ sym: "FOSL", lastAfterHours: true, quote: null });
    });
    it("keeps every row when Polygon can't be read (yesterday's close isn't known)", async () => {
      gainersSnapshots.mockRejectedValueOnce(new Error("polygon down"));
      expect((await syms()).map((r) => r.sym)).toEqual(["ALGS", "BMGL", "FOSL", "NOPX", "BOTH", "FADE"]);
    });
    it("keeps every row before the migration (the function's rows have no #433 columns)", async () => {
      rows = day.map(({ any_not_after_hours, after_hours_high, ...old }: Record<string, unknown>) => (void any_not_after_hours, void after_hours_high, old)) as typeof rows;
      expect((await syms()).map((r) => r.sym)).toEqual(["ALGS", "BMGL", "FOSL", "NOPX", "BOTH", "FADE"]);
    });
    it("answers an empty table when every stock is left off", async () => {
      rows = day.slice(0, 2);
      expect(await syms()).toEqual([]);
    });
  });
});

describe("/api/chat/gainers/facts news reads (#387)", () => {
  const release = (id: string, publishedAt: string, extra: Record<string, unknown> = {}) => ({
    publishedAt,
    source: "ACCESS Newswire",
    title: `Synthetic release ${id}`,
    url: `https://dilution.news/${id}`,
    dtItemId: id,
    ...extra,
  });
  const news = { kind: "news", ticker: "NEWT", items: [release("aaaa1111", "2026-11-06T14:15:00.000Z"), release("bbbb2222", "2026-11-05T15:30:00.000Z", { dtItemId: null, url: "https://www.accessnewswire.com/x" })] };
  beforeEach(() => {
    vi.clearAllMocks();
    newsFails = false;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    process.env.CHAT_GAINERS_LOOKUP_TOKEN = TOKEN;
  });
  afterEach(() => {
    vi.useRealTimers();
    delete process.env.CHAT_GAINERS_LOOKUP_TOKEN;
  });
  it("drops the server's copies after every desktop read, whatever the news switch says", async () => {
    const { POST } = await import("@/app/api/chat/gainers/facts/route");
    try {
      for (const value of [undefined, "shadow", "0", "1"]) {
        vi.clearAllMocks();
        if (value === undefined) delete process.env.GAINERS_NEWS_ON_SERVER;
        else process.env.GAINERS_NEWS_ON_SERVER = value;
        const response = await POST(post(news));
        expect(await response.json()).toEqual({ saved: 2, ticker: "NEWT", kind: "news", headline: "unavailable" });
        // The desktop's own save (which marks the day) first, then the clean-up, then the headline.
        expect(rpc.mock.calls.map(([name]) => name)).toEqual(["save_chat_gainers_news", "chat_gainers_news_drop_server_copies", "post_chat_gainers_alert_news"]);
        expect(rpc).toHaveBeenCalledWith("chat_gainers_news_drop_server_copies", { p_ticker: "NEWT" });
      }
    } finally {
      delete process.env.GAINERS_NEWS_ON_SERVER;
    }
  });
  it("saves one ticker's read for today, keyed by DilutionTracker's id or the link", async () => {
    const { POST } = await import("@/app/api/chat/gainers/facts/route");
    const response = await POST(post(news));
    // Without #436's migration the read is still saved; no headline goes up.
    expect(await response.json()).toEqual({ saved: 2, ticker: "NEWT", kind: "news", headline: "unavailable" });
    expect(publishRoomEventAfterResponse).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledWith("save_chat_gainers_news", {
      p_day: "2026-11-06",
      p_ticker: "NEWT",
      p_items: [
        { key: "dt:aaaa1111", published_at: "2026-11-06T14:15:00.000Z", source: "ACCESS Newswire", title: "Synthetic release aaaa1111", url: "https://dilution.news/aaaa1111" },
        { key: "https://www.accessnewswire.com/x", published_at: "2026-11-05T15:30:00.000Z", source: "ACCESS Newswire", title: "Synthetic release bbbb2222", url: "https://www.accessnewswire.com/x" },
      ],
    });
    // A read with nothing in it still counts as today's read.
    await POST(post({ ...news, items: [] }));
    expect(rpc).toHaveBeenCalledWith("save_chat_gainers_news", expect.objectContaining({ p_items: [] }));
    // #561: redesigned-layout release with stable derived id and no link is accepted with url "".
    const noLink = { kind: "news", ticker: "SLGL", items: [{ publishedAt: "2026-11-06T12:00:00.000Z", source: "", title: "Phase 3 Top-Line Results", url: "", dtItemId: "pr_0123456789abcdef01234567" }] };
    const noLinkRes = await POST(post(noLink));
    expect(noLinkRes.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("save_chat_gainers_news", {
      p_day: "2026-11-06",
      p_ticker: "SLGL",
      p_items: [{ key: "dt:pr_0123456789abcdef01234567", published_at: "2026-11-06T12:00:00.000Z", source: "", title: "Phase 3 Top-Line Results", url: "" }],
    });
  });
  it("refuses a bad read or the wrong token", async () => {
    const { POST } = await import("@/app/api/chat/gainers/facts/route");
    expect((await POST(post(news, "x".repeat(40)))).status).toBe(401);
    expect((await POST(post({ ...news, ticker: "bad" }))).status).toBe(400);
    expect((await POST(post({ ...news, extra: 1 }))).status).toBe(400);
    expect((await POST(post({ ...news, items: [release("cccc3333", "2026-11-06T14:15:00Z", { url: "javascript:alert(1)" })] }))).status).toBe(400);
    expect((await POST(post({ ...news, items: [release("cccc3333", "2026-11-06T14:15:00Z", { url: "", dtItemId: null })] }))).status).toBe(400);
    expect((await POST(post({ ...news, items: [release("cccc3333", "soon")] }))).status).toBe(400);
    expect((await POST(post({ ...news, items: [release("cccc3333", "2026-11-06T14:15:00Z", { title: "bad\u0000title" })] }))).status).toBe(400);
    expect((await POST(post({ ...news, items: [release("cccc3333", "2026-11-06T14:15:00Z", { dtItemId: "../../x" })] }))).status).toBe(400);
    expect((await POST(post({ ...news, items: Array.from({ length: 61 }, (_, i) => release(`id${i}xx`, "2026-11-06T14:15:00Z")) }))).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("#436: posts the newest release under the stock's first alert once the read is saved", async () => {
    const { POST } = await import("@/app/api/chat/gainers/facts/route");
    alertNews = { data: { posted: true, alertMessageId: "11111111-1111-4111-8111-111111111111" }, error: null };
    expect((await (await POST(post(news))).json()).headline).toBe("posted");
    const names = rpc.mock.calls.map(([name]) => name);
    expect(names.indexOf("save_chat_gainers_news")).toBeLessThan(names.indexOf("post_chat_gainers_alert_news"));
    expect(rpc).toHaveBeenCalledWith("post_chat_gainers_alert_news", { p_day: "2026-11-06", p_ticker: "NEWT" });
    // The room hears about it so open pages fetch the headline.
    expect(publishRoomEventAfterResponse).toHaveBeenCalledWith("gainers", { kind: "changed", topics: ["history"] });
    // Already there (a retry), too old, no release, or the first alert too long ago: nothing new.
    for (const reason of ["duplicate", "stale", "no_news", "too_late", "no_alert"]) {
      publishRoomEventAfterResponse.mockClear();
      alertNews = { data: { posted: false, reason }, error: null };
      const response = await POST(post(news));
      expect(response.status).toBe(200);
      expect((await response.json()).headline).toBe(reason);
      expect(publishRoomEventAfterResponse).not.toHaveBeenCalled();
    }
    // A failed post never fails the saved read.
    alertNews = { data: null, error: { message: "boom" } };
    const failed = await POST(post(news));
    expect(failed.status).toBe(200);
    expect((await failed.json()).headline).toBe("unavailable");
    alertNews = { data: null, error: { message: "function does not exist" } };
  });
  it("lists no news reads while the news tables aren't there yet", async () => {
    const { GET } = await import("@/app/api/chat/gainers/facts/route");
    newsFails = true;
    const body = await (await GET(get())).json();
    expect(body.news).toEqual([]);
    expect(body.needs).toHaveLength(4);
  });
});
