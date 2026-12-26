import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { auth, admin, aggs } = vi.hoisted(() => ({
  auth: vi.fn(),
  admin: vi.fn(),
  aggs: vi.fn(),
}));

vi.mock("@/lib/chatAuth", () => ({ requireChatUser: auth }));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: admin }));
vi.mock("@/lib/polygon/client", async (original) => {
  const real = await original<typeof import("@/lib/polygon/client")>();
  return {
    ...real,
    polygonAggsAll: (...args: unknown[]) => aggs(...args),
  };
});

// These cases use short made-up histories: the former-symbol lookup (lib/pivotHistoryServer.ts,
// tested in pivotHistory.test.ts) is stubbed so none of them can reach Polygon.
vi.mock("@/lib/pivotHistoryServer", async (original) => ({ ...(await original<object>()), findFormerTicker: async () => null }));
import { GET } from "@/app/api/chat/gainers/levels/route";
import {
  dayStatsFromTwoMinBars,
  formatLevelPct,
  isTickerOnGainersTable,
  parseGainersLevelsData,
  parseGainersLevelsTicker,
  pickGainersLevels,
  prevCloseFromDailyBars,
  sma200FromTwoMinBars,
  vwapFromTwoMinBars,
} from "@/lib/gainersLevels";
import {
  GAINERS_LEVELS_CACHE_TTL_MS,
  GAINERS_LEVELS_DAILY_TTL_MS,
  GAINERS_LEVELS_FAILURE_TTL_MS,
  GAINERS_LEVELS_HARD_CAP_MS,
  GAINERS_LEVELS_MAX_CACHE_ENTRIES,
  GAINERS_LEVELS_TIMEOUT_MS,
  TWO_MIN_HISTORY_DAYS,
  gainersLevelsCacheStats,
  loadDailyPart,
  loadGainersLevels,
  resetGainersLevelsCache,
  type AggsFetcher,
} from "@/lib/gainersLevelsServer";
import { nyClockToUtcMs, type PolygonAgg } from "@/lib/polygon/client";
import { GAINERS_TABLE_SHARE_MS, resetGainersTableShare, sharedGainersTable } from "@/lib/chatGainersTableShared";

