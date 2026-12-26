import { describe, expect, it, vi } from "vitest";
import type { GainersLookupLists } from "../chatGainersLookup";
import { dropServerNewsCopies, saveGainersNewsServer } from "../chatGainersLookup";
import type { GainersNewsItemInput } from "../chatGainersNews";
import { runGainersLookup } from "../gainersLookupServer";
import type { LookupState, LookupStore, LookupWork } from "../gainersLookupStore";
import { FALLBACK_MAX_ITEMS, NEWS_RETRY_MS, NEWS_TRIES, fmpNewsItem, readServerNews, serverNewsEnv, serverNewsItems, serverNewsKey, shadowLine } from "../gainersLookupServerNews";
import { rowNewsItems } from "../chatGainersRowNews";

// Gainers press releases from the server job. A fake database, a fake clock and a fake news source:
// no network, no real key.
const KEY = "synthetic-fmp-key";
const OPEN = Date.parse("2026-11-06T15:00:00Z"); // a Friday, 10 AM in New York
const DAY = "2026-11-06";
const BASE = { GAINERS_LOOKUP_ON_SERVER: "1", FMP_API_KEY: KEY };

/** One article as the source gives it (times are New York wall-clock times). */
const article = (symbol: string, publishedDate: string, title: string, extra: Record<string, unknown> = {}) => ({
  symbol,
  publishedDate,
  publisher: "GlobeNewsWire",
  site: "globenewswire.com",
  title,
  text: "…",
  url: `https://www.globenewswire.com/news-release/${encodeURIComponent(title)}.html`,
  ...extra,
});

describe("the news switch", () => {
  it("is off unless GAINERS_NEWS_ON_SERVER is 1 or shadow", () => {
    expect(serverNewsEnv({}).mode).toBe("off");
    expect(serverNewsEnv({ GAINERS_NEWS_ON_SERVER: "" }).mode).toBe("off");
    expect(serverNewsEnv({ GAINERS_NEWS_ON_SERVER: "0" }).mode).toBe("off");
    expect(serverNewsEnv({ GAINERS_NEWS_ON_SERVER: "true" }).mode).toBe("off");
    expect(serverNewsEnv({ GAINERS_NEWS_ON_SERVER: "on" }).mode).toBe("off");
    expect(serverNewsEnv({ GAINERS_NEWS_ON_SERVER: "shadow" }).mode).toBe("shadow");
    expect(serverNewsEnv({ GAINERS_NEWS_ON_SERVER: " Shadow " }).mode).toBe("shadow");
    expect(serverNewsEnv({ GAINERS_NEWS_ON_SERVER: "1" }).mode).toBe("on");
  });
  it("reads the key from FMP_API_KEY only", () => {
    expect(serverNewsEnv({ FMP_API_KEY: ` ${KEY}\n` }).fmpKey).toBe(KEY);
    expect(serverNewsEnv({ FMP_API_KEY: "two words" }).fmpKey).toBeNull();
    expect(serverNewsEnv({ POLYGON_API_KEY: "x", GAINERS_DT_API_KEY: "y" }).fmpKey).toBeNull();
  });
});

