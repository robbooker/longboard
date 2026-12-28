// The launch day (YYYY-MM-DD, UTC). An account made on or after it is offered the tour by itself, once.
// Older accounts start it from the ••• menu or by typing "tour" in Find. null switches the automatic offer off.
export const TOUR_AUTO_START_FROM: string | null = "2026-12-29";

export function tourResult(value: unknown) {
  return value === "done" || value === "skipped" ? value : null;
}
export type TourResult = NonNullable<ReturnType<typeof tourResult>>;

type Preferences = { created_at: string; tour_seen_at?: string | null; tour_result?: unknown };
export function tourStatus(member: boolean, row: Preferences | null, productionDay: string | null = TOUR_AUTO_START_FROM) {
  const from = process.env.NODE_ENV === "development" ? process.env.CHAT_TOUR_FIXTURE_DAY : productionDay;
  const result = tourResult(row?.tour_result);
  const auto = !!(member && row && from && !row.tour_seen_at && !result && Date.parse(row.created_at) >= Date.parse(from));
  return { auto, result };
}

export function localResult(account: string, save?: TourResult) {
  try {
    const key = "chat-tour:" + account;
    if (save && localStorage.getItem(key) !== "done") localStorage.setItem(key, save);
    return tourResult(localStorage.getItem(key));
  } catch {
    return null;
  }
}
