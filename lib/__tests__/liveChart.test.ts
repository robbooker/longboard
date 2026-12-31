import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addPrice, addRows, afterSplit, candleLeft, candlesOf, candleStart, companyName, easternClock, extended, frameName, frameOf, FRAMES, inOldShares, joined, reconcile, symbolOf, todayWithStudies, withDaily, tradingHours, withStudies, type Bar, type FeedMessage, type DayClose, type Frame, type Minutes } from "@/lib/liveChart/bars";
import type { Watch } from "@/lib/liveChart/watch";

const mock = vi.hoisted(() => ({ auth: null as unknown, aggs: vi.fn(), get: vi.fn() }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: vi.fn(async () => mock.auth) }));
vi.mock("@/lib/polygon/client", () => ({ polygonAggsAll: mock.aggs, polygonGet: mock.get }));

const at = (iso: string) => Date.parse(iso);
const OPEN = at("2026-12-30T14:30:00Z"); // 9:30 AM in New York
const bar = (t: number, c: number, v = 100): Bar => ({ t, o: c, h: c, l: c, c, v });

describe("live chart arithmetic", () => {
  it("reads what was typed as a symbol, and refuses what cannot be one", () => {
    expect(["dfli", " $AAPL ", "brk.b", "BRK-B", "brk/b", "f"].map(symbolOf)).toEqual(["DFLI", "AAPL", "BRK.B", "BRK.B", "BRK.B", "F"]);
    expect(["", " ", "A,FMV.*", "*", "TOOLONGX", "../x", "1ABC", "A.B.C", "A B C"].map(symbolOf)).toEqual(Array(9).fill(null));
  });

  it("knows New York time in winter and summer, and the hours prices can come", () => {
    expect(new Date(easternClock(OPEN)).toISOString()).toBe("2026-12-30T09:30:00.000Z");
    expect(new Date(easternClock(at("2026-07-01T13:30:00Z"))).toISOString()).toBe("2026-07-01T09:30:00.000Z");
    expect([extended(OPEN - 60_000), extended(OPEN), extended(at("2026-12-30T21:00:00Z"))]).toEqual([true, false, true]);
    expect([tradingHours(at("2026-12-30T08:59:00Z")), tradingHours(at("2026-12-30T09:00:00Z")), tradingHours(at("2026-12-31T00:59:00Z")), tradingHours(at("2026-12-31T01:00:00Z"))]).toEqual([false, true, true, false]);
    expect(tradingHours(at("2027-01-02T15:00:00Z"))).toBe(false); // a Saturday
  });

  it("builds a candle from prices, then takes the finished minutes over them", () => {
    const minutes: Minutes = new Map();
    addPrice(minutes, OPEN + 1_000, 3);
    addPrice(minutes, OPEN + 2_000, 3.5);
    addPrice(minutes, OPEN + 3_000, 2.9);
    expect(candlesOf(minutes)).toEqual([{ t: OPEN, o: 3, h: 3.5, l: 2.9, c: 2.9, v: 0 }]);
    addRows(minutes, [[OPEN, 2.95, 3.6, 2.85, 3.1, 5000]], OPEN + 61_000);
    addPrice(minutes, OPEN + 59_500, 9); // a late price for a finished minute
    addPrice(minutes, OPEN + 61_000, 3.7);
    expect(candlesOf(minutes)).toEqual([{ t: OPEN, o: 2.95, h: 3.7, l: 2.85, c: 3.7, v: 5000 }]);
    addPrice(minutes, OPEN + 121_000, 3.8);
    expect(candlesOf(minutes).map((c) => c.t)).toEqual([OPEN, OPEN + 120_000]);
  });

  it("leaves an open minute to its prices, and drops one that was priced but never traded", () => {
    const minutes: Minutes = new Map();
    addPrice(minutes, OPEN + 40_000, 3.4);
    reconcile(minutes, { day: "2026-12-30", now: OPEN + 45_000, minutes: [[OPEN, 3, 3, 3, 3, 10]] });
    expect(minutes.get(OPEN)).toMatchObject({ c: 3.4, done: false });
    reconcile(minutes, { day: "2026-12-30", now: OPEN + 170_000, minutes: [] });
    expect(minutes.size).toBe(1); // it may only be late
    reconcile(minutes, { day: "2026-12-30", now: OPEN + 190_000, minutes: [] });
    expect(minutes.size).toBe(0);
  });

  it("leaves a halt as a gap and carries on after it", () => {
    const minutes: Minutes = new Map();
    addRows(minutes, [[OPEN, 2, 2, 2, 2, 100], [OPEN + 600_000, 3, 3, 3, 3, 100]], Infinity);
    expect(candlesOf(minutes).map((c) => c.t)).toEqual([OPEN, OPEN + 600_000]);
  });

  it("makes longer candles, the 4-hour ones from 4 AM in New York in winter and in summer", () => {
    expect(FRAMES.map(frameName)).toEqual(["1 min", "2 min", "5 min", "15 min", "30 min", "1 hour", "4 hour"]);
    expect([frameOf("240"), frameOf(2), frameOf("3"), frameOf(null), frameOf("2x")]).toEqual([240, 2, null, null, null]);
    const start = (iso: string, frame: Frame) => new Date(candleStart(at(iso), frame)).toISOString().slice(0, 16);
    expect([start("2026-12-30T14:59:30Z", 240), start("2026-12-30T17:00:00Z", 240), start("2026-07-01T14:59:30Z", 240), start("2026-12-30T14:59:30Z", 15)])
      .toEqual(["2026-12-30T13:00", "2026-12-30T17:00", "2026-07-01T12:00", "2026-12-30T14:45"]);
    const bars = [bar(OPEN - 60_000, 2), { ...bar(OPEN, 3), h: 5 }, { ...bar(OPEN + 60_000, 4), l: 1 }, bar(OPEN + 5 * 60_000, 6)];
    expect(joined(bars, 5)).toEqual([bar(OPEN - 5 * 60_000, 2), { t: OPEN, o: 3, h: 5, l: 1, c: 4, v: 200 }, bar(OPEN + 5 * 60_000, 6)]);
    expect(joined(bars, 240)).toEqual([{ t: OPEN - 90 * 60_000, o: 2, h: 6, l: 1, c: 6, v: 400 }]);
  });

  it("says how long a candle has left, and names the company without its kind of share", () => {
    expect([candleLeft(OPEN, 2), candleLeft(OPEN + 73_000, 2), candleLeft(at("2026-12-30T14:59:00Z"), 240)]).toEqual([120_000, 47_000, 2 * 3_600_000 + 60_000]);
    expect(["Dragonfly Energy Holdings Corp. Common Stock (NV)", "Dogness (International) Corporation Class A Common Stock", "Alphabet Inc. Class C Capital Stock", "Alibaba Group Holding Limited American Depositary Shares, each represents eight Ordinary Shares", "ProShares  UltraPro QQQ", "Apple Inc."].map(companyName))
      .toEqual(["Dragonfly Energy Holdings Corp.", "Dogness (International) Corporation", "Alphabet Inc.", "Alibaba Group Holding Limited", "ProShares UltraPro QQQ", "Apple Inc."]);
  });

  it("starts the day of a split at a price of the new shares", () => {
    const next: [number, number, number, number, number, number] = [OPEN + 60_000, 1.62, 1.8, 1.6, 1.7, 9];
    expect(afterSplit([[OPEN, 0.32, 1.7, 0.32, 1.62, 5], next], 1.4)).toEqual([[OPEN, 1.62, 1.7, 1.62, 1.62, 5], next]);
    expect(afterSplit([[OPEN, 0.33, 0.33, 0.33, 0.33, 0], next], 1.4)).toEqual([next]);
    // A real fall, and an ordinary open, stay as they are.
    for (const rows of [[[OPEN, 0.6, 0.6, 0.5, 0.5, 5] as typeof next, next], [[OPEN, 1.5, 1.7, 0.6, 1.62, 5] as typeof next, next], []]) expect(afterSplit(rows, 1.4)).toEqual(rows);
  });

  it("knows candles from before a split, small ones too, and drops what came before the first real minute", () => {
    const today = { day: "2026-12-30", now: OPEN + 600_000, minutes: [[OPEN + 60_000, 3, 3, 3, 3, 5]] as [number, number, number, number, number, number][] };
    expect([[{ c: 2 }], [{ c: 3 }], [{ c: 3.01 }], [], undefined].map((past) => inOldShares(past, { ...today, split: 3 }))).toEqual([true, false, false, false, false]);
    expect(inOldShares([{ c: 2 }], today)).toBe(false);
    const minutes: Minutes = new Map();
    addRows(minutes, [[OPEN, 0.3, 0.3, 0.3, 0.3, 0]], Infinity);
    reconcile(minutes, today);
    expect(minutes.size).toBe(2);
    reconcile(minutes, { ...today, split: 3 });
    expect([...minutes.keys()]).toEqual([OPEN + 60_000]);
  });

  it("averages the last 200 closes and starts the VWAP again each day", () => {
    const yesterday = Array.from({ length: 199 }, (_, i) => bar(OPEN - 86_400_000 + i * 120_000, 1));
    const minutes: Minutes = new Map();
    addRows(minutes, [[OPEN, 2, 4, 2, 3, 100], [OPEN + 120_000, 3, 6, 3, 6, 300]], Infinity);
    expect(withStudies(yesterday).every((c) => c.sma === null && c.vwap === 1)).toBe(true);
    const [first, second] = todayWithStudies(yesterday, minutes);
    expect(first.sma).toBeCloseTo((199 + 3) / 200, 10);
    expect(second.sma).toBeCloseTo((198 + 3 + 6) / 200, 10);
    expect(first.vwap).toBeCloseTo(3, 10);
    expect(second.vwap).toBeCloseTo((3 * 100 + 5 * 300) / 400, 10);
    // The same numbers as working the whole history out in one go.
    expect(withStudies([...yesterday, ...candlesOf(minutes)]).slice(-2)).toEqual([first, second]);
  });

  it("gives a 4-hour candle the daily chart's 200 SMA as it stood then", () => {
    // 200 days that closed at 1, then December 29 at 41 and nothing yet for December 30.
    const midnight = at("2026-12-29T05:00:00Z"), DAY = 86_400_000;
    const days: DayClose[] = [...Array.from({ length: 200 }, (_, i): DayClose => [midnight - (200 - i) * DAY, 1]), [midnight, 41]];
    const four = (day: string, close: number) => ["09", "13", "17", "21"].map((hour) => bar(at(`2026-12-${day}T${hour}:00:00Z`), close));
    const daily = (closes: DayClose[]) => withDaily(withStudies([...four("29", 21), ...four("30", 11)]), closes).map((c) => c.daily && Number(c.daily.toFixed(6)));
    // Before the open yesterday's; the price so far in the day; from 4 PM the official close, or the last price of the day while there is none.
    expect(daily(days)).toEqual([1, 1.1, 1.1, 1.2, 1.2, 1.25, 1.25, 1.25]);
    // 9 AM: the candle that began at 8 is still before the open. With nothing yet today there is nothing to say.
    const nine: Minutes = new Map(), past = withStudies(four("29", 21));
    expect(todayWithStudies(past, nine, 240, days)).toEqual([]);
    addPrice(nine, at("2026-12-30T14:00:00Z"), 11);
    expect(todayWithStudies(past, nine, 240, days).map((c) => c.daily)).toEqual([1.2]);
    addPrice(nine, at("2026-12-30T14:30:00Z"), 11);
    expect(todayWithStudies(past, nine, 240, days).map((c) => Number(c.daily!.toFixed(6)))).toEqual([1.25]);
    expect(daily(days.slice(3))).toEqual([null, null, null, null, null, null, null, null]);
    expect(withStudies([bar(OPEN, 1)])[0].daily).toBeNull();
  });

  it("starts the VWAP at 4 AM, not at midnight", () => {
    const four = at("2026-12-30T09:00:00Z");
    expect(withStudies([{ ...bar(four - 120_000, 2) }, { ...bar(four, 4) }])[1].vwap).toBe(4);
  });

  it("shows no VWAP before any volume is known", () => {
    const minutes: Minutes = new Map();
    addPrice(minutes, OPEN, 3);
    expect(todayWithStudies([], minutes)[0]).toMatchObject({ sma: null, vwap: null });
  });
});

