import { describe, expect, it } from "vitest";
import {
  buildFunnelSteps,
  buildRetentionCurve,
  buildSalesTimeline,
  buildWebinarChartData,
  formatVideoTime,
  niceCeiling,
  retentionShareAt,
  salesBucketMinutes,
  topGroups,
  type ChartSale,
} from "@/lib/webinar/charts";
import { chartSalesFromPurchases, type WebinarSalePurchase } from "@/lib/webinar/sales";

const PREMIERE = "2026-12-18T17:00:00Z";
const sale = (createdAt: string, product: ChartSale["product"] = "club", cents = product === "club" ? 100 : 9900): ChartSale => ({ createdAt, product, cents });

describe("buildSalesTimeline", () => {
  it("puts purchases in 15-minute buckets from the premiere and keeps a running total", () => {
    const timeline = buildSalesTimeline(
      [
        sale("2026-12-18T17:00:00Z"),
        sale("2026-12-18T17:14:59Z", "innerCircle"),
        sale("2026-12-18T17:15:00Z"),
        sale("2026-12-18T17:50:00Z"),
        sale("2026-12-18T17:50:30Z", "innerCircle"),
      ],
      PREMIERE,
      "2026-12-18T18:05:00Z",
    );
    expect(timeline.bucketMinutes).toBe(15);
    expect(timeline.buckets.map((b) => b.startIso)).toEqual([
      "2026-12-18T17:00:00.000Z",
      "2026-12-18T17:15:00.000Z",
      "2026-12-18T17:30:00.000Z",
      "2026-12-18T17:45:00.000Z",
      "2026-12-18T18:00:00.000Z",
    ]);
    expect(timeline.buckets.map((b) => [b.club, b.innerCircle, b.cents, b.cumulativeCents])).toEqual([
      [1, 1, 10000, 10000],
      [1, 0, 100, 10100],
      [0, 0, 0, 10100],
      [1, 1, 10000, 20100],
      [0, 0, 0, 20100],
    ]);
  });

  it("has one empty bucket right at the premiere and none before it", () => {
    expect(buildSalesTimeline([], PREMIERE, PREMIERE).buckets).toEqual([
      { startIso: "2026-12-18T17:00:00.000Z", club: 0, innerCircle: 0, cents: 0, cumulativeCents: 0 },
    ]);
    expect(buildSalesTimeline([], PREMIERE, "2026-12-18T16:59:59Z").buckets).toEqual([]);
    expect(buildSalesTimeline([sale("2026-12-18T17:05:00Z")], "not a time", "2026-12-18T18:00:00Z").buckets).toEqual([]);
  });

  it("ignores purchases before the premiere and unreadable times, and runs to the last purchase when it is after now", () => {
    const timeline = buildSalesTimeline(
      [sale("2026-12-18T16:00:00Z"), sale("nope"), sale("2026-12-18T17:40:00Z")],
      PREMIERE,
      "2026-12-18T17:10:00Z",
    );
    expect(timeline.buckets).toHaveLength(3);
    expect(timeline.buckets[2]).toMatchObject({ club: 1, cumulativeCents: 100 });
  });

  it("widens the buckets as the days go by so there are never too many bars", () => {
    expect(salesBucketMinutes(0)).toBe(15);
    expect(salesBucketMinutes(24 * 3600_000)).toBe(15);
    expect(salesBucketMinutes(24 * 3600_000 + 1)).toBe(60);
    expect(salesBucketMinutes(4 * 24 * 3600_000)).toBe(60);
    expect(salesBucketMinutes(5 * 24 * 3600_000)).toBe(360);
    expect(salesBucketMinutes(17 * 24 * 3600_000)).toBe(1440);
    const twoWeeks = buildSalesTimeline([sale("2026-12-30T12:00:00Z")], PREMIERE, "2027-01-01T17:00:00Z");
    expect(twoWeeks.bucketMinutes).toBe(360);
    expect(twoWeeks.buckets).toHaveLength(57);
    expect(twoWeeks.buckets.reduce((sum, b) => sum + b.club, 0)).toBe(1);
    const years = buildSalesTimeline([], PREMIERE, "2030-12-18T17:00:00Z");
    expect(years.buckets.length).toBeLessThanOrEqual(400);
    expect(years.bucketMinutes % 1440).toBe(0);
  });
});

