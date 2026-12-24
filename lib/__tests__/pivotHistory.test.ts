import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/polygon/client", async (original) => ({ ...(await original<object>()), polygonGet: (path: string) => get(path) }));

import { monthlyPivots } from "@/lib/monthlyPivots";
import { barsAfterLastHole, pickFormerTicker, scaleBars, splitFactorAfter, startsLate, stitchFormerBars, HISTORY_HOLE_DAYS } from "@/lib/pivotHistory";
import { findFormerTicker, loadPivotHourBars, resetPivotHistoryLookups, FORMER_HISTORY_TIMEOUT_MS, FORMER_LOOKUP_TIMEOUT_MS, RECENT_NULL_TTL_MS, type FormerTickerLookup } from "@/lib/pivotHistoryServer";
import { nyClockToUtcMs, type PolygonAgg } from "@/lib/polygon/client";

const bar = (y: number, m: number, d: number, h: number, l: number, c: number): PolygonAgg => ({ t: nyClockToUtcMs(y, m, d, 10, 0), o: c, h, l, c, v: 1000 });

// The shape of AXNX on 2026-12-24: another company's bars until Nov 2024, nothing for two years,
// then the new company from Oct 13 2026, with a 5-for-2 reverse split on Oct 22.
const DAY = "2026-12-24";
const FROM = "2023-11-20";
const oldCompany = [bar(2024, 9, 10, 180, 170, 175), bar(2024, 10, 10, 178, 172, 176), bar(2024, 11, 14, 177, 175, 176)];
const current = [bar(2026, 10, 13, 2.6, 2.2, 2.4), bar(2026, 10, 23, 2.5, 2.0, 2.2), bar(2026, 11, 10, 2.4, 1.9, 2.1), bar(2026, 12, 10, 2.3, 1.8, 2.0)];
// The former symbol's own bars, not adjusted for the later split.
const former = [bar(2026, 7, 10, 1.4, 1.2, 1.3), bar(2026, 8, 10, 3.29, 0.811, 0.8277), bar(2026, 9, 10, 0.9, 0.7, 0.8), bar(2026, 10, 12, 0.9, 0.8, 0.85)];
const splits = [{ executionDate: "2026-10-22", from: 5, to: 2 }];

describe("barsAfterLastHole", () => {
  it("keeps only the bars after a long hole", () => {
    expect(barsAfterLastHole([...oldCompany, ...current])).toEqual(current);
  });

  it("uses the last hole when there are several", () => {
    const older = [bar(2021, 1, 5, 9, 8, 8.5)];
    expect(barsAfterLastHole([...older, ...oldCompany, ...current])).toEqual(current);
  });

  it("returns the same bars when there is no long hole", () => {
    const bars = [bar(2026, 1, 5, 5, 4, 4.5), bar(2026, 5, 20, 5, 4, 4.5), bar(2026, 10, 1, 5, 4, 4.5)];
    expect(barsAfterLastHole(bars)).toBe(bars);
    expect(barsAfterLastHole([])).toEqual([]);
  });

  it("cuts just past the threshold, not at it", () => {
    const t0 = Date.UTC(2026, 0, 5, 15);
    const at = [{ t: t0 }, { t: t0 + HISTORY_HOLE_DAYS * 86_400_000 }];
    const past = [{ t: t0 }, { t: t0 + HISTORY_HOLE_DAYS * 86_400_000 + 1 }];
    expect(barsAfterLastHole(at)).toHaveLength(2);
    expect(barsAfterLastHole(past)).toHaveLength(1);
  });

  it("removes the other company's missed pivots", () => {
    const before = monthlyPivots([...oldCompany, ...current], DAY);
    expect(before.missed.some((m) => m.price > 100)).toBe(true);
    const after = monthlyPivots(barsAfterLastHole([...oldCompany, ...current]), DAY);
    expect(after.missed.every((m) => m.price < 10)).toBe(true);
  });
});

