import { isStageRoom, isWebinarScheduleRoom, type StageState } from "./chatStageLive";
import { parseChatRoom, type ChatRoom } from "./publicChat";
import {
  DEFAULT_WEBINAR_TIMEZONE,
  addCalendarDays,
  formatDateStr,
  formatTime12h,
  isoWeekdayOfDate,
  localWallTimeToUtc,
  parseDateParts,
  utcToLocalParts,
  type WebinarDateRecord,
  type WebinarSeriesRecord,
} from "./webinarCalendar/ics";

export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export type WebinarScheduleItem = {
  readonly name: string;
  readonly slug: ChatRoom;
  /** Days of the week in Central time (0 = Sun .. 6 = Sat). Empty when there is no set day. */
  readonly days: readonly Weekday[];
  /** Central time label as shown in the sidebar (e.g. "7:00 AM"), or empty when undated. */
  readonly time: string;
  /** Minutes since midnight Central time for sorting today's/same-day rows; null when undated. */
  readonly minutes: number | null;
};

export type GoLiveScheduleInput = {
  readonly series: readonly WebinarSeriesRecord[];
  readonly dates: readonly WebinarDateRecord[];
};

export type GoLiveRow = {
  readonly slug: ChatRoom;
  readonly name: string;
  /** Short Central-time schedule label ("Today 9:30 AM", "Wed 10:00 AM", "Dec 7, 7:00 AM"), or "" when undated. */
  readonly when: string;
  /** Whether the webinar's next occurrence is today in America/Chicago. */
  readonly today: boolean;
  /** Next occurrence calendar date "YYYY-MM-DD" in America/Chicago when computed from the database schedule. */
  readonly nextDate: string | null;
  /** Minutes since midnight Central time for sorting; null when undated. */
  readonly minutes: number | null;
};

/**
 * #563: fallback weekly webinar schedule in Central time (America/Chicago), used only when the
 * database schedule (chat_webinar_series / chat_webinar_dates) cannot be read.
 * Every slug is a stage room (lib/chatStageLive.ts).
 */
export const WEBINAR_SCHEDULE: readonly WebinarScheduleItem[] = [
  { name: "Booker Stock Club Live", slug: "club", days: [1], time: "7:00 AM", minutes: 7 * 60 },
  { name: "Mastermind Live Trading", slug: "shortscout", days: [1, 2, 3], time: "7:15 AM", minutes: 7 * 60 + 15 },
  { name: "Rockwell Team Meeting", slug: "rockwell", days: [2], time: "10:00 AM", minutes: 10 * 60 },
  { name: "IC Short Sellers Webinar", slug: "ic-webinar", days: [4], time: "7:15 AM", minutes: 7 * 60 + 15 },
  { name: "Longboard AI Webinar", slug: "main", days: [1, 3, 4], time: "10:00 AM", minutes: 10 * 60 },
];

export const WEBINAR_ROOM_SLUGS: readonly ChatRoom[] = WEBINAR_SCHEDULE.map((item) => item.slug);

const DAY_NAMES: readonly string[] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_NAMES: readonly string[] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const SERIES_SCAN_HORIZON_DAYS = 400;
const EXTRA_WEEK_OFFSET_DAYS = 6;

const WEEKDAY_INDEX: Record<string, Weekday> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const CHICAGO_WEEKDAY = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  weekday: "short",
});

/** Current weekday (0 = Sun .. 6 = Sat) in Central time (America/Chicago). */
export function chicagoWeekday(now: number | Date = Date.now()): Weekday {
  const short = CHICAGO_WEEKDAY.format(typeof now === "number" ? new Date(now) : now);
  return WEEKDAY_INDEX[short] ?? 0;
}

/** Current calendar date ("YYYY-MM-DD") in Central time (America/Chicago). */
export function chicagoDateKey(now: number | Date = Date.now()): string {
  const parts = utcToLocalParts(typeof now === "number" ? new Date(now) : now, DEFAULT_WEBINAR_TIMEZONE);
  return formatDateStr(parts.year, parts.month, parts.day);
}

/** Whether a webinar is scheduled for today's date in America/Chicago. */
export function webinarRunsToday(item: WebinarScheduleItem, now: number | Date = Date.now()): boolean {
  return item.days.includes(chicagoWeekday(now));
}