describe("chartSalesFromPurchases", () => {
  it("keeps the same purchases the Sales box counts", () => {
    const row = (over: Partial<WebinarSalePurchase>): WebinarSalePurchase => ({
      id: "a", product_key: "booker-stock-club", amount: 100, parent_purchase_id: null, created_at: "2026-12-18T18:00:00Z", livemode: true, refunded: false, status: "active", ...over,
    });
    const sales = chartSalesFromPurchases(
      [
        row({}),
        row({}),
        row({ id: "b", product_key: "bsc-inner-circle", amount: "9900" }),
        row({ id: "c", livemode: false }),
        row({ id: "d", refunded: true }),
        row({ id: "e", status: "incomplete" }),
        row({ id: "f", created_at: "2026-12-18T16:59:00Z" }),
        row({ id: "g", product_key: "something-else" }),
      ],
      PREMIERE,
    );
    expect(sales).toEqual([
      { createdAt: "2026-12-18T18:00:00Z", product: "club", cents: 100 },
      { createdAt: "2026-12-18T18:00:00Z", product: "innerCircle", cents: 9900 },
    ]);
  });
});

describe("buildRetentionCurve", () => {
  const viewer = (maxPositionSeconds: number, extra: { flagged?: boolean; firstWatchedAt?: string | null } = {}) => ({
    maxPositionSeconds,
    firstWatchedAt: extra.firstWatchedAt === undefined ? "2026-12-18T17:01:00Z" : extra.firstWatchedAt,
    flagged: extra.flagged ?? false,
  });

  it("gives the share of viewers at or past every 30 seconds, plus the end", () => {
    const curve = buildRetentionCurve([viewer(10), viewer(45), viewer(60), viewer(120)], { durationSeconds: 100 });
    expect(curve.viewers).toBe(4);
    expect(curve.points).toEqual([
      { second: 0, viewers: 4, share: 1 },
      { second: 30, viewers: 3, share: 0.75 },
      { second: 60, viewers: 2, share: 0.5 },
      { second: 90, viewers: 1, share: 0.25 },
      { second: 100, viewers: 1, share: 0.25 },
    ]);
  });

  it("counts a viewer a second or two short of the end as finishing", () => {
    const curve = buildRetentionCurve([viewer(472), viewer(471), viewer(474)], { durationSeconds: 474 });
    expect(curve.points.at(-1)).toEqual({ second: 474, viewers: 2, share: 2 / 3 });
    expect(curve.points).toHaveLength(17);
  });

  it("leaves out spam-trap sign-ups and people who never started, and counts a starter still at 0:00", () => {
    const curve = buildRetentionCurve(
      [viewer(300, { flagged: true }), viewer(0, { firstWatchedAt: null }), viewer(0), viewer(60)],
      { durationSeconds: 60 },
    );
    expect(curve.viewers).toBe(2);
    expect(curve.points.map((p) => p.viewers)).toEqual([2, 1, 1]);
  });

  it("has no points with no viewers, and uses the furthest point when the length is not known", () => {
    expect(buildRetentionCurve([], { durationSeconds: 474 })).toEqual({ viewers: 0, durationSeconds: 474, stepSeconds: 30, points: [] });
    expect(buildRetentionCurve([viewer(0, { firstWatchedAt: null })]).points).toEqual([]);
    expect(buildRetentionCurve([viewer(0)]).points).toEqual([]);
    const curve = buildRetentionCurve([viewer(70), viewer(20)], { durationSeconds: null });
    expect(curve.durationSeconds).toBe(70);
    expect(curve.points.map((p) => p.second)).toEqual([0, 30, 60, 70]);
  });

  it("reads the share at the offer time from the step at or before it", () => {
    const curve = buildRetentionCurve([viewer(10), viewer(45), viewer(60), viewer(120)], { durationSeconds: 100 });
    expect(retentionShareAt(curve, 75)).toBe(0.5);
    expect(retentionShareAt(curve, 0)).toBe(1);
    expect(retentionShareAt(curve, null)).toBeNull();
    expect(retentionShareAt(buildRetentionCurve([]), 30)).toBeNull();
  });

  it("builds the page's chart data with the offer point", () => {
    const data = buildWebinarChartData([viewer(400)], { offerAtSeconds: 396, durationSeconds: 474 });
    expect(data.offerAtSeconds).toBe(396);
    expect(data.retention.viewers).toBe(1);
    expect(buildWebinarChartData([], { offerAtSeconds: 0, durationSeconds: null })).toEqual({
      retention: { viewers: 0, durationSeconds: 0, stepSeconds: 30, points: [] },
      offerAtSeconds: null,
    });
  });
});

