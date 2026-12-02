import { addCalendarDays, formatDateStr, isoWeekdayOfDate, parseDateParts } from "./ics";
import type { CalendarOccurrence } from "./rangeOccurrences";

export const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

export const SHORT_MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

export const WEEKDAY_HEADERS = [
  { iso: 1, short: "Mon", full: "Monday", isWeekend: false },
  { iso: 2, short: "Tue", full: "Tuesday", isWeekend: false },
  { iso: 3, short: "Wed", full: "Wednesday", isWeekend: false },
  { iso: 4, short: "Thu", full: "Thursday", isWeekend: false },
  { iso: 5, short: "Fri", full: "Friday", isWeekend: false },
  { iso: 6, short: "Sat", full: "Saturday", isWeekend: true },
  { iso: 7, short: "Sun", full: "Sunday", isWeekend: true },
] as const;

export type MonthGridDay = {
  /** "YYYY-MM-DD" */
  date: string;
  year: number;
  /** 1..12 */
  month: number;
  /** 1..31 */
  day: number;
  inCurrentMonth: boolean;
  /** ISO weekday: 1 = Monday .. 7 = Sunday */
  weekday: number;
  isWeekend: boolean;
};

export type MonthGrid = {
  year: number;
  /** 1..12 */
  month: number;
  /** e.g. "December 2026" */
  label: string;
  /** 4 to 6 Monday-first weeks, each containing exactly 7 days. */
  weeks: MonthGridDay[][];
};

/** Number of days in a 1-based calendar month (handles leap years). */
export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Shift a (year, 1-based month) pair by deltaMonths (positive or negative). */
export function shiftMonth(
  year: number,
  month: number,
  deltaMonths: number,
): { year: number; month: number } {
  const total = year * 12 + (month - 1) + deltaMonths;
  return {
    year: Math.floor(total / 12),
    month: (((total % 12) + 12) % 12) + 1,
  };
}

/**
 * Build a Monday-first month grid for (year, 1-based month) with leading/trailing
 * days from neighbouring months. Produces 4, 5, or 6 weeks of 7 days.
 */
export function buildMonthGrid(year: number, month: number): MonthGrid {
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error(`Invalid month: ${month}`);
  }
  const firstOfMonth = formatDateStr(year, month, 1);
  const firstWeekday = isoWeekdayOfDate(firstOfMonth); // 1=Mon .. 7=Sun
  const leadingCount = firstWeekday - 1;
  const totalInMonth = daysInMonth(year, month);
  const trailingCount = (7 - ((leadingCount + totalInMonth) % 7)) % 7;
  const totalCells = leadingCount + totalInMonth + trailingCount;

  const gridStart = addCalendarDays(firstOfMonth, -leadingCount);
  const weeks: MonthGridDay[][] = [];

  for (let i = 0; i < totalCells; i += 7) {
    const week: MonthGridDay[] = [];
    for (let j = 0; j < 7; j++) {
      const dateStr = addCalendarDays(gridStart, i + j);
      const parts = parseDateParts(dateStr);
      const weekday = j + 1; // 1=Mon .. 7=Sun
      week.push({
        date: dateStr,
        year: parts.year,
        month: parts.month,
        day: parts.day,
        inCurrentMonth: parts.year === year && parts.month === month,
        weekday,
        isWeekend: weekday === 6 || weekday === 7,
      });
    }
    weeks.push(week);
  }

  return {
    year,
    month,
    label: `${MONTH_NAMES[month - 1]} ${year}`,
    weeks,
  };
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function minutesTo12hParts(totalMinutes: number): { hour12: number; minute: number; period: "AM" | "PM" } {
  const normalized = ((totalMinutes % 1440) + 1440) % 1440;
  const hour24 = Math.floor(normalized / 60);
  const minute = normalized % 60;
  const period: "AM" | "PM" = hour24 >= 12 ? "PM" : "AM";
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return { hour12, minute, period };
}