function daysUntilNext(item: WebinarScheduleItem, today: Weekday): number {
  if (item.days.length === 0) return 99;
  if (item.days.includes(today)) return 0;
  let best = 7;
  for (const day of item.days) {
    const diff = (day - today + 7) % 7;
    if (diff < best) best = diff;
  }
  return best;
}

/**
 * Webinars ordered for the admin sidebar at `now`:
 * 1. Today's webinars (in America/Chicago), in Central time order.
 * 2. Other dated webinars, in week order starting tomorrow, then Central time order.
 * 3. Undated webinars, in their schedule order.
 */
export function orderedWebinars(now: number | Date = Date.now()): WebinarScheduleItem[] {
  const today = chicagoWeekday(now);
  return WEBINAR_SCHEDULE.map((item, index) => ({ item, index, offset: daysUntilNext(item, today) }))
    .sort((a, b) => {
      if (a.offset !== b.offset) return a.offset - b.offset;
      const aMin = a.item.minutes ?? Number.MAX_SAFE_INTEGER;
      const bMin = b.item.minutes ?? Number.MAX_SAFE_INTEGER;
      if (aMin !== bMin) return aMin - bMin;
      return a.index - b.index;
    })
    .map((entry) => entry.item);
}

function formatDays(days: readonly Weekday[]): string {
  if (days.length === 0) return "";
  if (days.length >= 3 && days.every((day, i) => i === 0 || day === days[i - 1] + 1)) {
    return `${DAY_NAMES[days[0]]}\u2013${DAY_NAMES[days[days.length - 1]]}`;
  }
  return days.map((day) => DAY_NAMES[day]).join(", ");
}

/** Short Central-time schedule label ("Today 7:00 AM", "Mon 7:00 AM", "Mon–Wed 7:15 AM"), or "" when undated. */
export function webinarWhenLabel(item: WebinarScheduleItem, now: number | Date = Date.now()): string {
  if (item.days.length === 0 || !item.time) return "";
  if (webinarRunsToday(item, now)) return `Today ${item.time}`;
  return `${formatDays(item.days)} ${item.time}`;
}

export type WebinarStatusMark = {
  readonly kind: "live" | "ready" | "setup";
  readonly label: "Live" | "Ready" | "Needs stream key";
};

/** Status mark for a webinar row, or null while unknown (loading or failed). */
export function webinarStatusMark(state: StageState | undefined): WebinarStatusMark | null {
  if (state === "live") return { kind: "live", label: "Live" };
  if (state === "waiting") return { kind: "ready", label: "Ready" };
  if (state === "off") return { kind: "setup", label: "Needs stream key" };
  return null;
}

/** Host stage link for a webinar room (same tab). */
export function webinarHostHref(slug: ChatRoom): string {
  return `/chat?room=${slug}&stage=1`;
}

/**
 * Go-live link for a webinar room: opens the browser Studio when available to the signed-in owner
 * (`studio: true` for a Studio room), and otherwise keeps the StreamYard stage link.
 */
export function webinarGoLiveHref(slug: ChatRoom, options?: { studio?: boolean }): string {
  if (options?.studio && isStageRoom(slug)) {
    return `/chat/studio?room=${slug}`;
  }
  return webinarHostHref(slug);
}

/**
 * Whether the owner's Go live row for a room opens the browser Studio: only for the owner, in a stage
 * room they can open, and only where that room's members can watch the Studio. Anywhere else the
 * webinar goes live the usual way, so it never goes out where its members cannot see it.
 */
export function webinarGoesLiveInStudio(
  slug: ChatRoom,
  options: {
    studioHost?: boolean;
    allowedRooms?: readonly ChatRoom[];
    studioMemberRooms?: readonly ChatRoom[];
  },
): boolean {
  return (
    !!options.studioHost &&
    isStageRoom(slug) &&
    !!options.allowedRooms?.includes(slug) &&
    !!options.studioMemberRooms?.includes(slug)
  );
}