describe("pickGainersLevels", () => {
  it("price above CMP and SMA: uses missed pivots above and CMP + SMA200 below", () => {
    const result = pickGainersLevels({
      price: 5.0,
      missed: [
        { price: 8.5, month: "Jul 26" },
        { price: 6.2, month: "Sep 26" },
        { price: 5.62, month: "Oct 26" },
        { price: 3.1, month: "Jun 26" },
      ],
      cmp: 4.5,
      sma200: 4.85,
      vwap: 4.9,
      high: 5.4,
      low: 4.1,
      prevClose: 3.8,
    });

    expect(result.above).toEqual([
      { kind: "missed", price: 5.62, label: "Missed pivot · Oct 26", pct: 12.4 },
      { kind: "missed", price: 6.2, label: "Missed pivot · Sep 26", pct: 24 },
    ]);
    expect(result.below).toEqual([
      { kind: "sma200", price: 4.85, label: "200 SMA (2 min)", pct: -3 },
      { kind: "cmp", price: 4.5, label: "Monthly pivot", pct: -10 },
    ]);
  });

  it("price below both CMP and SMA: uses CMP and SMA200 as resistance fallbacks and fallback priority below", () => {
    const result = pickGainersLevels({
      price: 4.0,
      missed: [
        { price: 3.1, month: "Aug 26" },
        { price: 2.5, month: "Jul 26" },
      ],
      cmp: 5.2,
      sma200: 4.6,
      vwap: 3.8,
      high: 4.4,
      low: 3.2,
      prevClose: 3.6,
    });

    expect(result.above).toEqual([
      { kind: "sma200", price: 4.6, label: "200 SMA (2 min)", pct: 15 },
      { kind: "cmp", price: 5.2, label: "Monthly pivot", pct: 30 },
    ]);
    expect(result.below).toEqual([
      { kind: "vwap", price: 3.8, label: "VWAP", pct: -5 },
      { kind: "missed", price: 3.1, label: "Missed pivot · Aug 26", pct: -22.5 },
    ]);
  });

  it("no missed pivots: follows exact fallback priority above (cmp, sma200, high, vwap) and below (vwap, missed, prevClose, low)", () => {
    const res1 = pickGainersLevels({
      price: 10.0,
      missed: [],
      cmp: null,
      sma200: null,
      high: 11.5,
      vwap: 10.4,
      prevClose: 9.2,
      low: 8.5,
    });
    expect(res1.above).toEqual([
      { kind: "vwap", price: 10.4, label: "VWAP", pct: 4 },
      { kind: "high", price: 11.5, label: "High of day", pct: 15 },
    ]);
    expect(res1.below).toEqual([
      { kind: "prevClose", price: 9.2, label: "Previous close", pct: -8 },
      { kind: "low", price: 8.5, label: "Low of day", pct: -15 },
    ]);

    const res2 = pickGainersLevels({
      price: 10.0,
      missed: [{ price: 14.0, month: "Oct 26" }],
      cmp: 12.0,
      sma200: 11.0,
      high: 10.5,
      vwap: 10.2,
      prevClose: 13.0,
      low: 10.3,
    });
    expect(res2.above.map((l) => [l.kind, l.price])).toEqual([
      ["cmp", 12.0],
      ["missed", 14.0],
    ]);
    expect(res2.below).toEqual([]);
  });

  it("below priority puts nearest missed pivot ahead of prevClose and low, and prevClose ahead of a second missed pivot", () => {
    const res = pickGainersLevels({
      price: 10.0,
      missed: [
        { price: 8.5, month: "Oct 26" },
        { price: 7.5, month: "Sep 26" },
      ],
      cmp: null,
      sma200: null,
      vwap: null,
      prevClose: 8.0,
      low: 7.0,
    });
    expect(res.below).toEqual([
      { kind: "missed", price: 8.5, label: "Missed pivot · Oct 26", pct: -15 },
      { kind: "prevClose", price: 8.0, label: "Previous close", pct: -20 },
    ]);
  });

  it("uses the second missed pivot below when no other support fallbacks exist", () => {
    const res = pickGainersLevels({
      price: 10.0,
      missed: [
        { price: 8.5, month: "Oct 26" },
        { price: 6.25, month: "Sep 26" },
        { price: 4.0, month: "Aug 26" },
      ],
      cmp: null,
      sma200: null,
      vwap: null,
      prevClose: null,
      low: null,
    });
    expect(res.below).toEqual([
      { kind: "missed", price: 8.5, label: "Missed pivot · Oct 26", pct: -15 },
      { kind: "missed", price: 6.25, label: "Missed pivot · Sep 26", pct: -37.5 },
    ]);
  });

  it("drops any missed pivot inside today's [low, high] range (inclusive) when both are known", () => {
    const res = pickGainersLevels({
      price: 5.0,
      low: 4.0,
      high: 6.0,
      missed: [
        { price: 3.5, month: "Jun 26" },
        { price: 4.0, month: "Jul 26" },
        { price: 4.5, month: "Aug 26" },
        { price: 5.5, month: "Sep 26" },
        { price: 6.0, month: "Oct 26" },
        { price: 6.5, month: "May 26" },
      ],
      cmp: 4.5,
    });
    expect(res.above).toEqual(
      [
        { kind: "missed", price: 6.5, label: "Missed pivot · May 26", pct: 30 },
        { kind: "high", price: 6.0, label: "High of day", pct: 20 },
      ].sort((a, b) => a.price - b.price),
    );
    expect(res.below).toEqual([
      { kind: "cmp", price: 4.5, label: "Monthly pivot", pct: -10 },
      { kind: "missed", price: 3.5, label: "Missed pivot · Jun 26", pct: -30 },
    ]);

    const partial = pickGainersLevels({
      price: 5.0,
      high: 6.0,
      low: null,
      missed: [{ price: 5.5, month: "Sep 26" }],
    });
    expect(partial.above.map((l) => l.kind)).toEqual(["missed", "high"]);
  });

  it("rounds every level price to 4 decimals", () => {
    const res = pickGainersLevels({
      price: 5.0,
      missed: [{ price: 6.1234567, month: "Oct 26" }],
      cmp: 4.3333333,
      sma200: 4.6666666,
    });
    expect(res.above[0].price).toBe(6.1235);
    expect(res.below[0].price).toBe(4.6667);
    expect(res.below[1].price).toBe(4.3333);
  });

  it("missing data: never invents levels and returns only what exists", () => {
    expect(pickGainersLevels({ price: 4.32 })).toEqual({ above: [], below: [] });
    expect(
      pickGainersLevels({
        price: 4.32,
        missed: [],
        cmp: null,
        sma200: undefined,
        vwap: Number.NaN,
        high: Number.POSITIVE_INFINITY,
        low: 0,
        prevClose: -2,
      }),
    ).toEqual({ above: [], below: [] });

    expect(pickGainersLevels({ price: 4.0, high: 4.5 })).toEqual({
      above: [{ kind: "high", price: 4.5, label: "High of day", pct: 12.5 }],
      below: [],
    });

    expect(pickGainersLevels({ price: 0, cmp: 5, low: 2 })).toEqual({ above: [], below: [] });
    expect(pickGainersLevels({ price: Number.NaN, cmp: 5 })).toEqual({ above: [], below: [] });
  });

  it("handles ties deterministically on both sides", () => {
    const res = pickGainersLevels({
      price: 10.0,
      missed: [
        { price: 12.0, month: "Oct 26" },
        { price: 12.0, month: "Sep 26" },
        { price: 15.0, month: "Aug 26" },
      ],
      cmp: 9.0,
      sma200: 9.0,
    });
    expect(res.above).toEqual([
      { kind: "missed", price: 12.0, label: "Missed pivot · Oct 26", pct: 20 },
      { kind: "missed", price: 12.0, label: "Missed pivot · Sep 26", pct: 20 },
    ]);
    expect(res.below).toEqual([
      { kind: "cmp", price: 9.0, label: "Monthly pivot", pct: -10 },
      { kind: "sma200", price: 9.0, label: "200 SMA (2 min)", pct: -10 },
    ]);
  });

  it("skips any level equal to or within 0.1% of current price", () => {
    const res = pickGainersLevels({
      price: 10.0,
      missed: [
        { price: 10.0, month: "Oct 26" },
        { price: 10.009, month: "Sep 26" },
        { price: 10.01, month: "Aug 26" },
        { price: 10.011, month: "Jul 26" },
      ],
      cmp: 9.99,
      sma200: 9.991,
      vwap: 9.989,
    });
    expect(res.above).toEqual([
      { kind: "missed", price: 10.011, label: "Missed pivot · Jul 26", pct: 0.1 },
    ]);
    expect(res.below).toEqual([
      { kind: "vwap", price: 9.989, label: "VWAP", pct: -0.1 },
    ]);

    const fp = pickGainersLevels({
      price: 2.0,
      cmp: 2.002,
      sma200: 1.998,
      high: 2.003,
      low: 1.997,
    });
    expect(fp.above.map((l) => l.kind)).toEqual(["high"]);
    expect(fp.below.map((l) => l.kind)).toEqual(["low"]);
  });

  it("sorts above lowest-price-first and below highest-price-first regardless of priority order", () => {
    const res = pickGainersLevels({
      price: 10.0,
      cmp: 15.0,
      sma200: 11.0,
      vwap: 9.5,
      prevClose: 8.0,
      low: 9.8,
    });
    expect(res.above.map((l) => [l.kind, l.price])).toEqual([
      ["sma200", 11.0],
      ["cmp", 15.0],
    ]);
    expect(res.below.map((l) => [l.kind, l.price])).toEqual([
      ["vwap", 9.5],
      ["prevClose", 8.0],
    ]);
  });

  it("rounds signed pct to one decimal symmetrically and returns empty string for non-finite percent", () => {
    const res = pickGainersLevels({
      price: 10.0,
      cmp: 10.125,
      sma200: 9.875,
    });
    expect(res.above[0].pct).toBe(1.3);
    expect(res.below[0].pct).toBe(-1.3);
    expect(formatLevelPct(12.4)).toBe("+12.4%");
    expect(formatLevelPct(-3.1)).toBe("-3.1%");
    expect(formatLevelPct(10)).toBe("+10.0%");
    expect(formatLevelPct(Number.NaN)).toBe("");
    expect(formatLevelPct(Number.POSITIVE_INFINITY)).toBe("");
    expect(formatLevelPct(Number.NEGATIVE_INFINITY)).toBe("");
  });
});

