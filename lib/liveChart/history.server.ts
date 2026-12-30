import { etDay, monthlyPivots } from "@/lib/monthlyPivots";
import { polygonAggsAll } from "@/lib/polygon/client";
import { CANDLE, MINUTE, SYMBOL, toRow, type BarRow, type History, type Today } from "./bars";

const DAY = 24 * 60 * MINUTE;
/** Calendar days of 2-minute bars before today: about 20 trading days, as the gainers page warms its SMA. */
const DAYS_BACK = 30;

type Past = { candles: BarRow[]; pivot: number | null };
// What came before today does not change during the day, so one read serves every open and reopen.
let past: { day: string; data: Promise<Past> } | null = null;

async function readPast(day: string): Promise<Past> {
  const shift = (days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
  const lastMonth = `${new Date(Date.parse(`${day.slice(0, 7)}-01T00:00:00Z`) - DAY).toISOString().slice(0, 7)}-01`;
  const [bars, hours] = await Promise.all([
    polygonAggsAll(SYMBOL, CANDLE / MINUTE, "minute", shift(-DAYS_BACK), shift(-1)),
    // The current monthly pivot is made from last month's 60-minute extended-hours bars.
    polygonAggsAll(SYMBOL, 1, "hour", lastMonth, day),
  ]);
  return { candles: bars.map(toRow), pivot: monthlyPivots(hours, day).cmp };
}

export async function loadToday(): Promise<Today> {
  const now = Date.now();
  const day = etDay(now);
  return { day, now, minutes: (await polygonAggsAll(SYMBOL, 1, "minute", day, day)).map(toRow) };
}

export async function loadHistory(): Promise<History> {
  const day = etDay(Date.now());
  if (past?.day !== day) {
    const data = readPast(day);
    past = { day, data };
    // A failed read is not kept.
    data.catch(() => { if (past?.data === data) past = null; });
  }
  const [before, today] = await Promise.all([past!.data, loadToday()]);
  return { symbol: SYMBOL, ...before, ...today };
}
