import { beforeEach, describe, expect, it, vi } from "vitest";
import { monthlyPivots } from "@/lib/monthlyPivots";
import { barsAfterLastHole, pickFormerTicker, scaleBars, splitFactorAfter, startsLate, stitchFormerBars, HISTORY_HOLE_DAYS } from "@/lib/pivotHistory";
import { loadPivotHourBars, resetPivotHistoryLookups, type FormerTickerLookup } from "@/lib/pivotHistoryServer";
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

  it("returns the kept bars when there is nothing to add or a split can't be read", () => {
    expect(stitchFormerBars(current, [], splits, DAY)).toBe(current);
    expect(stitchFormerBars(current, former, [{ executionDate: "2026-10-22", from: 5, to: 0 }], DAY)).toBe(current);
    expect(scaleBars(former, 1)).toBe(former);
  });
});

describe("loadPivotHourBars", () => {
  beforeEach(() => resetPivotHistoryLookups());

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
});
