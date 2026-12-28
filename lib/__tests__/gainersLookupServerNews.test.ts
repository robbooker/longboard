import { describe, expect, it, vi } from "vitest";
import type { GainersLookupLists } from "../chatGainersLookup";
import { dropServerNewsCopies, saveGainersNewsServer } from "../chatGainersLookup";
import type { GainersNewsItemInput } from "../chatGainersNews";
import { runGainersLookup } from "../gainersLookupServer";
import type { LookupState, LookupStore, LookupWork } from "../gainersLookupStore";
import { FALLBACK_MAX_ITEMS, NEWS_CAP_MS, NEWS_FAILS_PER_RUN, NEWS_RETRY_MS, NEWS_TRIES, dayStart, fmpNewsItem, isPressRelease, readServerNews, serverNewsEnv, serverNewsItems, serverNewsKey, shadowLine } from "../gainersLookupServerNews";
import { rowNewsItems } from "../chatGainersRowNews";
import { mergeNewsFeed } from "../chatNews";
import { gainerHeadlines } from "../producerFeed";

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
  it("leaves out law firms' notices to investors, and keeps a company's own news about lawyers and lawsuits", () => {
    const titled = (title: string) => fmpNewsItem({ ...article("FRGT", "2026-11-06 09:00:00", "A release"), title }, "FRGT", OPEN);
    for (const title of [
      "Freight Investor News: If You Have Suffered Losses in Freight Holdings (NASDAQ: FRGT), You Are Encouraged to Contact The Rosen Law Firm About Your Rights",
      "BRODSKY & SMITH SHAREHOLDER UPDATE: Notifying Investors of the Following Investigations",
      "FRGT Stock Alert: Halper Sadeh LLC is Investigating Whether Freight Inc. is Obtaining a Fair Price for its Shareholders",
      "Bronstein, Gewirtz & Grossman, LLC Encourages Freight Inc. (FRGT) Stockholders to Inquire about Securities Investigation",
      "Freight Inc. Sued for Securities Law Violations - Contact the DJS Law Group to Discuss Your Rights - FRGT",
      "FRGT Investors Have Opportunity to Lead Freight Inc. Securities Lawsuit",
      "Lost Money on Freight Inc. Stock? Contact Us",
      "Scott+Scott Attorneys at Law LLP Opens Investigation Into Freight Inc. (FRGT)",
      "Levi &amp; Korsinsky Reminds Freight Inc. Holders of the Deadline",
      "ROSEN, A LEADING LAW FIRM, Encourages Freight Inc. Holders to Secure Counsel Before Important Deadline",
      "The Law Offices of Howard G. Smith Announces Investigation of Freight Inc. on Behalf of Investors",
      "Freight Holders: You’ve Suffered Losses and May Have Rights",
      "The Law Offices of Frank R. Cruz Continues Its Investigation of Freight Inc. (FRGT)",
      "Freight Inc. Appoints New CFO Amid Accounting Probe: Pomerantz Law Firm Investigates Claims",
      "Freight Retains Auditor: Pomerantz LLP Investigates Claims",
    ]) expect(titled(title), title).toBeNull();
    for (const title of [
      "Freight Files Lawsuit Against Competitor Seeking Recovery of 837 Bitcoin",
      "Freight Engages Law Firm to Investigate Possible Market Manipulation",
      "Freight Announces Dismissal of Securities Fraud Lawsuit",
      "SEC investigation of Freight discontinued without enforcement action",
      "Freight to Present at the Rosenblatt Technology Conference",
      "Freight Appoints Jane Rosen as Chief Financial Officer",
      "Freight Names Dr. Michael Rosen, MD, PhD, as Chief Medical Officer",
      "Freight Engages The Law Offices of John Smith to Investigate Illegal Naked Short Selling",
      "Freight Retains Kaplan Fox to Investigate Potential Market Manipulation",
      "Freight Has Retained Kaplan Fox to Investigate Potential Market Manipulation",
      "Freight Announces Engagement of Kaplan Fox to Review Trading Activity",
      "Freight Names David Rosen, General Counsel",
      "Freight Reports Third Quarter Results With Narrower Losses",
      "Freight Provides Shareholder Update Regarding Broker-Assisted Trading",
      "Freight Receives FDA Clearance of Investigational New Drug Application",
      "Freight Investors Have Opportunity to Join Results Webcast",
    ]) expect(titled(title), title).not.toBeNull();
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
  it("keys a press release srv: and a news story srvn:, and a wire's own release in the stock news is a press release", () => {
    const items = serverNewsItems("RUBI", [lastWeek], [story("2026-11-06 08:24:13", "Why Rubi Is Up"), article("RUBI", "2026-11-06 09:45:00", "Rubi Inc. Announces a Moratorium")], OPEN);
    expect(items.map((i) => [i.title, i.key.split(":")[0], isPressRelease(i)])).toEqual([
      ["Rubi Inc. Announces a Moratorium", "srv", true],
      ["Why Rubi Is Up", "srvn", false],
      ["Rubi Inc. Reports Results", "srv", true],
    ]);
    expect(serverNewsKey("https://x.test/a", "story")).toMatch(/^srvn:[0-9a-f]{32}$/);
    expect(serverNewsKey("https://x.test/a")).toMatch(/^srv:[0-9a-f]{32}$/);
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
  const state: LookupState = { lastRunAt: OPEN - 60_000, dtPausedUntil: null, ibMd5: null, ibFileTime: null, ibCheckedAt: null, ibOkAt: OPEN, borrowServerDay: null, borrowDesktopDay: DAY };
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
  const ftp = { ms: 0 };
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
      ftpGet: async (name) => {
        calls.push(`ib/${name}`);
        clock.now += ftp.ms;
        return Buffer.from("");
      },
      saveNews: async (ticker, items) => (saved.push({ ticker, items }), items.length),
      postHeadline: async (_day, ticker) => void headlines.push(ticker),
      fetch,
      now: () => clock.now,
      sleep: async (ms) => void (clock.now += ms),
      say: (line) => lines.push(line),
      env,
    });
  const news = () => calls.filter((call) => call.startsWith("financialmodelingprep.com"));
  return { clock, store, lists, source, calls, saved, headlines, lines, run, news, ftp };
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
    expect(shadowLine("CSBR", item, OPEN, 2, true)).toBe('news shadow CSBR: would save "Why" published 2026-11-06T14:00:00.000Z fetched 2026-11-06T15:00:00.000Z (3600 s after; ask 2; a news story, not a press release)');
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
    // The failed ask isn't counted; it is tried again after the usual wait.
    expect(flaky.store.rows.get("news|AAA")).toMatchObject({ done: false, tries: 0, nextTryAt: OPEN + NEWS_RETRY_MS[0] });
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
    await expect(dropServerNewsCopies({ rpc } as never, "FRGT", () => {})).resolves.toBe("failed");
    expect(rpc).toHaveBeenCalledWith("chat_gainers_news_drop_server_copies", { p_ticker: "FRGT" });
  });
});

