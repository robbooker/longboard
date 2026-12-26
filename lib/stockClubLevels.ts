// #386 Booker Stock Club: the price levels above the #1 stock of the day. The monthly pivots are a
// port of scripts/gainers-daily/run.py (chart_stock), the nightly gainers page's math, so a level
// here is the same number as on that page:
//  - each month's pivot is (high + low + close) / 3 of that month's 60-minute extended-hours bars,
//    and becomes the pivot of the month after it;
//  - the current monthly pivot (CMP) is last month's;
//  - a missed pivot is an older month's pivot that no hour bar touched (low <= pivot <= high) from
//    the month it became active up to the day before the chart day.
// The daily 200 SMA is the average of the last 200 daily closes before the day.
// Pure functions only (unit tested against run.py's own output in lib/__tests__/stockClubLevels.test.ts).

import { etDay, type AggBar, type MonthlyPivots } from "@/lib/monthlyPivots";

// The pivot maths lives in lib/monthlyPivots.ts (shared with Gainers' levels); the club's own callers
// still find it here.
export { etDay, monthlyPivots, type AggBar, type MissedPivot, type MonthlyPivots } from "@/lib/monthlyPivots";

export type StockClubLevels = MonthlyPivots & { sma200: number | null };
export type LevelKind = "missed" | "cmp" | "sma200";
export type LevelAbove = { kind: LevelKind; price: number; label: string };

/** The average of the last 200 daily closes before `day`; null with fewer than 200. Rounded like run.py's SMA. */
export function dailySma200(daily: AggBar[], day: string): number | null {
  const closes = daily.filter((bar) => etDay(bar.t) < day).map((bar) => bar.c);
  if (closes.length < 200) return null;
  const last = closes.slice(-200);
  return Math.round((last.reduce((sum, c) => sum + c, 0) / 200) * 10_000) / 10_000;
}

/** The levels above `price`, nearest first: every missed pivot, the CMP and the daily 200 SMA. */
export function levelsAbove(levels: StockClubLevels, price: number): LevelAbove[] {
  const out: LevelAbove[] = levels.missed.map((m) => ({ kind: "missed", price: m.price, label: `Missed pivot · ${m.month}` }));
  if (levels.cmp !== null) out.push({ kind: "cmp", price: levels.cmp, label: "Monthly pivot (CMP)" });
  if (levels.sma200 !== null) out.push({ kind: "sma200", price: levels.sma200, label: "Daily 200 SMA" });
  return out.filter((level) => Number.isFinite(level.price) && level.price > price).sort((a, b) => a.price - b.price);
}
