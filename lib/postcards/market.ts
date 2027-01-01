import { polygonGet, nyClockToUtcMs, polygonAggsAll } from "@/lib/polygon/client";
import { closingTime } from "./calendar";
import type { Company } from "./stockFacts";

// Allow 20 seconds for a final request and 20 for saving and publishing.
export function marketBudget(started: number, requests = 30) {
  let remaining = requests;
  return (count = 1) => {
    if (count > remaining || Date.now() - started >= 80000) return false;
    remaining -= count;
    return true;
  };
}

export async function readCompany(ticker: string) {
  return polygonGet<{ results?: Company }>("/v3/reference/tickers/" + encodeURIComponent(ticker))
    .then((r) => r.results)
    .catch(() => undefined);
}

export function highSince(bars: { t: number; h: number }[], at: number, end: number) {
  // Never include a minute that started before the alert.
  let high: { at: number; price: number } | undefined;
  for (const b of bars)
    if (b.t >= at && b.t < end && b.h > 0 && (!high || b.h > high.price)) high = { at: b.t, price: b.h };
  return high;
}

export type Minute = { t: number; h: number; c: number };
export function minuteReader(allow: () => boolean) {
  const cache = new Map<string, Promise<Minute[]>>();
  return (ticker: string, day: string) => {
    const key = day + ticker;
    if (!cache.has(key))
      cache.set(
        key,
        allow() ? polygonAggsAll(ticker, 1, "minute", day, day, 1).catch(() => []) : Promise.resolve([]),
      );
    return cache.get(key)!;
  };
}

// A close is due five minutes after the bell. Wait fifteen more before
// substituting the final traded minute inside that day's regular session.
export async function regularClose(
  day: string,
  now: number,
  official: number | undefined,
  minutes: () => Promise<Minute[]>,
) {
  if (official && Number.isFinite(official) && official > 0) return official;
  const end = closingTime(day);
  if (now < end + 20 * 60000) return undefined;
  const [y, m, d] = day.split("-").map(Number);
  const start = nyClockToUtcMs(y, m, d, 9, 30);
  let last: Minute | undefined;
  for (const b of await minutes()) if (b.t >= start && b.t < end && (!last || b.t > last.t)) last = b;
  return last && last.c > 0 && Number.isFinite(last.c) ? last.c : undefined;
}
