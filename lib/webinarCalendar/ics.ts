// Pure RFC 5545 iCalendar generator and occurrence calculator for webinar schedules.
// Zero app imports on purpose so it stays self-contained and unit-testable.

export const DEFAULT_WEBINAR_TIMEZONE = "America/Chicago";
export const CANONICAL_CHAT_ORIGIN = "https://chat.robbooker.com";
export const CANONICAL_WEBCAL_ORIGIN = "webcal://chat.robbooker.com";

export type WebinarSeriesRecord = {
  id: string;
  room_slug: string;
  title: string;
  /** ISO weekdays: 1 = Monday .. 7 = Sunday. */
  weekdays: readonly number[];
  /** Local wall-clock time: "HH:MM" or "HH:MM:SS". */
  start_time: string;
  duration_minutes: number;
  timezone: string;
  /** "YYYY-MM-DD" */
  starts_on: string;
  /** "YYYY-MM-DD" or null */
  ends_on: string | null;
  active: boolean;
  /** ISO-8601 timestamp string */
  updated_at: string;
};

export type WebinarDateRecord = {
  id: string;
  series_id: string | null;
  room_slug: string;
  kind: "extra" | "cancelled";
  /** "YYYY-MM-DD" */
  on_date: string;
  /** "HH:MM" or "HH:MM:SS" for extra webinars */
  start_time: string | null;
  duration_minutes: number | null;
  title: string | null;
  note: string | null;
  created_at?: string;
};

export type WebinarOccurrence = {
  kind: "series" | "extra";
  id: string;
  room_slug: string;
  title: string;
  /** Local calendar date "YYYY-MM-DD" in `timezone`. */
  date: string;
  /** Local wall-clock time "HH:MM" in `timezone`. */
  start_time: string;
  duration_minutes: number;
  timezone: string;
  startUtc: Date;
  endUtc: Date;
  note: string | null;
};

export type GenerateRoomIcsInput = {
  roomSlug: string;
  roomLabel: string;
  series: readonly WebinarSeriesRecord[];
  dates: readonly WebinarDateRecord[];
  now?: Date;
  defaultTimezone?: string;
};

const BYDAY_BY_ISO: Record<number, string> = {
  1: "MO",
  2: "TU",
  3: "WE",
  4: "TH",
  5: "FR",
  6: "SA",
  7: "SU",
};

const PLURAL_WEEKDAYS: Record<number, string> = {
  1: "Mondays",
  2: "Tuesdays",
  3: "Wednesdays",
  4: "Thursdays",
  5: "Fridays",
  6: "Saturdays",
  7: "Sundays",
};

const SHORT_WEEKDAY_TO_ISO: Record<string, number> = {
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
  Sun: 7,
};

const UTF8_ENCODER = new TextEncoder();

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function pad4(n: number): string {
  return String(n).padStart(4, "0");
}

export function parseDateParts(dateStr: string): { year: number; month: number; day: number } {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!m) throw new Error(`Invalid date string: ${dateStr}`);
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    throw new Error(`Invalid calendar date: ${dateStr}`);
  }
  return { year, month, day };
}

export function parseTimeParts(timeStr: string): { hour: number; minute: number; second: number } {
  const m = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(timeStr.trim());
  if (!m) throw new Error(`Invalid time string: ${timeStr}`);
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  const second = m[3] ? Number(m[3]) : 0;
  if (hour > 23 || minute > 59 || second > 59) {
    throw new Error(`Time out of range: ${timeStr}`);
  }
  return { hour, minute, second };
}

export function formatDateStr(year: number, month: number, day: number): string {
  return `${pad4(year)}-${pad2(month)}-${pad2(day)}`;
}

/** Add whole calendar days to a YYYY-MM-DD date string (pure Gregorian calendar math). */
export function addCalendarDays(dateStr: string, days: number): string {
  const { year, month, day } = parseDateParts(dateStr);
  const d = new Date(Date.UTC(year, month - 1, day + days));
  return formatDateStr(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

/** ISO weekday for a YYYY-MM-DD date string: 1 = Monday .. 7 = Sunday. */
export function isoWeekdayOfDate(dateStr: string): number {
  const { year, month, day } = parseDateParts(dateStr);
  const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return dow === 0 ? 7 : dow;
}

const tzFormatters = new Map<string, Intl.DateTimeFormat>();

function getTzFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = tzFormatters.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    tzFormatters.set(timeZone, fmt);
  }
  return fmt;
}