describe("startsLate", () => {
  const start = Date.parse(`${FROM}T00:00:00Z`);
  it("is true only when the first bar is long after the start asked for", () => {
    expect(startsLate(current, start)).toBe(true);
    expect(startsLate([bar(2023, 11, 21, 5, 4, 4.5), ...current], start)).toBe(false);
    expect(startsLate([], start)).toBe(false);
  });
});

describe("pickFormerTicker", () => {
  const cur = { ticker: "AXNX", type: "CS" };
  const mimi = { ticker: "MIMI", type: "CS", market: "stocks", delistedUtc: "2026-10-13T00:00:00Z" };

  it("picks the one delisted listing near the first bar", () => {
    expect(pickFormerTicker(cur, [mimi], "2026-10-13")).toBe("MIMI");
    expect(pickFormerTicker(cur, [mimi, mimi], "2026-10-13")).toBe("MIMI");
  });

  it("ignores listings delisted at another time, of another kind, or the symbol itself", () => {
    expect(pickFormerTicker(cur, [{ ...mimi, delistedUtc: "2025-03-01T00:00:00Z" }], "2026-10-13")).toBeNull();
    expect(pickFormerTicker(cur, [{ ...mimi, type: "WARRANT" }], "2026-10-13")).toBeNull();
    expect(pickFormerTicker(cur, [{ ...mimi, ticker: "AXNX" }], "2026-10-13")).toBeNull();
    expect(pickFormerTicker(cur, [{ ...mimi, delistedUtc: null }], "2026-10-13")).toBeNull();
  });

  it("is null when two listings fit, or the kind is not a share", () => {
    expect(pickFormerTicker(cur, [mimi, { ...mimi, ticker: "MINT" }], "2026-10-13")).toBeNull();
    expect(pickFormerTicker({ ticker: "AXNX", type: "ETF" }, [{ ...mimi, type: "ETF" }], "2026-10-13")).toBeNull();
    expect(pickFormerTicker({ ticker: "AXNX" }, [mimi], "2026-10-13")).toBeNull();
  });
});

describe("splitFactorAfter", () => {
  it("multiplies from/to over the splits after the former symbol's last bar", () => {
    expect(splitFactorAfter(splits, "2026-10-12", DAY)).toBe(2.5);
    expect(splitFactorAfter([...splits, { executionDate: "2026-12-01", from: 10, to: 1 }], "2026-10-12", DAY)).toBe(25);
  });

  it("leaves out earlier splits and ones not executed yet", () => {
    expect(splitFactorAfter([{ executionDate: "2019-05-01", from: 1, to: 4 }, { executionDate: "2026-10-12", from: 3, to: 1 }], "2026-10-12", DAY)).toBe(1);
    expect(splitFactorAfter([{ executionDate: "2027-01-05", from: 10, to: 1 }], "2026-10-12", DAY)).toBe(1);
    expect(splitFactorAfter([], "2026-10-12", DAY)).toBe(1);
  });

  it("is null when a split can't be read", () => {
    expect(splitFactorAfter([{ executionDate: "2026-10-22", from: 5, to: 0 }], "2026-10-12", DAY)).toBeNull();
    expect(splitFactorAfter([{ executionDate: "", from: 5, to: 2 }], "2026-10-12", DAY)).toBeNull();
    expect(splitFactorAfter([{ executionDate: "2026-10-22", from: NaN, to: 2 }], "2026-10-12", DAY)).toBeNull();
  });
});

