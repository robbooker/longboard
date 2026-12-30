// The live chart's arithmetic: one-minute bars and the price sent each second become 2-minute
// candles, their 200 SMA and their VWAP. The definitions are the gainers page's (GainersChart):
// extended hours count, the SMA averages the last 200 two-minute closes, and the VWAP weighs
// (high + low + close) / 3 by volume and starts again at 4 AM New York each day.
// Pure functions only: the server and the browser both use them.

/** t is the bar's start in UTC milliseconds. */
export type Bar = { t: number; o: number; h: number; l: number; c: number; v: number };
/** A bar as it is sent to the browser: [t, open, high, low, close, volume]. */
export type BarRow = [number, number, number, number, number, number];
/** A minute still being built from prices has no volume yet and is replaced by the finished one. */
export type Minutes = Map<number, Bar & { done: boolean }>;
export type Candle = Bar & { sma: number | null; vwap: number | null };

export const SYMBOL = "DFLI";
export const MINUTE = 60_000;
export const CANDLE = 2 * MINUTE;
export const SMA_LENGTH = 200;

export type Today = { day: string; now: number; minutes: BarRow[] };
export type History = Today & { symbol: string; pivot: number | null; candles: BarRow[] };
export type FeedMessage = { type: "price"; t: number; price: number } | { type: "minute"; bar: BarRow } | { type: "feed"; up: boolean };

/** The start of the candle (or minute) that `t` falls in. */
export const candleStart = (t: number, length = CANDLE) => Math.floor(t / length) * length;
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
export function reconcile(minutes: Minutes, { minutes: rows, now }: Today) {
  addRows(minutes, rows, now);
  for (const bar of [...minutes.values()]) if (!bar.done && bar.t + 3 * MINUTE < now) minutes.delete(bar.t);
}

/** One price. A price for a minute whose finished bar is already in changes nothing. */
export function addPrice(minutes: Minutes, t: number, price: number) {
  const start = candleStart(t, MINUTE);
  const bar = minutes.get(start);
  if (!bar) minutes.set(start, { t: start, o: price, h: price, l: price, c: price, v: 0, done: false });
  else if (!bar.done) {
    bar.h = Math.max(bar.h, price);
    bar.l = Math.min(bar.l, price);
    bar.c = price;
  }
}

/** The 2-minute candles of these minutes, oldest first. */
export function candlesOf(minutes: Minutes): Bar[] {
  const out: Bar[] = [];
  for (const m of [...minutes.values()].sort((a, b) => a.t - b.t)) {
    const t = candleStart(m.t);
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

/** Each candle with the 200 SMA and the VWAP as they stood at it. */
export function withStudies(bars: Bar[]): Candle[] {
  let sum = 0, day = -1, value = 0, volume = 0;
  return bars.map((bar, i) => {
    sum += bar.c - (i >= SMA_LENGTH ? bars[i - SMA_LENGTH].c : 0);
    const today = easternDay(bar.t - 4 * HOUR); // the trading day begins at 4 AM
    if (today !== day) [day, value, volume] = [today, 0, 0];
    value += ((bar.h + bar.l + bar.c) / 3) * bar.v;
    volume += bar.v;
    return { ...bar, sma: i >= SMA_LENGTH - 1 ? sum / SMA_LENGTH : null, vwap: volume > 0 ? value / volume : null };
  });
}

/** Today's candles with their studies: the SMA still reaches back into the days before. */
export function todayWithStudies(past: Bar[], minutes: Minutes): Candle[] {
  const before = past.slice(-(SMA_LENGTH - 1));
  return withStudies([...before, ...candlesOf(minutes)]).slice(before.length);
}
