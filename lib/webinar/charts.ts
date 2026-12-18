// Pure number-crunching for the charts on /admin/webinar-registrations. No database, no React:
// every function takes rows the page already loads and returns plain data a chart can draw.

const MINUTE_MS = 60_000;
const MAX_TIMELINE_BUCKETS = 400;

/** One paid purchase, already filtered to the ones the Sales box counts. */
export interface ChartSale {
  createdAt: string;
  product: "club" | "innerCircle";
  cents: number;
}

export interface SalesTimelineBucket {
  startIso: string;
  club: number;
  innerCircle: number;
  /** Money taken in this bucket. */
  cents: number;
  /** Money taken from the premiere through the end of this bucket. */
  cumulativeCents: number;
}

export interface SalesTimeline {
  bucketMinutes: number;
  buckets: SalesTimelineBucket[];
}

/**
 * Bucket width for a span since the premiere: 15 minutes through the first day, then wider so the
 * bars stay readable (hourly to four days, six-hourly to sixteen days, daily after that).
 */
export function salesBucketMinutes(spanMs: number): number {
  const hours = spanMs / (60 * MINUTE_MS);
  if (!(hours > 24)) return 15;
  if (hours <= 96) return 60;
  if (hours <= 384) return 360;
  return 1440;
}

/**
 * Purchases per bucket and running revenue, from the premiere up to now (or the last purchase,
 * whichever is later). Empty buckets are kept so the time axis is even. No buckets before the
 * premiere or when a time cannot be read.
 */
export function buildSalesTimeline(sales: readonly ChartSale[], sinceIso: string, nowIso: string): SalesTimeline {
  const sinceMs = Date.parse(sinceIso);
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(sinceMs) || !Number.isFinite(nowMs)) return { bucketMinutes: 15, buckets: [] };

  const timed = sales
    .map((sale) => ({ sale, ms: Date.parse(sale.createdAt) }))
    .filter((entry) => Number.isFinite(entry.ms) && entry.ms >= sinceMs);
  const endMs = timed.reduce((max, entry) => (entry.ms > max ? entry.ms : max), nowMs);
  if (endMs < sinceMs) return { bucketMinutes: 15, buckets: [] };

  let bucketMinutes = salesBucketMinutes(endMs - sinceMs);
  let count = Math.floor((endMs - sinceMs) / (bucketMinutes * MINUTE_MS)) + 1;
  if (count > MAX_TIMELINE_BUCKETS) {
    bucketMinutes = Math.ceil((endMs - sinceMs + 1) / (MAX_TIMELINE_BUCKETS * MINUTE_MS) / 1440) * 1440;
    count = Math.floor((endMs - sinceMs) / (bucketMinutes * MINUTE_MS)) + 1;
  }
  const widthMs = bucketMinutes * MINUTE_MS;

  const buckets: SalesTimelineBucket[] = Array.from({ length: count }, (_, i) => ({
    startIso: new Date(sinceMs + i * widthMs).toISOString(),
    club: 0,
    innerCircle: 0,
    cents: 0,
    cumulativeCents: 0,
  }));
  for (const { sale, ms } of timed) {
    const bucket = buckets[Math.min(count - 1, Math.floor((ms - sinceMs) / widthMs))];
    if (sale.product === "club") bucket.club += 1;
    else bucket.innerCircle += 1;
    bucket.cents += Number.isFinite(sale.cents) && sale.cents > 0 ? Math.round(sale.cents) : 0;
  }
  let running = 0;
  for (const bucket of buckets) {
    running += bucket.cents;
    bucket.cumulativeCents = running;
  }
  return { bucketMinutes, buckets };
}

export interface RetentionPoint {
  second: number;
  /** Viewers whose furthest point is at or past this second. */
  viewers: number;
  /** viewers / everyone who watched, 0 to 1. */
  share: number;
}

export interface RetentionCurve {
  /** Everyone who started the video. */
  viewers: number;
  durationSeconds: number;
  stepSeconds: number;
  points: RetentionPoint[];
}

export interface RetentionRow {
  flagged?: boolean;
  firstWatchedAt: string | null;
  maxPositionSeconds: number;
}

/**
 * Share of viewers who got at least as far as each step of the video (every 30 seconds, plus the
 * very end). A viewer is anyone who started watching; spam-trap sign-ups are left out. Without a
 * video length, the curve runs to the furthest point anyone reached. No viewers gives no points.
 */