describe("one article as the row the table saves", () => {
  it("maps to the shape a desktop read saves, with the time in UTC and the wire's name", () => {
    const a = article("FRGT", "2026-11-06 09:00:00", "  Freight Co   Launches a Thing ");
    expect(fmpNewsItem(a, "FRGT", OPEN)).toEqual({
      key: serverNewsKey(a.url),
      published_at: "2026-11-06T14:00:00.000Z", // 9 AM in New York (standard time)
      source: "GlobeNewswire",
      title: "Freight Co Launches a Thing",
      url: a.url,
    });
    expect(serverNewsKey(a.url)).toMatch(/^srv:[0-9a-f]{32}$/);
    // Summer: 9 AM in New York is 13:00 UTC.
    expect(fmpNewsItem(article("FRGT", "2026-07-06 09:00:00", "Summer"), "FRGT", Date.parse("2026-07-06T15:00:00Z"))?.published_at).toBe("2026-07-06T13:00:00.000Z");
  });
  it("never shows the data vendor's name as the wire", () => {
    const item = fmpNewsItem(article("FRGT", "2026-11-06 09:00:00", "A release", { publisher: "Financial Modeling Prep", site: "financialmodelingprep.com", url: "https://financialmodelingprep.com/x" }), "FRGT", OPEN);
    expect(item?.source).toBe("");
    expect(fmpNewsItem(article("FRGT", "2026-11-06 09:00:00", "A release", { publisher: "FMP", site: "", url: "https://example.test/x" }), "FRGT", OPEN)?.source).toBe("");
  });
  it("leaves out what isn't this ticker's, has no headline, link or time, is too old, in the future, or a notice", () => {
    const ok = article("FRGT", "2026-11-06 09:00:00", "A release");
    expect(fmpNewsItem(ok, "FRGT", OPEN)).not.toBeNull();
    expect(fmpNewsItem(ok, "OTHR", OPEN)).toBeNull();
    expect(fmpNewsItem({ ...ok, symbol: 7 }, "FRGT", OPEN)).toBeNull();
    expect(fmpNewsItem({ ...ok, title: " " }, "FRGT", OPEN)).toBeNull();
    expect(fmpNewsItem({ ...ok, url: "javascript:alert(1)" }, "FRGT", OPEN)).toBeNull();
    expect(fmpNewsItem({ ...ok, url: "" }, "FRGT", OPEN)).toBeNull();
    expect(fmpNewsItem({ ...ok, publishedDate: "yesterday" }, "FRGT", OPEN)).toBeNull();
    expect(fmpNewsItem({ ...ok, publishedDate: "2026-10-01 09:00:00" }, "FRGT", OPEN)).toBeNull(); // over 30 days
    expect(fmpNewsItem({ ...ok, publishedDate: "2026-11-07 09:00:00" }, "FRGT", OPEN)).toBeNull(); // tomorrow
    expect(fmpNewsItem({ ...ok, title: "SHAREHOLDER ALERT: a law firm reminds investors" }, "FRGT", OPEN)).toBeNull();
    expect(fmpNewsItem({ ...ok, title: "BC-Most Active Stocks" }, "FRGT", OPEN)).toBeNull();
    expect(fmpNewsItem({ ...ok, title: "Freight Co (NASDAQ:FRGT) Shares Break Above 200 Day Moving Average" }, "FRGT", OPEN)).toBeNull();
    expect(fmpNewsItem(null as never, "FRGT", OPEN)).toBeNull();
  });
});

describe("what one read saves", () => {
  const today = article("RUBI", "2026-11-06 09:45:00", "Rubi Inc. Announces a Moratorium");
  const lastWeek = article("RUBI", "2026-10-30 08:00:00", "Rubi Inc. Reports Results");
  const story = (time: string, title: string) => article("RUBI", time, title, { publisher: "Benzinga", site: "benzinga.com", url: `https://www.benzinga.com/${encodeURIComponent(title)}` });
  it("is the press releases, newest first, each once", () => {
    const items = serverNewsItems("RUBI", [lastWeek, today, today, { ...today, url: `${today.url}?again` }], [story("2026-11-06 09:50:00", "Why Rubi Is Up")], OPEN);
    expect(items.map((i) => i.title)).toEqual(["Rubi Inc. Announces a Moratorium", "Rubi Inc. Reports Results"]);
  });
  it("uses the stock-news fallback only when no press release is from the last 3 days", () => {
    const stories = [story("2026-11-06 08:24:13", "Why Rubi Is Up"), story("2026-11-05 10:00:00", "Rubi Signs a Deal"), story("2026-11-04 10:00:00", "Rubi Third"), story("2026-11-03 16:00:00", "Rubi Fourth"), story("2026-10-20 10:00:00", "Rubi Old Story"), story("2026-11-06 08:00:00", "Top Midday Gainers")];
    const items = serverNewsItems("RUBI", [lastWeek], stories, OPEN);
    // The newest few stories from the last 3 days (no lists), then the older press release.
    expect(items.map((i) => i.title)).toEqual(["Why Rubi Is Up", "Rubi Signs a Deal", "Rubi Third", "Rubi Inc. Reports Results"]);
    expect(items.filter((i) => i.source === "Benzinga")).toHaveLength(FALLBACK_MAX_ITEMS);
    // With a press release from today the stories aren't used at all.
    expect(serverNewsItems("RUBI", [today], stories, OPEN).map((i) => i.title)).toEqual(["Rubi Inc. Announces a Moratorium"]);
  });
  it("a story that repeats a press release isn't a second headline", () => {
    const old = article("RUBI", "2026-11-02 09:00:00", "Rubi Inc. Announces Financing");
    const echo = story("2026-11-02 09:00:30", "Rubi Inc. Announces Financing");
    expect(serverNewsItems("RUBI", [old], [echo], OPEN).map((i) => i.source)).toEqual(["GlobeNewswire"]);
  });
  it("shows once in the row's panel beside a desktop copy of the same release", () => {
    const [server] = serverNewsItems("RUBI", [today], [], OPEN);
    const rows = [
      { ticker: "RUBI", item_key: server.key, published_at: server.published_at, source: server.source, title: server.title, url: server.url },
      { ticker: "RUBI", item_key: "dt:abcd1234", published_at: server.published_at, source: "GlobeNewswire", title: server.title, url: "https://dilution.news/abcd1234" },
    ];
    expect(rowNewsItems(rows, "RUBI", OPEN)).toHaveLength(1);
  });
});