/** Short chip start time, e.g. 7:15 -> "7:15a", 10:00 -> "10a", 14:00 -> "2p". */
export function formatShortChipTime(startMinutes: number): string {
  const { hour12, minute, period } = minutesTo12hParts(startMinutes);
  const suffix = period === "AM" ? "a" : "p";
  return minute === 0 ? `${hour12}${suffix}` : `${hour12}:${pad2(minute)}${suffix}`;
}

/** 12-hour time with space + AM/PM, e.g. "7:15 AM", "2:00 PM". */
export function formatTime12hMinutes(startMinutes: number): string {
  const { hour12, minute, period } = minutesTo12hParts(startMinutes);
  return `${hour12}:${pad2(minute)} ${period}`;
}

/**
 * Format a Central-time range for the popover, e.g.:
 * - "7:15 to 7:45 AM Central time"
 * - "11:30 AM to 12:30 PM Central time"
 */
export function formatTimeRangeCentral(startMinutes: number, durationMinutes: number): string {
  const start = minutesTo12hParts(startMinutes);
  const end = minutesTo12hParts(startMinutes + durationMinutes);
  const startClock = `${start.hour12}:${pad2(start.minute)}`;
  const endClock = `${end.hour12}:${pad2(end.minute)}`;
  if (start.period === end.period) {
    return `${startClock} to ${endClock} ${end.period} Central time`;
  }
  return `${startClock} ${start.period} to ${endClock} ${end.period} Central time`;
}

/** Format a YYYY-MM-DD date as "Wednesday, December 9" (or with year when crossing years). */
export function formatPopoverDate(dateStr: string, referenceYear?: number): string {
  const { year, month, day } = parseDateParts(dateStr);
  const weekday = WEEKDAY_HEADERS[isoWeekdayOfDate(dateStr) - 1].full;
  const monthName = MONTH_NAMES[month - 1];
  if (referenceYear !== undefined && year !== referenceYear) {
    return `${weekday}, ${monthName} ${day}, ${year}`;
  }
  return `${weekday}, ${monthName} ${day}`;
}

/**
 * Full screen-reader label for a calendar chip button, e.g.:
 * "Booker Mastermind Live Trading Webinar, Wednesday December 9, 7:15 AM Central"
 */
export function formatChipAriaLabel(
  occ: Pick<CalendarOccurrence, "title" | "date" | "startMinutes" | "kind">,
): string {
  const { month, day } = parseDateParts(occ.date);
  const weekday = WEEKDAY_HEADERS[isoWeekdayOfDate(occ.date) - 1].full;
  const monthName = MONTH_NAMES[month - 1];
  const timeStr = formatTime12hMinutes(occ.startMinutes);
  const base = `${occ.title}, ${weekday} ${monthName} ${day}, ${timeStr} Central`;
  return occ.kind === "extra" ? `${base}, one-time` : base;
}

/**
 * Format an agenda day heading:
 * - Today: "Today · Wed, Dec 2"
 * - Tomorrow: "Tomorrow · Thu, Dec 3"
 * - Other days: "Fri, Dec 4" (with year if different from today's year)
 */
export function formatAgendaDayHeading(dateStr: string, todayCentral: string): string {
  const { year, month, day } = parseDateParts(dateStr);
  const todayYear = parseDateParts(todayCentral).year;
  const shortWeekday = WEEKDAY_HEADERS[isoWeekdayOfDate(dateStr) - 1].short;
  const shortMonth = SHORT_MONTH_NAMES[month - 1];
  const datePart =
    year !== todayYear ? `${shortWeekday}, ${shortMonth} ${day}, ${year}` : `${shortWeekday}, ${shortMonth} ${day}`;

  if (dateStr === todayCentral) return `Today · ${datePart}`;
  if (dateStr === addCalendarDays(todayCentral, 1)) return `Tomorrow · ${datePart}`;
  return datePart;
}
