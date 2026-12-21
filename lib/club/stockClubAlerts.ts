// /admin/stock-club-alerts: every Booker Stock Club alert, by day, with the time it was posted.
// A list only: no prices and no performance numbers.
import type { SupabaseClient } from "@supabase/supabase-js";

export type ClubAlertRow = { day: string | null; ticker: string | null; source: string | null; created_at: string | null };
export type ClubAlertItem = { ticker: string; time: string; byHand: boolean };
export type ClubAlertDay = { day: string; label: string; alerts: ClubAlertItem[] };

const DASH = "-";
const NEW_YORK = "America/New_York";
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

/** "7:45 AM ET" for an instant, on the New York clock; a dash when the time is missing. */
export function alertTime(iso: string | null): string {
  const ms = validMs(iso);
  if (ms === null) return DASH;
  const time = new Intl.DateTimeFormat("en-US", { timeZone: NEW_YORK, hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(ms));
  return `${time.replace(/\u202f/g, " ")} ET`;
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
 * Groups the alerts by day, newest day first, each day's alerts in the order they were posted.
 * The day is the alert's own day (a New York trading day); without one, the New York day it was posted.
 */
export function groupClubAlerts(rows: ClubAlertRow[], now: Date = new Date()): ClubAlertDay[] {
  const thisYear = newYorkDay(now.getTime()).slice(0, 4);
  const byDay = new Map<string, { ms: number | null; item: ClubAlertItem }[]>();
  for (const row of rows) {
    const ms = validMs(row.created_at);
    const day = row.day && DAY_RE.test(row.day) ? row.day : ms === null ? "" : newYorkDay(ms);
    const item = { ticker: row.ticker?.trim() || DASH, time: alertTime(row.created_at), byHand: row.source === "admin" };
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
