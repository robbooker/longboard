import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GHOST_PIVOT_SHARE_MS, computeGhostPivotFromDailyBars, fetchGhostPivot, fetchGhostPivotShared, resetGhostPivotShare } from "../ghostPivot";
import type { Bar } from "@/lib/polygon/types";

function dailyBar(etDate: string, high: number, low: number, close: number): Bar {
  return {
    time: Math.floor(new Date(`${etDate}T16:00:00Z`).getTime() / 1000),
    open: close,
    high,
    low,
    close,
    volume: 100_000,
  };
}

describe("computeGhostPivotFromDailyBars", () => {
  it("computes next month's developing pivot from the current month high, low, and latest close", () => {
    const pivot = computeGhostPivotFromDailyBars(
      [
        dailyBar("2026-05-30", 110, 100, 104),
        dailyBar("2026-06-01", 12, 10, 11),
        dailyBar("2026-06-10", 18, 9, 17),
        dailyBar("2026-06-15", 15, 11, 14),
      ],
      "2026-06-15",
    );

    expect(pivot).toMatchObject({
      price: (18 + 9 + 14) / 3,
      sourceMonth: "2026-06",
      sourceMonthLabel: "Jun 2026",
      activeMonth: "2026-07",
      activeMonthLabel: "Jul 2026",
      high: 18,
      low: 9,
      close: 14,
      lastCheckedDate: "2026-06-15",
    });
  });

  it("can appear from the first bar of the month", () => {
    const pivot = computeGhostPivotFromDailyBars(
      [dailyBar("2026-07-01", 22, 18, 21)],
      "2026-07-01",
    );

    expect(pivot?.price).toBeCloseTo((22 + 18 + 21) / 3);
    expect(pivot?.activeMonth).toBe("2026-08");
  });

  it("ignores future bars and previous-month bars", () => {
    const pivot = computeGhostPivotFromDailyBars(
      [
        dailyBar("2026-06-30", 100, 1, 50),
        dailyBar("2026-07-01", 20, 15, 18),
        dailyBar("2026-07-02", 40, 12, 30),
      ],
      "2026-07-01",
    );

    expect(pivot?.price).toBeCloseTo((20 + 15 + 18) / 3);
  });

  it("returns null when the current month has no bar through the requested date", () => {
    const pivot = computeGhostPivotFromDailyBars(
      [dailyBar("2026-06-30", 20, 15, 18)],
      "2026-07-01",
    );

    expect(pivot).toBeNull();
  });
});