describe("reading the source", () => {
  const answer = (map: Record<string, unknown>) => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      calls.push({ url, headers: (init.headers ?? {}) as Record<string, string> });
      const path = new URL(url).pathname.split("/").pop() as string;
      const body = map[path];
      return typeof body === "number" ? new Response("{}", { status: body }) : new Response(JSON.stringify(body ?? []), { status: 200 });
    }) as typeof globalThis.fetch;
    return { fetch, calls };
  };
  it("asks for press releases with the key in a header, never in the address", async () => {
    const { fetch, calls } = answer({ "press-releases": [article("FRGT", "2026-11-06 09:00:00", "A release")] });
    const read = await readServerNews({ ticker: "FRGT", key: KEY, fetch, now: OPEN });
    expect(read.ok && read.items.map((i) => i.title)).toEqual(["A release"]);
    expect(calls).toHaveLength(1); // a recent release: the fallback isn't asked
    expect(calls[0].url).toBe("https://financialmodelingprep.com/stable/news/press-releases?symbols=FRGT&limit=50");
    expect(calls[0].url).not.toContain(KEY);
    expect(calls[0].headers.apikey).toBe(KEY);
  });
  it("asks the fallback when there is no recent press release", async () => {
    const { fetch, calls } = answer({ "press-releases": [], stock: [article("CSBR", "2026-11-06 08:24:13", "Why CSBR Is Up", { publisher: "Benzinga", site: "benzinga.com", url: "https://www.benzinga.com/a" })] });
    const read = await readServerNews({ ticker: "CSBR", key: KEY, fetch, now: OPEN });
    expect(read).toMatchObject({ ok: true, fallback: true });
    expect(read.ok && read.items.map((i) => [i.title, i.source])).toEqual([["Why CSBR Is Up", "Benzinga"]]);
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual(["/stable/news/press-releases", "/stable/news/stock"]);
  });
  it("says why when the source doesn't answer, without the key, and stops on a refused key or a busy answer", async () => {
    for (const [status, stop] of [[401, true], [403, true], [429, true], [500, false]] as const) {
      const read = await readServerNews({ ticker: "FRGT", key: KEY, fetch: answer({ "press-releases": status }).fetch, now: OPEN });
      expect(read).toEqual({ ok: false, reason: `the source answered ${status}`, stop });
    }
    const broken = (async () => {
      throw new Error(`network down ${KEY}`);
    }) as unknown as typeof globalThis.fetch;
    const read = await readServerNews({ ticker: "FRGT", key: KEY, fetch: broken, now: OPEN });
    expect(read).toEqual({ ok: false, reason: "the source couldn't be reached", stop: false });
    expect(JSON.stringify(read)).not.toContain(KEY);
  });
});

function fakeStore() {
  const state: LookupState = { lastRunAt: OPEN - 60_000, dtPausedUntil: null, ibMd5: null, ibFileTime: null, ibCheckedAt: OPEN, ibOkAt: OPEN, borrowServerDay: null, borrowDesktopDay: DAY };
  const rows = new Map<string, LookupWork>();
  let holder: string | null = null;
  const flags = { failWrites: false };
  const store: LookupStore & { rows: typeof rows; flags: typeof flags } = {
    rows,
    flags,
    async lease(who) {
      if (holder) return false;
      holder = who;
      return true;
    },
    async release(who) {
      if (holder === who) holder = null;
    },
    state: async () => ({ ...state }),
    async saveState(patch) {
      Object.assign(state, patch);
    },
    claimBorrowDay: async () => false,
    handBackBorrow: async () => true,
    work: async () => [...rows.values()].map((row) => ({ ...row })),
    async claim() {
      throw new Error("not used");
    },
    async saveWork(_day, kind, ticker, fields) {
      if (flags.failWrites) throw new Error("today's list can't be written");
      const id = `${kind}|${ticker}`;
      rows.set(id, { ...(rows.get(id) ?? { kind, ticker, tries: 0, nextTryAt: null, lastTriedAt: null, done: false, result: null, posted: false }), ...fields });
    },
  };
  return store;
}

