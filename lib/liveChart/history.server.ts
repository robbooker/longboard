import { etDay, monthlyPivots, type MissedPivot } from "@/lib/monthlyPivots";
import { loadPivotHourBars } from "@/lib/pivotHistoryServer";
import { polygonAggsAll } from "@/lib/polygon/client";
import { CANDLE, MINUTE, toRow, type BarRow, type History, type Today } from "./bars";

const DAY = 24 * 60 * MINUTE;
/** Calendar days of 2-minute bars before today: about 20 trading days, as the gainers page warms its SMA. */
const DAYS_BACK = 30;
/** Calendar days of hour bars for the monthly pivots: as far back as the Gainers Table looks. */
const PIVOT_DAYS_BACK = 1130;

type Past = { candles: BarRow[]; pivot: number | null; missed: MissedPivot[] };
// What came before today does not change during the day, so one read serves every open and reopen.
const kept = new Map<string, { day: string; data: Promise<Past> }>();
/** Stocks kept at once: the one read longest ago goes first. */
const KEEP = 30;

async function readPast(symbol: string, day: string): Promise<Past> {
  const shift = (days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
  const [bars, hours] = await Promise.all([
    polygonAggsAll(symbol, CANDLE / MINUTE, "minute", shift(-DAYS_BACK), shift(-1)),
    loadPivotHourBars(symbol, shift(-PIVOT_DAYS_BACK), day),
  ]);
  const { cmp, missed } = monthlyPivots(hours, day);
  return { candles: bars.map(toRow), pivot: cmp, missed };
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

export async function loadHistory(symbol: string): Promise<History> {
  const day = etDay(Date.now());
  let past = kept.get(symbol);
  if (past?.day !== day) {
    const data = readPast(symbol, day);
    past = { day, data };
    kept.delete(symbol);
    kept.set(symbol, past);
    if (kept.size > KEEP) kept.delete(kept.keys().next().value!);
    // A failed read is not kept.
    data.catch(() => { if (kept.get(symbol)?.data === data) kept.delete(symbol); });
  }
  const [before, today] = await Promise.all([past.data, loadToday(symbol)]);
  return { symbol, ...before, ...today };
}
