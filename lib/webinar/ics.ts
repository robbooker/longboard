import type { WebinarConfig } from "@/lib/webinar/secondPaycheck";

/** Escape special characters in an RFC 5545 TEXT property value. */
export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\r\n|\r|\n/g, "\\n")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,");
}

/** Format a Date as a UTC timestamp for iCalendar (YYYYMMDDTHHMMSSZ). */
export function formatIcsUtc(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getUTCFullYear()}` +
    `${pad(date.getUTCMonth() + 1)}` +
    `${pad(date.getUTCDate())}T` +
    `${pad(date.getUTCHours())}` +
    `${pad(date.getUTCMinutes())}` +
    `${pad(date.getUTCSeconds())}Z`
  );
}

export type BuildWebinarIcsOptions = {
  joinUrl?: string;
  description?: string;
  dtStamp?: Date;
};

/**
 * Build an RFC 5545 `.ics` calendar file for a webinar config.
 * Returns null when `startsAtIso` is unset or invalid so callers never offer a broken file.
 */
export function buildWebinarIcs(
  config: Pick<WebinarConfig, "slug" | "title" | "startsAtIso" | "durationMinutes" | "joinPath">,
  options: BuildWebinarIcsOptions = {},
): string | null {
  if (!config.startsAtIso) return null;
  const start = new Date(config.startsAtIso);
  if (Number.isNaN(start.getTime())) return null;

  const durationMinutes = Number.isFinite(config.durationMinutes) && config.durationMinutes > 0
    ? config.durationMinutes
    : 90;
  const end = new Date(start.getTime() + durationMinutes * 60_000);
  const stamp = options.dtStamp ?? new Date();
  const startUtc = formatIcsUtc(start);
  const endUtc = formatIcsUtc(end);
  const stampUtc = formatIcsUtc(stamp);
  const uid = `${config.slug}-${startUtc}@robbooker.com`;

  const defaultDescription = options.joinUrl
    ? `Limited-time briefing hosted by Rob Booker. On the day, join here: ${options.joinUrl}`
    : "Limited-time briefing hosted by Rob Booker.";
  const description = options.description ?? defaultDescription;
  const location = options.joinUrl ?? "Online";

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Rob Booker//Webinar//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${stampUtc}`,
    `DTSTART:${startUtc}`,
    `DTEND:${endUtc}`,
    `SUMMARY:${escapeIcsText(config.title)}`,
    `DESCRIPTION:${escapeIcsText(description)}`,
    `LOCATION:${escapeIcsText(location)}`,
    ...(options.joinUrl ? [`URL:${options.joinUrl}`] : []),
    "END:VEVENT",
    "END:VCALENDAR",
  ];

  return `${lines.join("\r\n")}\r\n`;
}

export function icsDownloadFilename(slug: string): string {
  const safe = slug.replace(/[^a-z0-9-]+/gi, "-").replace(/^-+|-+$/g, "") || "webinar";
  return `${safe}.ics`;
}