type GoLiveCandidate = {
  readonly slug: ChatRoom;
  readonly kind: "extra" | "series";
  readonly title: string;
  /** Local calendar date "YYYY-MM-DD" in America/Chicago. */
  readonly date: string;
  /** Minutes since midnight in America/Chicago. */
  readonly minutes: number;
  /** Formatted 12h time in America/Chicago (e.g. "9:30 AM"). */
  readonly timeLabel: string;
};

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function parseStageChatRoom(value: unknown): ChatRoom | null {
  if (typeof value !== "string" || !value) return null;
  const slug = parseChatRoom(value);
  // A schedule row naming a room that has no schedule (the private Mgmt chat room) makes no row.
  return slug && isWebinarScheduleRoom(slug) ? slug : null;
}

function normalizeIsoWeekdays(weekdays: readonly number[]): number[] {
  const unique = new Set<number>();
  for (const w of weekdays) {
    if (Number.isInteger(w) && w >= 1 && w <= 7) unique.add(w);
  }
  return [...unique].sort((a, b) => a - b);
}

function calendarDayDiff(fromDate: string, toDate: string): number {
  const a = parseDateParts(fromDate);
  const b = parseDateParts(toDate);
  const aUtc = Date.UTC(a.year, a.month - 1, a.day);
  const bUtc = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((bUtc - aUtc) / 86_400_000);
}

function formatGoLiveWhen(dateStr: string, timeLabel: string, todayCentral: string): { when: string; today: boolean } {
  const diff = calendarDayDiff(todayCentral, dateStr);
  if (diff === 0) return { when: `Today ${timeLabel}`, today: true };
  if (diff >= 1 && diff <= 6) {
    const iso = isoWeekdayOfDate(dateStr);
    const dayName = DAY_NAMES[iso === 7 ? 0 : iso];
    return { when: `${dayName} ${timeLabel}`, today: false };
  }
  const parts = parseDateParts(dateStr);
  return { when: `${MONTH_NAMES[parts.month - 1]} ${parts.day}, ${timeLabel}`, today: false };
}

/**
 * Pick the winning candidate within a single room:
 * 1. Nearest calendar date in America/Chicago wins.
 * 2. On the same date, an `extra` one-off/changed time overrides a regular `series`.
 * 3. Same date and kind: earliest Central start time wins.
 * 4. Tie-breaker: title alphabetical.
 */
function compareRoomCandidate(a: GoLiveCandidate, b: GoLiveCandidate): number {
  const dateCmp = a.date.localeCompare(b.date);
  if (dateCmp !== 0) return dateCmp;
  if (a.kind !== b.kind) return a.kind === "extra" ? -1 : 1;
  if (a.minutes !== b.minutes) return a.minutes - b.minutes;
  return a.title.localeCompare(b.title);
}

/**
 * Build the admin "Go live" sidebar rows from the real database schedule (`chat_webinar_series`
 * and `chat_webinar_dates`) in America/Chicago time (DST-safe).
 *
 * Rules:
 * - Includes every stage room with an active (non-ended) series or an `extra` date today or
 *   later this week (today through +6 calendar days in America/Chicago).
 * - One row per room: picks the nearest real occurrence (an `extra` date on the same day
 *   overrides a regular series time; cancelled dates are skipped to the next real occurrence).
 * - Ordered with today's webinars first, then upcoming days in date order, then Central time order.
 */
