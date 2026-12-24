// /admin/stock-club-alerts: the Booker Stock Club journal. Every alert, by day, with the time it was
// posted and its chart when there is one. No prices and no performance numbers.
import type { SupabaseClient } from "@supabase/supabase-js";
import { JOURNAL_ENTRIES, journalFor, memberJournalChartSrc, type JournalChart, type JournalEntry } from "@/lib/club/stockClubJournal";

export type ClubAlertRow = { day: string | null; ticker: string | null; source: string | null; created_at: string | null };
export type ClubAlertItem = { ticker: string; time: string; byHand: boolean; chart: JournalChart | null; note: string | null };
export type ClubAlertDay = { day: string; label: string; alerts: ClubAlertItem[] };
/** What a member's journal carries for one alert: the symbol, the time posted, the chart and the note. Nothing else. */
export type MemberJournalItem = { ticker: string; time: string; chart: JournalChart | null; note: string | null };
export type MemberJournalDay = { day: string; label: string; alerts: MemberJournalItem[] };

const DASH = "-";
const NEW_YORK = "America/New_York";
const CHICAGO = "America/Chicago";
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const PAGE = 1000;

const validMs = (iso: string | null) => {
  const ms = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(ms) ? ms : null;
};

/** The New York calendar day (YYYY-MM-DD) of an instant. */
export function newYorkDay(ms: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: NEW_YORK, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}

const clock = (ms: number, timeZone: string) => new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(ms)).replace(/\u202f/g, " ");

/** "6:45 AM CT (7:45 AM ET)" for an instant: Central first, then Eastern; a dash when the time is missing. */
export function alertTime(iso: string | null): string {
  const ms = validMs(iso);
  if (ms === null) return DASH;
  return `${clock(ms, CHICAGO)} CT (${clock(ms, NEW_YORK)} ET)`;
}

/** "Mon Dec 21" for a YYYY-MM-DD day; the year is added when it is not this year. */
export function alertDayLabel(day: string, thisYear: string): string {
  if (!DAY_RE.test(day)) return DASH;
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).formatToParts(new Date(`${day}T12:00:00Z`));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const label = `${get("weekday")} ${get("month")} ${get("day")}`;
  return day.slice(0, 4) === thisYear ? label : `${label}, ${day.slice(0, 4)}`;
}

/**
 * Groups the alerts by day, newest day first, each day's alerts in the order they were posted,
 * each with its journal chart or note when the journal has one for that day and symbol.
 * The day is the alert's own day (a New York trading day); without one, the New York day it was posted.
 */
export function groupClubAlerts(rows: ClubAlertRow[], now: Date = new Date(), journal: JournalEntry[] = JOURNAL_ENTRIES): ClubAlertDay[] {
  const thisYear = newYorkDay(now.getTime()).slice(0, 4);
  const byDay = new Map<string, { ms: number | null; item: ClubAlertItem }[]>();
  for (const row of rows) {
    const ms = validMs(row.created_at);
    const day = row.day && DAY_RE.test(row.day) ? row.day : ms === null ? "" : newYorkDay(ms);
    const ticker = row.ticker?.trim() || DASH;
    const item = { ticker, time: alertTime(row.created_at), byHand: row.source === "admin", ...journalFor(day, ticker, journal) };
    byDay.set(day, [...(byDay.get(day) ?? []), { ms, item }]);
  }
  return [...byDay.entries()]
    .sort(([a], [b]) => (a === b ? 0 : a === "" ? 1 : b === "" ? -1 : a < b ? 1 : -1))
    .map(([day, entries]) => ({
      day,
      label: day ? alertDayLabel(day, thisYear) : DASH,
      alerts: entries.sort((a, b) => (a.ms ?? Infinity) - (b.ms ?? Infinity)).map((e) => e.item),
    }));
}

/**
 * The members' journal (/chat/club-journal) from the admin one: the same days and alerts in the same
 * order, each rebuilt field by field so nothing admin-only (such as "by hand") can ride along, and
 * each chart pointed at the members' own guarded route.
 */
export function memberClubJournal(days: ClubAlertDay[]): MemberJournalDay[] {
  return days.map((d) => ({
    day: d.day,
    label: d.label,
    alerts: d.alerts.map((a) => ({
      ticker: a.ticker,
      time: a.time,
      chart: a.chart ? { src: memberJournalChartSrc(d.day, a.ticker), width: a.chart.width, height: a.chart.height } : null,
      note: a.note,
    })),
  }));
}

/** Every alert, read with the service role (the table is closed to members). */
export async function readClubAlerts(db: SupabaseClient): Promise<ClubAlertRow[]> {
  const rows: ClubAlertRow[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db
      .from("chat_club_picks")
      .select("day, ticker, source, created_at")
      .order("day", { ascending: false })
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error("club_alerts_unavailable");
    rows.push(...((data ?? []) as ClubAlertRow[]));
    if (!data || data.length < PAGE) return rows;
  }
}