function world(tickers: string[], env: Record<string, string | undefined>) {
  const clock = { now: OPEN };
  const store = fakeStore();
  const lists: GainersLookupLists = { needs: [], borrow: [], tickers, news: tickers.map((ticker) => ({ ticker })), borrowLimitReached: false };
  const source: Record<string, { releases?: unknown; stories?: unknown }> = {};
  const calls: string[] = [];
  const fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    calls.push(`${url.host}${url.pathname}?${url.searchParams.get("symbols") ?? ""}`);
    clock.now += 200; // a request takes a moment
    if (url.host !== "financialmodelingprep.com") return new Response("{}", { status: 404 });
    const mine = source[url.searchParams.get("symbols") as string] ?? {};
    const body = url.pathname.endsWith("/press-releases") ? mine.releases : mine.stories;
    return typeof body === "number" ? new Response("{}", { status: body }) : new Response(JSON.stringify(body ?? []), { status: 200 });
  }) as typeof globalThis.fetch;
  const saved: { ticker: string; items: GainersNewsItemInput[] }[] = [];
  const headlines: string[] = [];
  const lines: string[] = [];
  const run = () =>
    runGainersLookup({
      store,
      lists: async () => lists,
      saveFacts: async () => true,
      saveBorrow: async () => true,
      saveIb: async () => 0,
      ibFor: async () => new Map(),
      ftpGet: async () => Buffer.from(""),
      saveNews: async (ticker, items) => (saved.push({ ticker, items }), items.length),
      postHeadline: async (_day, ticker) => void headlines.push(ticker),
      fetch,
      now: () => clock.now,
      sleep: async (ms) => void (clock.now += ms),
      say: (line) => lines.push(line),
      env,
    });
  const news = () => calls.filter((call) => call.startsWith("financialmodelingprep.com"));
  return { clock, store, lists, source, calls, saved, headlines, lines, run, news };
}

describe("the news part of a run: off", () => {
  it("asks nothing and writes nothing unless the switch is set", async () => {
    for (const value of [undefined, "", "0", "true"]) {
      const w = world(["FRGT"], { ...BASE, GAINERS_NEWS_ON_SERVER: value });
      const result = await w.run();
      expect(result.ran).toBe(true);
      expect(result.news).toBeUndefined();
      expect(w.news()).toEqual([]);
      expect(w.saved).toEqual([]);
      expect([...w.store.rows.keys()].filter((id) => id.startsWith("news|"))).toEqual([]);
    }
  });
  it("needs the job's own switch too", async () => {
    const w = world(["FRGT"], { FMP_API_KEY: KEY, GAINERS_NEWS_ON_SERVER: "1" });
    expect(await w.run()).toEqual({ ran: false, why: "off" });
    expect(w.calls).toEqual([]);
  });
  it("is skipped, with a line, without the key", async () => {
    const w = world(["FRGT"], { GAINERS_LOOKUP_ON_SERVER: "1", GAINERS_NEWS_ON_SERVER: "1" });
    await w.run();
    expect(w.news()).toEqual([]);
    expect(w.lines).toContain("news skipped: FMP_API_KEY isn't set");
  });
});

