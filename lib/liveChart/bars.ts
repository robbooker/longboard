// The live chart's arithmetic: one-minute bars and the price sent each second become candles of the
// chosen length, their 200 SMA and their VWAP. The definitions are the gainers page's (GainersChart):
// extended hours count, the SMA averages the last 200 closes, and the VWAP weighs
// (high + low + close) / 3 by volume and starts again at 4 AM New York each day.
// Pure functions only: the server and the browser both use them.
import type { MissedPivot } from "@/lib/monthlyPivots";
import { willyOf, WILLY_WARMUP, type Willy } from "./willy";

/** t is the bar's start in UTC milliseconds. */
export type Bar = { t: number; o: number; h: number; l: number; c: number; v: number };
/** A bar as it is sent to the browser: [t, open, high, low, close, volume]. */
export type BarRow = [number, number, number, number, number, number];
/** A minute still being built from prices has no volume yet and is replaced by the finished one. */
export type Minutes = Map<number, Bar & { done: boolean }>;
/** How many decimals a price is written with. */
export const decimalsOf = (price: number) => (price < 1 ? 4 : price < 10 ? 3 : 2);
/** `daily` is the daily chart's 200 SMA, which only a 4-hour candle carries. */
export type Candle = Bar & Willy & { sma: number | null; vwap: number | null; ema: number | null; daily: number | null };
/** A finished day: its start in UTC milliseconds and its official close. */
export type DayClose = [t: number, close: number];

/** The stock a chart opens on until another is chosen. */
export const SYMBOL = "DFLI";
/** What was typed or asked for as a stock symbol ("brk-b" is BRK.B), or null when it cannot be one. */
export function symbolOf(text: string): string | null {
  const symbol = text.trim().toUpperCase().replace(/^\$/, "").replace(/[/ -]/g, ".");
  return /^[A-Z]{1,6}(\.[A-Z]{1,3})?$/.test(symbol) ? symbol : null;
}
export const MINUTE = 60_000;
/**
 * On the day of a split the provider's first price can be neither the old one nor the new one (OMSW, Dec 31 2026:
 * 0.32 between 1.40 and 1.62). A first minute that opens there starts at its close instead, and one without a trade is left out.
 */
export function afterSplit(rows: BarRow[], before: number): BarRow[] {
  if (!rows.length) return rows;
  const [[t, o, h, l, c, v], ...rest] = rows;
  if (farApart(c, before)) return v > 0 ? rows : afterSplit(rest, before);
  if (!farApart(o, before)) return rows;
  return [[t, c, farApart(h, before) ? c : h, farApart(l, before) ? c : l, c, v], ...rest];
}
/** How long a candle can be, in minutes. A 4-hour one starts at 4 AM, 8 AM, noon and 4 PM in New York. */
export const FRAMES = [1, 2, 5, 15, 30, 60, 240] as const;
export type Frame = (typeof FRAMES)[number];
export const frameOf = (value: unknown): Frame | null => FRAMES.find((frame) => frame === Number(value)) ?? null;
/** "2 min", "4 hour". */
export const frameName = (frame: Frame) => (frame < 60 ? `${frame} min` : `${frame / 60} hour`);
/** The two charts a place starts with: the arrows go from one to the other. */
export const FIRST_FRAMES: readonly [Frame, Frame] = [2, 240];
export const SMA_LENGTH = 200;
export const EMA_LENGTH = 9;

/** `split`: on the day a split takes effect, the last close before it, in the new shares. */
export type Today = { day: string; now: number; minutes: BarRow[]; split?: number };
/** Whether two prices are at least twice apart, either way. */
const farApart = (a: number, b: number) => Math.max(a / b, b / a) >= 2;
/** Whether finished candles are still in the shares from before today's split. */
export const inOldShares = (past: readonly { c: number }[] | undefined, { split }: Today) => !!split && !!past?.length && Math.abs(past[past.length - 1].c / split - 1) > 0.1;
/** `candles` are the finished days', in the `frame` asked for. */
export type History = Today & { symbol: string; frame: Frame; pivot: number | null; missed: MissedPivot[]; /** The company, when its name is known. */ name: string | null; candles: BarRow[]; /** With 4-hour candles only. */ days?: DayClose[] };
export type FeedMessage = { type: "price"; t: number; price: number } | { type: "minute"; bar: BarRow } | { type: "feed"; up: boolean };