describe("bar calculation helpers", () => {
  const day = "2026-11-06";
  const barAt = (y: number, m: number, d: number, hh: number, mm: number, h: number, l: number, c: number, v: number): PolygonAgg => ({
    t: nyClockToUtcMs(y, m, d, hh, mm),
    o: c,
    h,
    l,
    c,
    v,
  });

  it("sma200FromTwoMinBars averages the last 200 closes and returns null with fewer than 200 bars", () => {
    const short = Array.from({ length: 199 }, (_, i) => ({ c: i + 1 }));
    expect(sma200FromTwoMinBars(short)).toBeNull();

    const long = Array.from({ length: 250 }, (_, i) => ({ c: i + 1 }));
    expect(sma200FromTwoMinBars(long)).toBe(150.5);
  });

  it("vwapFromTwoMinBars uses today's bars from 4:00 AM ET with typical price x volume", () => {
    const bars: PolygonAgg[] = [
      barAt(2026, 11, 5, 19, 58, 100, 100, 100, 1000),
      barAt(2026, 11, 6, 3, 58, 50, 50, 50, 1000),
      barAt(2026, 11, 6, 4, 0, 6, 3, 3, 100),
      barAt(2026, 11, 6, 4, 2, 20, 20, 20, 0),
      barAt(2026, 11, 6, 9, 30, 9, 6, 9, 300),
    ];
    expect(vwapFromTwoMinBars(bars, day)).toBe(7);
    expect(vwapFromTwoMinBars([barAt(2026, 11, 6, 4, 0, 5, 4, 4.5, 0)], day)).toBeNull();
  });

  it("vwapFromTwoMinBars honors 4:00 AM New York on DST spring-forward (2026-03-08) and fall-back (2026-11-01)", () => {
    const springBars: PolygonAgg[] = [
      { t: Date.parse("2026-03-08T07:58:00Z"), o: 100, h: 100, l: 100, c: 100, v: 500 },
      { t: Date.parse("2026-03-08T08:00:00Z"), o: 6, h: 6, l: 6, c: 6, v: 100 },
      { t: Date.parse("2026-03-08T08:02:00Z"), o: 8, h: 8, l: 8, c: 8, v: 100 },
    ];
    expect(vwapFromTwoMinBars(springBars, "2026-03-08")).toBe(7);

    const fallBars: PolygonAgg[] = [
      { t: Date.parse("2026-11-01T08:58:00Z"), o: 100, h: 100, l: 100, c: 100, v: 500 },
      { t: Date.parse("2026-11-01T09:00:00Z"), o: 10, h: 10, l: 10, c: 10, v: 100 },
      { t: Date.parse("2026-11-01T09:02:00Z"), o: 14, h: 14, l: 14, c: 14, v: 300 },
    ];
    expect(vwapFromTwoMinBars(fallBars, "2026-11-01")).toBe(13);
  });

  it("dayStatsFromTwoMinBars computes today's extended-hours high, low, and latest close", () => {
    const bars: PolygonAgg[] = [
      barAt(2026, 11, 5, 16, 0, 99, 1, 50, 100),
      barAt(2026, 11, 6, 4, 0, 5.2, 4.1, 4.8, 100),
      barAt(2026, 11, 6, 10, 0, 6.4, 4.5, 5.9, 200),
      barAt(2026, 11, 6, 17, 30, 6.1, 3.9, 5.5, 50),
    ];
    expect(dayStatsFromTwoMinBars(bars, day)).toEqual({ high: 6.4, low: 3.9, price: 5.5 });
  });

  it("prevCloseFromDailyBars picks the last daily close before the session day", () => {
    const daily = [
      { t: nyClockToUtcMs(2026, 11, 4, 0, 0), h: 4, l: 3, c: 3.5 },
      { t: nyClockToUtcMs(2026, 11, 5, 0, 0), h: 5, l: 4, c: 4.25 },
      { t: nyClockToUtcMs(2026, 11, 6, 0, 0), h: 7, l: 4, c: 6.1 },
    ];
    expect(prevCloseFromDailyBars(daily, day)).toBe(4.25);
    expect(prevCloseFromDailyBars([], day)).toBeNull();
  });
});