describe("the news part of a run: shadow", () => {
  it("asks and logs what it would save, with the times, and saves nothing members see", async () => {
    const w = world(["FRGT", "QUIET"], { ...BASE, GAINERS_NEWS_ON_SERVER: "shadow" });
    w.source.FRGT = { releases: [article("FRGT", "2026-11-06 09:55:00", "Freight Co Launches a Thing"), article("FRGT", "2026-10-20 09:00:00", "Freight Co Old News")] };
    const result = await w.run();
    expect(result.news).toBe(2);
    expect(w.saved).toEqual([]);
    expect(w.headlines).toEqual([]);
    const shadow = w.lines.filter((line) => line.startsWith("news shadow"));
    // 9:55 AM New York is 14:55 UTC; fetched 0.2 s after 15:00 UTC: 300 s after the release.
    expect(shadow[0]).toBe('news shadow FRGT: would save "Freight Co Launches a Thing" published 2026-11-06T14:55:00.000Z fetched 2026-11-06T15:00:00.200Z (300 s after; ask 1)');
    expect(shadow[1]).toBe("news shadow FRGT: 2 from the last 30 days, 1 from the last 3; nothing saved (ask 1 of 6, fetched 2026-11-06T15:00:00.200Z)");
    expect(shadow.some((line) => line.startsWith("news shadow QUIET: 0 from the last 30 days, 0 from the last 3; nothing saved"))).toBe(true);
    expect(w.lines.join("\n")).not.toContain(KEY);
    // Its own list remembers the asks (not a table members see): FRGT is done, QUIET is asked again later.
    expect(w.store.rows.get("news|FRGT")).toMatchObject({ done: true, tries: 1 });
    expect(w.store.rows.get("news|QUIET")).toMatchObject({ done: false, tries: 1, nextTryAt: expect.any(Number) });
  });
  it("marks a fallback story in its line", () => {
    const item = { key: "srv:0", published_at: "2026-11-06T14:00:00.000Z", source: "Benzinga", title: "Why", url: "https://b.test/a" };
    expect(shadowLine("CSBR", item, OPEN, 2, true)).toBe('news shadow CSBR: would save "Why" published 2026-11-06T14:00:00.000Z fetched 2026-11-06T15:00:00.000Z (3600 s after; ask 2; from the fallback)');
  });
});