export const toRow = (b: Bar): BarRow => [b.t, b.o, b.h, b.l, b.c, b.v];
export const fromRow = ([t, o, h, l, c, v]: BarRow): Bar => ({ t, o, h, l, c, v });

const ET = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
const HOUR = 60 * MINUTE;
const offsets = new Map<number, number>();

/** The New York clock at `ms`, as if it were UTC. The chart library shows times in UTC only. */
export function easternClock(ms: number): number {
  const hour = Math.floor(ms / HOUR) * HOUR;
  let offset = offsets.get(hour);
  if (offset === undefined) {
    const p = Object.fromEntries(ET.formatToParts(new Date(hour)).map((part) => [part.type, Number(part.value)]));
    offset = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - hour;
    offsets.set(hour, offset);
  }
  return ms + offset;
}

/** The start of the candle (or minute) that `t` falls in, counted from midnight in New York. */
export const candleStart = (t: number, frame: number) => t - (easternClock(t) % (frame * MINUTE));
/** A company's name without the kind of share it is: "Joby Aviation, Inc. Common Stock" is "Joby Aviation, Inc." */
export const companyName = (name: string) => name.replace(/\s+/g, " ").replace(/ (Class [A-Z] )?(Common (Stock|Shares?)|Capital Stock|Ordinary Shares?|American Depositary (Shares?|Receipts?))\b.*$/i, "").replace(/ Class [A-Z]$/i, "").trim();
/** Milliseconds until the candle being made now is finished. */
export const candleLeft = (now: number, frame: number) => candleStart(now, frame) + frame * MINUTE - now;
/** A number for each New York day. */
export const easternDay = (ms: number) => Math.floor(easternClock(ms) / (24 * HOUR));
/** Minutes since midnight in New York. */
export const easternMinute = (ms: number) => Math.floor(easternClock(ms) / MINUTE) % 1440;
/** Outside 9:30 AM to 4 PM. */
export const extended = (ms: number) => easternMinute(ms) < 570 || easternMinute(ms) >= 960;
/** 4 AM to 8 PM, Monday to Friday: the hours in which prices can come. Holidays are not known here. */
export function tradingHours(ms: number): boolean {
  const weekday = new Date(easternClock(ms)).getUTCDay();
  const minute = easternMinute(ms);
  return weekday >= 1 && weekday <= 5 && minute >= 240 && minute < 1200;
}

/** Finished minutes. One that has not ended by `now` is left to the prices as they come. */
export function addRows(minutes: Minutes, rows: BarRow[], now: number) {
  for (const row of rows) if (row[0] + MINUTE <= now) minutes.set(row[0], { ...fromRow(row), done: true });
}

/** Everything the server has for today. A minute it still does not have after a while was never traded, only priced: it goes. */
export function reconcile(minutes: Minutes, { minutes: rows, now, split }: Today) {
  addRows(minutes, rows, now);
  // What the provider said before the first real minute of a split day.
  if (split && rows.length) for (const t of [...minutes.keys()]) if (t < rows[0][0]) minutes.delete(t);
  for (const bar of [...minutes.values()]) if (!bar.done && bar.t + 3 * MINUTE < now) minutes.delete(bar.t);
}

/** One price. A price for a minute whose finished bar is already in changes nothing. */
export function addPrice(minutes: Minutes, t: number, price: number) {
  const start = Math.floor(t / MINUTE) * MINUTE;
  const bar = minutes.get(start);
  if (!bar) minutes.set(start, { t: start, o: price, h: price, l: price, c: price, v: 0, done: false });
  else if (!bar.done) {
    bar.h = Math.max(bar.h, price);
    bar.l = Math.min(bar.l, price);
    bar.c = price;
  }
}

/** The candles of these minutes, oldest first. */
export const candlesOf = (minutes: Minutes, frame: Frame = 2): Bar[] => joined([...minutes.values()].sort((a, b) => a.t - b.t), frame);

