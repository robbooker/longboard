// The watchdog's rules and words, with no database or network, so every part is tested on its own.
// The server side is lib/opsWatchdogServer.ts; the cron is app/api/cron/watchdog/route.ts.
//
// Each signal is read as ok, bad or unknown (cannot tell right now: nothing is said and nothing
// changes). One message when a problem starts, one reminder per interval while it lasts, one
// "back to normal" message when it clears. The state lives in public.ops_watchdog_alerts.
import { US_MARKET_CALENDAR_LAST_DAY, isUsMarketEarlyClose, isUsMarketHoliday, usMarketCalendarCovers } from "@/lib/marketCalendar";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * No new Gainers alert for this long, with the market open, is a problem. Measured on production
 * (45 days to 2026-12-25): the longest natural gap in regular hours was 98 minutes, so 60 would
 * have cried wolf three times. The alert's words and the earliest time silence can be judged
 * (this long after the 9:30 AM open) both follow from this number.
 */
export const GAINERS_QUIET_MINUTES = 120;
export const GAINERS_REMIND_MS = HOUR;
export const CRON_REMIND_MS = 24 * HOUR;
/** Unmatched Stripe purchases older than this are never announced (a first run does not dig up history). */
export const STRIPE_LOOKBACK_MS = 48 * HOUR;
export const STRIPE_SIGNAL = "stripe-unmatched";
export const GAINERS_SIGNAL = "gainers-quiet";
export const CALENDAR_SIGNAL = "calendar-ending";
/** Fewer days than this left on the market calendar: say so, once. */
export const CALENDAR_WARN_DAYS = 45;
/** A failed run of a job with a retry is not reported until this long after it (the retry is an hour later). */
export const RETRY_WAIT_MS = 75 * MINUTE;

const OPEN_MINUTE = 9 * 60 + 30;
const CLOSE_MINUTE = 16 * 60;
const EARLY_CLOSE_MINUTE = 13 * 60;

function newYorkClock(now: Date): { day: string; weekday: string; minute: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return { day: `${get("year")}-${get("month")}-${get("day")}`, weekday: get("weekday"), minute: Number(get("hour")) * 60 + Number(get("minute")) };
}

/**
 * Whether silence in the Gainers room can be judged right now: a weekday that is not a listed
 * holiday, in a year the calendar covers, at least GAINERS_QUIET_MINUTES after the 9:30 AM open and
 * before the close (4:00 PM New York, 1:00 PM on a listed early close). Anything else: cannot tell.
 */
export function gainersCheckDue(now: Date): boolean {
  const { day, weekday, minute } = newYorkClock(now);
  if (weekday === "Sat" || weekday === "Sun") return false;
  if (!usMarketCalendarCovers(day) || isUsMarketHoliday(day)) return false;
  const close = isUsMarketEarlyClose(day) ? EARLY_CLOSE_MINUTE : CLOSE_MINUTE;
  return minute >= OPEN_MINUTE + GAINERS_QUIET_MINUTES && minute < close;
}

const tidy = (text: string) => text.replace(/[\u202f\u00a0]/g, " ");

/** "Fri, Dec 25, 10:42 AM Central (11:42 AM Eastern)" */
export function centralEastern(at: Date | string): string {
  const date = typeof at === "string" ? new Date(at) : at;
  const central = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(date);
  const eastern = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }).format(date);
  return tidy(`${central} Central (${eastern} Eastern)`);
}

export type Reading =
  | { signal: string; status: "unknown" }
  | { signal: string; status: "ok"; episode: string; recovered: string }
  | { signal: string; status: "bad"; episode: string; started: string; reminder: string; remindEveryMs: number };

/** The Gainers room: the newest alert's time (null: none found) against the clock. */
export function gainersReading(now: Date, latestAlertAt: string | null): Reading {
  const latest = latestAlertAt ? Date.parse(latestAlertAt) : NaN;
  const fresh = Number.isFinite(latest) && now.getTime() - latest < GAINERS_QUIET_MINUTES * MINUTE;
  if (fresh)
    return { signal: GAINERS_SIGNAL, status: "ok", episode: new Date(latest).toISOString(), recovered: `Gainers alerts are back to normal. A new alert came in at ${centralEastern(new Date(latest))}.` };
  if (!gainersCheckDue(now)) return { signal: GAINERS_SIGNAL, status: "unknown" };
  const last = Number.isFinite(latest) ? `The last alert came in at ${centralEastern(new Date(latest))}.` : "No earlier alert was found.";
  return {
    signal: GAINERS_SIGNAL,
    status: "bad",
    episode: Number.isFinite(latest) ? new Date(latest).toISOString() : "none",
    started: `Gainers alerts may have stopped. ${last} Nothing new has arrived for over ${GAINERS_QUIET_MINUTES} minutes while the market is open. Please check that the Telegram relay is running.`,
    reminder: `Reminder: still no new Gainers alerts while the market is open. ${last}`,
    remindEveryMs: GAINERS_REMIND_MS,
  };
}