describe("the news part of a run: on", () => {
  const on = { ...BASE, GAINERS_NEWS_ON_SERVER: "1" };
  it("saves a ticker's releases in the table's shape and posts the headline", async () => {
    const w = world(["FRGT"], on);
    const a = article("FRGT", "2026-11-06 09:00:00", "Freight Co Launches a Thing");
    w.source.FRGT = { releases: [a] };
    expect((await w.run()).news).toBe(1);
    expect(w.saved).toEqual([{ ticker: "FRGT", items: [{ key: serverNewsKey(a.url), published_at: "2026-11-06T14:00:00.000Z", source: "GlobeNewswire", title: "Freight Co Launches a Thing", url: a.url }] }]);
    expect(w.headlines).toEqual(["FRGT"]);
    expect(w.store.rows.get("news|FRGT")).toMatchObject({ done: true });
    // Done for the day: later runs don't ask again.
    w.clock.now = OPEN + 3_600_000;
    await w.run();
    expect(w.news()).toHaveLength(1);
  });
  it("an empty answer saves nothing and marks nothing, and the ticker is asked again later", async () => {
    const w = world(["WNW"], on);
    await w.run();
    expect(w.news()).toEqual(["financialmodelingprep.com/stable/news/press-releases?WNW", "financialmodelingprep.com/stable/news/stock?WNW"]);
    expect(w.saved).toEqual([]); // not even an empty save
    expect(w.headlines).toEqual([]);
    expect(w.store.rows.get("news|WNW")).toMatchObject({ done: false, tries: 1, nextTryAt: OPEN + NEWS_RETRY_MS[0] });
    // The desktop's list still has the ticker: nothing here took it off.
    expect(w.lists.news).toEqual([{ ticker: "WNW" }]);
    // Not before its wait is over...
    w.clock.now = OPEN + 60_000;
    await w.run();
    expect(w.news()).toHaveLength(2);
    // ...then again, and this time the release is there.
    w.clock.now = OPEN + NEWS_RETRY_MS[0] + 1_000;
    w.source.WNW = { releases: [article("WNW", "2026-11-06 10:01:00", "WNW Announces a Deal")] };
    await w.run();
    expect(w.saved.map((s) => s.items.map((i) => i.title))).toEqual([["WNW Announces a Deal"]]);
    expect(w.store.rows.get("news|WNW")).toMatchObject({ done: true, tries: 2 });
  });
  it("older releases are saved for the row's panel, but the ticker is still asked again for today's", async () => {
    const w = world(["RUBI"], on);
    w.source.RUBI = { releases: [article("RUBI", "2026-10-30 08:00:00", "Rubi Inc. Reports Results")] };
    await w.run();
    expect(w.saved).toHaveLength(1);
    expect(w.store.rows.get("news|RUBI")).toMatchObject({ done: false, tries: 1 });
  });
  it("asks a ticker at most 6 times a day", async () => {
    const w = world(["WNW"], on);
    for (let i = 0; i < 12; i++) {
      await w.run();
      w.clock.now += 31 * 60_000;
    }
    expect(w.news().filter((call) => call.includes("press-releases"))).toHaveLength(NEWS_TRIES);
    expect(NEWS_TRIES).toBe(6);
    expect(w.saved).toEqual([]);
  });
  it("asks nothing when its own list can't be written (the migration isn't applied)", async () => {
    const w = world(["FRGT", "RUBI"], on);
    w.store.flags.failWrites = true;
    const result = await w.run();
    expect(result.ran).toBe(true);
    expect(w.news()).toEqual([]);
    expect(w.saved).toEqual([]);
    expect(w.lines.some((line) => line.startsWith("news: today's list can't be written"))).toBe(true);
  });
  it("stops for this run on a refused key, and carries on after any other failure", async () => {
    const refused = world(["AAA", "BBB"], on);
    refused.source.AAA = { releases: 401 };
    await refused.run();
    expect(refused.news()).toEqual(["financialmodelingprep.com/stable/news/press-releases?AAA"]);
    const flaky = world(["AAA", "BBB"], on);
    flaky.source.AAA = { releases: 500 };
    flaky.source.BBB = { releases: [article("BBB", "2026-11-06 09:00:00", "BBB News")] };
    await flaky.run();
    expect(flaky.saved.map((s) => s.ticker)).toEqual(["BBB"]);
    expect(flaky.store.rows.get("news|AAA")).toMatchObject({ done: false, tries: 1 });
  });
  it("leaves tickers the source can't take, and a failed save isn't done", async () => {
    const w = world(["BRK B", "FRGT"], on);
    w.source.FRGT = { releases: [article("FRGT", "2026-11-06 09:00:00", "A release")] };
    const run = runGainersLookup({
      store: w.store,
      lists: async () => w.lists,
      saveFacts: async () => true,
      saveBorrow: async () => true,
      saveIb: async () => 0,
      ibFor: async () => new Map(),
      ftpGet: async () => Buffer.from(""),
      saveNews: async () => null,
      postHeadline: async (_day, ticker) => void w.headlines.push(ticker),
      fetch: (async (input: RequestInfo | URL) => {
        const url = new URL(String(input));
        w.calls.push(`${url.host}${url.pathname}?${url.searchParams.get("symbols")}`);
        return new Response(JSON.stringify(w.source[url.searchParams.get("symbols") as string]?.releases ?? []), { status: 200 });
      }) as typeof globalThis.fetch,
      now: () => w.clock.now,
      sleep: async () => {},
      say: (line) => w.lines.push(line),
      env: on,
    });
    await run;
    expect(w.news()).toEqual(["financialmodelingprep.com/stable/news/press-releases?FRGT"]);
    expect(w.lines).toContain("FRGT news: couldn't save (ask 1 of 6)");
    expect(w.headlines).toEqual([]);
  });
});

describe("saving the server's releases", () => {
  const item: GainersNewsItemInput = { key: "srv:0123456789abcdef", published_at: "2026-11-06T14:00:00.000Z", source: "GlobeNewswire", title: "A release", url: "https://example.test/a" };
  it("never goes through the save that marks a ticker read for the day", async () => {
    const rpc = vi.fn(async () => ({ data: 1, error: null }));
    expect(await saveGainersNewsServer({ rpc } as never, "FRGT", [item])).toBe(1);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("save_chat_gainers_news_server", { p_ticker: "FRGT", p_items: [item] });
    expect(rpc).not.toHaveBeenCalledWith("save_chat_gainers_news", expect.anything());
  });
  it("an empty read reaches no database function at all", async () => {
    const rpc = vi.fn(async () => ({ data: 0, error: null }));
    expect(await saveGainersNewsServer({ rpc } as never, "FRGT", [])).toBe(0);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("says so when it can't be saved, and the clean-up never throws", async () => {
    expect(await saveGainersNewsServer({ rpc: async () => ({ data: null, error: { message: "function does not exist" } }) } as never, "FRGT", [item])).toBeNull();
    const rpc = vi.fn(async () => {
      throw new Error("down");
    });
    await expect(dropServerNewsCopies({ rpc } as never, "FRGT")).resolves.toBeUndefined();
    expect(rpc).toHaveBeenCalledWith("chat_gainers_news_drop_server_copies", { p_ticker: "FRGT" });
  });
});