export type LocalDateTimeParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  /** ISO weekday 1 = Monday .. 7 = Sunday */
  weekday: number;
};

/** Break a UTC Date into local wall-clock parts in the given IANA timeZone. */
export function utcToLocalParts(date: Date, timeZone: string): LocalDateTimeParts {
  const parts = getTzFormatter(timeZone).formatToParts(date);
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let second = 0;
  let weekday = 1;
  for (const p of parts) {
    if (p.type === "year") year = Number(p.value);
    else if (p.type === "month") month = Number(p.value);
    else if (p.type === "day") day = Number(p.value);
    else if (p.type === "hour") hour = Number(p.value) % 24;
    else if (p.type === "minute") minute = Number(p.value);
    else if (p.type === "second") second = Number(p.value);
    else if (p.type === "weekday") weekday = SHORT_WEEKDAY_TO_ISO[p.value] ?? 1;
  }
  return { year, month, day, hour, minute, second, weekday };
}

/**
 * Convert a local wall-clock date + time in an IANA timezone to the exact UTC Date,
 * correctly respecting DST transitions (e.g. America/Chicago CST <-> CDT).
 */
export function localWallTimeToUtc(dateStr: string, timeStr: string, timeZone: string): Date {
  const { year, month, day } = parseDateParts(dateStr);
  const { hour, minute, second } = parseTimeParts(timeStr);
  const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute, second);

  const offsetAt = (probeMs: number): number => {
    const p = utcToLocalParts(new Date(probeMs), timeZone);
    const localAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    return probeMs - localAsUtc;
  };

  const firstOffset = offsetAt(targetAsUtc);
  const candidate1 = targetAsUtc + firstOffset;
  const secondOffset = offsetAt(candidate1);
  if (secondOffset === firstOffset) {
    return new Date(candidate1);
  }
  const candidate2 = targetAsUtc + secondOffset;
  // Verify candidate2 maps back to the target wall clock; if spring-forward gap, keep candidate1.
  const check = utcToLocalParts(new Date(candidate2), timeZone);
  if (
    check.year === year &&
    check.month === month &&
    check.day === day &&
    check.hour === hour &&
    check.minute === minute &&
    check.second === second
  ) {
    return new Date(candidate2);
  }
  return new Date(candidate1);
}

/** RFC 5545 §3.3.11 text escaping: backslash, semicolon, comma, and newlines. */
export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\r\n|\r|\n/g, "\\n")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,");
}

/**
 * RFC 5545 §3.1 line folding at 75 UTF-8 octets.
 * Never splits a multi-byte UTF-8 sequence or UTF-16 surrogate pair.
 */
