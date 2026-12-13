import { formatIcsUtc } from "@/lib/webinar/ics";
import type { WebinarConfig } from "@/lib/webinar/secondPaycheck";

type CalendarConfig = Pick<WebinarConfig, "title" | "startsAtIso" | "durationMinutes">;

/** Path of the calendar-file route (Apple Calendar and any other calendar app open this file). */
export const WEBINAR_CALENDAR_FILE_PATH = "/api/webinar/calendar";

export const WEBINAR_CALENDAR_DESCRIPTION =
  "Limited-time briefing hosted by Rob Booker. Use the link in your confirmation email to open the briefing.";

export type WebinarCalendarLinks = { google: string; outlook: string; file: string };

function eventTimes(config: CalendarConfig): { start: Date; end: Date } | null {
  if (!config.startsAtIso) return null;
  const start = new Date(config.startsAtIso);
  if (Number.isNaN(start.getTime())) return null;
  const minutes = Number.isFinite(config.durationMinutes) && config.durationMinutes > 0 ? config.durationMinutes : 90;
  return { start, end: new Date(start.getTime() + minutes * 60_000) };
}

export function webinarCalendarDetails(): string {
  return WEBINAR_CALENDAR_DESCRIPTION;
}

/**
 * "Add to calendar" links for Google and Outlook, plus the calendar file for Apple and everything
 * else. Null when the webinar has no start time yet. Nothing personal and no watch token go into
 * any link.
 */
export function buildWebinarCalendarLinks(
  config: CalendarConfig,
  watchUrl: string,
  siteOrigin = "",
): WebinarCalendarLinks | null {
  const times = eventTimes(config);
  if (!times) return null;
  const details = webinarCalendarDetails();

  const google = new URL("https://calendar.google.com/calendar/render");
  google.searchParams.set("action", "TEMPLATE");
  google.searchParams.set("text", config.title);
  google.searchParams.set("dates", `${formatIcsUtc(times.start)}/${formatIcsUtc(times.end)}`);
  google.searchParams.set("details", details);
  google.searchParams.set("location", watchUrl);

  const outlook = new URL("https://outlook.live.com/calendar/0/action/compose");
  outlook.searchParams.set("rru", "addevent");
  outlook.searchParams.set("path", "/calendar/action/compose");
  outlook.searchParams.set("subject", config.title);
  outlook.searchParams.set("startdt", times.start.toISOString());
  outlook.searchParams.set("enddt", times.end.toISOString());
  outlook.searchParams.set("body", details);
  outlook.searchParams.set("location", watchUrl);

  return {
    google: google.toString(),
    outlook: outlook.toString(),
    file: `${siteOrigin.replace(/\/+$/, "")}${WEBINAR_CALENDAR_FILE_PATH}`,
  };
}