describe("stitchFormerBars", () => {
  it("puts the former symbol's bars in front, scaled by the later split", () => {
    const out = stitchFormerBars(current, former, splits, DAY);
    expect(out).toHaveLength(former.length + current.length);
    expect(out[1].h).toBeCloseTo(3.29 * 2.5, 10);
    expect(out[1].o).toBeCloseTo(0.8277 * 2.5, 10);
    expect(out.slice(former.length)).toEqual(current);
    // Aug 2026 under the former symbol: (3.29 + 0.811 + 0.8277) / 3 = 1.643, times 2.5 = 4.107.
    const sep = monthlyPivots(out, DAY).missed.find((m) => m.month === "Sep 26");
    expect(sep?.price).toBeCloseTo(4.107, 3);
  });

  it("applies the hole rule to the former symbol and to the join", () => {
    const formerWithOlderLife = [bar(2024, 1, 10, 50, 40, 45), ...former];
    expect(stitchFormerBars(current, formerWithOlderLife, splits, DAY)).toHaveLength(former.length + current.length);
    const longGone = [bar(2025, 1, 10, 1.4, 1.2, 1.3), bar(2025, 2, 10, 1.4, 1.2, 1.3)];
    expect(stitchFormerBars(current, longGone, splits, DAY)).toEqual(current);
  });

  it("leaves the former symbol out when the join isn't continuous", () => {
    // Scaled last close 0.85 x 2.5 = 2.125; the first kept bar is 2.2 to 2.6.
    const farAbove = [...former.slice(0, -1), bar(2026, 10, 12, 4, 3, 3.2)]; // 8.0 scaled, over 3 x 2.6
    const farBelow = [...former.slice(0, -1), bar(2026, 10, 12, 0.3, 0.2, 0.28)]; // 0.70 scaled, under 2.2 / 3
    expect(stitchFormerBars(current, farAbove, splits, DAY)).toBe(current);
    expect(stitchFormerBars(current, farBelow, splits, DAY)).toBe(current);
    // Without the split the same bars are 3.2 and inside the range allowed.
    expect(stitchFormerBars(current, farAbove, [], DAY)).toHaveLength(former.length + current.length);
  });

  it("returns the kept bars when there is nothing to add or a split can't be read", () => {
    expect(stitchFormerBars(current, [], splits, DAY)).toBe(current);
    expect(stitchFormerBars(current, former, [{ executionDate: "2026-10-22", from: 5, to: 0 }], DAY)).toBe(current);
    expect(scaleBars(former, 1)).toBe(former);
  });
});

