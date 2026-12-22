// The Stock Club journal's charts (/admin/stock-club-alerts): which alert has a chart or a note.
// The pictures live in content/club-journal (outside public/) and are only ever sent by the
// admin-only route app/api/admin/stock-club-alerts/chart. A file is found by looking up the day
// and symbol here; no part of a file path ever comes from a request.
import manifest from "@/content/club-journal/manifest.json";

export type JournalEntry = { day: string; ticker: string; file?: string; width?: number; height?: number; note?: string };
export type JournalChart = { src: string; width: number; height: number };

export const JOURNAL_DIR = "content/club-journal";
export const JOURNAL_ENTRIES: JournalEntry[] = manifest;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const TICKER_RE = /^[A-Z][A-Z.]{0,11}$/;
const FILE_RE = /^\d{4}-\d{2}-\d{2}\/[A-Z][A-Z.]{0,11}\.(webp|png)$/;

/** The entry for one alert: the same day and the same symbol, exactly. */
export function findJournalEntry(day: string, ticker: string, entries: JournalEntry[] = JOURNAL_ENTRIES): JournalEntry | null {
  if (!DAY_RE.test(day) || !TICKER_RE.test(ticker)) return null;
  return entries.find((e) => e.day === day && e.ticker === ticker) ?? null;
}

/** The entry's picture file inside content/club-journal, or null when it has none (or a name that is not a plain chart file). */
export function journalChartFile(entry: JournalEntry | null): string | null {
  return entry?.file && FILE_RE.test(entry.file) ? entry.file : null;
}

export const journalChartSrc = (day: string, ticker: string) => `/api/admin/stock-club-alerts/chart/${day}/${encodeURIComponent(ticker)}`;

/** What the page shows for one alert: its chart (when there is one) and its note (when there is one). */
export function journalFor(day: string, ticker: string, entries: JournalEntry[] = JOURNAL_ENTRIES): { chart: JournalChart | null; note: string | null } {
  const entry = findJournalEntry(day, ticker, entries);
  const chart = entry && journalChartFile(entry) && entry.width && entry.height ? { src: journalChartSrc(day, ticker), width: entry.width, height: entry.height } : null;
  return { chart, note: entry?.note?.trim() || null };
}
