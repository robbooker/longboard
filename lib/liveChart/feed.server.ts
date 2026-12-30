import type { FeedMessage } from "./bars";

// The prices, for every chart on this server. One question covers all the stocks being watched,
// however many people watch them, and nothing is asked while nobody does. Asked for rather than
// streamed: the provider allows only a few streams at a time, fewer than there may be servers.
const ADDRESS = "https://api.polygon.io/v3/snapshot";
/** There is a new price each second. Asking only that often would now and then step over one. */
const EVERY_MS = 500;
/** The most stocks one question may name. */
const AT_ONCE = 250;
const LIMIT_MS = 5_000;
/** After a failure, less often each time. */
const RETRY_MS = [1_000, 2_000, 5_000, 10_000, 30_000];
/** Older than this, a price is not news: the market is closed, or the stock is halted or quiet. */
const FRESH_MS = 30_000;
const MINUTE_MS = 60_000;
/** A finished minute is news for this long. An older one is among the bars each chart loads for itself. */
const RECENT_MS = 3 * MINUTE_MS;

type Listener = (message: FeedMessage) => void;
type Bar = { last_updated?: number; open?: number; high?: number; low?: number; close?: number; volume?: number };
type Snapshot = { ticker?: string; fmv?: number; fmv_last_updated?: number; last_minute?: Bar };
/** A stock on show: who hears of it, and the times of the last price and finished minute they were told. */
type Stock = { listeners: Set<Listener>; price: number; minute: number };

const stocks = new Map<string, Stock>();
let up = false;
let failures = 0;
let next: ReturnType<typeof setTimeout> | undefined;
let asking: AbortController | null = null;

const number = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const millis = (nanoseconds: number) => Math.round(nanoseconds / 1e6);
const setUp = (to: boolean) => {
  if (up === to) return;
  up = to;
  for (const { listeners } of stocks.values()) listeners.forEach((listener) => listener({ type: "feed", up }));
};

async function ask(symbols: string[], signal: AbortSignal): Promise<Snapshot[]> {
  const response = await fetch(`${ADDRESS}?ticker.any_of=${encodeURIComponent(symbols.join(","))}&limit=${AT_ONCE}`, { cache: "no-store", signal, headers: { Authorization: `Bearer ${process.env.POLYGON_API_KEY}` } });
  if (!response.ok) throw new Error(String(response.status));
  const { results } = (await response.json()) as { results?: Snapshot[] };
  if (!Array.isArray(results)) throw new Error("no_results");
  return results;
}

function tell({ ticker, fmv, fmv_last_updated: updated, last_minute: bar }: Snapshot) {
  const stock = stocks.get(ticker ?? "");
  if (!stock) return;
  const say = (message: FeedMessage) => stock.listeners.forEach((listener) => listener(message));
  // The finished minute first: the newer price belongs to the one after it.
  if (bar && [bar.last_updated, bar.open, bar.high, bar.low, bar.close].every(number)) {
    // It is dated about a second after its minute ended.
    const start = Math.floor(millis(bar.last_updated!) / MINUTE_MS) * MINUTE_MS - MINUTE_MS;
    if (start > stock.minute && Date.now() - start < RECENT_MS) {
      stock.minute = start;
      say({ type: "minute", bar: [start, bar.open!, bar.high!, bar.low!, bar.close!, number(bar.volume) ? bar.volume : 0] });
    }
  }
  if (!number(fmv) || !number(updated)) return;
  const t = millis(updated);
  if (t <= stock.price || Date.now() - t > FRESH_MS) return;
  stock.price = t;
  say({ type: "price", t, price: fmv });
}

async function round() {
  const started = Date.now(), request = (asking = new AbortController());
  const limit = setTimeout(() => request.abort(), LIMIT_MS);
  const symbols = [...stocks.keys()], parts: string[][] = [];
  for (let i = 0; i < symbols.length; i += AT_ONCE) parts.push(symbols.slice(i, i + AT_ONCE));
  // Each question by itself: one that fails leaves the other stocks their prices.
  const answers = await Promise.allSettled(parts.map((part) => ask(part, request.signal)));
  clearTimeout(limit);
  if (asking !== request) return;
  let wait = EVERY_MS;
  const refused = answers.every((answer) => answer.status === "rejected") ? (answers[0] as PromiseRejectedResult).reason : null;
  if (refused === null) {
    failures = 0;
    setUp(true);
    for (const answer of answers) if (answer.status === "fulfilled") answer.value.forEach(tell);
  } else {
    // One slow answer is no reason to tell anyone.
    if (failures) setUp(false);
    // The status alone, never the address or what was sent.
    else console.error("live_chart_feed", refused instanceof Error && /^\d{3}$/.test(refused.message) ? refused.message : "failed");
    wait = RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)];
  }
  // The last one may have left while being told.
  if (asking === request) next = setTimeout(round, Math.max(0, started + wait - Date.now()));
}

/** Hear every message about one stock until the returned function is called. */
export function subscribe(symbol: string, listener: Listener): () => void {
  const stock = stocks.get(symbol) ?? { listeners: new Set<Listener>(), price: 0, minute: 0 };
  const idle = !stocks.size;
  stocks.set(symbol, stock);
  stock.listeners.add(listener);
  listener({ type: "feed", up });
  if (idle) void round();
  return () => {
    if (!stock.listeners.delete(listener) || stock.listeners.size) return;
    stocks.delete(symbol);
    if (stocks.size) return;
    // At once: a server with nothing left to do may be paused before any timer runs.
    clearTimeout(next);
    const request = asking;
    asking = null;
    up = false;
    failures = 0;
    request?.abort();
  };
}