describe("loadPivotHourBars", () => {
  beforeEach(() => {
    resetPivotHistoryLookups();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const fetcher = (byTicker: Record<string, PolygonAgg[]>) => vi.fn(async (ticker: string) => byTicker[ticker] ?? []);
  const found: FormerTickerLookup = async () => ({ ticker: "MIMI", splits });

  it("asks nothing more for a ticker whose history reaches the start", async () => {
    const full = [bar(2023, 11, 21, 5, 4, 4.5), bar(2024, 3, 21, 5, 4, 4.5), bar(2024, 7, 21, 5, 4, 4.5), bar(2024, 11, 21, 5, 4, 4.5), bar(2025, 3, 21, 5, 4, 4.5), bar(2025, 7, 21, 5, 4, 4.5), bar(2025, 11, 21, 5, 4, 4.5), bar(2026, 3, 21, 5, 4, 4.5), bar(2026, 7, 21, 5, 4, 4.5), bar(2026, 11, 21, 5, 4, 4.5)];
    const fetchAggs = fetcher({ AAPL: full });
    const lookup = vi.fn(found);
    expect(await loadPivotHourBars("AAPL", FROM, DAY, fetchAggs, lookup)).toBe(full);
    expect(lookup).not.toHaveBeenCalled();
    expect(fetchAggs).toHaveBeenCalledTimes(1);
  });

  it("drops the other company and stitches the former symbol, scaled", async () => {
    const fetchAggs = fetcher({ AXNX: [...oldCompany, ...current], MIMI: former });
    const lookup = vi.fn(found);
    const out = await loadPivotHourBars("AXNX", FROM, DAY, fetchAggs, lookup);
    expect(lookup).toHaveBeenCalledWith("AXNX", "2026-10-13", DAY);
    expect(fetchAggs).toHaveBeenLastCalledWith("MIMI", 1, "hour", FROM, "2026-10-13");
    const pivots = monthlyPivots(out, DAY);
    expect(pivots.missed.every((m) => m.price < 10)).toBe(true);
    expect(pivots.missed.find((m) => m.month === "Sep 26")?.price).toBeCloseTo(4.107, 3);
    expect(pivots.cmp).toBeCloseTo((2.4 + 1.9 + 2.1) / 3, 10);
  });

  it("keeps only the bars after the hole when the lookup fails", async () => {
    const fetchAggs = fetcher({ AXNX: [...oldCompany, ...current], MIMI: former });
    const out = await loadPivotHourBars("AXNX", FROM, DAY, fetchAggs, async () => {
      throw new Error("Polygon down");
    });
    expect(out).toEqual(current);
    expect(fetchAggs).toHaveBeenCalledTimes(1);
  });

  it("keeps only the bars after the hole when the former symbol's bars can't be read", async () => {
    const fetchAggs = vi.fn(async (ticker: string) => {
      if (ticker === "MIMI") throw new Error("Polygon MIMI 1 hour bars returned 500");
      return [...oldCompany, ...current];
    });
    expect(await loadPivotHourBars("AXNX", FROM, DAY, fetchAggs, found)).toEqual(current);
  });

  it("keeps only the bars after the hole when the former symbol isn't certain", async () => {
    const fetchAggs = fetcher({ AXNX: [...oldCompany, ...current], MIMI: former });
    // The real lookup answers null for two candidates (pickFormerTicker) or no CIK.
    expect(await loadPivotHourBars("AXNX", FROM, DAY, fetchAggs, async () => null)).toEqual(current);
    expect(fetchAggs).toHaveBeenCalledTimes(1);
  });

  it("returns the ticker's own bars when the lookup never answers, and tries again next time", async () => {
    vi.useFakeTimers();
    const fetchAggs = fetcher({ AXNX: [...oldCompany, ...current], MIMI: former });
    const stuck = vi.fn((): Promise<null> => new Promise(() => {}));
    let out: PolygonAgg[] | null = null;
    void loadPivotHourBars("AXNX", FROM, DAY, fetchAggs, stuck).then((bars) => (out = bars));
    await vi.advanceTimersByTimeAsync(FORMER_HISTORY_TIMEOUT_MS - 1);
    expect(out).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(out).toEqual(current);
    expect(console.warn).toHaveBeenCalledWith("[pivot-history]", "AXNX", "own bars only: former symbol lookup", "timed out");
    const lookup = vi.fn(found);
    const next = await loadPivotHourBars("AXNX", FROM, DAY, fetchAggs, lookup);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(next).toHaveLength(former.length + current.length);
  });

  it("returns the ticker's own bars when the former symbol's bars never arrive", async () => {
    vi.useFakeTimers();
    const fetchAggs = vi.fn((ticker: string): Promise<PolygonAgg[]> => (ticker === "MIMI" ? new Promise(() => {}) : Promise.resolve([...oldCompany, ...current])));
    const work = loadPivotHourBars("AXNX", FROM, DAY, fetchAggs, found);
    await vi.advanceTimersByTimeAsync(FORMER_HISTORY_TIMEOUT_MS);
    expect(await work).toEqual(current);
  });

  it("never logs a key", async () => {
    const fetchAggs = fetcher({ AXNX: current });
    await loadPivotHourBars("AXNX", FROM, DAY, fetchAggs, async () => {
      throw new Error("Polygon /v3/x?cik=1&apiKey=SECRET123 returned 500");
    });
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain("SECRET123");
  });
});

describe("findFormerTicker", () => {
  const details = { results: { cik: "0001998560", type: "CS" } };
  const mimiRow = { ticker: "MIMI", type: "CS", market: "stocks", delisted_utc: "2026-10-13T00:00:00Z" };
  const splitRows = { results: [{ execution_date: "2026-10-22", split_from: 5, split_to: 2 }] };
  const answers = (list: object, splitsAnswer: object = splitRows) => (path: string) => {
    if (path.startsWith("/v3/reference/tickers/AXNX")) return Promise.resolve(details);
    if (path.startsWith("/v3/reference/tickers?cik=0001998560&active=false")) return Promise.resolve(list);
    if (path.startsWith("/v3/reference/splits?ticker=AXNX")) return Promise.resolve(splitsAnswer);
    return Promise.reject(new Error(`unexpected ${path}`));
  };

  beforeEach(() => {
    resetPivotHistoryLookups();
    get.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it("finds the former symbol by CIK, with the current symbol's splits", async () => {
    get.mockImplementation(answers({ results: [mimiRow] }));
    expect(await findFormerTicker("AXNX", "2026-10-13", DAY)).toEqual({ ticker: "MIMI", splits });
    expect(get).toHaveBeenCalledTimes(3);
  });

  it("reads once per ticker per day", async () => {
    get.mockImplementation(answers({ results: [mimiRow] }));
    await findFormerTicker("AXNX", "2026-10-13", DAY);
    await findFormerTicker("AXNX", "2026-10-13", DAY);
    expect(get).toHaveBeenCalledTimes(3);
    await findFormerTicker("AXNX", "2026-10-13", "2026-12-28");
    expect(get).toHaveBeenCalledTimes(6);
  });

  it("is null for several candidates, no CIK, or more than one page, without reading splits", async () => {
    get.mockImplementation(answers({ results: [mimiRow, { ...mimiRow, ticker: "MINT" }] }));
    expect(await findFormerTicker("AXNX", "2026-10-13", DAY)).toBeNull();
    expect(get).toHaveBeenCalledTimes(2);

    resetPivotHistoryLookups();
    get.mockReset();
    get.mockImplementation(answers({ results: [mimiRow], next_url: "https://api.polygon.io/v3/reference/tickers?cursor=abc" }));
    expect(await findFormerTicker("AXNX", "2026-10-13", DAY)).toBeNull();
    expect(get).toHaveBeenCalledTimes(2);

    resetPivotHistoryLookups();
    get.mockReset();
    get.mockImplementation(() => Promise.resolve({ results: { type: "CS" } }));
    expect(await findFormerTicker("AXNX", "2026-10-13", DAY)).toBeNull();
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("is null when the splits run past one page", async () => {
    get.mockImplementation(answers({ results: [mimiRow] }, { ...splitRows, next_url: "https://api.polygon.io/v3/reference/splits?cursor=abc" }));
    expect(await findFormerTicker("AXNX", "2026-10-13", DAY)).toBeNull();
  });

  it("reads again after a failure", async () => {
    get.mockImplementation(() => Promise.reject(new Error("Polygon returned 500")));
    await expect(findFormerTicker("AXNX", "2026-10-13", DAY)).rejects.toThrow("500");
    get.mockImplementation(answers({ results: [mimiRow] }));
    expect(await findFormerTicker("AXNX", "2026-10-13", DAY)).toEqual({ ticker: "MIMI", splits });
  });

  it("gives up on a read that never answers, and reads again next time", async () => {
    vi.useFakeTimers();
    get.mockImplementation(() => new Promise(() => {}));
    const stuck = findFormerTicker("AXNX", "2026-10-13", DAY);
    const failed = expect(stuck).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(FORMER_LOOKUP_TIMEOUT_MS);
    await failed;
    get.mockImplementation(answers({ results: [mimiRow] }));
    expect(await findFormerTicker("AXNX", "2026-10-13", DAY)).toEqual({ ticker: "MIMI", splits });
  });

  it("keeps 'none' all day for an older listing, 30 minutes for one that just started", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T14:00:00Z"));
    get.mockImplementation(answers({ results: [] }));
    expect(await findFormerTicker("AXNX", "2026-10-13", DAY)).toBeNull();
    expect(await findFormerTicker("AXNX", "2026-12-21", DAY)).toBeNull();
    expect(get).toHaveBeenCalledTimes(4);
    vi.setSystemTime(new Date(Date.parse("2026-12-24T14:00:00Z") + RECENT_NULL_TTL_MS - 1000));
    await findFormerTicker("AXNX", "2026-10-13", DAY);
    await findFormerTicker("AXNX", "2026-12-21", DAY);
    expect(get).toHaveBeenCalledTimes(4);
    vi.setSystemTime(new Date(Date.parse("2026-12-24T14:00:00Z") + RECENT_NULL_TTL_MS + 1000));
    await findFormerTicker("AXNX", "2026-10-13", DAY);
    expect(get).toHaveBeenCalledTimes(4);
    await findFormerTicker("AXNX", "2026-12-21", DAY);
    expect(get).toHaveBeenCalledTimes(6);
  });
});