export function foldIcsLine(line: string, maxOctets = 75): string {
  if (UTF8_ENCODER.encode(line).length <= maxOctets) return line;
  const out: string[] = [];
  let current = "";
  let currentBytes = 0;

  for (const ch of line) {
    const chBytes = UTF8_ENCODER.encode(ch).length;
    if (currentBytes > 0 && currentBytes + chBytes > maxOctets) {
      out.push(current);
      current = " " + ch;
      currentBytes = 1 + chBytes;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current.length > 0) out.push(current);
  return out.join("\r\n");
}

function formatIcsLocal(dateStr: string, timeStr: string): string {
  const { year, month, day } = parseDateParts(dateStr);
  const { hour, minute, second } = parseTimeParts(timeStr);
  return `${pad4(year)}${pad2(month)}${pad2(day)}T${pad2(hour)}${pad2(minute)}${pad2(second)}`;
}

function formatIcsLocalFromParts(p: LocalDateTimeParts): string {
  return `${pad4(p.year)}${pad2(p.month)}${pad2(p.day)}T${pad2(p.hour)}${pad2(p.minute)}${pad2(p.second)}`;
}

function formatIcsUtc(date: Date): string {
  return (
    `${pad4(date.getUTCFullYear())}${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}` +
    `T${pad2(date.getUTCHours())}${pad2(date.getUTCMinutes())}${pad2(date.getUTCSeconds())}Z`
  );
}

/** Canonical RFC 5545 VTIMEZONE blocks for US timezones and UTC. */
const VTIMEZONE_LINES: Record<string, readonly string[]> = {
  "America/Chicago": [
    "BEGIN:VTIMEZONE",
    "TZID:America/Chicago",
    "X-LIC-LOCATION:America/Chicago",
    "BEGIN:DAYLIGHT",
    "TZOFFSETFROM:-0600",
    "TZOFFSETTO:-0500",
    "TZNAME:CDT",
    "DTSTART:19700308T020000",
    "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU",
    "END:DAYLIGHT",
    "BEGIN:STANDARD",
    "TZOFFSETFROM:-0500",
    "TZOFFSETTO:-0600",
    "TZNAME:CST",
    "DTSTART:19701101T020000",
    "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU",
    "END:STANDARD",
    "END:VTIMEZONE",
  ],
  "America/New_York": [
    "BEGIN:VTIMEZONE",
    "TZID:America/New_York",
    "X-LIC-LOCATION:America/New_York",
    "BEGIN:DAYLIGHT",
    "TZOFFSETFROM:-0500",
    "TZOFFSETTO:-0400",
    "TZNAME:EDT",
    "DTSTART:19700308T020000",
    "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU",
    "END:DAYLIGHT",
    "BEGIN:STANDARD",
    "TZOFFSETFROM:-0400",
    "TZOFFSETTO:-0500",
    "TZNAME:EST",
    "DTSTART:19701101T020000",
    "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU",
    "END:STANDARD",
    "END:VTIMEZONE",
  ],
  "America/Denver": [
    "BEGIN:VTIMEZONE",
    "TZID:America/Denver",
    "X-LIC-LOCATION:America/Denver",
    "BEGIN:DAYLIGHT",
    "TZOFFSETFROM:-0700",
    "TZOFFSETTO:-0600",
    "TZNAME:MDT",
    "DTSTART:19700308T020000",
    "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU",
    "END:DAYLIGHT",
    "BEGIN:STANDARD",
    "TZOFFSETFROM:-0600",
    "TZOFFSETTO:-0700",
    "TZNAME:MST",
    "DTSTART:19701101T020000",
    "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU",
    "END:STANDARD",
    "END:VTIMEZONE",
  ],
  "America/Los_Angeles": [
    "BEGIN:VTIMEZONE",
    "TZID:America/Los_Angeles",
    "X-LIC-LOCATION:America/Los_Angeles",
    "BEGIN:DAYLIGHT",
    "TZOFFSETFROM:-0800",
    "TZOFFSETTO:-0700",
    "TZNAME:PDT",
    "DTSTART:19700308T020000",
    "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU",
    "END:DAYLIGHT",
    "BEGIN:STANDARD",
    "TZOFFSETFROM:-0700",
    "TZOFFSETTO:-0800",
    "TZNAME:PST",
    "DTSTART:19701101T020000",
    "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU",
    "END:STANDARD",
    "END:VTIMEZONE",
  ],
  "America/Phoenix": [
    "BEGIN:VTIMEZONE",
    "TZID:America/Phoenix",
    "X-LIC-LOCATION:America/Phoenix",
    "BEGIN:STANDARD",
    "TZOFFSETFROM:-0700",
    "TZOFFSETTO:-0700",
    "TZNAME:MST",
    "DTSTART:19700101T000000",
    "END:STANDARD",
    "END:VTIMEZONE",
  ],
  UTC: [
    "BEGIN:VTIMEZONE",
    "TZID:UTC",
    "BEGIN:STANDARD",
    "TZOFFSETFROM:+0000",
    "TZOFFSETTO:+0000",
    "TZNAME:UTC",
    "DTSTART:19700101T000000",
    "END:STANDARD",
    "END:VTIMEZONE",
  ],
};

function formatOffsetHhMm(offsetMinutesEast: number): string {
  const sign = offsetMinutesEast >= 0 ? "+" : "-";
  const abs = Math.abs(Math.round(offsetMinutesEast));
  return `${sign}${pad2(Math.floor(abs / 60))}${pad2(abs % 60)}`;
}

/** Return RFC 5545 VTIMEZONE lines for a given IANA timezone. */
export function vtimezoneBlock(timeZone: string): string[] {
  const known = VTIMEZONE_LINES[timeZone];
  if (known) return [...known];
  // Fallback for any other valid IANA zone: compute standard offset on Jan 15.
  const probe = new Date(Date.UTC(2026, 0, 15, 12, 0, 0));
  const local = utcToLocalParts(probe, timeZone);
  const localAsUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second);
  const offsetEastMin = Math.round((localAsUtc - probe.getTime()) / 60_000);
  const offsetStr = formatOffsetHhMm(offsetEastMin);
  return [
    "BEGIN:VTIMEZONE",
    `TZID:${timeZone}`,
    "BEGIN:STANDARD",
    `TZOFFSETFROM:${offsetStr}`,
    `TZOFFSETTO:${offsetStr}`,
    "DTSTART:19700101T000000",
    "END:STANDARD",
    "END:VTIMEZONE",
  ];
}

