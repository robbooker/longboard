import { loadAllWebinarSchedule, type WebinarScheduleData } from "./webinarCalendar/load";
import { addCalendarDays } from "./webinarCalendar/ics";
import {
  chicagoDateKey,
  resolveGoLiveWebinars,
  type GoLiveRow,
  type GoLiveScheduleInput,
} from "./chatWebinarSchedule";

type WebinarScheduleLoadResult = { ok: true; data: WebinarScheduleData } | { ok: false };
type WebinarScheduleLoader = () => Promise<WebinarScheduleLoadResult>;

/** Longest the chat page waits for the schedule before showing the constant list instead. */
const LOAD_TIMEOUT_MS = 3_000;

/**
 * Server-side loader for the admin "Go live" webinar list.
 * Reads active series and upcoming dates from the database, trimming historical rows so
 * only relevant data is serialized to admin clients. Returns null on any failure so the
 * client falls back to WEBINAR_SCHEDULE.
 */
export async function loadGoLiveScheduleData(
  loader: WebinarScheduleLoader = loadAllWebinarSchedule,
  now: number | Date = Date.now(),
): Promise<GoLiveScheduleInput | null> {
  let loaded: WebinarScheduleLoadResult;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // A read that hangs counts as a failed read: the chat page must not wait on this list.
    loaded = await Promise.race([
      loader(),
      new Promise<WebinarScheduleLoadResult>((resolve) => {
        timer = setTimeout(() => resolve({ ok: false }), LOAD_TIMEOUT_MS);
      }),
    ]);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (!loaded || !loaded.ok) return null;

  // Keep a 1-day buffer before today in America/Chicago so non-Central series near midnight stay exact.
  const cutoff = addCalendarDays(chicagoDateKey(now), -1);
  const series = loaded.data.series.filter((row) => row.active && (!row.ends_on || row.ends_on >= cutoff));
  const dates = loaded.data.dates.filter((row) => row.on_date >= cutoff);
  return { series, dates };
}

/**
 * Server-side convenience helper that resolves the admin "Go live" rows directly from the
 * database schedule and falls back to the static WEBINAR_SCHEDULE constant if loading fails
 * or throws.
 */
export async function loadGoLiveWebinars(
  now: number | Date = Date.now(),
  loader: WebinarScheduleLoader = loadAllWebinarSchedule,
): Promise<GoLiveRow[]> {
  const schedule = await loadGoLiveScheduleData(loader, now);
  return resolveGoLiveWebinars(schedule, now);
}