/** Longer candles out of shorter bars, which come oldest first. */
export function joined(bars: Iterable<Bar>, frame: Frame): Bar[] {
  const out: Bar[] = [];
  for (const m of bars) {
    const t = candleStart(m.t, frame);
    const last = out[out.length - 1];
    if (last?.t !== t) out.push({ t, o: m.o, h: m.h, l: m.l, c: m.c, v: m.v });
    else {
      last.h = Math.max(last.h, m.h);
      last.l = Math.min(last.l, m.l);
      last.c = m.c;
      last.v += m.v;
    }
  }
  return out;
}

/** The trading day begins at 4 AM. */
const tradingDay = (t: number) => easternDay(t - 4 * HOUR);

/** Each candle with its studies as they stood at it. The last candle may still be moving: `finished` says that it is not. */
export function withStudies(bars: Bar[], finished = true): Candle[] {
  let sum = 0, day = -1, value = 0, volume = 0, ema = 0;
  const lines = bars.map((bar, i) => {
    sum += bar.c - (i >= SMA_LENGTH ? bars[i - SMA_LENGTH].c : 0);
    // As TradingView has it: the 9 EMA starts from the plain average of its first nine closes.
    ema = i < EMA_LENGTH ? ema + bar.c / EMA_LENGTH : ema + (bar.c - ema) * (2 / (EMA_LENGTH + 1));
    const today = tradingDay(bar.t);
    if (today !== day) [day, value, volume] = [today, 0, 0];
    value += ((bar.h + bar.l + bar.c) / 3) * bar.v;
    volume += bar.v;
    return { sma: i >= SMA_LENGTH - 1 ? sum / SMA_LENGTH : null, vwap: volume > 0 ? value / volume : null, ema: i >= EMA_LENGTH - 1 ? ema : null };
  });
  const willy = willyOf(bars, lines.map((line) => line.sma), tradingDay, finished);
  return bars.map((bar, i) => ({ ...bar, ...lines[i], daily: null, ...willy[i] }));
}

/**
 * The daily chart's 200 SMA at each candle, as the daily chart had it then: until the market opens it is
 * yesterday's; during the day the price so far stands in for the day's close; from 4 PM it is the day's own. `now` is the newest minute there is.
 */
export function withDaily(candles: Candle[], days: DayClose[], now?: number): Candle[] {
  const sums = [0], dates: number[] = [];
  for (const [t, close] of days) {
    dates.push(easternDay(t));
    sums.push(sums[sums.length - 1] + close);
  }
  /** The closes from `from` up to `to`, added up. */
  const between = (from: number, to: number) => sums[to] - sums[from];
  let before = 0, regular: { day: number; close: number } | null = null;
  return candles.map((candle) => {
    const day = easternDay(candle.t), minute = easternMinute(candle.t);
    while (before < dates.length && dates[before] < day) before++;
    let close: number | null = null;
    if (minute >= 960) close = dates[before] === day ? days[before][1] : regular?.day === day ? regular.close : null;
    else if (minute + 240 > 570 && !(now !== undefined && day === easternDay(now) && easternMinute(now) < 570)) regular = { day, close: (close = candle.c) };
    const needed = close === null ? SMA_LENGTH : SMA_LENGTH - 1;
    return { ...candle, daily: before < needed ? null : (between(before - needed, before) + (close ?? 0)) / SMA_LENGTH };
  });
}

/** Today's candles with their studies, which still reach back into the days before. */
export function todayWithStudies(past: Bar[], minutes: Minutes, frame: Frame = 2, days: DayClose[] = []): Candle[] {
  const before = past.slice(-(SMA_LENGTH - 1 + WILLY_WARMUP));
  const today = candlesOf(minutes, frame);
  const last = today[today.length - 1];
  const finished = !!last && !!minutes.get(last.t + (frame - 1) * MINUTE)?.done;
  const candles = withStudies([...before, ...today], finished).slice(before.length);
  return frame === 240 ? withDaily(candles, days, last?.t === undefined ? undefined : Math.max(...minutes.keys())) : candles;
}