function normalizeWeekdays(weekdays: readonly number[]): number[] {
  const unique = new Set<number>();
  for (const w of weekdays) {
    if (Number.isInteger(w) && w >= 1 && w <= 7) unique.add(w);
  }
  return [...unique].sort((a, b) => a - b);
}

/** Find the first calendar date >= startsOn whose ISO weekday is in `weekdays`. */
function firstMatchingDate(startsOn: string, weekdays: readonly number[]): string | null {
  if (weekdays.length === 0) return null;
  for (let offset = 0; offset < 7; offset++) {
    const candidate = addCalendarDays(startsOn, offset);
    if (weekdays.includes(isoWeekdayOfDate(candidate))) return candidate;
  }
  return null;
}

function sequenceFromIso(iso: string | undefined): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
}

/**
 * Resolve the calendar display name for a room:
 * - When the room has one or more active series and they all share the same trimmed title,
 *   return that title (no " webinars" suffix).
 * - Otherwise (multiple distinct active series titles, or only one-off dates / no active series),
 *   fall back to `<roomLabel> webinars`.
 */
export function roomCalendarDisplayName(input: {
  roomSlug?: string;
  roomLabel: string;
  series: readonly Pick<WebinarSeriesRecord, "title" | "active" | "room_slug">[];
}): string {
  const titles = new Set<string>();
  for (const s of input.series) {
    if (!s.active) continue;
    if (input.roomSlug && s.room_slug !== input.roomSlug) continue;
    const trimmed = s.title.trim();
    if (trimmed) titles.add(trimmed);
  }
  if (titles.size === 1) {
    return [...titles][0];
  }
  return `${input.roomLabel} webinars`;
}

/**
 * Generate a complete RFC 5545 iCalendar (.ics) string for one room, or null when the
 * room has nothing scheduled (no active series and no upcoming one-off webinars).
 */