describe("ticker, membership, and payload validation", () => {
  it("validates tickers strictly (1-6 uppercase letters, optional dot class)", () => {
    expect(parseGainersLevelsTicker("A")).toBe("A");
    expect(parseGainersLevelsTicker("SMX")).toBe("SMX");
    expect(parseGainersLevelsTicker("ABCDEF")).toBe("ABCDEF");
    expect(parseGainersLevelsTicker("BRK.B")).toBe("BRK.B");
    expect(parseGainersLevelsTicker("BRK.WS")).toBe("BRK.WS");

    expect(parseGainersLevelsTicker("smx")).toBeNull();
    expect(parseGainersLevelsTicker("ABCDEFG")).toBeNull();
    expect(parseGainersLevelsTicker("1ABC")).toBeNull();
    expect(parseGainersLevelsTicker("BRK-B")).toBeNull();
    expect(parseGainersLevelsTicker("BRK.")).toBeNull();
    expect(parseGainersLevelsTicker(".B")).toBeNull();
    expect(parseGainersLevelsTicker("SMX ")).toBeNull();
    expect(parseGainersLevelsTicker("")).toBeNull();
    expect(parseGainersLevelsTicker(null)).toBeNull();
  });

  it("checks whether a ticker is present on today's Gainers Table (pure helper)", () => {
    const rows = [{ ticker: "SMX" }, { ticker: "BRK.B" }, { ticker: " AEHL " }, null, { ticker: 123 }];
    expect(isTickerOnGainersTable(rows, "SMX")).toBe(true);
    expect(isTickerOnGainersTable(rows, "BRK.B")).toBe(true);
    expect(isTickerOnGainersTable(rows, "AEHL")).toBe(true);
    expect(isTickerOnGainersTable(rows, "AAPL")).toBe(false);
    expect(isTickerOnGainersTable(rows, "smx")).toBe(false);
    expect(isTickerOnGainersTable([], "SMX")).toBe(false);
    expect(isTickerOnGainersTable(null, "SMX")).toBe(false);
  });

  it("validates API response shape on the client", () => {
    const valid = {
      ok: true,
      ticker: "SMX",
      price: 4.32,
      asOf: "2026-11-06T15:00:00.000Z",
      above: [{ kind: "missed", price: 5.0, label: "Missed pivot · Oct 26", pct: 15.7 }],
      below: [{ kind: "cmp", price: 4.0, label: "Monthly pivot", pct: -7.4 }],
    };
    expect(parseGainersLevelsData(valid, "SMX")).toEqual(valid);
    expect(parseGainersLevelsData(valid, "OTHER")).toBeNull();
    expect(parseGainersLevelsData({ ok: false }, "SMX")).toBeNull();
    expect(parseGainersLevelsData({ ...valid, price: -1 }, "SMX")).toBeNull();
  });
});

