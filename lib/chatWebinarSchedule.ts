import { isStageRoom, type StageState } from "./chatStageLive";
import type { ChatRoom } from "./publicChat";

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

/**
 * #563: the owner's weekly webinars, in Central time (America/Chicago).
 * This is the only place the schedule lives. Every slug is a stage room (lib/chatStageLive.ts).
 */
export const WEBINAR_SCHEDULE: readonly WebinarScheduleItem[] = [
  { name: "Booker Stock Club Live", slug: "club", days: [1], time: "7:00 AM", minutes: 7 * 60 },
  { name: "Mastermind Live Trading", slug: "shortscout", days: [1, 2, 3], time: "7:15 AM", minutes: 7 * 60 + 15 },
  { name: "Rockwell Team Meeting", slug: "rockwell", days: [2], time: "10:00 AM", minutes: 10 * 60 },
  { name: "Short Selling Private Group", slug: "public-webinar", days: [4], time: "7:15 AM", minutes: 7 * 60 + 15 },
  { name: "IC Short Sellers Webinar", slug: "ic-chat", days: [], time: "", minutes: null },
];

export const WEBINAR_ROOM_SLUGS: readonly ChatRoom[] = WEBINAR_SCHEDULE.map((item) => item.slug);

const DAY_NAMES: readonly string[] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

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