describe("fetchGhostPivot and its shared form", () => {
  const NOW = Date.parse("2026-06-15T18:00:00Z");
  const DAY = "2026-06-15";
  const ms = (iso: string) => new Date(iso).getTime();
  // What Polygon answers: daily bars for the month so far, and today's minutes (the developing day).
  const daily = [
    { t: ms("2026-05-29T04:00:00Z"), o: 104, h: 110, l: 100, c: 104, v: 1 },
    { t: ms("2026-06-01T04:00:00Z"), o: 11, h: 12, l: 10, c: 11, v: 1 },
    { t: ms("2026-06-10T04:00:00Z"), o: 17, h: 18, l: 9, c: 17, v: 1 },
  ];
  const minutes = [
    { t: ms("2026-06-15T13:30:00Z"), o: 13, h: 15, l: 12, c: 14, v: 1 },
    { t: ms("2026-06-15T13:31:00Z"), o: 14, h: 16, l: 13, c: 15, v: 1 },
  ];
  const EXPECTED = { price: (18 + 9 + 15) / 3, sourceMonth: "2026-06", sourceMonthLabel: "Jun 2026", activeMonth: "2026-07", activeMonthLabel: "Jul 2026", high: 18, low: 9, close: 15, lastCheckedDate: DAY };
  const answer = (results: unknown[]) => new Response(JSON.stringify({ results }), { status: 200 });
  const kind = (url: unknown) => (String(url).includes("/range/1/day/") ? "day" : "minute");
  const fetchMock = vi.fn();
  const good = async (url: unknown) => answer(kind(url) === "day" ? daily : minutes);
  const calls = (which: "day" | "minute") => fetchMock.mock.calls.filter(([url]) => kind(url) === which).length;

  beforeEach(() => {
    resetGhostPivotShare();
    fetchMock.mockReset();
    fetchMock.mockImplementation(good);
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("POLYGON_API_KEY", "test-only");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    resetGhostPivotShare();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("reads the daily bars and today's minutes side by side, and gives the same pivot as before", async () => {
    const waiting: (() => void)[] = [];
    fetchMock.mockImplementation((url: unknown) => new Promise<Response>((resolve) => waiting.push(() => resolve(answer(kind(url) === "day" ? daily : minutes)))));
    const pivot = fetchGhostPivot("ABCD", DAY);
    // Both requests are out before either has answered; the daily one first.
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock.mock.calls.map(([url]) => kind(url))).toEqual(["day", "minute"]);
    // Answered in the other order: the result does not depend on which comes back first.
    waiting[1]();
    waiting[0]();
    expect(await pivot).toEqual(EXPECTED);
  });

  it("when both reads fail, the daily read's error is the one thrown, as before", async () => {
    fetchMock.mockImplementation(async (url: unknown) => new Response("no", { status: kind(url) === "day" ? 500 : 429 }));
    await expect(fetchGhostPivot("ABCD", DAY)).rejects.toThrow(/returned 500/);
    fetchMock.mockImplementation(async (url: unknown) => (kind(url) === "day" ? answer(daily) : new Response("no", { status: 429 })));
    await expect(fetchGhostPivot("ABCD", DAY)).rejects.toThrow(/returned 429/);
  });

  it("the shared pivot is the same value, read once for a second caller", async () => {
    expect(await fetchGhostPivotShared("ABCD", DAY)).toEqual(EXPECTED);
    expect(await fetchGhostPivotShared("ABCD", DAY)).toEqual(await fetchGhostPivot("ABCD", DAY));
    // Two reads (one shared, one direct for the comparison), not three.
    expect(calls("day")).toBe(2);
    fetchMock.mockClear();
    expect(await fetchGhostPivotShared("ABCD", DAY)).toEqual(EXPECTED);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("callers that ask together share one read; another ticker or day gets its own", async () => {
    const all = await Promise.all(Array.from({ length: 6 }, () => fetchGhostPivotShared("ABCD", DAY)));
    expect(all.every((pivot) => pivot?.price === EXPECTED.price)).toBe(true);
    expect(calls("day")).toBe(1);
    expect(calls("minute")).toBe(1);
    await fetchGhostPivotShared("WXYZ", DAY);
    await fetchGhostPivotShared("ABCD", "2026-06-12");
    expect(calls("day")).toBe(3);
  });

  it("reads again once the shared pivot is as old as the limit", async () => {
    await fetchGhostPivotShared("ABCD", DAY);
    vi.setSystemTime(NOW + GHOST_PIVOT_SHARE_MS - 1);
    await fetchGhostPivotShared("ABCD", DAY);
    expect(calls("day")).toBe(1);
    vi.setSystemTime(NOW + GHOST_PIVOT_SHARE_MS);
    await fetchGhostPivotShared("ABCD", DAY);
    expect(calls("day")).toBe(2);
  });

  it("does not keep a failed read", async () => {
    fetchMock.mockImplementation(async () => new Response("no", { status: 500 }));
    await expect(fetchGhostPivotShared("ABCD", DAY)).rejects.toThrow(/returned 500/);
    fetchMock.mockImplementation(good);
    expect(await fetchGhostPivotShared("ABCD", DAY)).toEqual(EXPECTED);
  });

  it("shares 'no pivot' (no bars this month) like any other answer", async () => {
    fetchMock.mockImplementation(async () => answer([]));
    expect(await fetchGhostPivotShared("ABCD", DAY)).toBeNull();
    expect(await fetchGhostPivotShared("ABCD", DAY)).toBeNull();
    expect(calls("day")).toBe(1);
  });
});
