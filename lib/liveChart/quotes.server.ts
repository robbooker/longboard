import { companyName } from "./bars";
import type { Tick } from "./alerts";
import type { Quote } from "./quotes";

/** Everyone who asks for a stock within this time gets the same answer. */
const SHARED_MS = 2_000;
const LIMIT_MS = 5_000;
type Snapshot = Tick & { ticker?: string; name?: string; session?: { close?: number; previous_close?: number } };

const shared = new Map<string, { at: number; quote: Promise<Quote> }>();
const good = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;

export async function snapshots(symbols: string[]): Promise<Snapshot[]> {
  const response = await fetch(`https://api.polygon.io/v3/snapshot?ticker.any_of=${encodeURIComponent(symbols.join(","))}&limit=250`, { cache: "no-store", signal: AbortSignal.timeout(LIMIT_MS), headers: { Authorization: `Bearer ${process.env.POLYGON_API_KEY}` } });
  if (!response.ok) throw new Error(String(response.status));
  const { results } = (await response.json()) as { results?: Snapshot[] };
  if (!Array.isArray(results)) throw new Error("no_results");
  return results;
}

/** The company behind a symbol, or null when it is not known. */
export async function loadName(symbol: string): Promise<string | null> {
  const [found] = await snapshots([symbol]);
  return found?.ticker === symbol && found.name ? companyName(found.name) || null : null;
}

async function ask(symbols: string[]): Promise<Map<string, Quote>> {
  return new Map((await snapshots(symbols)).map(({ ticker, fmv, session }) => {
    const price = good(fmv) ? fmv : good(session?.close) ? session.close : null, before = session?.previous_close;
    return [ticker ?? "", { price, change: price !== null && good(before) ? (price / before - 1) * 100 : null }];
  }));
}

/** The newest price of each stock. One question covers every stock that was not asked for just now. */
export async function loadQuotes(symbols: string[]): Promise<Record<string, Quote>> {
  const now = Date.now();
  for (const [symbol, { at }] of shared) if (now - at >= SHARED_MS) shared.delete(symbol);
  const missing = symbols.filter((symbol) => !shared.has(symbol));
  if (missing.length) {
    const answer = ask(missing);
    for (const symbol of missing) {
      const quote = answer.then((all) => all.get(symbol) ?? { price: null, change: null });
      const entry = { at: now, quote };
      shared.set(symbol, entry);
      // A failed read is not shared.
      quote.catch(() => { if (shared.get(symbol) === entry) shared.delete(symbol); });
    }
  }
  return Object.fromEntries(await Promise.all(symbols.map(async (symbol) => [symbol, await shared.get(symbol)!.quote] as const)));
}