describe("loadGainersLevels, loadDailyPart, and /api/chat/gainers/levels", () => {
  const NOW = Date.parse("2026-11-06T15:00:00Z"); // Friday 10:00 AM ET
  const member = { ok: true, user: { id: "acct-levels-1" }, access: { longboard: true, shortscout: false, admin: false } };
  let tableRows: unknown[] | null = [];
  const rpc = vi.fn(async (name: string) => {
    if (name === "chat_gainers_table") {
      return tableRows ? { data: tableRows, error: null } : { data: null, error: { message: "unavailable" } };
    }
    return { data: null, error: { message: "unexpected" } };
  });

  function makeStandardBars() {
    const hours: PolygonAgg[] = [
      { t: nyClockToUtcMs(2026, 9, 10, 10, 0), o: 9, h: 12, l: 6, c: 9, v: 1000 },
      { t: nyClockToUtcMs(2026, 10, 10, 10, 0), o: 4, h: 5, l: 3, c: 4, v: 1000 },
    ];
    const twoMin: PolygonAgg[] = [
      ...Array.from({ length: 198 }, (_, i) => ({
        t: nyClockToUtcMs(2026, 11, 5, 9, 30) + i * 120_000,
        o: 4.5,
        h: 4.6,
        l: 4.4,
        c: 4.5,
        v: 100,
      })),
      { t: nyClockToUtcMs(2026, 11, 6, 4, 0), o: 4.8, h: 5.2, l: 4.6, c: 5.0, v: 100 },
      { t: nyClockToUtcMs(2026, 11, 6, 9, 30), o: 5.0, h: 5.4, l: 4.8, c: 5.0, v: 100 },
    ];
    const daily: PolygonAgg[] = [
      { t: nyClockToUtcMs(2026, 11, 4, 0, 0), o: 3.7, h: 3.9, l: 3.5, c: 3.8, v: 40000 },
      { t: nyClockToUtcMs(2026, 11, 5, 0, 0), o: 4.2, h: 4.6, l: 4.1, c: 4.3, v: 50000 },
      { t: nyClockToUtcMs(2026, 11, 6, 0, 0), o: 4.8, h: 5.4, l: 4.6, c: 5.0, v: 80000 },
    ];
    return { hours, twoMin, daily };
  }

  function mockPolygonData(overrides?: Partial<{ hours: PolygonAgg[]; twoMin: PolygonAgg[]; daily: PolygonAgg[] }>) {
    const data = { ...makeStandardBars(), ...overrides };
    aggs.mockImplementation(async (_ticker: string, _mult: number, span: string) => {
      if (span === "hour") return data.hours;
      if (span === "minute") return data.twoMin;
      if (span === "day") return data.daily;
      return [];
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    resetGainersLevelsCache();
    resetGainersTableShare();
    tableRows = [{ ticker: "SMX" }, { ticker: "BOOM" }];
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    auth.mockResolvedValue(member);
    admin.mockReturnValue({ rpc });
  });

  afterEach(() => {
    resetGainersLevelsCache();
    resetGainersTableShare();
    vi.useRealTimers();
  });

  it("splits daily/hourly (60m cache) from 2-minute bars (60s cache, 7-day lookback) and shares one in-flight lookup", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mockPolygonData();
    const baseImpl = aggs.getMockImplementation()!;
    aggs.mockImplementation(async (...args: unknown[]) => {
      await gate;
      return baseImpl(...args);
    });

    const p1 = loadGainersLevels("SMX");
    const p2 = loadGainersLevels("SMX");
    release();
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(r1).toEqual(r2);
    expect(r1.ok).toBe(true);
    expect(aggs).toHaveBeenCalledTimes(3);
    expect(TWO_MIN_HISTORY_DAYS).toBe(7);
    expect(aggs).toHaveBeenCalledWith("SMX", 2, "minute", "2026-10-30", "2026-11-06");

    vi.advanceTimersByTime(GAINERS_LEVELS_CACHE_TTL_MS - 1_000);
    const r3 = await loadGainersLevels("SMX");
    expect(r3).toEqual(r1);
    expect(aggs).toHaveBeenCalledTimes(3);

    vi.advanceTimersByTime(1_000);
    const r4 = await loadGainersLevels("SMX");
    expect(r4.ok).toBe(true);
    expect(aggs).toHaveBeenCalledTimes(4);
    expect(aggs.mock.calls[3].slice(0, 3)).toEqual(["SMX", 2, "minute"]);

    vi.advanceTimersByTime(GAINERS_LEVELS_DAILY_TTL_MS);
    const r5 = await loadGainersLevels("SMX");
    expect(r5.ok).toBe(true);
    expect(aggs).toHaveBeenCalledTimes(7);
  });

  it("slow daily load times out for the first caller, finishes later, and the second caller gets levels from cache with no new daily fetch", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { hours, twoMin, daily } = makeStandardBars();
    let resolveHours!: (bars: PolygonAgg[]) => void;
    const calls: string[] = [];

    const fetcher: AggsFetcher = async (_ticker, _mult, span) => {
      calls.push(span);
      if (span === "hour") {
        return new Promise<PolygonAgg[]>((resolve) => {
          resolveHours = resolve;
        });
      }
      if (span === "day") return daily;
      return twoMin;
    };

    const backgroundTasks: Promise<unknown>[] = [];
    const firstPending = loadGainersLevels("SLOW1", {
      fetchAggs: fetcher,
      onBackground: (p) => backgroundTasks.push(p),
    });

    // At 12s, caller 1 times out; daily load is still in flight
    await vi.advanceTimersByTimeAsync(GAINERS_LEVELS_TIMEOUT_MS);
    const firstResult = await firstPending;
    expect(firstResult).toEqual({ ok: false });
    // Logged once (no duplicate inner timeout)
    expect(errSpy).toHaveBeenCalledTimes(1);
    // Background task registered for route after()
    expect(backgroundTasks).toHaveLength(1);
    // No 15-second failure cached while daily load is still in flight
    expect(gainersLevelsCacheStats().cacheSize).toBe(0);
    expect(gainersLevelsCacheStats().dailyInFlightSize).toBe(1);

    // Caller 2 joins the still-in-flight load at t=14s (zero new upstream calls)
    vi.advanceTimersByTime(2_000);
    const secondPending = loadGainersLevels("SLOW1", fetcher);
    expect(calls).toEqual(["hour", "day", "minute"]);

    // Daily load finishes at t=16s -> fills dailyCache and cache, resolves caller 2
    vi.advanceTimersByTime(2_000);
    resolveHours(hours);
    const secondResult = await secondPending;
    await Promise.all(backgroundTasks);

    expect(secondResult.ok).toBe(true);
    expect(calls).toEqual(["hour", "day", "minute"]);
    expect(gainersLevelsCacheStats().dailyCacheSize).toBe(1);
    expect(gainersLevelsCacheStats().dailyInFlightSize).toBe(0);
    expect(gainersLevelsCacheStats().inFlightSize).toBe(0);

    // Caller 3 arrives after completion -> served directly from cache with zero new calls
    const thirdResult = await loadGainersLevels("SLOW1", fetcher);
    expect(thirdResult).toEqual(secondResult);
    expect(calls).toEqual(["hour", "day", "minute"]);

    // After 60s full cache expires -> reloads ONLY 2-minute bars, still zero new daily fetch
    vi.advanceTimersByTime(GAINERS_LEVELS_CACHE_TTL_MS);
    const fourthResult = await loadGainersLevels("SLOW1", fetcher);
    expect(fourthResult.ok).toBe(true);
    expect(calls).toEqual(["hour", "day", "minute", "minute"]);
    errSpy.mockRestore();
  });

  it("drops a hung daily/in-flight entry at the 60-second hard cap", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const neverResolving: AggsFetcher = () => new Promise(() => {});

    const pending = loadGainersLevels("HUNG", neverResolving);
    expect(gainersLevelsCacheStats().inFlightSize).toBe(1);
    expect(gainersLevelsCacheStats().dailyInFlightSize).toBe(1);

    // At 12s, caller times out with a single log, while daily load remains in flight
    await vi.advanceTimersByTimeAsync(GAINERS_LEVELS_TIMEOUT_MS);
    expect(await pending).toEqual({ ok: false });
    expect(errSpy).toHaveBeenCalledTimes(1);
    expect(gainersLevelsCacheStats().dailyInFlightSize).toBe(1);
    expect(gainersLevelsCacheStats().inFlightSize).toBe(1);

    // Just before 60s hard cap -> still held
    await vi.advanceTimersByTimeAsync(GAINERS_LEVELS_HARD_CAP_MS - GAINERS_LEVELS_TIMEOUT_MS - 1_000);
    expect(gainersLevelsCacheStats().dailyInFlightSize).toBe(1);

    // At 60s hard cap -> hung entries are dropped so future requests can start fresh
    await vi.advanceTimersByTimeAsync(1_000);
    expect(gainersLevelsCacheStats().dailyInFlightSize).toBe(0);
    expect(gainersLevelsCacheStats().inFlightSize).toBe(0);
    expect(gainersLevelsCacheStats().dailyCacheSize).toBe(0);

    // Next caller starts a fresh lookup and succeeds
    const { hours, twoMin, daily } = makeStandardBars();
    const workingFetcher: AggsFetcher = async (_ticker, _mult, span) => {
      if (span === "hour") return hours;
      if (span === "day") return daily;
      return twoMin;
    };
    const recovered = await loadGainersLevels("HUNG", workingFetcher);
    expect(recovered.ok).toBe(true);
    errSpy.mockRestore();
  });

  it("releases inFlight and caches 15s failure when only the 2-minute fetch hangs past 12s", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { hours, daily } = makeStandardBars();
    const hungTwoMin: AggsFetcher = async (_ticker, _mult, span) => {
      if (span === "hour") return hours;
      if (span === "day") return daily;
      return new Promise(() => {});
    };

    const pending = loadGainersLevels("HUNG2", hungTwoMin);
    await vi.advanceTimersByTimeAsync(GAINERS_LEVELS_TIMEOUT_MS);
    expect(await pending).toEqual({ ok: false });
    expect(errSpy).toHaveBeenCalledTimes(1);
    expect(gainersLevelsCacheStats().dailyCacheSize).toBe(1);
    expect(gainersLevelsCacheStats().dailyInFlightSize).toBe(0);
    expect(gainersLevelsCacheStats().inFlightSize).toBe(0);
    expect(gainersLevelsCacheStats().cacheSize).toBe(1);
    errSpy.mockRestore();
  });

  it("handles a failed 2-minute call while the daily part stays cached, caching failure for 15s only", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { hours, twoMin, daily } = makeStandardBars();
    let failTwoMin = false;
    const calls: string[] = [];

    const fetcher: AggsFetcher = async (_ticker, _mult, span) => {
      calls.push(span);
      if (span === "hour") return hours;
      if (span === "day") return daily;
      if (failTwoMin) throw new Error("2-min upstream error");
      return twoMin;
    };

    const first = await loadGainersLevels("SMX", fetcher);
    expect(first.ok).toBe(true);
    expect(calls).toEqual(["hour", "day", "minute"]);

    vi.advanceTimersByTime(GAINERS_LEVELS_CACHE_TTL_MS);
    failTwoMin = true;
    const failed = await loadGainersLevels("SMX", fetcher);
    expect(failed).toEqual({ ok: false });
    expect(calls).toEqual(["hour", "day", "minute", "minute"]);
    expect(errSpy).toHaveBeenCalled();

    vi.advanceTimersByTime(GAINERS_LEVELS_FAILURE_TTL_MS - 1_000);
    expect(await loadGainersLevels("SMX", fetcher)).toEqual({ ok: false });
    expect(calls).toEqual(["hour", "day", "minute", "minute"]);

    vi.advanceTimersByTime(1_000);
    failTwoMin = false;
    const recovered = await loadGainersLevels("SMX", fetcher);
    expect(recovered.ok).toBe(true);
    expect(calls).toEqual(["hour", "day", "minute", "minute", "minute"]);
    errSpy.mockRestore();
  });

  it("caches { ok: false } for 15s on daily-part failure without caching the failed daily part for the hour", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { hours, twoMin, daily } = makeStandardBars();
    let failHours = true;
    const calls: string[] = [];

    const fetcher: AggsFetcher = async (_ticker, _mult, span) => {
      calls.push(span);
      if (span === "hour") {
        if (failHours) throw new Error("Polygon 500");
        return hours;
      }
      if (span === "day") return daily;
      return twoMin;
    };

    const failed = await loadGainersLevels("FAIL", fetcher);
    expect(failed).toEqual({ ok: false });
    expect(gainersLevelsCacheStats().dailyCacheSize).toBe(0);

    vi.advanceTimersByTime(GAINERS_LEVELS_FAILURE_TTL_MS - 1_000);
    expect(await loadGainersLevels("FAIL", fetcher)).toEqual({ ok: false });
    const callsAfterCachedFail = calls.length;

    vi.advanceTimersByTime(1_000);
    failHours = false;
    const recovered = await loadGainersLevels("FAIL", fetcher);
    expect(recovered.ok).toBe(true);
    expect(calls.length).toBeGreaterThan(callsAfterCachedFail);
    expect(gainersLevelsCacheStats().dailyCacheSize).toBe(1);
    errSpy.mockRestore();
  });

  it("uses the newest 2-minute bar's New York date as sessionDay when there are no bars today (Sunday and 2:00 AM NY)", async () => {
    const { daily } = makeStandardBars();
    const fridayOnly: PolygonAgg[] = [
      { t: nyClockToUtcMs(2026, 11, 6, 4, 0), o: 4.8, h: 5.6, l: 4.7, c: 5.0, v: 100 },
      { t: nyClockToUtcMs(2026, 11, 6, 15, 58), o: 5.0, h: 5.2, l: 4.9, c: 5.1, v: 100 },
    ];
    mockPolygonData({ hours: [], twoMin: fridayOnly, daily });

    // Sunday 2026-11-08 10:00 AM ET
    vi.setSystemTime(Date.parse("2026-11-08T15:00:00Z"));
    const sunday = await loadGainersLevels("WKND");
    expect(sunday.ok).toBe(true);
    if (sunday.ok) {
      expect(sunday.price).toBe(5.1);
      expect(sunday.above.map((l) => [l.kind, l.price])).toEqual([["high", 5.6]]);
      expect(sunday.below.map((l) => [l.kind, l.price, l.label])).toEqual([
        ["vwap", 5.0833, "VWAP"],
        ["prevClose", 4.3, "Previous close"],
      ]);
    }

    // Monday 2026-11-09 2:00 AM ET
    resetGainersLevelsCache();
    vi.setSystemTime(Date.parse("2026-11-09T07:00:00Z"));
    const earlyMon = await loadGainersLevels("EARLY");
    expect(earlyMon.ok).toBe(true);
    if (earlyMon.ok) {
      expect(earlyMon.price).toBe(5.1);
      expect(earlyMon.above.map((l) => [l.kind, l.price])).toEqual([["high", 5.6]]);
      expect(earlyMon.below.map((l) => [l.kind, l.price, l.label])).toEqual([
        ["vwap", 5.0833, "VWAP"],
        ["prevClose", 4.3, "Previous close"],
      ]);
    }
  });

  it("changes cache key across New York midnight even within 60 seconds", async () => {
    mockPolygonData();
    vi.setSystemTime(Date.parse("2026-11-07T04:59:50Z"));
    const beforeMidnight = await loadGainersLevels("MID");
    expect(beforeMidnight.ok).toBe(true);
    expect(aggs).toHaveBeenCalledTimes(3);

    vi.advanceTimersByTime(20_000);
    const afterMidnight = await loadGainersLevels("MID");
    expect(afterMidnight.ok).toBe(true);
    expect(aggs).toHaveBeenCalledTimes(6);
  });

  it("enforces the 500-entry bound and drops other-day entries on prune", async () => {
    mockPolygonData();

    vi.setSystemTime(Date.parse("2026-11-05T15:00:00Z"));
    expect((await loadGainersLevels("OLD1")).ok).toBe(true);
    expect((await loadGainersLevels("OLD2")).ok).toBe(true);

    vi.setSystemTime(Date.parse("2026-11-06T15:00:00Z"));
    for (let i = 0; i < GAINERS_LEVELS_MAX_CACHE_ENTRIES; i++) {
      const sym = `T${String(i).padStart(4, "0")}`;
      const res = await loadGainersLevels(sym);
      expect(res.ok).toBe(true);
    }

    const stats = gainersLevelsCacheStats();
    expect(stats.cacheSize).toBe(GAINERS_LEVELS_MAX_CACHE_ENTRIES);
    expect(stats.dailyCacheSize).toBe(GAINERS_LEVELS_MAX_CACHE_ENTRIES);

    expect((await loadGainersLevels("EXTRA")).ok).toBe(true);
    const afterExtra = gainersLevelsCacheStats();
    expect(afterExtra.cacheSize).toBe(GAINERS_LEVELS_MAX_CACHE_ENTRIES);
    expect(afterExtra.dailyCacheSize).toBe(GAINERS_LEVELS_MAX_CACHE_ENTRIES);

    const callsBefore = aggs.mock.calls.length;
    vi.setSystemTime(Date.parse("2026-11-05T15:00:10Z"));
    await loadGainersLevels("OLD1");
    expect(aggs.mock.calls.length).toBe(callsBefore + 3);
  });

  it("uses Date.now() at store time for asOf and expiresAt", async () => {
    const { hours, twoMin, daily } = makeStandardBars();
    const slowFetcher: AggsFetcher = async (_ticker, _mult, span) => {
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      if (span === "hour") return hours;
      if (span === "day") return daily;
      return twoMin;
    };

    const pending = loadGainersLevels("SLOW", slowFetcher);
    await vi.advanceTimersByTimeAsync(2_000);
    const result = await pending;
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.asOf).toBe(new Date(NOW + 2_000).toISOString());
    }

    const spyFetcher = vi.fn(slowFetcher);
    vi.advanceTimersByTime(59_000);
    const cached = await loadGainersLevels("SLOW", spyFetcher);
    expect(cached).toEqual(result);
    expect(spyFetcher).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1_000);
    const pendingRefresh = loadGainersLevels("SLOW", spyFetcher);
    await vi.advanceTimersByTimeAsync(2_000);
    const refreshed = await pendingRefresh;
    expect(refreshed.ok).toBe(true);
    expect(spyFetcher).toHaveBeenCalledTimes(1);
  });

  it("loadDailyPart shares one in-flight call per ticker:day", async () => {
    const { hours, daily } = makeStandardBars();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetcher = vi.fn<AggsFetcher>(async (_ticker, _mult, span) => {
      await gate;
      return span === "hour" ? hours : daily;
    });

    const p1 = loadDailyPart("SHARED", "2026-11-06", fetcher);
    const p2 = loadDailyPart("SHARED", "2026-11-06", fetcher);
    release();
    const [d1, d2] = await Promise.all([p1, p2]);
    expect(d1).toEqual(d2);
    expect(d1?.cmp).toBe(4);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("GET /api/chat/gainers/levels enforces auth, strict ticker validation, Gainers Table membership, and no-store header", async () => {
    const get = (query: string) => GET(new NextRequest(`https://chat.test/api/chat/gainers/levels${query}`));

    auth.mockResolvedValueOnce({ ok: false, status: 401, error: "sign_in_required" });
    expect((await get("?ticker=SMX")).status).toBe(401);
    auth.mockResolvedValueOnce({ ...member, access: { longboard: false, shortscout: false, admin: false } });
    expect((await get("?ticker=SMX")).status).toBe(403);

    expect((await get("")).status).toBe(400);
    expect((await get("?ticker=smx")).status).toBe(400);
    expect((await get("?ticker=ABCDEFG")).status).toBe(400);
    expect((await get("?ticker=1ABC")).status).toBe(400);
    expect((await get("?ticker=BRK-B")).status).toBe(400);
    expect(aggs).not.toHaveBeenCalled();

    // Ticker NOT on today's Gainers Table -> 404 { ok: false } without calling Polygon
    const missing = await get("?ticker=AAPL");
    expect(missing.status).toBe(404);
    expect(missing.headers.get("cache-control")).toContain("no-store");
    expect(await missing.json()).toEqual({ ok: false });
    expect(rpc).toHaveBeenCalledWith("chat_gainers_table", { p_day: "2026-11-06" });
    expect(aggs).not.toHaveBeenCalled();

    // Gainers table unavailable -> 503 without calling Polygon
    // (The 404 above just read today's rows, and they answer "yes" for 5 seconds: start without them.)
    resetGainersTableShare();
    tableRows = null;
    expect((await get("?ticker=SMX")).status).toBe(503);
    expect(aggs).not.toHaveBeenCalled();
    tableRows = [{ ticker: "SMX" }, { ticker: "BOOM" }];

    // Valid ticker on today's Gainers Table
    mockPolygonData();
    const res = await get("?ticker=SMX");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const body = await res.json();
    expect(body).toEqual({
      ok: true,
      ticker: "SMX",
      price: 5.0,
      asOf: new Date(NOW).toISOString(),
      above: [
        { kind: "high", price: 5.4, label: "High of day", pct: 8 },
        { kind: "missed", price: 9, label: "Missed pivot · Oct 26", pct: 80 },
      ],
      below: [
        { kind: "sma200", price: 4.505, label: "200 SMA (2 min)", pct: -9.9 },
        { kind: "cmp", price: 4, label: "Monthly pivot", pct: -20 },
      ],
    });
  });

  describe("the table check reuses the rows the Gainers Table just read", () => {
    const levels = (ticker: string) => GET(new NextRequest(`https://chat.test/api/chat/gainers/levels?ticker=${ticker}`));
    const tableReads = () => rpc.mock.calls.filter(([name]) => name === "chat_gainers_table").length;
    // The table route's build, with its own lookups failing quietly (no Polygon here): what matters is its read of the day's rows.
    const tableBuilt = () => sharedGainersTable({ rpc }, "2026-11-06").catch(() => undefined);
    const tableRow = (ticker: string) => ({ ticker, last_alert_at: "2026-11-06T14:30:00+00:00", alerts: 1, country: null });

    beforeEach(() => {
      mockPolygonData();
      tableRows = [tableRow("SMX"), tableRow("BOOM")];
      // The table build's price and share lookups must never reach the network from here.
      vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("no network in tests"); }));
    });
    afterEach(() => vi.unstubAllGlobals());

    it("a ticker on the table the table route just read needs no database call", async () => {
      await tableBuilt();
      expect(tableReads()).toBe(1);
      expect((await levels("SMX")).status).toBe(200);
      expect((await levels("BOOM")).status).toBe(200);
      expect(tableReads()).toBe(1);
    });

    it("a ticker that is not on today's table is still refused, from a new read every time", async () => {
      await tableBuilt();
      aggs.mockClear();
      for (let i = 0; i < 3; i++) {
        const res = await levels("AAPL");
        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({ ok: false });
      }
      expect(tableReads()).toBe(4);
      expect(aggs).not.toHaveBeenCalled();
    });

    it("a stock that alerted after the shared rows were read is found by the new read", async () => {
      await tableBuilt();
      tableRows = [tableRow("SMX"), tableRow("BOOM"), tableRow("NEWT")];
      expect((await levels("NEWT")).status).toBe(200);
      expect(tableReads()).toBe(2);
      // And that read's rows are the shared ones now.
      expect((await levels("NEWT")).status).toBe(200);
      expect(tableReads()).toBe(2);
    });

    it("reads again once the shared rows are 5 seconds old, and yesterday's rows never answer for today", async () => {
      expect((await levels("SMX")).status).toBe(200);
      vi.setSystemTime(NOW + GAINERS_TABLE_SHARE_MS - 1);
      expect((await levels("SMX")).status).toBe(200);
      expect(tableReads()).toBe(1);
      vi.setSystemTime(NOW + GAINERS_TABLE_SHARE_MS);
      expect((await levels("SMX")).status).toBe(200);
      expect(tableReads()).toBe(2);

      resetGainersTableShare();
      vi.setSystemTime(Date.parse("2026-11-07T04:59:58Z"));
      expect((await levels("SMX")).status).toBe(200);
      tableRows = [];
      vi.setSystemTime(Date.parse("2026-11-07T05:00:01Z"));
      expect((await levels("SMX")).status).toBe(404);
      expect(rpc).toHaveBeenLastCalledWith("chat_gainers_table", { p_day: "2026-11-07" });
    });

    it("a failed read is not kept: 503, then the next request reads again", async () => {
      const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      tableRows = null;
      expect((await levels("SMX")).status).toBe(503);
      rpc.mockImplementationOnce(async () => {
        throw new Error("network");
      });
      expect((await levels("SMX")).status).toBe(503);
      expect(aggs).not.toHaveBeenCalled();
      tableRows = [tableRow("SMX")];
      expect((await levels("SMX")).status).toBe(200);
      expect(tableReads()).toBe(3);
      errSpy.mockRestore();
    });

    it("the member is checked on every request, and a refused one gets nothing from the shared rows", async () => {
      await tableBuilt();
      expect((await levels("SMX")).status).toBe(200);
      expect(auth).toHaveBeenCalledTimes(1);
      const polygonCalls = aggs.mock.calls.length;
      auth.mockResolvedValueOnce({ ok: false, status: 401, error: "sign_in_required" });
      const signedOut = await levels("SMX");
      expect(signedOut.status).toBe(401);
      expect(await signedOut.json()).toEqual({ ok: false, error: "sign_in_required" });
      auth.mockResolvedValueOnce({ ...member, access: { longboard: false, shortscout: false, admin: false } });
      const noRoom = await levels("SMX");
      expect(noRoom.status).toBe(403);
      expect(await noRoom.json()).toEqual({ ok: false, error: "room_access_required" });
      expect(auth).toHaveBeenCalledTimes(3);
      expect(tableReads()).toBe(1);
      expect(aggs.mock.calls.length).toBe(polygonCalls);
    });
  });

  it("GET /api/chat/gainers/levels returns 502 { ok: false } on upstream failure", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    aggs.mockRejectedValue(new Error("upstream down"));

    const res = await GET(new NextRequest("https://chat.test/api/chat/gainers/levels?ticker=BOOM"));
    expect(res.status).toBe(502);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(await res.json()).toEqual({ ok: false });
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it("GET /api/chat/gainers/levels rate-limits excessive requests per user at 20 per minute", async () => {
    mockPolygonData();
    const spammer = { ok: true, user: { id: "acct-rate-limit-20" }, access: { longboard: true, shortscout: false, admin: false } };
    auth.mockResolvedValue(spammer);

    const statuses: number[] = [];
    for (let i = 0; i < 21; i++) {
      const res = await GET(new NextRequest("https://chat.test/api/chat/gainers/levels?ticker=SMX"));
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 20).every((s) => s === 200)).toBe(true);
    expect(statuses[20]).toBe(429);
  });
});