export function generateRoomIcs(input: GenerateRoomIcsInput): string | null {
  const now = input.now ?? new Date();
  const defaultTimezone = input.defaultTimezone ?? DEFAULT_WEBINAR_TIMEZONE;
  const dtstamp = formatIcsUtc(now);
  const roomUrl = `${CANONICAL_CHAT_ORIGIN}/chat?room=${encodeURIComponent(input.roomSlug)}`;
  const descriptionText = `Opens in Rob Booker Chat. Sign in to watch.\n${roomUrl}`;

  const cancelledBySeries = new Map<string, string[]>();
  const upcomingExtras: WebinarDateRecord[] = [];

  for (const row of input.dates) {
    if (row.room_slug !== input.roomSlug) continue;
    if (row.kind === "cancelled" && row.series_id) {
      const list = cancelledBySeries.get(row.series_id) ?? [];
      list.push(row.on_date);
      cancelledBySeries.set(row.series_id, list);
    } else if (
      row.kind === "extra" &&
      row.title &&
      row.start_time &&
      typeof row.duration_minutes === "number"
    ) {
      const startUtc = localWallTimeToUtc(row.on_date, row.start_time, defaultTimezone);
      const endUtc = new Date(startUtc.getTime() + row.duration_minutes * 60_000);
      if (endUtc.getTime() >= now.getTime()) {
        upcomingExtras.push(row);
      }
    }
  }

  upcomingExtras.sort((a, b) => {
    const cmp = a.on_date.localeCompare(b.on_date);
    if (cmp !== 0) return cmp;
    const tCmp = (a.start_time ?? "").localeCompare(b.start_time ?? "");
    if (tCmp !== 0) return tCmp;
    return a.id.localeCompare(b.id);
  });

  const activeSeries = input.series
    .filter((s) => s.room_slug === input.roomSlug && s.active)
    .slice()
    .sort((a, b) => a.starts_on.localeCompare(b.starts_on) || a.id.localeCompare(b.id));

  const eventBlocks: string[][] = [];
  const usedTimezones = new Set<string>();

  for (const s of activeSeries) {
    const weekdays = normalizeWeekdays(s.weekdays);
    const firstDate = firstMatchingDate(s.starts_on, weekdays);
    if (!firstDate) continue;
    if (s.ends_on && firstDate > s.ends_on) continue;

    const tz = s.timezone || defaultTimezone;
    usedTimezones.add(tz);

    const startUtc = localWallTimeToUtc(firstDate, s.start_time, tz);
    const endUtc = new Date(startUtc.getTime() + s.duration_minutes * 60_000);
    const endLocal = utcToLocalParts(endUtc, tz);

    const byday = weekdays.map((w) => BYDAY_BY_ISO[w]).join(",");
    let rrule = `FREQ=WEEKLY;BYDAY=${byday}`;
    if (s.ends_on) {
      const untilUtc = localWallTimeToUtc(s.ends_on, "23:59:59", tz);
      rrule += `;UNTIL=${formatIcsUtc(untilUtc)}`;
    }

    const cancelledDates = [...new Set(cancelledBySeries.get(s.id) ?? [])]
      .filter((d) => d >= firstDate && (!s.ends_on || d <= s.ends_on))
      .sort();

    const lines: string[] = [
      "BEGIN:VEVENT",
      `UID:series-${s.id}@chat.robbooker.com`,
      `DTSTAMP:${dtstamp}`,
      `SEQUENCE:${sequenceFromIso(s.updated_at)}`,
      `DTSTART;TZID=${tz}:${formatIcsLocal(firstDate, s.start_time)}`,
      `DTEND;TZID=${tz}:${formatIcsLocalFromParts(endLocal)}`,
      `RRULE:${rrule}`,
    ];

    for (const exDate of cancelledDates) {
      lines.push(`EXDATE;TZID=${tz}:${formatIcsLocal(exDate, s.start_time)}`);
    }

    lines.push(
      `SUMMARY:${escapeIcsText(s.title)}`,
      `URL:${roomUrl}`,
      `DESCRIPTION:${escapeIcsText(descriptionText)}`,
      "BEGIN:VALARM",
      "TRIGGER:-PT10M",
      "ACTION:DISPLAY",
      `DESCRIPTION:${escapeIcsText(s.title)}`,
      "END:VALARM",
      "END:VEVENT",
    );

    eventBlocks.push(lines);
  }

  for (const extra of upcomingExtras) {
    const tz = defaultTimezone;
    usedTimezones.add(tz);
    const startUtc = localWallTimeToUtc(extra.on_date, extra.start_time!, tz);
    const endUtc = new Date(startUtc.getTime() + extra.duration_minutes! * 60_000);
    const endLocal = utcToLocalParts(endUtc, tz);

    const lines: string[] = [
      "BEGIN:VEVENT",
      `UID:extra-${extra.id}@chat.robbooker.com`,
      `DTSTAMP:${dtstamp}`,
      `SEQUENCE:${sequenceFromIso(extra.created_at)}`,
      `DTSTART;TZID=${tz}:${formatIcsLocal(extra.on_date, extra.start_time!)}`,
      `DTEND;TZID=${tz}:${formatIcsLocalFromParts(endLocal)}`,
      `SUMMARY:${escapeIcsText(extra.title!)}`,
      `URL:${roomUrl}`,
      `DESCRIPTION:${escapeIcsText(descriptionText)}`,
      "BEGIN:VALARM",
      "TRIGGER:-PT10M",
      "ACTION:DISPLAY",
      `DESCRIPTION:${escapeIcsText(extra.title!)}`,
      "END:VALARM",
      "END:VEVENT",
    ];
    eventBlocks.push(lines);
  }

  if (eventBlocks.length === 0) return null;

  const calendarName = roomCalendarDisplayName({
    roomSlug: input.roomSlug,
    roomLabel: input.roomLabel,
    series: activeSeries,
  });

  const rawLines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Rob Booker Chat//Webinar Calendar//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeIcsText(calendarName)}`,
    "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
    "X-PUBLISHED-TTL:PT1H",
  ];

  for (const tz of [...usedTimezones].sort()) {
    rawLines.push(...vtimezoneBlock(tz));
  }

  for (const block of eventBlocks) {
    rawLines.push(...block);
  }

  rawLines.push("END:VCALENDAR");

  return rawLines.map((line) => foldIcsLine(line)).join("\r\n") + "\r\n";
}

