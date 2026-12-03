import {
  DEFAULT_WEBINAR_TIMEZONE,
  addCalendarDays,
  formatDateStr,
  isoWeekdayOfDate,
  localWallTimeToUtc,
  parseDateParts,
  utcToLocalParts,
  type WebinarDateRecord,
  type WebinarSeriesRecord,
} from "./ics";

export const MAX_CALENDAR_OCCURRENCES = 400;

export type CalendarOccurrence = {
  /** Local calendar date "YYYY-MM-DD" in US Central time (America/Chicago). */
  date: string;
  /** Minutes from midnight (0..1439) in US Central time. */
  startMinutes: number;
  durationMinutes: number;
  title: string;
  roomSlug: string;
  roomLabel: string;
  kind: "series" | "extra";
  note?: string;
};

export type ListOccurrencesInRangeInput = {
  series: readonly WebinarSeriesRecord[];
  dates: readonly WebinarDateRecord[];
  /** Inclusive start date "YYYY-MM-DD" in US Central time. */
  fromDate: string;
  /** Inclusive end date "YYYY-MM-DD" in US Central time. */
  toDate: string;
  /** Optional list of allowed room slugs. When provided, other rooms are excluded. */
  allowedRooms?: readonly string[];
  /** Map from room_slug to human-readable room label. Falls back to room_slug. */
  roomLabels?: Readonly<Record<string, string>>;
  /** Maximum number of occurrences to return (default 400). */
  limit?: number;
  defaultTimezone?: string;
};

export type CentralCalendarWindow = {
  todayCentral: string;
  nowMinutesCentral: number;
  fromDate: string;
  toDate: string;
};

function normalizeWeekdays(weekdays: readonly number[]): number[] {
  const unique = new Set<number>();
  for (const w of weekdays) {
    if (Number.isInteger(w) && w >= 1 && w <= 7) unique.add(w);
  }
  return [...unique].sort((a, b) => a - b);
}