describe("review fixes", () => {
  const on = { ...BASE, GAINERS_NEWS_ON_SERVER: "1" };
  const benzinga = (ticker: string, time: string, title: string) => article(ticker, time, title, { publisher: "Benzinga", site: "benzinga.com", url: `https://www.benzinga.com/${encodeURIComponent(title)}` });

  it("C: a save that came only from the stock-news fallback never asks for a headline", async () => {
    const w = world(["CSBR"], on);
    w.source.CSBR = { releases: [], stories: [benzinga("CSBR", "2026-11-06 08:24:13", "Why CSBR Is Up")] };
    await w.run();
    expect(w.saved.map((s) => s.items.map((i) => i.key.split(":")[0]))).toEqual([["srvn"]]);
    expect(w.headlines).toEqual([]);
    // And a story never ends the day's asks: the press release is still looked for.
    expect(w.store.rows.get("news|CSBR")).toMatchObject({ done: false, tries: 1 });
    // The wire's own release, found in the stock news, is a press release: it may be the headline.
    const wire = world(["CSBR"], on);
    wire.source.CSBR = { releases: [], stories: [article("CSBR", "2026-11-06 07:00:00", "CSBR Announces a Licensing Deal")] };
    await wire.run();
    expect(wire.headlines).toEqual(["CSBR"]);
    expect(wire.store.rows.get("news|CSBR")).toMatchObject({ done: true });
  });

  it("D: news runs after Interactive Brokers and the borrow checks, and only in what is left of the run", async () => {
    const w = world(["FRGT"], on);
    w.source.FRGT = { releases: [article("FRGT", "2026-11-06 09:00:00", "A release")] };
    await w.run();
    const ib = w.calls.findIndex((call) => call.startsWith("ib/"));
    const news = w.calls.findIndex((call) => call.startsWith("financialmodelingprep.com"));
    expect(ib).toBeGreaterThanOrEqual(0);
    expect(news).toBeGreaterThan(ib);
    // A run whose other parts used up its time asks for no news at all.
    const late = world(["FRGT"], on);
    late.ftp.ms = 50_000;
    const result = await late.run();
    expect(late.news()).toEqual([]);
    expect(result.news).toBeUndefined();
  });

  it("D: never longer than its cap, however many tickers are waiting", async () => {
    const tickers = Array.from({ length: 80 }, (_, i) => `T${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))}`);
    const w = world(tickers, on);
    await w.run();
    const first = OPEN; // the fake IB answers at once here
    const asked = w.news().filter((call) => call.includes("press-releases")).length;
    expect(asked).toBeGreaterThan(5);
    expect(asked).toBeLessThan(tickers.length);
    // Each empty ticker is two requests of 0.2 s and a 0.3 s gap: the last one starts inside the cap.
    expect(w.clock.now - first).toBeLessThan(NEWS_CAP_MS + 1_000);
    // The rest are picked up by the next runs.
    w.clock.now += 60_000;
    await w.run();
    expect(w.news().filter((call) => call.includes("press-releases")).length).toBeGreaterThan(asked);
  });

  it("E: an outage doesn't spend the day's asks, and a run stops after a few failures", async () => {
    const w = world(["AAA", "BBB", "CCC", "DDD"], on);
    for (const t of ["AAA", "BBB", "CCC", "DDD"]) w.source[t] = { releases: 500 };
    await w.run();
    expect(w.news()).toHaveLength(NEWS_FAILS_PER_RUN); // not all four
    // Two hours of failing, every few minutes.
    for (let i = 0; i < 40; i++) {
      w.clock.now += 3 * 60_000;
      await w.run();
    }
    // No ask was counted for anyone (the run stops at its failure cap, so the later tickers weren't even tried).
    for (const t of ["AAA", "BBB", "CCC", "DDD"]) expect(w.store.rows.get(`news|${t}`)?.tries ?? 0).toBe(0);
    expect(w.store.rows.get("news|AAA")).toMatchObject({ tries: 0, done: false });
    expect(w.saved).toEqual([]);
    // The source is back: every ticker still has all its asks.
    for (const t of ["AAA", "BBB", "CCC", "DDD"]) w.source[t] = { releases: [] };
    const before = w.news().length;
    for (let i = 0; i < 40; i++) {
      w.clock.now += 31 * 60_000;
      if (w.clock.now > Date.parse("2026-11-06T23:30:00Z")) break;
      await w.run();
    }
    for (const t of ["AAA", "BBB", "CCC", "DDD"]) expect(w.store.rows.get(`news|${t}`)?.tries).toBeGreaterThanOrEqual(3);
    expect(w.news().length).toBeGreaterThan(before);
  });

  it("E: a failed ask waits the usual time, it isn't hammered every minute", async () => {
    const w = world(["AAA"], on);
    w.source.AAA = { releases: 500 };
    await w.run();
    w.clock.now = OPEN + 60_000;
    await w.run();
    expect(w.news()).toHaveLength(1);
    w.clock.now = OPEN + NEWS_RETRY_MS[0] + 1_000;
    await w.run();
    expect(w.news()).toHaveLength(2);
  });

  it("F: yesterday afternoon's release doesn't end the asks; one from today (since 4 AM New York) does", async () => {
    expect(new Date(dayStart(DAY)).toISOString()).toBe("2026-11-06T09:00:00.000Z"); // 4 AM in New York, standard time
    expect(new Date(dayStart("2026-07-06")).toISOString()).toBe("2026-07-06T08:00:00.000Z"); // summer
    const w = world(["HTCR", "EARL", "PREM"], on);
    w.source.HTCR = { releases: [article("HTCR", "2026-11-05 16:05:00", "HTCR Enters an Agreement")] }; // 18 hours ago
    w.source.EARL = { releases: [article("EARL", "2026-11-06 03:59:00", "EARL Before the Day Starts")] };
    w.source.PREM = { releases: [article("PREM", "2026-11-06 04:00:00", "PREM At the Start of the Day")] };
    await w.run();
    expect(w.saved.map((s) => s.ticker)).toEqual(["HTCR", "EARL", "PREM"]); // all saved for the panel
    expect(w.store.rows.get("news|HTCR")).toMatchObject({ done: false, tries: 1 });
    expect(w.store.rows.get("news|EARL")).toMatchObject({ done: false, tries: 1 });
    expect(w.store.rows.get("news|PREM")).toMatchObject({ done: true, tries: 1 });
    // HTCR stays on the bounded schedule: 6 asks, no more.
    for (let i = 0; i < 12; i++) {
      w.clock.now += 31 * 60_000;
      await w.run();
    }
    expect(w.news().filter((call) => call === "financialmodelingprep.com/stable/news/press-releases?HTCR")).toHaveLength(NEWS_TRIES);
  });

  it("F: what shadow mode noted never counts as saved once the switch is 1", async () => {
    const w = world(["FRGT", "QUIET"], { ...BASE, GAINERS_NEWS_ON_SERVER: "shadow" });
    w.source.FRGT = { releases: [article("FRGT", "2026-11-06 09:00:00", "Freight Co Launches a Thing")] };
    // Shadow: FRGT is "done", QUIET used all its asks. Nothing saved.
    for (let i = 0; i < 8; i++) {
      await w.run();
      w.clock.now += 31 * 60_000;
    }
    expect(w.store.rows.get("news|FRGT")).toMatchObject({ done: true, result: { mode: "shadow" } });
    expect(w.store.rows.get("news|QUIET")).toMatchObject({ tries: NEWS_TRIES });
    expect(w.saved).toEqual([]);
    // Switched to 1 mid-day: both are asked afresh, and FRGT is saved.
    const before = w.news().length;
    const live = { ...w, env: on };
    await runGainersLookup({
      store: w.store,
      lists: async () => w.lists,
      saveFacts: async () => true,
      saveBorrow: async () => true,
      saveIb: async () => 0,
      ibFor: async () => new Map(),
      ftpGet: async () => Buffer.from(""),
      saveNews: async (ticker, items) => (w.saved.push({ ticker, items }), items.length),
      postHeadline: async (_day, ticker) => void w.headlines.push(ticker),
      fetch: (async (input: RequestInfo | URL) => {
        const url = new URL(String(input));
        w.calls.push(`${url.host}${url.pathname}?${url.searchParams.get("symbols")}`);
        const mine = w.source[url.searchParams.get("symbols") as string] ?? {};
        return new Response(JSON.stringify((url.pathname.endsWith("/press-releases") ? mine.releases : mine.stories) ?? []), { status: 200 });
      }) as typeof globalThis.fetch,
      now: () => w.clock.now,
      sleep: async () => {},
      say: (line) => w.lines.push(line),
      env: live.env,
    });
    expect(w.news().length).toBeGreaterThan(before);
    expect(w.saved.map((s) => s.ticker)).toEqual(["FRGT"]);
    expect(w.store.rows.get("news|FRGT")).toMatchObject({ done: true, tries: 1, result: { mode: "on" } });
    expect(w.store.rows.get("news|QUIET")).toMatchObject({ done: false, tries: 1, result: { mode: "on" } });
  });

  it("F: when on, a ticker is never done without its save", async () => {
    const w = world(["FRGT"], on);
    w.source.FRGT = { releases: [article("FRGT", "2026-11-06 09:00:00", "A release")] };
    await runGainersLookup({
      store: w.store,
      lists: async () => w.lists,
      saveFacts: async () => true,
      saveBorrow: async () => true,
      saveIb: async () => 0,
      ibFor: async () => new Map(),
      ftpGet: async () => Buffer.from(""),
      saveNews: async () => null,
      fetch: (async () => new Response(JSON.stringify(w.source.FRGT.releases), { status: 200 })) as typeof globalThis.fetch,
      now: () => w.clock.now,
      sleep: async () => {},
      say: () => {},
      env: on,
    });
    expect(w.store.rows.get("news|FRGT")).toMatchObject({ done: false, tries: 1 });
  });

  it("A: a server row beside a desktop copy of the same release shows once everywhere it is read", () => {
    const at = "2026-11-06T14:00:00.000Z";
    const rows = [
      { ticker: "RUBI", item_key: "srv:0123456789abcdef", published_at: at, source: "GlobeNewswire", title: "Rubi Inc. Announces a Moratorium", url: "https://wire.example.test/a" },
      { ticker: "RUBI", item_key: "dt:abcd1234", published_at: at, source: "GlobeNewswire", title: "Rubi Inc. Announces a Moratorium", url: "https://dilution.news/abcd1234" },
      { ticker: "RUBI", item_key: "dt:pr_000000000000000000000001", published_at: at, source: "", title: "Rubi Inc. Announces a Moratorium", url: "" },
    ];
    expect(rowNewsItems(rows, "RUBI", OPEN)).toHaveLength(1); // the row's panel
    expect(mergeNewsFeed({ dtRows: rows, gainers: ["RUBI"], now: OPEN })).toHaveLength(1); // the News Feed
    expect(gainerHeadlines(rows, OPEN).get("RUBI")).toHaveLength(1); // the Producer morning feed
  });

  it("B: the clean-up logs a failure, and says nothing when the function isn't there yet", async () => {
    const lines: string[] = [];
    const say = (line: string) => lines.push(line);
    expect(await dropServerNewsCopies({ rpc: async () => ({ data: 2, error: null }) } as never, "FRGT", say)).toBe(2);
    expect(await dropServerNewsCopies({ rpc: async () => ({ data: null, error: { code: "PGRST202", message: "Could not find the function" } }) } as never, "FRGT", say)).toBe("none");
    expect(await dropServerNewsCopies({ rpc: async () => ({ data: null, error: { code: "42883", message: "function does not exist" } }) } as never, "FRGT", say)).toBe("none");
    expect(lines).toEqual([]);
    expect(await dropServerNewsCopies({ rpc: async () => ({ data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } }) } as never, "FRGT", say)).toBe("failed");
    const thrown = (async () => {
      throw new Error("down");
    }) as never;
    expect(await dropServerNewsCopies({ rpc: thrown } as never, "RUBI", say)).toBe("failed");
    expect(lines).toEqual([
      "gainers-lookup: FRGT news: the clean-up of the server's copies failed; a release may be listed twice until the next read",
      "gainers-lookup: RUBI news: the clean-up of the server's copies failed; a release may be listed twice until the next read",
    ]);
  });
});