describe("live chart price feed", () => {
  let subscribe: typeof import("@/lib/liveChart/feed.server").subscribe;
  type Snap = Record<string, unknown>;
  let asked: { symbols: string[]; key: string | null; signal: AbortSignal }[];
  let answer: (symbols: string[]) => Snap[] | number | Promise<never>;
  const ROUND = 500;
  const nano = (ms: number) => ms * 1e6;
  const snap = (ticker: string, fmv: number, t = Date.now(), extra: Snap = {}): Snap => ({ ticker, fmv, fmv_last_updated: nano(t), ...extra });
  /** A finished minute, dated a second after it ended, as the provider does. */
  const minute = (start: number, [open, high, low, close, volume]: number[]) => ({ last_minute: { open, high, low, close, volume, last_updated: nano(start + 61_100) } });
  const go = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const pricesIn = (heard: FeedMessage[]) => heard.flatMap((m) => (m.type === "price" ? [m.price] : []));
  beforeEach(async () => {
    vi.useFakeTimers({ now: OPEN });
    vi.resetModules();
    asked = [];
    answer = (symbols) => symbols.map((s) => snap(s, 3));
    vi.stubGlobal("fetch", vi.fn(async (url: string, { headers, signal }: { headers: Record<string, string>; signal: AbortSignal }) => {
      const { origin, pathname, searchParams } = new URL(url);
      expect([origin + pathname, searchParams.get("limit"), url.includes("synthetic-key")]).toEqual(["https://api.polygon.io/v3/snapshot", "250", false]);
      const symbols = searchParams.get("ticker.any_of")!.split(",");
      asked.push({ symbols, key: headers.Authorization, signal });
      const results = await answer(symbols);
      return typeof results === "number" ? new Response("secret words", { status: results }) : Response.json({ results });
    }));
    vi.stubEnv("POLYGON_API_KEY", "synthetic-key");
    ({ subscribe } = await import("@/lib/liveChart/feed.server"));
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

  it("asks once for everyone, tells each price and finished minute once, and stops when the last one leaves", async () => {
    const a: FeedMessage[] = [], b: FeedMessage[] = [];
    const bar = minute(OPEN - 60_000, [3, 4, 2, 3.5, 900]);
    answer = () => [{ ticker: "DFLI", error: "NOT_FOUND" }, snap("DFLI", 3.41, OPEN + Math.floor((Date.now() - OPEN) / 1_000) * 1_000, bar)];
    const leaveA = subscribe("DFLI", (m) => a.push(m));
    const leaveB = subscribe("DFLI", (m) => b.push(m));
    await go(0);
    expect(asked).toMatchObject([{ symbols: ["DFLI"], key: "Bearer synthetic-key" }]);
    const heard = [{ type: "feed", up: false }, { type: "feed", up: true }, { type: "minute", bar: [OPEN - 60_000, 3, 4, 2, 3.5, 900] }, { type: "price", t: OPEN, price: 3.41 }];
    expect([a, b]).toEqual([heard, heard]);
    await go(ROUND); // the same price and minute as before
    expect([asked.length, a.length]).toEqual([2, 4]);
    await go(ROUND);
    expect(a.slice(4)).toEqual([{ type: "price", t: OPEN + 1_000, price: 3.41 }]);
    leaveA();
    leaveA();
    await go(5 * ROUND);
    expect(asked).toHaveLength(8);
    leaveB();
    await go(60_000);
    expect(asked).toHaveLength(8);
    subscribe("DFLI", () => {})(); // someone comes and goes again
    expect(asked.at(-1)!.signal.aborted).toBe(true);
    await go(60_000);
    expect(asked).toHaveLength(9);
  });

  it("names every stock on show in one question, each once, and only its own viewers hear of it", async () => {
    const heard: Record<string, FeedMessage[]> = { DFLI: [], AAPL: [] };
    const watch = (symbol: string) => subscribe(symbol, (m) => heard[symbol].push(m));
    answer = (symbols) => symbols.map((s) => snap(s, s === "AAPL" ? 339 : 4));
    watch("DFLI");
    await go(0);
    const leave = watch("AAPL"), leaveAgain = watch("AAPL");
    expect(heard.AAPL).toEqual([{ type: "feed", up: true }, { type: "feed", up: true }]);
    await go(ROUND);
    expect(asked.map((q) => q.symbols)).toEqual([["DFLI"], ["DFLI", "AAPL"]]);
    expect([pricesIn(heard.DFLI), pricesIn(heard.AAPL)]).toEqual([[4, 4], [339, 339]]);
    leave();
    await go(ROUND);
    leaveAgain();
    await go(ROUND);
    expect(asked.slice(2).map((q) => q.symbols)).toEqual([["DFLI", "AAPL"], ["DFLI"]]);
  });

  it("splits more stocks than one question can name, and one refused part leaves the others their prices", async () => {
    const heard: FeedMessage[] = [];
    subscribe("S0", (m) => heard.push(m));
    for (let i = 1; i < 251; i++) subscribe(`S${i}`, () => {});
    await go(ROUND);
    expect(asked.slice(1).map((q) => q.symbols.length)).toEqual([250, 1]);
    answer = (symbols) => (symbols.length === 1 ? 500 : symbols.map((s) => snap(s, 7)));
    await go(4 * ROUND);
    expect(asked).toHaveLength(11);
    expect([pricesIn(heard).slice(-4), heard.filter((m) => m.type === "feed").at(-1)]).toEqual([[7, 7, 7, 7], { type: "feed", up: true }]);
  });

  it("never runs twice at once, whoever leaves and comes back meanwhile", async () => {
    // Leaves while the answer is on its way, and somebody else comes.
    subscribe("DFLI", () => {})();
    subscribe("DFLI", () => {})();
    expect(vi.getTimerCount()).toBe(2); // only the two time limits of what was given up
    // Leaves while being told a price.
    let leave = () => {};
    leave = subscribe("DFLI", (m) => { if (m.type === "price") leave(); });
    await go(0);
    expect(vi.getTimerCount()).toBe(0);
    asked = [];
    subscribe("AAPL", () => {});
    await go(4 * ROUND);
    expect(asked).toHaveLength(5);
  });

  it("does not take an old price or minute for news", async () => {
    const heard: FeedMessage[] = [];
    answer = () => [snap("DFLI", 3, OPEN - 31_000, minute(OPEN - 240_000, [1, 1, 1, 1, 1]))];
    subscribe("DFLI", (m) => heard.push(m));
    await go(3_000);
    expect(heard).toEqual([{ type: "feed", up: false }, { type: "feed", up: true }]);
    answer = () => [snap("DFLI", 0 / 0, Date.now()), { ticker: "DFLI" }];
    await go(1_000);
    expect(heard).toHaveLength(2);
  });

  it("forgives one failure, says it is down after two, asks less often, and comes back", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const heard: FeedMessage[] = [];
    subscribe("DFLI", (m) => heard.push(m));
    await go(0);
    answer = () => 429;
    await go(ROUND);
    expect(heard.filter((m) => m.type === "feed").at(-1)).toEqual({ type: "feed", up: true });
    await go(1_000);
    expect(heard.at(-1)).toEqual({ type: "feed", up: false });
    expect(error.mock.calls).toEqual([["live_chart_feed", "429"]]);
    await go(1_999);
    expect(asked).toHaveLength(3);
    answer = (symbols) => symbols.map((s) => snap(s, 5));
    await go(1);
    expect(asked).toHaveLength(4);
    expect(heard.slice(-2)).toEqual([{ type: "feed", up: true }, { type: "price", t: Date.now(), price: 5 }]);
    await go(ROUND);
    expect(asked).toHaveLength(5);
  });

  it("gives up on an answer that never comes, and asks for nobody once they have left", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    answer = () => new Promise<never>((_, reject) => asked.at(-1)!.signal.addEventListener("abort", () => reject(new Error("aborted"))));
    const leave = subscribe("DFLI", () => {});
    await go(5_001);
    expect([asked.length, asked[0].signal.aborted]).toEqual([2, true]);
    leave();
    await go(0);
    expect(vi.getTimerCount()).toBe(0);
    await go(60_000);
    expect(asked).toHaveLength(2);
  });
});

