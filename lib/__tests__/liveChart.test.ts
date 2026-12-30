import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addPrice, addRows, candlesOf, easternClock, extended, reconcile, symbolOf, todayWithStudies, tradingHours, withStudies, type Bar, type FeedMessage, type Minutes } from "@/lib/liveChart/bars";

const mock = vi.hoisted(() => ({ auth: null as unknown, aggs: vi.fn() }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: vi.fn(async () => mock.auth) }));
vi.mock("@/lib/polygon/client", () => ({ polygonAggsAll: mock.aggs }));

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

class FakeSocket {
  static all: FakeSocket[] = [];
  sent: { action: string; params: string }[] = [];
  closed = false;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(public url: string) { FakeSocket.all.push(this); }
  send(text: string) { this.sent.push(JSON.parse(text)); }
  close() { if (!this.closed) { this.closed = true; this.onclose?.(); } }
  say(...events: unknown[]) { this.onmessage?.({ data: JSON.stringify(events) }); }
  signIn() {
    this.say({ ev: "status", status: "connected" });
    this.say({ ev: "status", status: "auth_success" });
    this.say({ ev: "status", status: "success" });
  }
}

describe("live chart price feed", () => {
  let subscribe: typeof import("@/lib/liveChart/feed.server").subscribe;
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(OPEN);
    vi.resetModules();
    FakeSocket.all = [];
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.stubEnv("POLYGON_API_KEY", "synthetic-key");
    ({ subscribe } = await import("@/lib/liveChart/feed.server"));
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

  it("shares one connection, passes on only the stock asked for, and closes it when the last one leaves", () => {
    const a: FeedMessage[] = [], b: FeedMessage[] = [];
    const leaveA = subscribe("DFLI", (m) => a.push(m));
    const leaveB = subscribe("DFLI", (m) => b.push(m));
    expect(FakeSocket.all).toHaveLength(1);
    const ws = FakeSocket.all[0];
    ws.signIn();
    expect(ws.sent).toEqual([{ action: "auth", params: "synthetic-key" }, { action: "subscribe", params: "FMV.DFLI,AM.DFLI,FMV.SPY" }]);
    ws.say({ ev: "FMV", sym: "SPY", fmv: 600, t: OPEN * 1e6 }, { ev: "FMV", sym: "DFLI", fmv: 3.41, t: OPEN * 1e6 }, { ev: "AM", sym: "DFLI", o: 3, h: 4, l: 2, c: 3.5, v: 900, s: OPEN }, { ev: "FMV", sym: "DFLI" });
    ws.onmessage?.({ data: "not json" });
    const heard = [{ type: "feed", up: false }, { type: "feed", up: true }, { type: "price", t: OPEN, price: 3.41 }, { type: "minute", bar: [OPEN, 3, 4, 2, 3.5, 900] }];
    expect(a).toEqual(heard);
    expect(b).toEqual(heard);
    leaveA();
    leaveA();
    for (let i = 0; i < 9; i++) {
      vi.advanceTimersByTime(20_000);
      ws.say({ ev: "FMV", sym: "SPY", fmv: 600, t: OPEN * 1e6 });
    }
    expect(ws.closed).toBe(false);
    leaveB();
    expect(ws.closed).toBe(true);
    vi.advanceTimersByTime(120_000);
    expect(FakeSocket.all).toHaveLength(1);
    subscribe("DFLI", () => {})(); // someone comes and goes again
    expect(FakeSocket.all.map((s) => s.closed)).toEqual([true, true]);
  });

  it("carries several stocks on one connection, asking for each once and dropping it when nobody looks", () => {
    const heard: Record<string, FeedMessage[]> = { DFLI: [], AAPL: [], SPY: [] };
    const watch = (symbol: string) => subscribe(symbol, (m) => heard[symbol].push(m));
    const leaveDfli = watch("DFLI");
    const leaveSpy = watch("SPY");
    const ws = FakeSocket.all[0];
    ws.signIn();
    expect(ws.sent.at(-1)).toEqual({ action: "subscribe", params: "FMV.DFLI,AM.DFLI,FMV.SPY,AM.SPY" });
    const leaveAapl = watch("AAPL"), leaveAgain = watch("AAPL");
    expect(ws.sent.slice(2)).toEqual([{ action: "subscribe", params: "FMV.AAPL,AM.AAPL" }]);
    ws.say({ ev: "FMV", sym: "AAPL", fmv: 339, t: OPEN * 1e6 }, { ev: "FMV", sym: "DFLI", fmv: 4, t: OPEN * 1e6 }, { ev: "FMV", sym: "SPY", fmv: 590, t: OPEN * 1e6 });
    expect(Object.values(heard).map((list) => list.filter((m) => m.type === "price").map((m) => m.type === "price" && m.price))).toEqual([[4], [339, 339], [590]]);
    leaveAapl();
    expect(ws.sent).toHaveLength(3);
    leaveAgain();
    // The busy stock's prices stay: they are how a dead connection is noticed.
    leaveSpy();
    expect(ws.sent.slice(3)).toEqual([{ action: "unsubscribe", params: "FMV.AAPL,AM.AAPL" }, { action: "unsubscribe", params: "AM.SPY" }]);
    ws.close();
    vi.advanceTimersByTime(1_000);
    FakeSocket.all[1].signIn();
    expect(FakeSocket.all[1].sent.at(-1)).toEqual({ action: "subscribe", params: "FMV.DFLI,AM.DFLI,FMV.SPY" });
    leaveDfli();
    expect(FakeSocket.all[1].closed).toBe(true);
    expect(FakeSocket.all).toHaveLength(2);
  });

  it("does not connect for nobody when the last one leaves just after a drop", () => {
    const leave = subscribe("DFLI", () => {});
    FakeSocket.all[0].close();
    leave();
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.all).toHaveLength(1);
  });

  it("connects again after a drop, a refusal or a silent connection, less often each time", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const heard: FeedMessage[] = [];
    subscribe("DFLI", (m) => heard.push(m));
    FakeSocket.all[0].signIn();
    FakeSocket.all[0].close();
    expect(heard.at(-1)).toEqual({ type: "feed", up: false });
    vi.advanceTimersByTime(1_000);
    expect(FakeSocket.all).toHaveLength(2);
    FakeSocket.all[1].say({ ev: "status", status: "auth_failed", message: "secret words" });
    expect(error.mock.calls).toEqual([["live_chart_feed_refused", "auth_failed"]]);
    vi.advanceTimersByTime(1_999);
    expect(FakeSocket.all).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.all).toHaveLength(3);
    FakeSocket.all[2].signIn();
    expect(heard.at(-1)).toEqual({ type: "feed", up: true });
    vi.advanceTimersByTime(72_000); // nothing at all, not even the busy stock
    expect(FakeSocket.all[2].closed).toBe(true);
    expect(FakeSocket.all).toHaveLength(4);
  });

  it("does not mistake a closed market for a dead connection", () => {
    vi.setSystemTime(at("2026-12-31T02:00:00Z"));
    subscribe("DFLI", () => {});
    FakeSocket.all[0].signIn();
    vi.advanceTimersByTime(600_000);
    expect(FakeSocket.all).toHaveLength(1);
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
  const history = (minutes: number[][] = [], day = "2026-12-30") => ({ symbol: "DFLI", day, now: Date.now(), pivot: 1.76, candles: [], minutes });
  let answer: (path: string) => unknown;
  let asked: string[];
  let signals: AbortSignal[];
  let said: string[];
  let drawn: { change: string; last: number | undefined }[];
  let stop = () => {};
  const flush = () => vi.advanceTimersByTimeAsync(0);
  const start = async () => {
    const { watchChart } = await import("@/lib/liveChart/watch");
    stop = watchChart("DFLI", {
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
    expect(asked.slice(0, 2)).toEqual(["/api/chat/live-chart?symbol=DFLI&part=today", "/api/chat/live-chart?symbol=DFLI"]);
    drawn.length = 0;
    FakeStream.all.at(-1)!.say({ type: "feed", up: true }, price(5.5));
    expect([drawn.length, said.at(-1)]).toEqual([0, "reconnecting"]);
    answer = () => history([], "2026-12-31");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(drawn.at(-1)).toEqual({ change: "bars", last: 5.5 });
    expect(said.at(-1)).toBe("live");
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
  const OWNER = "00000000-0000-4000-8000-0000000000a1";
  const OTHER = "00000000-0000-4000-8000-0000000000b2";
  const signedIn = (id: string, access = {}, extra = {}) => ({ ok: true, user: { id }, access: { admin: true, ...access }, ...extra });
  // One hour bar a month for three years. The first month's pivot, 25, was never touched again.
  const HOURS = Array.from({ length: 38 }, (_, i) => ({ t: Date.UTC(2023, 10 + i, 27 - (i === 37 ? 11 : 0), 15), o: 2, h: i ? 3 : 30, l: i ? 1 : 20, c: i ? 2 : 25, v: 1 }));
  const request = (query = "") => ({ nextUrl: new URL(`https://chat.example.test/api/chat/live-chart${query}`), signal: new AbortController().signal }) as never;
  beforeEach(() => {
    vi.stubEnv("CHAT_OWNER_ACCOUNT_ID", OWNER);
    vi.useFakeTimers({ now: OPEN, toFake: ["Date"] });
    mock.aggs.mockReset().mockImplementation(async (_symbol: string, _n: number, span: string) =>
      span === "hour" ? HOURS : [{ t: OPEN, o: 1, h: 2, l: 1, c: 2, v: 7 }]);
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("answers 404 to everyone but the owner's own browser, and asks the provider for nothing", async () => {
    const { GET } = await import("@/app/api/chat/live-chart/route");
    const { GET: stream } = await import("@/app/api/chat/live-chart/stream/route");
    const socket = vi.fn();
    vi.stubGlobal("WebSocket", socket);
    for (const auth of [{ ok: false, status: 401 }, signedIn(OTHER), signedIn(OWNER, { admin: false }), signedIn(OWNER, { botRooms: true }), signedIn(OWNER, {}, { apiToken: true }), signedIn(OWNER, {}, { agent: { id: "x" } })]) {
      mock.auth = auth;
      expect([(await GET(request())).status, (await GET(request("?part=today"))).status, (await stream(request())).status]).toEqual([404, 404, 404]);
    }
    expect(mock.aggs).not.toHaveBeenCalled();
    expect(socket).not.toHaveBeenCalled();
  });

  it("gives the owner the bars, last month's pivot, the missed ones and, once loaded, only today's minutes", async () => {
    vi.resetModules();
    const { GET } = await import("@/app/api/chat/live-chart/route");
    mock.auth = signedIn(OWNER);
    const response = await GET(request());
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ symbol: "DFLI", day: "2026-12-30", now: OPEN, pivot: 2, missed: [{ price: 25, month: "Dec 23" }], candles: [[OPEN, 1, 2, 1, 2, 7]], minutes: [[OPEN, 1, 2, 1, 2, 7]] });
    expect(mock.aggs.mock.calls).toEqual([["DFLI", 2, "minute", "2026-11-30", "2026-12-29"], ["DFLI", 1, "hour", "2023-11-26", "2026-12-30"], ["DFLI", 1, "minute", "2026-12-30", "2026-12-30"]]);
    await GET(request("?part=today"));
    await GET(request());
    expect(mock.aggs).toHaveBeenCalledTimes(5); // the days before are read once
  });

  it("reads any stock, keeps each one's days before apart, and refuses what is not a symbol", async () => {
    vi.resetModules();
    const { GET } = await import("@/app/api/chat/live-chart/route");
    const { GET: stream } = await import("@/app/api/chat/live-chart/stream/route");
    mock.auth = signedIn(OWNER);
    expect(await (await GET(request("?symbol=brk-b"))).json()).toMatchObject({ symbol: "BRK.B" });
    expect(await (await GET(request("?symbol=AAPL"))).json()).toMatchObject({ symbol: "AAPL" });
    await GET(request("?symbol=BRK.B"));
    await GET(request("?symbol=AAPL&part=today"));
    expect(mock.aggs.mock.calls.map(([symbol, , span]) => `${symbol} ${span}`)).toEqual(["BRK.B minute", "BRK.B hour", "BRK.B minute", "AAPL minute", "AAPL hour", "AAPL minute", "BRK.B minute", "AAPL minute"]);
    const socket = vi.fn();
    vi.stubGlobal("WebSocket", socket);
    expect([(await GET(request("?symbol=A,B"))).status, (await stream(request("?symbol=*"))).status]).toEqual([400, 400]);
    expect(mock.aggs).toHaveBeenCalledTimes(8);
    expect(socket).not.toHaveBeenCalled();
  });

  it("says unavailable when the provider fails, and tries again next time", async () => {
    vi.resetModules();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { GET } = await import("@/app/api/chat/live-chart/route");
    mock.auth = signedIn(OWNER);
    const works = mock.aggs.getMockImplementation()!;
    mock.aggs.mockRejectedValue(new Error("Polygon DFLI bars returned 500"));
    expect((await GET(request())).status).toBe(503);
    mock.aggs.mockImplementation(works);
    expect((await GET(request())).status).toBe(200);
  });
});