export function buildRetentionCurve(
  rows: readonly RetentionRow[],
  options: { durationSeconds?: number | null; stepSeconds?: number } = {},
): RetentionCurve {
  const stepSeconds = options.stepSeconds && options.stepSeconds > 0 ? Math.floor(options.stepSeconds) : 30;
  const positions: number[] = [];
  for (const row of rows) {
    if (row.flagged) continue;
    const position = Number.isFinite(row.maxPositionSeconds) ? Math.max(0, row.maxPositionSeconds) : 0;
    if (!row.firstWatchedAt && position <= 0) continue;
    positions.push(position);
  }
  const furthest = positions.reduce((max, p) => (p > max ? p : max), 0);
  const given = options.durationSeconds;
  const durationSeconds = typeof given === "number" && Number.isFinite(given) && given > 0 ? Math.floor(given) : Math.ceil(furthest);
  if (positions.length === 0 || durationSeconds <= 0) {
    return { viewers: positions.length, durationSeconds: Math.max(0, durationSeconds), stepSeconds, points: [] };
  }

  const seconds: number[] = [];
  for (let s = 0; s < durationSeconds; s += stepSeconds) seconds.push(s);
  seconds.push(durationSeconds);
  const points = seconds.map((second) => {
    // The player can report a second or two short of the end, so the last point counts those too.
    const threshold = second === durationSeconds ? Math.max(0, durationSeconds - 2) : second;
    const viewers = positions.filter((p) => p >= threshold).length;
    return { second, viewers, share: viewers / positions.length };
  });
  return { viewers: positions.length, durationSeconds, stepSeconds, points };
}

/** The retention share at one moment of the video (the last step at or before it), or null. */
export function retentionShareAt(curve: RetentionCurve, second: number | null | undefined): number | null {
  if (second === null || second === undefined || !Number.isFinite(second) || curve.points.length === 0) return null;
  let share: number | null = null;
  for (const point of curve.points) {
    if (point.second <= second) share = point.share;
  }
  return share;
}

export interface FunnelStep {
  key: "registered" | "watched" | "reachedOffer" | "clickedOffer" | "bought";
  label: string;
  /** Null when the count is not known (the offer time is not set). */
  count: number | null;
  /** Share of the step before it (the nearest one with a known count), 0 to 1. Null for the first step or with nothing to divide by. */
  ofPrevious: number | null;
  /** Share of everyone registered, 0 to 1 (the bar length). */
  ofRegistered: number | null;
}

export interface FunnelTotals {
  registered: number;
  watched: number;
  reachedOffer: number | null;
  clickedOffer: number;
  bought: number;
}

function share(part: number, whole: number): number | null {
  if (!Number.isFinite(part) || !Number.isFinite(whole) || whole <= 0) return null;
  return Math.min(1, Math.max(0, part / whole));
}

/** Registered, Watched, Reached the offer, Clicked, Bought: each with its share of the step before. */
export function buildFunnelSteps(totals: FunnelTotals): FunnelStep[] {
  const raw: [FunnelStep["key"], string, number | null][] = [
    ["registered", "Registered", totals.registered],
    ["watched", "Watched", totals.watched],
    ["reachedOffer", "Reached the offer", totals.reachedOffer],
    ["clickedOffer", "Clicked the offer", totals.clickedOffer],
    ["bought", "Bought", totals.bought],
  ];
  let previous: number | null = null;
  return raw.map(([key, label, count], index) => {
    const step: FunnelStep = {
      key,
      label,
      count,
      ofPrevious: index === 0 || count === null || previous === null ? null : share(count, previous),
      ofRegistered: count === null ? null : share(count, totals.registered),
    };
    if (count !== null) previous = count;
    return step;
  });
}

export interface TopGroup {
  key: string;
  count: number;
  /** True for the row that adds up everything past the top few. */
  rest: boolean;
}

/** The biggest groups by sign-ups, with everything else added into one last row. */
export function topGroups(groups: readonly { key: string; registered: number }[], limit = 6): TopGroup[] {
  const sorted = [...groups]
    .filter((group) => group.registered > 0)
    .sort((a, b) => b.registered - a.registered || a.key.localeCompare(b.key));
  const top: TopGroup[] = sorted.slice(0, limit).map((group) => ({ key: group.key, count: group.registered, rest: false }));
  const rest = sorted.slice(limit).reduce((sum, group) => sum + group.registered, 0);
  if (rest > 0) top.push({ key: "All others", count: rest, rest: true });
  return top;
}

/** What the server adds to the page payload for the charts. */
export interface WebinarChartData {
  retention: RetentionCurve;
  offerAtSeconds: number | null;
}

export function buildWebinarChartData(
  rows: readonly RetentionRow[],
  options: { offerAtSeconds?: number | null; durationSeconds?: number | null },
): WebinarChartData {
  const offer = options.offerAtSeconds;
  return {
    retention: buildRetentionCurve(rows, { durationSeconds: options.durationSeconds }),
    offerAtSeconds: typeof offer === "number" && Number.isFinite(offer) && offer > 0 ? offer : null,
  };
}

/** "6:36" */
export function formatVideoTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** Clean axis ceiling at or above a value: 1, 2, 5, 10, 20, 50, ... (at least 1). */
export function niceCeiling(value: number): number {
  if (!Number.isFinite(value) || value <= 1) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 2.5, 5, 10]) {
    if (value <= step * magnitude) return step * magnitude;
  }
  return 10 * magnitude;
}