class FakeStream {
  static all: FakeStream[] = [];
  closed = false;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  beat = () => {};
  constructor(public url: string) { FakeStream.all.push(this); }
  addEventListener(_name: string, fn: () => void) { this.beat = fn; }
  close() { this.closed = true; }
  say(...messages: FeedMessage[]) { for (const m of messages) this.onmessage?.({ data: JSON.stringify(m) }); }
}

describe("live chart in the browser", () => {
  const history = (minutes: number[][] = [], day = "2026-12-30", frame = 2) => ({ symbol: "DFLI", frame, day, now: Date.now(), pivot: 1.76, candles: [], minutes });
  let answer: (path: string) => unknown;
  let asked: string[];
  let signals: AbortSignal[];
  let said: string[];
  let drawn: { change: string; last: number | undefined }[];
  let watch: Watch;
  const stop = () => watch?.stop();
  const flush = () => vi.advanceTimersByTimeAsync(0);
  const start = async () => {
    const { watchChart } = await import("@/lib/liveChart/watch");
    watch = watchChart("DFLI", 2, {
      draw: ({ minutes }, change) => drawn.push({ change, last: candlesOf(minutes).at(-1)?.c }),
      status: ({ state }) => { if (said.at(-1) !== state) said.push(state); },
      failed: () => said.push("failed"),
    });
    await flush();
  };
  const price = (value: number, t = Date.now()): FeedMessage => ({ type: "price", t, price: value });
  /** Seconds go by with a price and a beat in each. */
  const live = async (seconds: number) => { for (let i = 0; i < seconds; i++) { FakeStream.all[0].say(price(3)); await vi.advanceTimersByTimeAsync(1_000); } };

  beforeEach(() => {
    vi.useFakeTimers({ now: OPEN + 600_000 });
    FakeStream.all = [];
    asked = []; signals = []; said = []; drawn = [];
    answer = () => history();
    vi.stubGlobal("EventSource", FakeStream);
    vi.stubGlobal("document", { hidden: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal("fetch", vi.fn(async (path: string, { signal }: { signal: AbortSignal }) => {
      asked.push(path);
      signals.push(signal);
      const body = await answer(path);
      return { ok: body !== null, status: body === null ? 503 : 200, json: async () => body };
    }));
  });
  afterEach(() => { stop(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("says Live only once a price has come, and says so when they stop", async () => {
    await start();
    expect(said).toEqual(["connecting"]);
    const stream = FakeStream.all[0];
    stream.say({ type: "feed", up: false }, { type: "feed", up: true });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(said).toEqual(["connecting"]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(said).toEqual(["connecting", "quiet"]); // up, but this stock has no price
    stream.say(price(3.4));
    expect(said.at(-1)).toBe("live");
    for (let i = 0; i < 4; i++) { stream.beat(); await vi.advanceTimersByTimeAsync(10_000); }
    expect(said.at(-1)).toBe("quiet");
    stream.say({ type: "feed", up: false });
    expect(said.at(-1)).toBe("reconnecting");
  });

  it("keeps prices heard while the bars load, and never goes back to an older price", async () => {
    let load = (_: unknown) => {};
    answer = () => new Promise((resolve) => { load = resolve; });
    await start();
    FakeStream.all[0].say({ type: "feed", up: true }, price(3.4));
    expect(drawn).toEqual([]);
    load(history([[OPEN, 1, 1, 1, 1, 5]]));
    await flush();
    expect(drawn).toEqual([{ change: "bars", last: 3.4 }]);
    FakeStream.all[0].say(price(3.5, Date.now() + 2_000), price(3.3, Date.now() + 1_000));
    expect(drawn.slice(1)).toEqual([{ change: "price", last: 3.5 }]);
  });

  it("does not say Live after a break until a new price has come", async () => {
    await start();
    FakeStream.all[0].say({ type: "feed", up: true }, price(3));
    expect(said.at(-1)).toBe("live");
    const old = Date.now();
    FakeStream.all[0].say({ type: "feed", up: false }, { type: "feed", up: true });
    expect(said.at(-1)).toBe("reconnecting");
    for (let i = 0; i < 4; i++) { FakeStream.all[0].beat(); await vi.advanceTimersByTimeAsync(10_000); }
    expect(said.at(-1)).toBe("quiet");
    FakeStream.all[0].say(price(3, old + 1));
    expect(said.at(-1)).toBe("quiet"); // that price is 40 seconds old
    FakeStream.all[0].say(price(3));
    expect(said.at(-1)).toBe("live");
  });

  it("keeps a finished minute that came while an older answer was on its way", async () => {
    let load = (_: unknown) => {};
    await start();
    FakeStream.all[0].say({ type: "feed", up: true });
    answer = () => new Promise((resolve) => { load = resolve; });
    await vi.advanceTimersByTimeAsync(60_000);
    FakeStream.all[0].say({ type: "minute", bar: [OPEN, 1, 2, 1, 2, 150] });
    load(history([[OPEN, 1, 1, 1, 1, 100]]));
    await flush();
    expect(drawn.at(-1)).toEqual({ change: "bars", last: 2 });
  });

  it("opens the next stream before the server ends this one, without a gap", async () => {
    await start();
    FakeStream.all[0].say({ type: "feed", up: true });
    await live(267);
    expect(FakeStream.all).toHaveLength(2);
    FakeStream.all[1].say({ type: "feed", up: false }); // that server is still connecting
    expect(FakeStream.all[0].closed).toBe(false);
    FakeStream.all[1].say({ type: "feed", up: true });
    expect(FakeStream.all.map((s) => s.closed)).toEqual([true, false]);
    expect(said).toEqual(["connecting", "live"]);
  });

  it("opens a broken or silent stream again, and reads the minutes missed", async () => {
    await start();
    FakeStream.all[0].say({ type: "feed", up: true }, price(3));
    FakeStream.all[0].onerror!();
    expect(said.at(-1)).toBe("reconnecting");
    await vi.advanceTimersByTimeAsync(3_000);
    expect(FakeStream.all).toHaveLength(2);
    asked.length = 0;
    FakeStream.all[1].say({ type: "feed", up: true });
    await flush();
    expect(asked).toEqual(["/api/chat/live-chart?symbol=DFLI&part=today"]);
    await vi.advanceTimersByTimeAsync(27_000); // not even a beat
    expect(FakeStream.all.map((s) => s.closed)).toEqual([true, true, false]);
  });

  it("is not fooled by the next stream when the one in use has died", async () => {
    await start();
    FakeStream.all[0].say({ type: "feed", up: true });
    await live(266);
    FakeStream.all[1].say({ type: "feed", up: false });
    for (let i = 0; i < 4; i++) { FakeStream.all[1].beat(); await vi.advanceTimersByTimeAsync(9_000); }
    expect(FakeStream.all.map((s) => s.closed)).toEqual([true, true, false]);
    expect(said.at(-1)).toBe("reconnecting");
  });

  it("reads everything again once a split has reached the days before", async () => {
    const said = (split: number) => (path: string) => ({ ...history([[OPEN, 1.6, 1.6, 1.6, 1.6, 5]]), split, ...(path.includes("part=today") ? {} : { candles: [[OPEN - 86_400_000, split, split, split, split, 5]] }) });
    answer = said(0.035);
    await start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked.map((path) => path.includes("part=today"))).toEqual([false, true]);
    answer = said(1.4);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked.map((path) => path.includes("part=today"))).toEqual([false, true, true, false]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked).toHaveLength(5);
  });

  it("reads everything again on a new day and keeps that day's prices", async () => {
    vi.setSystemTime(at("2026-12-30T21:00:00Z"));
    await start();
    FakeStream.all[0].say({ type: "feed", up: true }, price(3));
    vi.setSystemTime(at("2026-12-31T09:00:30Z"));
    FakeStream.all[0].say(price(5));
    // The new day is known, but its bars cannot be read yet: nothing is drawn on yesterday's.
    answer = (path) => (path.includes("today") ? { day: "2026-12-31", now: Date.now(), minutes: [] } : null);
    asked.length = 0;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked.slice(0, 2)).toEqual(["/api/chat/live-chart?symbol=DFLI&part=today", "/api/chat/live-chart?symbol=DFLI&frame=2"]);
    drawn.length = 0;
    FakeStream.all.at(-1)!.say({ type: "feed", up: true }, price(5.5));
    expect([drawn.length, said.at(-1)]).toEqual([0, "reconnecting"]);
    answer = () => history([], "2026-12-31");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(drawn.at(-1)).toEqual({ change: "bars", last: 5.5 });
    expect(said.at(-1)).toBe("live");
  });

  describe("with two charts of the stock", () => {
    let frames: number[];
    const both = (path: string) => history([[OPEN, 1, 1, 1, 1, 5]], "2026-12-30", Number(new URLSearchParams(path.split("?")[1]).get("frame") ?? 2));
    const begin = async () => {
      frames = [];
      const { watchChart } = await import("@/lib/liveChart/watch");
      watch = watchChart("DFLI", 2, { draw: ({ frame }) => frames.push(frame), status: () => {}, failed: () => said.push("failed") });
      await flush();
    };

    it("keeps the one on show until the other is here, and goes back at once", async () => {
      answer = both;
      await begin();
      FakeStream.all[0].say({ type: "feed", up: true });
      await flush();
      frames.length = asked.length = 0;
      let load = () => {};
      answer = (path) => new Promise((resolve) => { load = () => resolve(both(path)); });
      watch.show(240);
      FakeStream.all[0].say(price(3));
      expect([asked, frames]).toEqual([["/api/chat/live-chart?symbol=DFLI&frame=240"], [2]]);
      load();
      await flush();
      watch.show(2);
      watch.show(240);
      expect([frames, asked.length, FakeStream.all.length]).toEqual([[2, 240, 2, 240], 1, 1]);
    });

    it("stays on the chart gone back to when the other arrives late", async () => {
      answer = both;
      await begin();
      let load = () => {};
      answer = (path) => new Promise((resolve) => { load = () => resolve(both(path)); });
      watch.show(240);
      watch.show(2);
      load();
      await flush();
      expect(new Set(frames)).toEqual(new Set([2]));
      watch.show(240); // here already
      expect(frames.at(-1)).toBe(240);
    });

    it("asks only for the last one of several, and again when it could not be read", async () => {
      answer = both;
      await begin();
      answer = () => new Promise(() => {});
      watch.show(5);
      watch.show(15);
      expect(signals.slice(-2).map((signal) => signal.aborted)).toEqual([true, false]);
      expect(said).not.toContain("failed");
      answer = () => null;
      watch.show(30);
      await flush();
      expect(said).toContain("failed");
      expect(frames.at(-1)).toBe(2);
      answer = both;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(frames.at(-1)).toBe(30);
    });
  });

  it("stops everything, a read under way included", async () => {
    answer = () => new Promise(() => {});
    await start();
    stop();
    expect([signals[0].aborted, FakeStream.all[0].closed]).toEqual([true, true]);
    asked.length = 0;
    await vi.advanceTimersByTimeAsync(600_000);
    expect([asked.length, FakeStream.all.length, drawn.length]).toEqual([0, 1, 0]);
  });

  it("says it failed and tries again", async () => {
    answer = () => null;
    await start();
    expect(said).toContain("failed");
    answer = () => history([[OPEN, 1, 1, 1, 1, 5]]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(drawn).toHaveLength(1);
  });
});

describe("live chart routes", () => {
  const signedIn = (access = {}, extra = {}) => ({ ok: true, user: { id: "00000000-0000-4000-8000-0000000000a1" }, access: { longboard: false, shortscout: false, admin: false, ...access }, ...extra });
  // One hour bar a month for three years. The first month's pivot, 25, was never touched again.
  const HOURS = Array.from({ length: 38 }, (_, i) => ({ t: Date.UTC(2023, 10 + i, 27 - (i === 37 ? 11 : 0), 15), o: 2, h: i ? 3 : 30, l: i ? 1 : 20, c: i ? 2 : 25, v: 1 }));
  const request = (query = "") => ({ nextUrl: new URL(`https://chat.example.test/api/chat/live-chart${query}`), signal: new AbortController().signal }) as never;
  beforeEach(() => {
    vi.useFakeTimers({ now: OPEN, toFake: ["Date"] });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ results: [] })));
    mock.get.mockReset().mockImplementation(async (path: string) => ({ results: path.startsWith("/v3/reference/splits") ? [] : undefined }));
    mock.aggs.mockReset().mockImplementation(async (_symbol: string, _n: number, span: string) =>
      span === "hour" ? HOURS : [{ t: OPEN, o: 1, h: 2, l: 1, c: 2, v: 7 }]);
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("answers 404 to everyone without the Inner Circle or above, bots and tokens, and asks the provider for nothing", async () => {
    const { GET } = await import("@/app/api/chat/live-chart/route");
    const { GET: stream } = await import("@/app/api/chat/live-chart/stream/route");
    const asked = vi.fn();
    vi.stubGlobal("fetch", asked);
    const all = { admin: true, longboard: true, shortscout: true, member: ["bsc-inner-circle", "ic"] };
    for (const auth of [
      { ok: false, status: 401 }, signedIn(), signedIn({ shortscoutMember: true }), signedIn({ member: ["club-room", "gainers", "reader"] }), signedIn({ member: ["rockwell"] }), signedIn({ member: ["public-webinar"] }),
      signedIn({ ...all, botRooms: ["club"] }), signedIn(all, { apiToken: true }), signedIn(all, { agent: { id: "x" } }),
    ]) {
      mock.auth = auth;
      expect([(await GET(request())).status, (await GET(request("?part=today"))).status, (await stream(request())).status]).toEqual([404, 404, 404]);
    }
    expect(mock.aggs).not.toHaveBeenCalled();
    expect(asked).not.toHaveBeenCalled();
  });

  it("gives a watchlist its prices, from one question, to those who may open the chart", async () => {
    vi.resetModules();
    const asked = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ results: [{ ticker: "DFLI", fmv: 5, session: { close: 4.9, previous_close: 4 } }, { ticker: "ABCD", session: { close: 2, previous_close: 2.5 } }, { ticker: "ZZZZ", error: "NOT_FOUND" }] }));
    vi.stubGlobal("fetch", asked);
    const { GET } = await import("@/app/api/chat/live-chart/quotes/route");
    for (const auth of [{ ok: false, status: 401 }, signedIn(), signedIn({ admin: true }, { apiToken: true })]) {
      mock.auth = auth;
      expect((await GET(request("?symbols=DFLI"))).status).toBe(404);
    }
    mock.auth = signedIn({ member: ["bsc-inner-circle"] });
    for (const wrong of ["", "?symbols=", "?symbols=DFLI,,", "?symbols=no%20good", `?symbols=${Array.from({ length: 51 }, (_, i) => `A${String.fromCharCode(65 + (i % 26))}${i < 26 ? "" : "B"}`).join()}`]) expect((await GET(request(wrong))).status, wrong).toBe(400);
    expect(asked).not.toHaveBeenCalled();
    const { quotes } = await (await GET(request("?symbols=dfli,ABCD,ZZZZ,DFLI"))).json();
    expect(quotes).toEqual({ DFLI: { price: 5, change: 25 }, ABCD: { price: 2, change: expect.closeTo(-20, 6) }, ZZZZ: { price: null, change: null } });
    await GET(request("?symbols=ABCD"));
    expect(asked).toHaveBeenCalledTimes(1);
    expect(String(asked.mock.calls[0][0])).not.toContain("apiKey");
    vi.setSystemTime(OPEN + 2_000);
    vi.spyOn(console, "error").mockImplementation(() => {});
    asked.mockImplementation(async () => new Response("{}", { status: 500 }));
    expect((await GET(request("?symbols=ABCD"))).status).toBe(503);
  });

  it("opens for the Inner Circle and above", async () => {
    vi.resetModules();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ results: [] })));
    const { GET } = await import("@/app/api/chat/live-chart/route");
    const { GET: stream } = await import("@/app/api/chat/live-chart/stream/route");
    for (const access of [{ member: ["bsc-inner-circle"] }, { member: ["ic"] }, { shortscout: true }, { longboard: true }, { admin: true }, { shortscoutMember: true, member: ["club-room", "bsc-inner-circle"] }]) {
      mock.auth = signedIn(access);
      const prices = await stream(request());
      expect([(await GET(request("?part=today"))).status, prices.status, prices.headers.get("content-type")], JSON.stringify(access)).toEqual([200, 200, "text/event-stream; charset=utf-8"]);
      await prices.body!.cancel();
    }
  });

  it("keeps one account from asking without end, and nobody else notices", async () => {
    vi.resetModules();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ results: [] })));
    const { GET } = await import("@/app/api/chat/live-chart/route");
    const { GET: stream } = await import("@/app/api/chat/live-chart/stream/route");
    const other = { ...signedIn({ longboard: true }), user: { id: "00000000-0000-4000-8000-0000000000b2" } };
    mock.auth = signedIn({ longboard: true });
    for (let i = 0; i < 120; i++) expect((await GET(request("?part=today"))).status).toBe(200);
    expect(mock.aggs).toHaveBeenCalledTimes(1); // all within two seconds: one read serves them
    const open = [];
    for (let i = 0; i < 30; i++) open.push(await stream(request()));
    expect([(await GET(request("?part=today"))).status, (await stream(request())).status, open.at(-1)!.status]).toEqual([429, 429, 200]);
    mock.auth = other;
    const theirs = await stream(request());
    expect([(await GET(request("?part=today"))).status, theirs.status]).toEqual([200, 200]);
    mock.auth = signedIn({ longboard: true });
    await open[0].body!.cancel();
    const again = await stream(request());
    expect(again.status).toBe(200);
    for (const response of [...open.slice(1), theirs, again]) await response.body!.cancel();
  });

  it("gives the bars, last month's pivot, the missed ones and, once loaded, only today's minutes", async () => {
    vi.resetModules();
    const { GET } = await import("@/app/api/chat/live-chart/route");
    mock.auth = signedIn({ longboard: true });
    const response = await GET(request());
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ symbol: "DFLI", frame: 2, day: "2026-12-30", now: OPEN, pivot: 2, missed: [{ price: 25, month: "Dec 23" }], name: null, candles: [[OPEN, 1, 2, 1, 2, 7]], minutes: [[OPEN, 1, 2, 1, 2, 7]] });
    expect(mock.aggs.mock.calls).toEqual([["DFLI", 1, "hour", "2023-11-26", "2026-12-30"], ["DFLI", 2, "minute", "2026-11-30", "2026-12-29"], ["DFLI", 1, "minute", "2026-12-30", "2026-12-30"]]);
    // Today's minutes are shared for two seconds, then read again; the days before are read once.
    await GET(request("?part=today"));
    expect(mock.aggs).toHaveBeenCalledTimes(3);
    vi.setSystemTime(OPEN + 2_000);
    await GET(request("?part=today"));
    vi.setSystemTime(OPEN + 4_000);
    await GET(request());
    expect(mock.aggs).toHaveBeenCalledTimes(5);
  });

  it("makes the hour and 4-hour candles from the pivots' hours, and reads other lengths as they are", async () => {
    vi.resetModules();
    // Yesterday 4 AM to noon, a bar from the night before, and one from today.
    const hour = (iso: string, c: number) => ({ t: at(iso), o: c, h: c + 1, l: c - 1, c, v: 10 });
    mock.aggs.mockImplementation(async (_symbol: string, _n: number, span: string) => span === "hour"
      ? [hour("2026-12-29T01:00:00Z", 9), hour("2026-12-29T09:00:00Z", 2), hour("2026-12-29T12:00:00Z", 4), hour("2026-12-29T13:00:00Z", 5), hour("2026-12-30T13:00:00Z", 7)]
      : [{ t: OPEN, o: 1, h: 2, l: 1, c: 2, v: 7 }]);
    const { GET } = await import("@/app/api/chat/live-chart/route");
    mock.auth = signedIn({ longboard: true });
    const candles = async (frame: string) => (await (await GET(request(`?frame=${frame}`))).json()).candles;
    expect(await candles("240")).toEqual([[at("2026-12-29T09:00:00Z"), 2, 5, 1, 4, 20], [at("2026-12-29T13:00:00Z"), 5, 6, 4, 5, 10]]);
    expect(await candles("60")).toHaveLength(3);
    expect(mock.aggs.mock.calls.map(([, n, span]) => `${n} ${span}`)).toEqual(["1 hour", "1 minute", "1 day"]);
    // The daily closes behind the daily 200 SMA come with the 4-hour candles only, and end the day before.
    expect(mock.aggs.mock.calls[2].slice(1)).toEqual([1, "day", "2023-01-30", "2026-12-29"]);
    expect((await (await GET(request("?frame=240"))).json()).days).toEqual([[OPEN, 2]]);
    expect((await (await GET(request("?frame=60"))).json()).days).toBeUndefined();
    await candles("15");
    await candles("15");
    expect(mock.aggs.mock.calls.slice(3)).toEqual([["DFLI", 15, "minute", "2026-08-02", "2026-12-29"]]);
    for (const wrong of ["3", "", "240x"]) expect((await GET(request(`?frame=${wrong}`))).status, wrong).toBe(400);
  });

  it("on the day of a split leaves out the wrong first price, and reads the days before again until they are in the new shares", async () => {
    vi.resetModules();
    const { GET } = await import("@/app/api/chat/live-chart/route");
    mock.auth = signedIn({ longboard: true });
    mock.get.mockImplementation(async (path: string) => ({ results: path === "/v3/reference/splits?ticker=DFLI&execution_date=2026-12-30&limit=1" ? [{ split_from: 40, split_to: 1 }] : [] }));
    let old = 0.035;
    mock.aggs.mockImplementation(async (_symbol: string, _n: number, span: string, from: string) => span === "hour"
      ? [{ t: at("2026-12-29T15:00:00Z"), o: old, h: old, l: old, c: old, v: 9 }]
      : from === "2026-12-30" ? [{ t: OPEN, o: 0.32, h: 1.62, l: 0.32, c: 1.62, v: 7 }] : [{ t: OPEN - 86_400_000, o: old, h: old, l: old, c: old, v: 7 }]);
    const read = async (query = "") => (await GET(request(query))).json();
    expect(await read()).toMatchObject({ split: 0.035, candles: [[OPEN - 86_400_000, 0.035, 0.035, 0.035, 0.035, 7]] });
    old = 1.4;
    vi.setSystemTime(OPEN + 5 * 60_000);
    expect(await read("?part=today")).toMatchObject({ split: 1.4, minutes: [[OPEN, 1.62, 1.62, 1.62, 1.62, 7]] });
    expect(await read()).toMatchObject({ candles: [[OPEN - 86_400_000, 1.4, 1.4, 1.4, 1.4, 7]] });
  });

  it("asks again whether a stock splits today, and never waits long or twice for the answer", async () => {
    vi.resetModules();
    const { GET } = await import("@/app/api/chat/live-chart/route");
    mock.auth = signedIn({ longboard: true });
    const today = async () => (await GET(request("?part=today"))).json();
    await today();
    vi.setSystemTime(OPEN + 9 * 60_000);
    await today();
    expect(mock.get).toHaveBeenCalledTimes(1);
    mock.get.mockImplementation(async () => ({ results: [{}] }));
    vi.setSystemTime(OPEN + 10 * 60_000);
    expect(await today()).toMatchObject({ split: expect.any(Number) });
    vi.resetModules();
    const { GET: fresh } = await import("@/app/api/chat/live-chart/route");
    mock.get.mockReset().mockImplementation(() => new Promise(() => {}));
    vi.useFakeTimers({ now: OPEN, toFake: ["Date", "setTimeout", "clearTimeout"] });
    const first = fresh(request("?part=today"));
    await vi.advanceTimersByTimeAsync(2_000);
    expect((await first).status).toBe(200);
    expect((await fresh(request("?part=today"))).status).toBe(200);
    expect(mock.get).toHaveBeenCalledTimes(1);
  });

  it("reads any stock, keeps each one's days before apart, and refuses what is not a symbol", async () => {
    vi.resetModules();
    const { GET } = await import("@/app/api/chat/live-chart/route");
    const { GET: stream } = await import("@/app/api/chat/live-chart/stream/route");
    mock.auth = signedIn({ longboard: true });
    expect(await (await GET(request("?symbol=brk-b"))).json()).toMatchObject({ symbol: "BRK.B" });
    expect(await (await GET(request("?symbol=AAPL"))).json()).toMatchObject({ symbol: "AAPL" });
    vi.setSystemTime(OPEN + 2_000);
    await GET(request("?symbol=BRK.B"));
    await GET(request("?symbol=AAPL&part=today"));
    expect(mock.aggs.mock.calls.map(([symbol, , span]) => `${symbol} ${span}`)).toEqual(["BRK.B hour", "BRK.B minute", "BRK.B minute", "AAPL hour", "AAPL minute", "AAPL minute", "BRK.B minute", "AAPL minute"]);
    const asked = vi.fn();
    vi.stubGlobal("fetch", asked);
    expect([(await GET(request("?symbol=A,B"))).status, (await stream(request("?symbol=*"))).status]).toEqual([400, 400]);
    expect(mock.aggs).toHaveBeenCalledTimes(8);
    expect(asked).not.toHaveBeenCalled();
  });

  it("says unavailable when the provider fails, and tries again next time", async () => {
    vi.resetModules();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { GET } = await import("@/app/api/chat/live-chart/route");
    mock.auth = signedIn({ longboard: true });
    const works = mock.aggs.getMockImplementation()!;
    mock.aggs.mockRejectedValue(new Error("Polygon DFLI bars returned 500"));
    expect((await GET(request())).status).toBe(503);
    mock.aggs.mockImplementation(works);
    expect((await GET(request())).status).toBe(200);
  });
});