/**
 * List the next N upcoming webinar occurrences for a room (applying active series,
 * starts_on/ends_on bounds, cancelled dates, and extra one-off webinars) in chronological order.
 */
export function listNextOccurrences(input: {
  roomSlug?: string;
  series: readonly WebinarSeriesRecord[];
  dates: readonly WebinarDateRecord[];
  now: Date;
  count: number;
  horizonDays?: number;
  defaultTimezone?: string;
}): WebinarOccurrence[] {
  const { series, dates, now, count } = input;
  if (count <= 0) return [];
  const horizonDays = input.horizonDays ?? 400;
  const defaultTimezone = input.defaultTimezone ?? DEFAULT_WEBINAR_TIMEZONE;

  const cancelledSet = new Set<string>();
  const candidates: WebinarOccurrence[] = [];

  for (const row of dates) {
    if (input.roomSlug && row.room_slug !== input.roomSlug) continue;
    if (row.kind === "cancelled" && row.series_id) {
      cancelledSet.add(`${row.series_id}:${row.on_date}`);
    } else if (
      row.kind === "extra" &&
      row.title &&
      row.start_time &&
      typeof row.duration_minutes === "number"
    ) {
      const tz = defaultTimezone;
      const startUtc = localWallTimeToUtc(row.on_date, row.start_time, tz);
      if (startUtc.getTime() < now.getTime()) continue;
      const endUtc = new Date(startUtc.getTime() + row.duration_minutes * 60_000);
      const { hour, minute } = parseTimeParts(row.start_time);
      candidates.push({
        kind: "extra",
        id: row.id,
        room_slug: row.room_slug,
        title: row.title,
        date: row.on_date,
        start_time: `${pad2(hour)}:${pad2(minute)}`,
        duration_minutes: row.duration_minutes,
        timezone: tz,
        startUtc,
        endUtc,
        note: row.note ?? null,
      });
    }
  }

  for (const s of series) {
    if (input.roomSlug && s.room_slug !== input.roomSlug) continue;
    if (!s.active) continue;
    const weekdays = normalizeWeekdays(s.weekdays);
    if (weekdays.length === 0) continue;

    const tz = s.timezone || defaultTimezone;
    const nowLocal = utcToLocalParts(now, tz);
    const todayStr = formatDateStr(nowLocal.year, nowLocal.month, nowLocal.day);
    const startScan = s.starts_on > todayStr ? s.starts_on : todayStr;
    const maxScanDate = addCalendarDays(startScan, horizonDays);
    const endScan = s.ends_on && s.ends_on < maxScanDate ? s.ends_on : maxScanDate;

    if (startScan > endScan) continue;

    const { hour, minute } = parseTimeParts(s.start_time);
    const hhmm = `${pad2(hour)}:${pad2(minute)}`;
    let found = 0;

    for (let dayOffset = 0; dayOffset <= horizonDays && found < count; dayOffset++) {
      const dateStr = addCalendarDays(startScan, dayOffset);
      if (dateStr > endScan) break;
      if (!weekdays.includes(isoWeekdayOfDate(dateStr))) continue;
      if (cancelledSet.has(`${s.id}:${dateStr}`)) continue;

      const startUtc = localWallTimeToUtc(dateStr, s.start_time, tz);
      if (startUtc.getTime() < now.getTime()) continue;

      const endUtc = new Date(startUtc.getTime() + s.duration_minutes * 60_000);
      candidates.push({
        kind: "series",
        id: s.id,
        room_slug: s.room_slug,
        title: s.title,
        date: dateStr,
        start_time: hhmm,
        duration_minutes: s.duration_minutes,
        timezone: tz,
        startUtc,
        endUtc,
        note: null,
      });
      found++;
    }
  }

  candidates.sort(
    (a, b) =>
      a.startUtc.getTime() - b.startUtc.getTime() ||
      a.title.localeCompare(b.title) ||
      a.id.localeCompare(b.id),
  );

  return candidates.slice(0, count);
}