function lastDayOfMonthStr(year: number, month: number): string {
  // Date.UTC(year, month, 0) gives the last day of 1-based `month`.
  const d = new Date(Date.UTC(year, month, 0));
  return formatDateStr(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

function shiftYearMonth(year: number, month: number, deltaMonths: number): { year: number; month: number } {
  const total = year * 12 + (month - 1) + deltaMonths;
  return {
    year: Math.floor(total / 12),
    month: (total % 12) + 1,
  };
}

/**
 * Compute the US Central date window for the member calendar:
 * from the first day of the current Central month through the end of the month
 * two months ahead (3 full calendar months, plus any trailing days to finish
 * that final Monday-first week).
 */
export function centralCalendarWindow(now: Date = new Date()): CentralCalendarWindow {
  const local = utcToLocalParts(now, DEFAULT_WEBINAR_TIMEZONE);
  const todayCentral = formatDateStr(local.year, local.month, local.day);
  const nowMinutesCentral = local.hour * 60 + local.minute;
  const fromDate = formatDateStr(local.year, local.month, 1);

  const lastMonth = shiftYearMonth(local.year, local.month, 2);
  const lastOfThirdMonth = lastDayOfMonthStr(lastMonth.year, lastMonth.month);
  const trailingDays = 7 - isoWeekdayOfDate(lastOfThirdMonth);
  const toDate = addCalendarDays(lastOfThirdMonth, trailingDays);

  return {
    todayCentral,
    nowMinutesCentral,
    fromDate,
    toDate,
  };
}

/**
 * Expand active webinar series and one-off extra dates across an inclusive US Central
 * date range [fromDate, toDate], removing cancelled dates, respecting starts_on/ends_on,
 * filtering to allowed rooms, preserving DST-safe wall-clock Central times, and capping
 * the result at `limit` (default 400).
 */
export function listOccurrencesInRange(input: ListOccurrencesInRangeInput): CalendarOccurrence[] {
  const limit = input.limit ?? MAX_CALENDAR_OCCURRENCES;
  if (limit <= 0) return [];

  // Validate date boundaries early.
  parseDateParts(input.fromDate);
  parseDateParts(input.toDate);
  if (input.fromDate > input.toDate) return [];

  const defaultTimezone = input.defaultTimezone ?? DEFAULT_WEBINAR_TIMEZONE;
  const allowedSet = input.allowedRooms ? new Set<string>(input.allowedRooms) : null;
  const labelOf = (slug: string) => input.roomLabels?.[slug] ?? slug;

  const cancelledSet = new Set<string>();
  const occurrences: CalendarOccurrence[] = [];

  for (const row of input.dates) {
    if (allowedSet && !allowedSet.has(row.room_slug)) continue;

    if (row.kind === "cancelled" && row.series_id) {
      cancelledSet.add(`${row.series_id}:${row.on_date}`);
      continue;
    }

    if (
      row.kind === "extra" &&
      row.title &&
      row.start_time &&
      typeof row.duration_minutes === "number"
    ) {
      const startUtc = localWallTimeToUtc(row.on_date, row.start_time, defaultTimezone);
      const central = utcToLocalParts(startUtc, DEFAULT_WEBINAR_TIMEZONE);
      const centralDate = formatDateStr(central.year, central.month, central.day);
      if (centralDate < input.fromDate || centralDate > input.toDate) continue;

      const trimmedNote = row.note?.trim();
      const occ: CalendarOccurrence = {
        date: centralDate,
        startMinutes: central.hour * 60 + central.minute,
        durationMinutes: row.duration_minutes,
        title: row.title,
        roomSlug: row.room_slug,
        roomLabel: labelOf(row.room_slug),
        kind: "extra",
        ...(trimmedNote ? { note: trimmedNote } : {}),
      };
      occurrences.push(occ);
    }
  }

  for (const s of input.series) {
    if (allowedSet && !allowedSet.has(s.room_slug)) continue;
    if (!s.active) continue;

    const weekdays = normalizeWeekdays(s.weekdays);
    if (weekdays.length === 0) continue;

    const tz = s.timezone || defaultTimezone;
    const isCentral = tz === DEFAULT_WEBINAR_TIMEZONE;

    // Pad by +/-1 day when converting a non-Central series into Central calendar dates.
    const rangeStart = isCentral ? input.fromDate : addCalendarDays(input.fromDate, -1);
    const rangeEnd = isCentral ? input.toDate : addCalendarDays(input.toDate, 1);

    const scanStart = s.starts_on > rangeStart ? s.starts_on : rangeStart;
    const scanEnd = s.ends_on && s.ends_on < rangeEnd ? s.ends_on : rangeEnd;
    if (scanStart > scanEnd) continue;

    for (let cursor = scanStart; cursor <= scanEnd; cursor = addCalendarDays(cursor, 1)) {
      if (!weekdays.includes(isoWeekdayOfDate(cursor))) continue;
      if (cancelledSet.has(`${s.id}:${cursor}`)) continue;

      const startUtc = localWallTimeToUtc(cursor, s.start_time, tz);
      const central = utcToLocalParts(startUtc, DEFAULT_WEBINAR_TIMEZONE);
      const centralDate = formatDateStr(central.year, central.month, central.day);
      if (centralDate < input.fromDate || centralDate > input.toDate) continue;

      occurrences.push({
        date: centralDate,
        startMinutes: central.hour * 60 + central.minute,
        durationMinutes: s.duration_minutes,
        title: s.title,
        roomSlug: s.room_slug,
        roomLabel: labelOf(s.room_slug),
        kind: "series",
      });
    }
  }

  occurrences.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      a.startMinutes - b.startMinutes ||
      a.title.localeCompare(b.title) ||
      a.roomSlug.localeCompare(b.roomSlug) ||
      a.kind.localeCompare(b.kind),
  );

  return occurrences.length > limit ? occurrences.slice(0, limit) : occurrences;
}