/**
 * The market calendar (lib/marketCalendar.ts) ends on a fixed day; past it the Gainers alarm cannot
 * tell a holiday from a trading day and stays quiet. One message when fewer than CALENDAR_WARN_DAYS
 * days are left, no reminder, and one more when the calendar has been extended.
 */
export function calendarReading(now: Date, lastDay: string = US_MARKET_CALENDAR_LAST_DAY): Reading {
  const daysLeft = Math.round((Date.parse(`${lastDay}T12:00:00Z`) - Date.parse(`${newYorkClock(now).day}T12:00:00Z`)) / (24 * HOUR));
  const until = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" }).format(new Date(`${lastDay}T12:00:00Z`));
  if (daysLeft >= CALENDAR_WARN_DAYS)
    return { signal: CALENDAR_SIGNAL, status: "ok", episode: lastDay, recovered: `The market holiday calendar has been extended. It now runs through ${until}.` };
  const left = daysLeft > 0 ? `which is ${daysLeft} ${daysLeft === 1 ? "day" : "days"} away` : daysLeft === 0 ? "which is today" : "which has passed";
  const text = `The market holiday calendar runs out on ${until}, ${left}. After that the Gainers alarm stays quiet, because it cannot tell a market holiday from a trading day. Please ask for next year's market holidays to be added.`;
  return { signal: CALENDAR_SIGNAL, status: "bad", episode: lastDay, started: text, reminder: text, remindEveryMs: Number.POSITIVE_INFINITY };
}

export type WatchedJob = {
  job: string;
  name: string;
  maxGapMs: number;
  /** The New York hour of the job's first run when a retry follows an hour later: a failure in that hour waits for the retry. */
  retryAfterHourEt?: number;
};

/** The scheduled jobs that record their runs (lib/opsCronRuns.ts), and how long each may go without one. */
export const WATCHED_JOBS: readonly WatchedJob[] = [
  // Every night.
  { job: "shortscout-sync", name: "The nightly ShortScout member sync", maxGapMs: 27 * HOUR },
  { job: "chat-summary", name: "The nightly chat summary", maxGapMs: 27 * HOUR },
  // Trading days only: Friday evening to Tuesday evening over a long weekend is 96 hours.
  // Its 8:30 PM New York run is tried again at 9:30 PM (app/api/cron/ai-insights/route.ts).
  { job: "ai-insights", name: "The nightly AI Insights write-up", maxGapMs: 100 * HOUR, retryAfterHourEt: 20 },
];

export type CronRunRow = { job: string; last_run_at: string; last_status: string; last_ok_at: string | null };

/** One scheduled job against its run record. No record yet (never ran since this was added): cannot tell. */
export function cronReading(watched: WatchedJob, row: CronRunRow | null | undefined, now: Date): Reading {
  const signal = `cron:${watched.job}`;
  const ranAt = row ? Date.parse(row.last_run_at) : NaN;
  if (!row || !Number.isFinite(ranAt)) return { signal, status: "unknown" };
  const when = centralEastern(new Date(ranAt));
  const lower = watched.name.charAt(0).toLowerCase() + watched.name.slice(1);
  if (row.last_status !== "ok") {
    // The first try of a job with a retry: say nothing until the retry has had its turn. If the
    // retry works the night never alerts; if it fails too, its own failed run is reported at once.
    const firstTry = watched.retryAfterHourEt !== undefined && Math.floor(newYorkClock(new Date(ranAt)).minute / 60) === watched.retryAfterHourEt;
    if (firstTry && now.getTime() - ranAt < RETRY_WAIT_MS) return { signal, status: "unknown" };
    return { signal, status: "bad", episode: `failed:${row.last_run_at}`, started: `${watched.name} failed on its last run, at ${when}.`, reminder: `Reminder: ${lower} is still failing. Its last run, at ${when}, failed.`, remindEveryMs: CRON_REMIND_MS };
  }
  if (now.getTime() - ranAt > watched.maxGapMs)
    return { signal, status: "bad", episode: `stale:${row.last_run_at}`, started: `${watched.name} has not run since ${when}. It should have run again by now.`, reminder: `Reminder: ${lower} still has not run since ${when}.`, remindEveryMs: CRON_REMIND_MS };
  return { signal, status: "ok", episode: `ok:${row.last_run_at}`, recovered: `${watched.name} is back to normal. It ran without a problem at ${when}.` };
}

