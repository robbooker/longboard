import { etDay, monthlyPivots, type MissedPivot } from "@/lib/monthlyPivots";
import { loadPivotHourBars } from "@/lib/pivotHistoryServer";
import { polygonAggsAll } from "@/lib/polygon/client";
import { CANDLE, MINUTE, SYMBOL, toRow, type BarRow, type History, type Today } from "./bars";

const DAY = 24 * 60 * MINUTE;
/** Calendar days of 2-minute bars before today: about 20 trading days, as the gainers page warms its SMA. */
const DAYS_BACK = 30;
/** Calendar days of hour bars for the monthly pivots: as far back as the Gainers Table looks. */
const PIVOT_DAYS_BACK = 1130;

type Past = { candles: BarRow[]; pivot: number | null; missed: MissedPivot[] };
// What came before today does not change during the day, so one read serves every open and reopen.
let past: { day: string; data: Promise<Past> } | null = null;

async function readPast(day: string): Promise<Past> {
  const shift = (days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
  const [bars, hours] = await Promise.all([
    polygonAggsAll(SYMBOL, CANDLE / MINUTE, "minute", shift(-DAYS_BACK), shift(-1)),
    loadPivotHourBars(SYMBOL, shift(-PIVOT_DAYS_BACK), day),
  ]);
  const { cmp, missed } = monthlyPivots(hours, day);
  return { candles: bars.map(toRow), pivot: cmp, missed };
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
