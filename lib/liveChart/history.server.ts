import { etDay, monthlyPivots, type MissedPivot } from "@/lib/monthlyPivots";
import { loadPivotHourBars } from "@/lib/pivotHistoryServer";
import { polygonAggsAll } from "@/lib/polygon/client";
import { easternMinute, joined, MINUTE, toRow, type BarRow, type Frame, type History, type Today } from "./bars";

const DAY = 24 * 60 * MINUTE;
/**
 * Calendar days of bars before today for each candle length. At 2 minutes that is about 20 trading
 * days, as the gainers page warms its SMA. Candles of an hour and more are made from the hour bars.
 */
const DAYS_BACK = { 1: 10, 2: 30, 5: 60, 15: 150, 30: 240, 60: 365 } as const;
/** Calendar days of hour bars for the monthly pivots: as far back as the Gainers Table looks. */
const PIVOT_DAYS_BACK = 1130;

type Hours = { pivot: number | null; missed: MissedPivot[]; candles: Record<60 | 240, BarRow[]> };
type Past = { day: string; hours: Promise<Hours>; candles: Map<Frame, Promise<BarRow[]>> };
// What came before today does not change during the day, so one read serves every open and reopen.
const kept = new Map<string, Past>();
/** Stocks kept at once: the one read longest ago goes first. */
const KEEP = 30;

const shift = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);

async function readHours(symbol: string, day: string): Promise<Hours> {
  const hours = await loadPivotHourBars(symbol, shift(day, -PIVOT_DAYS_BACK), day);
  const { cmp, missed } = monthlyPivots(hours, day);
  // The hours of the 2-minute chart: 4 AM to 8 PM.
  const before = hours.filter(({ t }) => etDay(t) < day && easternMinute(t) >= 240 && easternMinute(t) < 1200), recent = Date.parse(shift(day, -DAYS_BACK[60]));
  return { pivot: cmp, missed, candles: { 60: before.filter(({ t }) => t >= recent).map(toRow), 240: joined(before, 240).map(toRow) } };
}

function pastOf(symbol: string, day: string): Past {
  const known = kept.get(symbol);
  if (known?.day === day) return known;
  const past: Past = { day, hours: readHours(symbol, day), candles: new Map() };
  kept.delete(symbol);
  kept.set(symbol, past);
  if (kept.size > KEEP) kept.delete(kept.keys().next().value!);
  // A failed read is not kept.
  past.hours.catch(() => { if (kept.get(symbol) === past) kept.delete(symbol); });
  return past;
}

function candlesBefore(symbol: string, frame: Frame, { day, hours, candles }: Past): Promise<BarRow[]> {
  if (frame === 60 || frame === 240) return hours.then((read) => read.candles[frame]);
  let read = candles.get(frame);
  if (!read) {
    read = polygonAggsAll(symbol, frame, "minute", shift(day, -DAYS_BACK[frame]), shift(day, -1)).then((bars) => bars.map(toRow));
    candles.set(frame, read);
    read.catch(() => { if (candles.get(frame) === read) candles.delete(frame); });
  }
  return read;
}

/** Everyone who asks for a stock's minutes within this time gets the same answer: they all ask at once when the prices come back after a failure. */
const SHARED_MS = 2_000;
const shared = new Map<string, { at: number; data: Promise<Today> }>();

async function readToday(symbol: string, now: number): Promise<Today> {
  const day = etDay(now);
  return { day, now, minutes: (await polygonAggsAll(symbol, 1, "minute", day, day)).map(toRow) };
}

export function loadToday(symbol: string): Promise<Today> {
  const now = Date.now();
  for (const [name, { at }] of shared) if (now - at >= SHARED_MS) shared.delete(name);
  const read = shared.get(symbol) ?? { at: now, data: readToday(symbol, now) };
  shared.set(symbol, read);
  // A failed read is not shared.
  read.data.catch(() => { if (shared.get(symbol) === read) shared.delete(symbol); });
  return read.data;
}

export async function loadHistory(symbol: string, frame: Frame): Promise<History> {
  const past = pastOf(symbol, etDay(Date.now()));
  const [{ pivot, missed }, candles, today] = await Promise.all([past.hours, candlesBefore(symbol, frame, past), loadToday(symbol)]);
  return { symbol, frame, pivot, missed, candles, ...today };
}
