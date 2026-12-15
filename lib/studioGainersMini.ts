import {
  changeLabel,
  localClock,
  priceLabel,
  sortRows,
  type GainersQuote,
  type GainersTableRow,
} from "@/lib/chatGainersFacts";

/** Same 15-second read interval as ChatGainersTable and StageStockPanel. */
export const STUDIO_GAINERS_POLL_MS = 15_000;

/** How long a fresh row highlight and header pulse stay active (8 seconds). */
export const STUDIO_GAINERS_HIGHLIGHT_MS = 8_000;

/** LocalStorage key remembering whether the host minimised the mini Gainers panel. */
export const STUDIO_GAINERS_COLLAPSED_STORAGE_KEY = "longboard-studio-gainers-mini-collapsed-v1";

/** Plain dash for missing quote or time values (no em dash). */
export const STUDIO_GAINERS_MISSING = "-";

export type StudioGainersAlertRow = Pick<GainersTableRow, "sym" | "lastAlertAt">;

export type FreshHighlightEntry = { expiresAt: number; seq: number };
export type FreshHighlightState = Record<string, FreshHighlightEntry>;

function parseAlertMs(at: string): number {
  const ms = Date.parse(at);
  return Number.isFinite(ms) ? ms : Number.NaN;
}

/** What the panel has already seen today: the Eastern day and each ticker's newest alert time (ms). */
export type GainersSeen = { day: string; latest: Map<string, number> };

/** How many reads in a row may fail (not a 403) before the panel leaves itself out. */
export const STUDIO_GAINERS_FAILURES_BEFORE_HIDE = 3;

/**
 * One read of the table: which tickers get the gentle highlight, and what has now been seen.
 * - First read (`seen === null`) or a new Eastern day: nothing highlights, the read is the baseline
 *   (so a tab left open overnight does not light up the whole new day, and yesterday's set is dropped).
 * - A ticker not seen today: highlights.
 * - A ticker whose `lastAlertAt` is newer than the newest alert ever seen for it today: highlights.
 * - A re-read, a price change, or a ticker that left the list and came back with the same alert: no highlight.
 */
export function advanceGainersSeen(
  seen: GainersSeen | null,
  day: string,
  rows: readonly StudioGainersAlertRow[],
): { seen: GainersSeen; fresh: string[] } {
  const baseline = seen === null || seen.day !== day;
  const latest = new Map<string, number>(baseline ? [] : seen.latest);
  const fresh: string[] = [];
  for (const row of rows) {
    const ms = parseAlertMs(row.lastAlertAt);
    const at = Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
    const known = latest.get(row.sym);
    if (known === undefined) {
      latest.set(row.sym, at);
      if (!baseline) fresh.push(row.sym);
    } else if (at > known) {
      latest.set(row.sym, at);
      if (!baseline && !fresh.includes(row.sym)) fresh.push(row.sym);
    }
  }
  return { seen: { day, latest }, fresh };
}

/** Prune expired highlights, preserving reference identity when nothing changed. */
export function pruneFreshHighlights(current: FreshHighlightState, now: number): FreshHighlightState {
  const keys = Object.keys(current);
  let changed = false;
  for (const key of keys) {
    if (current[key].expiresAt <= now) {
      changed = true;
      break;
    }
  }
  if (!changed) return current;

  const next: FreshHighlightState = {};
  for (const key of keys) {
    if (current[key].expiresAt > now) {
      next[key] = current[key];
    }
  }
  return next;
}

/** Merge newly detected fresh tickers into the active highlight map. */
export function mergeFreshHighlights(
  current: FreshHighlightState,
  freshSyms: readonly string[],
  now: number,
  durationMs = STUDIO_GAINERS_HIGHLIGHT_MS,
): FreshHighlightState {
  const base = pruneFreshHighlights(current, now);
  if (freshSyms.length === 0) return base;

  const next: FreshHighlightState = { ...base };
  const expiresAt = now + durationMs;
  for (const sym of freshSyms) {
    next[sym] = {
      expiresAt,
      seq: (current[sym]?.seq ?? 0) + 1,
    };
  }
  return next;
}

/** Milliseconds until the next active highlight expires, or null when none are active. */
export function nextHighlightExpiryMs(current: FreshHighlightState, now: number): number | null {
  let earliest = Number.POSITIVE_INFINITY;
  for (const key of Object.keys(current)) {
    const expiresAt = current[key].expiresAt;
    if (expiresAt < earliest) earliest = expiresAt;
  }
  if (!Number.isFinite(earliest)) return null;
  return Math.max(0, earliest - now);
}

/** Sort rows newest alert first (same default order as the full Gainers Table). */
export function orderMiniGainersRows(rows: readonly GainersTableRow[]): GainersTableRow[] {
  return sortRows(rows, null);
}

/** Price label without em dashes ("-" when missing). */
export function miniPriceLabel(quote: GainersQuote | null | undefined): string {
  const label = priceLabel(quote);
  return label === "—" ? STUDIO_GAINERS_MISSING : label;
}

/** % today label without em dashes ("-" when missing). */
export function miniChangeLabel(quote: GainersQuote | null | undefined): string {
  const label = changeLabel(quote);
  return label === "—" ? STUDIO_GAINERS_MISSING : label;
}

/** Latest alert time in the host's local clock ("9:42"), or "-" if unparseable. */
export function miniAlertTimeLabel(lastAlertAt: string, locale?: string, timeZone?: string): string {
  if (!Number.isFinite(parseAlertMs(lastAlertAt))) return STUDIO_GAINERS_MISSING;
  return localClock(lastAlertAt, locale, timeZone);
}

/** Parse a remembered collapsed state from localStorage; null when unset or invalid. */
export function parseCollapsedPreference(raw: string | null | undefined): boolean | null {
  if (raw === "1" || raw === "true") return true;
  if (raw === "0" || raw === "false") return false;
  return null;
}

/** Resolve initial collapsed state: remembered choice wins; otherwise collapsed on narrow screens. */
export function resolveInitialCollapsed(saved: boolean | null, narrow: boolean): boolean {
  return saved !== null ? saved : narrow;
}
