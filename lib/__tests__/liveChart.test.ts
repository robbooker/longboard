import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addPrice, addRows, candlesOf, easternClock, extended, todayWithStudies, tradingHours, withStudies, type Bar, type FeedMessage, type Minutes } from "@/lib/liveChart/bars";

const mock = vi.hoisted(() => ({ auth: null as unknown, aggs: vi.fn() }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: vi.fn(async () => mock.auth) }));
vi.mock("@/lib/polygon/client", () => ({ polygonAggsAll: mock.aggs }));

const at = (iso: string) => Date.parse(iso);
const OPEN = at("2026-12-30T14:30:00Z"); // 9:30 AM in New York
const bar = (t: number, c: number, v = 100): Bar => ({ t, o: c, h: c, l: c, c, v });

describe("live chart arithmetic", () => {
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

  it("keeps the prices heard since when the server's copy of the open minute is behind", () => {
    const minutes: Minutes = new Map();
    addPrice(minutes, OPEN + 40_000, 3.4);
    addRows(minutes, [[OPEN, 3, 3, 3, 3, 10]], OPEN + 45_000);
    expect(minutes.get(OPEN)).toMatchObject({ c: 3.4, done: false });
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

  it("shares one connection, passes on only DFLI, and closes it when the last one leaves", () => {
    const a: FeedMessage[] = [], b: FeedMessage[] = [];
    const leaveA = subscribe((m) => a.push(m));
    const leaveB = subscribe((m) => b.push(m));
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
    vi.advanceTimersByTime(4_000);
    const back = subscribe(() => {}); // the page reopening its stream
    vi.advanceTimersByTime(10_000);
    expect([ws.closed, FakeSocket.all.length]).toEqual([false, 1]);
    back();
    vi.advanceTimersByTime(5_000);
    expect(ws.closed).toBe(true);
    vi.advanceTimersByTime(120_000);
    expect(FakeSocket.all).toHaveLength(1);
  });

  it("connects again after a drop, a refusal or a silent connection, less often each time", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const heard: FeedMessage[] = [];
    subscribe((m) => heard.push(m));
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
    subscribe(() => {});
    FakeSocket.all[0].signIn();
    vi.advanceTimersByTime(600_000);
    expect(FakeSocket.all).toHaveLength(1);
  });
});

describe("live chart routes", () => {
  const OWNER = "00000000-0000-4000-8000-0000000000a1";
  const OTHER = "00000000-0000-4000-8000-0000000000b2";
  const signedIn = (id: string, access = {}, extra = {}) => ({ ok: true, user: { id }, access: { admin: true, ...access }, ...extra });
  const request = (query = "") => ({ nextUrl: new URL(`https://chat.example.test/api/chat/live-chart${query}`), signal: new AbortController().signal }) as never;
  beforeEach(() => {
    vi.stubEnv("CHAT_OWNER_ACCOUNT_ID", OWNER);
    vi.useFakeTimers({ now: OPEN, toFake: ["Date"] });
    mock.aggs.mockReset().mockImplementation(async (_symbol: string, _n: number, span: string) =>
      span === "hour" ? [{ t: at("2026-11-16T15:00:00Z"), o: 1, h: 3, l: 1, c: 2, v: 1 }, { t: at("2026-12-16T15:00:00Z"), o: 9, h: 9, l: 9, c: 9, v: 1 }] : [{ t: OPEN, o: 1, h: 2, l: 1, c: 2, v: 7 }]);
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

  it("gives the owner the bars, last month's pivot and, once loaded, only today's minutes", async () => {
    vi.resetModules();
    const { GET } = await import("@/app/api/chat/live-chart/route");
    mock.auth = signedIn(OWNER);
    const response = await GET(request());
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ symbol: "DFLI", day: "2026-12-30", now: OPEN, pivot: 2, candles: [[OPEN, 1, 2, 1, 2, 7]], minutes: [[OPEN, 1, 2, 1, 2, 7]] });
    expect(mock.aggs.mock.calls).toEqual([["DFLI", 2, "minute", "2026-11-30", "2026-12-29"], ["DFLI", 1, "hour", "2026-11-01", "2026-12-30"], ["DFLI", 1, "minute", "2026-12-30", "2026-12-30"]]);
    await GET(request("?part=today"));
    await GET(request());
    expect(mock.aggs).toHaveBeenCalledTimes(5); // the days before are read once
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