export function buildGoLiveWebinars(
  series: readonly WebinarSeriesRecord[],
  dates: readonly WebinarDateRecord[],
  now: number | Date = Date.now(),
): GoLiveRow[] {
  const todayCentral = chicagoDateKey(now);
  const extraWeekEnd = addCalendarDays(todayCentral, EXTRA_WEEK_OFFSET_DAYS);

  const cancelledSet = new Set<string>();
  const bestByRoom = new Map<ChatRoom, GoLiveCandidate>();

  const consider = (candidate: GoLiveCandidate) => {
    const prev = bestByRoom.get(candidate.slug);
    if (!prev || compareRoomCandidate(candidate, prev) < 0) {
      bestByRoom.set(candidate.slug, candidate);
    }
  };

  for (const row of dates) {
    if (row.kind === "cancelled" && row.series_id) {
      cancelledSet.add(`${row.series_id}:${row.on_date}`);
      continue;
    }
    if (row.kind !== "extra" || !row.title || !row.start_time) continue;
    const slug = parseStageChatRoom(row.room_slug);
    if (!slug) continue;
    const title = row.title.trim();
    if (!title) continue;
    try {
      const startUtc = localWallTimeToUtc(row.on_date, row.start_time, DEFAULT_WEBINAR_TIMEZONE);
      const central = utcToLocalParts(startUtc, DEFAULT_WEBINAR_TIMEZONE);
      const centralDate = formatDateStr(central.year, central.month, central.day);
      if (centralDate < todayCentral || centralDate > extraWeekEnd) continue;
      consider({
        slug,
        kind: "extra",
        title,
        date: centralDate,
        minutes: central.hour * 60 + central.minute,
        timeLabel: formatTime12h(`${pad2(central.hour)}:${pad2(central.minute)}`),
      });
    } catch {
      continue;
    }
  }

  for (const s of series) {
    if (!s.active) continue;
    const slug = parseStageChatRoom(s.room_slug);
    if (!slug) continue;
    const title = s.title.trim();
    if (!title) continue;
    const weekdays = normalizeIsoWeekdays(s.weekdays);
    if (weekdays.length === 0) continue;

    const tz = s.timezone || DEFAULT_WEBINAR_TIMEZONE;
    const isCentral = tz === DEFAULT_WEBINAR_TIMEZONE;

    try {
      const rangeStart = isCentral ? todayCentral : addCalendarDays(todayCentral, -1);
      const scanStart = s.starts_on > rangeStart ? s.starts_on : rangeStart;
      const maxScanDate = addCalendarDays(scanStart, SERIES_SCAN_HORIZON_DAYS);
      const scanEnd = s.ends_on && s.ends_on < maxScanDate ? s.ends_on : maxScanDate;
      if (scanStart > scanEnd) continue;

      for (let cursor = scanStart; cursor <= scanEnd; cursor = addCalendarDays(cursor, 1)) {
        if (!weekdays.includes(isoWeekdayOfDate(cursor))) continue;
        if (cancelledSet.has(`${s.id}:${cursor}`)) continue;

        const startUtc = localWallTimeToUtc(cursor, s.start_time, tz);
        const central = utcToLocalParts(startUtc, DEFAULT_WEBINAR_TIMEZONE);
        const centralDate = formatDateStr(central.year, central.month, central.day);
        if (centralDate < todayCentral) continue;

        consider({
          slug,
          kind: "series",
          title,
          date: centralDate,
          minutes: central.hour * 60 + central.minute,
          timeLabel: formatTime12h(`${pad2(central.hour)}:${pad2(central.minute)}`),
        });
        break;
      }
    } catch {
      continue;
    }
  }

  return [...bestByRoom.values()]
    .sort((a, b) => {
      const dateCmp = a.date.localeCompare(b.date);
      if (dateCmp !== 0) return dateCmp;
      if (a.minutes !== b.minutes) return a.minutes - b.minutes;
      const titleCmp = a.title.localeCompare(b.title);
      if (titleCmp !== 0) return titleCmp;
      return a.slug.localeCompare(b.slug);
    })
    .map((candidate) => {
      const { when, today } = formatGoLiveWhen(candidate.date, candidate.timeLabel, todayCentral);
      return {
        slug: candidate.slug,
        name: candidate.title,
        when,
        today,
        nextDate: candidate.date,
        minutes: candidate.minutes,
      };
    });
}

/** Fallback Go live rows from the static WEBINAR_SCHEDULE constant when the database read fails. */
export function fallbackGoLiveWebinars(now: number | Date = Date.now()): GoLiveRow[] {
  return orderedWebinars(now).map((item) => ({
    slug: item.slug,
    name: item.name,
    when: webinarWhenLabel(item, now),
    today: webinarRunsToday(item, now),
    nextDate: null,
    minutes: item.minutes,
  }));
}

/**
 * Resolve Go live rows from a loaded database schedule. Falls back to WEBINAR_SCHEDULE when the
 * schedule could not be read, and also when it gives no row at all (an empty or fully paused
 * schedule), so the owner is never left without a way to go live.
 */
export function resolveGoLiveWebinars(
  schedule: GoLiveScheduleInput | null | undefined,
  now: number | Date = Date.now(),
): GoLiveRow[] {
  if (!schedule) return fallbackGoLiveWebinars(now);
  const rows = buildGoLiveWebinars(schedule.series, schedule.dates, now);
  return rows.length > 0 ? rows : fallbackGoLiveWebinars(now);
}
