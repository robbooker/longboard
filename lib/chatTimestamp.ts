// Building a formatter is far slower than using one, and every row formats its time on render
// (a long DM has 1,000+ rows), so each format is built once. Same output as toLocale*String.
const formats = new Map<string, Intl.DateTimeFormat>();
const format = (locale: string | undefined, options: Intl.DateTimeFormatOptions) => {
  const key = `${locale}|${JSON.stringify(options)}`;
  let formatter = formats.get(key);
  if (!formatter) {
    if (formats.size > 200) formats.clear();
    formats.set(key, (formatter = new Intl.DateTimeFormat(locale, options)));
  }
  return formatter;
};

function safeTimeZone(timeZone: string | null | undefined): string | undefined {
  if (!timeZone) return undefined;
  try {
    format("en-US", { timeZone, year: "numeric" });
    return timeZone;
  } catch {
    return undefined;
  }
}

function ymdInZone(date: Date, timeZone: string): { year: number; month: number; day: number } {
  const parts = format("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  let year = 0,
    month = 0,
    day = 0;
  for (const part of parts) {
    if (part.type === "year") year = Number(part.value);
    else if (part.type === "month") month = Number(part.value);
    else if (part.type === "day") day = Number(part.value);
  }
  return { year, month, day };
}

function dayDiff(date: Date, now: Date, timeZone?: string): { days: number; sameYear: boolean; year: number } {
  if (timeZone) {
    const d = ymdInZone(date, timeZone);
    const n = ymdInZone(now, timeZone);
    const days = Math.round(
      (Date.UTC(n.year, n.month - 1, n.day) - Date.UTC(d.year, d.month - 1, d.day)) / 86_400_000,
    );
    return { days, sameYear: d.year === n.year, year: d.year };
  }
  const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return {
    days: Math.round((dayStart(now) - dayStart(date)) / 86_400_000),
    sameYear: date.getFullYear() === now.getFullYear(),
    year: date.getFullYear(),
  };
}

/**
 * Compact chat timestamp in the viewer's local timezone (or saved IANA `timeZone` when given),
 * the way people write times:
 * "14:05" today, "Yesterday 14:05", "Oct 12, 14:05" this year, "Oct 12, 2025" before that.
 * #419: `withDate` always gives the date and the time, for a row that is read on its own (a Gainers
 * alert): "Oct 14, 14:05", today included, and "Oct 12, 2025, 14:05" in an earlier year.
 */
export function chatTimestamp(
  iso: string,
  now: Date = new Date(),
  options: { withDate?: boolean; timeZone?: string | null } = {},
): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Unknown date";
  const tz = safeTimeZone(options.timeZone);
  const time = format(
    "en-GB",
    tz ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: tz } : { hour: "2-digit", minute: "2-digit", hourCycle: "h23" },
  ).format(date);
  const { days, sameYear, year } = dayDiff(date, now, tz);
  if (options.withDate) {
    const day = format(
      "en-US",
      tz ? { month: "short", day: "numeric", timeZone: tz } : { month: "short", day: "numeric" },
    ).format(date);
    return sameYear ? `${day}, ${time}` : `${day}, ${year}, ${time}`;
  }
  if (days === 0) return time;
  if (days === 1) return `Yesterday ${time}`;
  const day = format(
    "en-US",
    tz ? { month: "short", day: "numeric", timeZone: tz } : { month: "short", day: "numeric" },
  ).format(date);
  return sameYear ? `${day}, ${time}` : `${day}, ${year}`;
}

/** Full local date, year and timezone for hover and assistive context. */
export function chatTimestampTitle(iso: string, timeZone?: string | null): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Unknown date";
  const tz = safeTimeZone(timeZone);
  return format(
    undefined,
    tz ? { dateStyle: "full", timeStyle: "long", timeZone: tz } : { dateStyle: "full", timeStyle: "long" },
  ).format(date);
}

/** Day divider label in the viewer's timezone: "Today", "Yesterday", "Mon, Oct 12", "Oct 12, 2025". */
export function chatDayLabel(iso: string, now: Date = new Date(), timeZone?: string | null): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const tz = safeTimeZone(timeZone);
  const { days, sameYear } = dayDiff(date, now, tz);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  if (!sameYear)
    return format(
      "en-US",
      tz ? { month: "short", day: "numeric", year: "numeric", timeZone: tz } : { month: "short", day: "numeric", year: "numeric" },
    ).format(date);
  return format(
    "en-US",
    tz ? { weekday: "short", month: "short", day: "numeric", timeZone: tz } : { weekday: "short", month: "short", day: "numeric" },
  ).format(date);
}

const sameDay = (a: Date, b: Date, timeZone?: string) => {
  if (timeZone) {
    const x = ymdInZone(a, timeZone);
    const y = ymdInZone(b, timeZone);
    return x.year === y.year && x.month === y.month && x.day === y.day;
  }
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
};

export type Groupable = {
  created_at: string;
  member_id?: string | null;
  guest_id?: string | null;
  bot_slug?: string | null;
  author_label?: string;
  /** #450: an agent's post groups only with that agent's posts, never its owner's. */
  agent?: { id: string } | null;
};
/**
 * Where a message sits in the list: a day divider before it when the day changes, and whether it
 * continues the previous person's group (same author, same day, within 5 minutes).
 */
export function chatMessagePlacement(
  previous: Groupable | undefined,
  message: Groupable,
  options: { breakGroup?: boolean; timeZone?: string | null } = {},
): { day: string | null; continued: boolean } {
  const at = new Date(message.created_at);
  const before = previous ? new Date(previous.created_at) : null;
  const tz = safeTimeZone(options.timeZone);
  const newDay = !before || Number.isNaN(before.getTime()) || !sameDay(before, at, tz);
  const author = (m: Groupable) =>
    `${m.bot_slug ?? ""}:${m.agent ? `agent:${m.agent.id}` : (m.member_id ?? m.guest_id ?? m.author_label ?? "")}`;
  const continued =
    !!previous &&
    !newDay &&
    !options.breakGroup &&
    author(previous) === author(message) &&
    at.getTime() - before!.getTime() >= 0 &&
    at.getTime() - before!.getTime() <= 5 * 60_000;
  return { day: newDay ? chatDayLabel(message.created_at, undefined, tz) : null, continued };
}

/** How long ago a thread's last reply came: "just now", "3 min ago", "2 hr ago", "3 days ago", then the date. */
export function threadReplyAge(iso: string, now = Date.now(), timeZone?: string | null): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "";
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} ${days === 1 ? "day" : "days"} ago`;
  const tz = safeTimeZone(timeZone);
  return format(
    "en-US",
    tz ? { month: "short", day: "numeric", timeZone: tz } : { month: "short", day: "numeric" },
  ).format(new Date(at));
}