describe("buildFunnelSteps", () => {
  it("gives each step its share of the step before and of everyone registered", () => {
    const steps = buildFunnelSteps({ registered: 200, watched: 100, reachedOffer: 40, clickedOffer: 10, bought: 5 });
    expect(steps.map((s) => [s.key, s.count, s.ofPrevious, s.ofRegistered])).toEqual([
      ["registered", 200, null, 1],
      ["watched", 100, 0.5, 0.5],
      ["reachedOffer", 40, 0.4, 0.2],
      ["clickedOffer", 10, 0.25, 0.05],
      ["bought", 5, 0.5, 0.025],
    ]);
  });

  it("skips over an unknown offer step, never goes past 100%, and gives null with nothing to divide by", () => {
    const steps = buildFunnelSteps({ registered: 10, watched: 4, reachedOffer: null, clickedOffer: 2, bought: 3 });
    expect(steps[2]).toMatchObject({ count: null, ofPrevious: null, ofRegistered: null });
    expect(steps[3].ofPrevious).toBe(0.5);
    expect(steps[4].ofPrevious).toBe(1);
    const empty = buildFunnelSteps({ registered: 0, watched: 0, reachedOffer: 0, clickedOffer: 0, bought: 0 });
    expect(empty.map((s) => s.ofPrevious)).toEqual([null, null, null, null, null]);
    expect(empty.map((s) => s.ofRegistered)).toEqual([null, null, null, null, null]);
  });
});

describe("topGroups", () => {
  it("keeps the biggest six and adds the rest into one row", () => {
    const groups = ["a", "b", "c", "d", "e", "f", "g", "h"].map((key, i) => ({ key, registered: 10 - i }));
    const top = topGroups([...groups].reverse(), 6);
    expect(top.map((g) => [g.key, g.count, g.rest])).toEqual([
      ["a", 10, false], ["b", 9, false], ["c", 8, false], ["d", 7, false], ["e", 6, false], ["f", 5, false], ["All others", 7, true],
    ]);
  });

  it("has no extra row at six or fewer, and nothing for no sign-ups", () => {
    expect(topGroups([{ key: "kit", registered: 3 }, { key: "(direct)", registered: 0 }])).toEqual([{ key: "kit", count: 3, rest: false }]);
    expect(topGroups([])).toEqual([]);
  });
});

describe("chart helpers", () => {
  it("formats video time and picks clean axis tops", () => {
    expect(formatVideoTime(396)).toBe("6:36");
    expect(formatVideoTime(0)).toBe("0:00");
    expect([0, 1, 3, 7, 12, 23, 140, 260, 4560].map(niceCeiling)).toEqual([1, 1, 5, 10, 20, 25, 200, 500, 5000]);
  });
});
