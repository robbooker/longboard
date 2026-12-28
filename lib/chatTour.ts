// Set to the launch day (YYYY-MM-DD, UTC) at merge.
export const TOUR_AUTO_START_FROM: string | null = null;

// The browser suite uses its own synthetic calendar on a local development server.
const launchDay = process.env.NODE_ENV === "development"
  ? process.env.CHAT_TOUR_FIXTURE_DAY ?? TOUR_AUTO_START_FROM
  : TOUR_AUTO_START_FROM;

export function tourResult(value: unknown) {
  return value === "done" || value === "skipped" ? value : null;
}
export type TourResult = NonNullable<ReturnType<typeof tourResult>>;

type Preferences = { created_at: string; tour_seen_at?: string | null; tour_result?: unknown };
export function tourStatus(member: boolean, row: Preferences | null, from: string | null = launchDay) {
  const result = tourResult(row?.tour_result);
  const auto = !!(member && row && from && !row.tour_seen_at && !result && Date.parse(row.created_at) >= Date.parse(from));
  return { auto, result };
}

export function localResult(account: string, save?: TourResult) {
  try {
    const key = "chat-tour:" + account;
    if (save) localStorage.setItem(key, save);
    return tourResult(localStorage.getItem(key));
  } catch {
    return null;
  }
}