export type AlertRow = { signal: string; status: "ok" | "bad"; since: string | null; last_posted_at: string | null; posts: number; detail: Record<string, unknown> };
export type Decision = { text: string; key: string; next: AlertRow };

/** What to say about one signal now, given what was said before. Null: say nothing, change nothing. */
export function decide(prev: AlertRow | null | undefined, reading: Reading, now: Date): Decision | null {
  if (reading.status === "unknown") return null;
  const stamp = now.toISOString();
  const wasBad = prev?.status === "bad";
  if (reading.status === "bad") {
    if (!wasBad)
      return { text: reading.started, key: `${reading.signal}|start|${reading.episode}`, next: { signal: reading.signal, status: "bad", since: stamp, last_posted_at: stamp, posts: 1, detail: { episode: reading.episode } } };
    const last = prev.last_posted_at ? Date.parse(prev.last_posted_at) : NaN;
    if (Number.isFinite(last) && now.getTime() - last < reading.remindEveryMs) return null;
    return { text: reading.reminder, key: `${reading.signal}|reminder|${String(prev.detail?.episode ?? reading.episode)}|${prev.posts}`, next: { ...prev, last_posted_at: stamp, posts: prev.posts + 1 } };
  }
  if (!wasBad) return null;
  return { text: reading.recovered, key: `${reading.signal}|recovered|${String(prev.detail?.episode ?? "")}|${prev.since ?? ""}`, next: { signal: reading.signal, status: "ok", since: stamp, last_posted_at: stamp, posts: 0, detail: {} } };
}

export type UnmatchedPurchase = { eventId: string; processedAt: string; purchasedAt: string | null };

/** Where the next look for unmatched purchases starts: after the last one announced, never further back than the look-back. */
export function stripeSince(prev: AlertRow | null | undefined, now: Date): Date {
  const floor = now.getTime() - STRIPE_LOOKBACK_MS;
  const cursor = typeof prev?.detail?.cursor === "string" ? Date.parse(prev.detail.cursor) : NaN;
  return new Date(Number.isFinite(cursor) ? Math.max(cursor, floor) : floor);
}

/**
 * New unmatched purchases: announced once each, with no reminder and no "back to normal" (the app
 * cannot tell when someone has sorted one out by hand). Only the time and the Stripe event id:
 * never a name, an email or a card.
 */
export function stripeDecision(prev: AlertRow | null | undefined, found: readonly UnmatchedPurchase[], now: Date): Decision | null {
  if (!found.length) return null;
  const rows = [...found].sort((a, b) => a.processedAt.localeCompare(b.processedAt));
  const lines = rows.map((row) => `${centralEastern(row.purchasedAt ?? row.processedAt)}, Stripe event id ${row.eventId}`);
  const text =
    rows.length === 1
      ? `A Stripe purchase could not be matched to one of our products, so it gave nobody access. Time: ${lines[0]}. Please look it up in Stripe and, if it is one of ours, grant the access by hand in Member Management.`
      : `${rows.length} Stripe purchases could not be matched to one of our products, so they gave nobody access. Please look each one up in Stripe and, if it is one of ours, grant the access by hand in Member Management.\n${lines.map((line) => `- ${line}`).join("\n")}`;
  const cursor = rows[rows.length - 1].processedAt;
  const stamp = now.toISOString();
  return { text, key: `${STRIPE_SIGNAL}|${rows.map((row) => row.eventId).join(",")}`, next: { signal: STRIPE_SIGNAL, status: "ok", since: prev?.since ?? stamp, last_posted_at: stamp, posts: (prev?.posts ?? 0) + 1, detail: { cursor } } };
}

/** The one message for a run: a heading, then each thing to say. */
export function watchdogMessage(decisions: readonly Decision[]): string {
  return ["Watchdog:", ...decisions.map((decision) => decision.text)].join("\n\n");
}