/** Format "07:15:00" or "07:15" as "7:15 AM". */
export function formatTime12h(timeStr: string): string {
  const { hour, minute } = parseTimeParts(timeStr);
  const period = hour >= 12 ? "PM" : "AM";
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${h12}:${pad2(minute)} ${period}`;
}

/** Format ISO weekdays [1, 2, 3] as "Mondays, Tuesdays and Wednesdays". */
export function formatWeekdaysPlain(weekdays: readonly number[]): string {
  const sorted = normalizeWeekdays(weekdays);
  if (sorted.length === 0) return "";
  if (sorted.length === 7) return "Every day";
  const names = sorted.map((d) => PLURAL_WEEKDAYS[d]);
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** Format a series schedule in plain English, e.g. "Mondays, Tuesdays and Wednesdays at 7:15 AM Central". */
export function formatSeriesSchedulePlain(series: Pick<WebinarSeriesRecord, "weekdays" | "start_time">): string {
  const days = formatWeekdaysPlain(series.weekdays);
  const time = formatTime12h(series.start_time);
  return `${days} at ${time} Central`;
}

const shortZoneFmtCache = new Map<string, Intl.DateTimeFormat>();
const TIME_ZONE_SHAPE_RE = /^(UTC|[A-Za-z][A-Za-z0-9_+-]*\/[A-Za-z0-9_+/-]+)$/;

/** Defensive IANA time zone check (never throws; returns null when unsupported in this engine). */
export function safeWebinarTimeZone(timeZone?: string | null): string | null {
  if (typeof timeZone !== "string" || timeZone.length < 1 || timeZone.length > 64) return null;
  if (!TIME_ZONE_SHAPE_RE.test(timeZone)) return null;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return timeZone;
  } catch {
    return null;
  }
}

/** Short time zone abbreviation for display in a given IANA zone (e.g. "EST", "PST", "GMT", "UTC"). */
export function formatShortZoneLabel(timeZone: string, date: Date = new Date()): string {
  try {
    let fmt = shortZoneFmtCache.get(timeZone);
    if (!fmt) {
      fmt = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "short" });
      if (shortZoneFmtCache.size > 200) shortZoneFmtCache.clear();
      shortZoneFmtCache.set(timeZone, fmt);
    }
    const tz = fmt.formatToParts(date).find((p) => p.type === "timeZoneName")?.value?.trim();
    if (tz) return tz;
  } catch {
    // Fall back to the zone string itself.
  }
  return timeZone;
}

/**
 * Format a series schedule in the member's saved time zone, or in Central time when none is saved
 * (or unsupported in this runtime). Shifts weekdays as well when the time crosses midnight.
 */
export function formatSeriesScheduleInZone(
  series: Pick<WebinarSeriesRecord, "weekdays" | "start_time"> & { timezone?: string },
  timeZone?: string | null,
  now: Date = new Date(),
  zoneLabelOverride?: string | null,
): string {
  const safeTz = safeWebinarTimeZone(timeZone);
  if (!safeTz) return formatSeriesSchedulePlain(series);
  const sorted = normalizeWeekdays(series.weekdays);
  if (sorted.length === 0) return formatSeriesSchedulePlain(series);
  const sourceTz = series.timezone || DEFAULT_WEBINAR_TIMEZONE;
  const nowLocal = utcToLocalParts(now, sourceTz);
  const todayStr = formatDateStr(nowLocal.year, nowLocal.month, nowLocal.day);
  const targetWeekdays: number[] = [];
  let refUtc: Date | null = null;
  let targetTimeStr = series.start_time;
  for (const weekday of sorted) {
    const delta = ((weekday - nowLocal.weekday) % 7 + 7) % 7;
    const refDate = addCalendarDays(todayStr, delta);
    const utc = localWallTimeToUtc(refDate, series.start_time, sourceTz);
    const converted = utcToLocalParts(utc, safeTz);
    targetWeekdays.push(converted.weekday);
    if (!refUtc) {
      refUtc = utc;
      targetTimeStr = `${pad2(converted.hour)}:${pad2(converted.minute)}`;
    }
  }
  const days = formatWeekdaysPlain(targetWeekdays);
  const time = formatTime12h(targetTimeStr);
  const shortZone = zoneLabelOverride || formatShortZoneLabel(safeTz, refUtc ?? now);
  return `${days} at ${time} ${shortZone}`;
}

const CENTRAL_DATE_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: DEFAULT_WEBINAR_TIMEZONE,
  weekday: "short",
  month: "short",
  day: "numeric",
});

const CENTRAL_DATE_YEAR_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: DEFAULT_WEBINAR_TIMEZONE,
  weekday: "short",
  month: "short",
  day: "numeric",
  year: "numeric",
});

const CENTRAL_TIME_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: DEFAULT_WEBINAR_TIMEZONE,
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

/**
 * Format an occurrence strictly in US Central time with the words "Central time"
 * (never converted to the viewer's browser timezone).
 */
export function formatOccurrenceCentral(
  occ: Pick<WebinarOccurrence, "startUtc">,
  now: Date = new Date(),
): string {
  const nowYear = utcToLocalParts(now, DEFAULT_WEBINAR_TIMEZONE).year;
  const occYear = utcToLocalParts(occ.startUtc, DEFAULT_WEBINAR_TIMEZONE).year;
  const datePart = (occYear !== nowYear ? CENTRAL_DATE_YEAR_FMT : CENTRAL_DATE_FMT).format(occ.startUtc);
  const timePart = CENTRAL_TIME_FMT.format(occ.startUtc);
  return `${datePart} at ${timePart} Central time`;
}

const zoneOccFormatters = new Map<
  string,
  { date: Intl.DateTimeFormat; dateYear: Intl.DateTimeFormat; time: Intl.DateTimeFormat }
>();

function getZoneOccFormatters(timeZone: string) {
  let entry = zoneOccFormatters.get(timeZone);
  if (!entry) {
    entry = {
      date: new Intl.DateTimeFormat("en-US", {
        timeZone,
        weekday: "short",
        month: "short",
        day: "numeric",
      }),
      dateYear: new Intl.DateTimeFormat("en-US", {
        timeZone,
        weekday: "short",
        month: "short",
        day: "numeric",
        year: "numeric",
      }),
      time: new Intl.DateTimeFormat("en-US", {
        timeZone,
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
      }),
    };
    if (zoneOccFormatters.size > 100) zoneOccFormatters.clear();
    zoneOccFormatters.set(timeZone, entry);
  }
  return entry;
}

/**
 * Format an occurrence in the member's saved time zone with its short name (e.g. "EST"),
 * or strictly in Central time when no saved time zone is provided.
 */
export function formatOccurrenceInZone(
  occ: Pick<WebinarOccurrence, "startUtc">,
  now: Date = new Date(),
  timeZone?: string | null,
): string {
  const safeTz = safeWebinarTimeZone(timeZone);
  if (!safeTz) return formatOccurrenceCentral(occ, now);
  const nowYear = utcToLocalParts(now, safeTz).year;
  const occYear = utcToLocalParts(occ.startUtc, safeTz).year;
  const fmt = getZoneOccFormatters(safeTz);
  const datePart = (occYear !== nowYear ? fmt.dateYear : fmt.date).format(occ.startUtc);
  const timePart = fmt.time.format(occ.startUtc).replace(/[\u202f\u00a0]/g, " ");
  const shortZone = formatShortZoneLabel(safeTz, occ.startUtc);
  return `${datePart} at ${timePart} ${shortZone}`;
}

/** Build the three member subscription/download URLs for a room slug. */
export function roomCalendarLinks(roomSlug: string) {
  const encodedSlug = encodeURIComponent(roomSlug);
  const webcalUrl = `${CANONICAL_WEBCAL_ORIGIN}/calendar/${encodedSlug}.ics`;
  const httpsUrl = `${CANONICAL_CHAT_ORIGIN}/calendar/${encodedSlug}.ics`;
  const googleUrl = `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(webcalUrl)}`;
  return { webcalUrl, googleUrl, httpsUrl };
}
