import { allowedChatRooms, type ChatEntitlements } from "@/lib/chatAccess";
import {
  formatOccurrenceInZone,
  formatSeriesScheduleInZone,
  generateRoomIcs,
  listNextOccurrences,
  roomCalendarDisplayName,
  roomCalendarLinks,
} from "./ics";
import { loadMemberWebinarSchedule } from "./load";
import {
  MAX_CALENDAR_OCCURRENCES,
  centralCalendarWindow,
  listOccurrencesInRange,
  type CalendarOccurrence,
} from "./rangeOccurrences";
import { STAGE_ROOM_OPTIONS } from "./validate";

export type { CalendarOccurrence };

export type MemberWebinarSeriesItem = {
  id: string;
  title: string;
  schedulePlain: string;
  durationMinutes: number;
  /** Optional raw schedule fields so client views can reformat when the member has a saved time zone. */
  weekdays?: readonly number[];
  startTime?: string;
  timezone?: string;
};

export type MemberWebinarNextDate = {
  key: string;
  kind: "series" | "extra";
  title: string;
  formattedCentral: string;
  showTitle: boolean;
  /** Exact UTC start instant (ISO string) so client views can format in a saved time zone. */
  startUtc?: string;
};

export type MemberWebinarRoomCard = {
  slug: string;
  roomLabel: string;
  displayName: string;
  openRoomHref: string;
  series: MemberWebinarSeriesItem[];
  nextDates: MemberWebinarNextDate[];
  links: {
    webcalUrl: string;
    googleUrl: string;
    httpsUrl: string;
  };
};

export type MemberWebinarCalendarResult =
  | {
      ok: true;
      rooms: MemberWebinarRoomCard[];
      occurrences: CalendarOccurrence[];
      todayCentral: string;
      nowMinutesCentral: number;
    }
  | { ok: false };

/**
 * Build the member-scoped webinar calendar cards for both `/chat/calendar` and
 * `GET /api/chat/pages/webinar-calendar`. Rooms the member cannot open are never
 * queried or returned, and rooms with nothing scheduled are omitted.
 */
export async function buildMemberWebinarCalendar(
  access: ChatEntitlements,
  now: Date = new Date(),
  timeZone?: string | null,
): Promise<MemberWebinarCalendarResult> {
  const allowedSet = new Set<string>(allowedChatRooms(access));
  const allowedStageRooms = STAGE_ROOM_OPTIONS.filter((room) => allowedSet.has(room.slug));
  const loaded = await loadMemberWebinarSchedule(allowedStageRooms.map((r) => r.slug));
  if (!loaded.ok) return { ok: false };

  const rooms: MemberWebinarRoomCard[] = [];

  for (const room of allowedStageRooms) {
    const roomSeries = loaded.data.series.filter((s) => s.room_slug === room.slug && s.active);
    const roomDates = loaded.data.dates.filter((d) => d.room_slug === room.slug);

    // Only list a room if its feed actually has something scheduled.
    const hasFeed =
      generateRoomIcs({
        roomSlug: room.slug,
        roomLabel: room.label,
        series: roomSeries,
        dates: roomDates,
        now,
      }) !== null;
    if (!hasFeed) continue;

    const displayName = roomCalendarDisplayName({
      roomSlug: room.slug,
      roomLabel: room.label,
      series: roomSeries,
    });

    const nextOccurrences = listNextOccurrences({
      roomSlug: room.slug,
      series: roomSeries,
      dates: roomDates,
      now,
      count: 3,
    });

    rooms.push({
      slug: room.slug,
      roomLabel: room.label,
      displayName,
      openRoomHref: `/chat?room=${room.slug}`,
      series: roomSeries.map((s) => ({
        id: s.id,
        title: s.title,
        schedulePlain: formatSeriesScheduleInZone(s, timeZone, now),
        durationMinutes: s.duration_minutes,
        weekdays: s.weekdays,
        startTime: s.start_time,
        timezone: s.timezone,
      })),
      nextDates: nextOccurrences.map((occ) => ({
        key: `${occ.kind}-${occ.id}-${occ.date}-${occ.start_time}`,
        kind: occ.kind,
        title: occ.title,
        formattedCentral: formatOccurrenceInZone(occ, now, timeZone),
        showTitle: roomSeries.length !== 1 || occ.kind === "extra",
        startUtc: occ.startUtc.toISOString(),
      })),
      links: roomCalendarLinks(room.slug),
    });
  }

  const window = centralCalendarWindow(now);
  const includedRoomSlugs = rooms.map((r) => r.slug);
  const roomLabels = Object.fromEntries(allowedStageRooms.map((r) => [r.slug, r.label]));
  const occurrences =
    includedRoomSlugs.length > 0
      ? listOccurrencesInRange({
          series: loaded.data.series,
          dates: loaded.data.dates,
          fromDate: window.fromDate,
          toDate: window.toDate,
          allowedRooms: includedRoomSlugs,
          roomLabels,
          limit: MAX_CALENDAR_OCCURRENCES,
        })
      : [];

  return {
    ok: true,
    rooms,
    occurrences,
    todayCentral: window.todayCentral,
    nowMinutesCentral: window.nowMinutesCentral,
  };
}
