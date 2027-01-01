import type { BalloonsFeed } from "./data";

type RecordHigh = { high: number; firedAt: number };
export type HighHistory = { day: string; seen: Map<string, RecordHigh>; firedAt: number };

/** Once per merged answer. Remember even the highs we skip, so nothing plays later. */
export function checkHighs(previous: HighHistory | null, feed: BalloonsFeed, now: number, quiet: boolean) {
  const sameDay = previous?.day === feed.day;
  const seen = new Map(sameDay ? previous.seen : undefined);
  let firedAt = previous?.firedAt ?? -Infinity;
  let ticker: string | null = null;
  for (const stock of feed.stocks) {
    let high = 0;
    for (const bar of stock.bars) {
      if (Number.isFinite(bar[2]) && bar[2] > high) high = bar[2];
    }
    // Without highs, only the latest close was observed while this page was open.
    if (!high) high = stock.bars.at(-1)?.[4] ?? 0;
    const last = seen.get(stock.ticker);
    if (!Number.isFinite(high) || high <= (last?.high ?? 0)) continue;
    let stockAt = last?.firedAt ?? -Infinity;
    if (!quiet && last && now - stockAt >= 120_000 && now - firedAt >= 5_000) {
      ticker = stock.ticker;
      firedAt = stockAt = now;
    }
    seen.set(stock.ticker, { high, firedAt: stockAt });
  }
  return { history: { day: feed.day, seen, firedAt }, ticker };
}
