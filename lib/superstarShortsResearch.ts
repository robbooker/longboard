// Static copy and backtest summary numbers for the Superstar Shorts page.
// Zero server-only imports so client UI and unit tests share one source of truth.

export const SUPERSTAR_ABOUT_STORAGE_KEY = "longboard-superstar-about-open-v1";

export const SUPERSTAR_ABOUT_TITLE = "What is a Superstar Short?";

export const SUPERSTAR_ABOUT_LINES: readonly string[] = [
  "A Superstar Short is a Booker Stock Club alert on a stock that was already up 200% or more on the day when the alert came.",
  "Stocks up 100% to 200% at the alert are marked Watch.",
  "The stop line on each card is double the alert price.",
  "This page is a watch list. You make the call on every trade.",
];

export const SUPERSTAR_RESULTS_TITLE = "How the groups tested";

export const SUPERSTAR_RESULTS_INTRO =
  "Every Stock Club alert from April 30 to December 11, 2026 (209 alerts), grouped by how far the stock was already up when the alert came. Each test trade: short $10,000, entered 15 minutes after the alert, stop at double the entry price, out at the 4 PM close.";

export const SUPERSTAR_TOTAL_TEST_ALERTS = 209;

export type SuperstarGroupTestRow = {
  readonly group: string;
  readonly trades: number;
  readonly averagePerTrade: number;
  readonly wonPct: number;
  readonly isSuperstarTier?: boolean;
};

export const SUPERSTAR_GROUP_TEST_COLUMNS = [
  "Already up at the alert",
  "Trades",
  "Average per trade",
  "Won",
] as const;

export const SUPERSTAR_GROUP_TEST_ROWS: readonly SuperstarGroupTestRow[] = [
  { group: "Under 50%", trades: 58, averagePerTrade: -170, wonPct: 55 },
  { group: "50% to 100%", trades: 54, averagePerTrade: 328, wonPct: 57 },
  { group: "100% to 200%", trades: 61, averagePerTrade: 251, wonPct: 75 },
  { group: "200% or more", trades: 36, averagePerTrade: 2323, wonPct: 81, isSuperstarTier: true },
];

export const SUPERSTAR_CUMULATIVE_TITLE = "Adding the groups up";

export type SuperstarCumulativeTestRow = {
  readonly alertsCounted: string;
  readonly trades: number;
  readonly total: number | null;
  readonly losingTrades: number;
  readonly stoppedOut: number;
  readonly deepestDip: number;
};

export const SUPERSTAR_CUMULATIVE_COLUMNS = [
  "Alerts counted",
  "Trades",
  "Total",
  "Losing trades",
  "Stopped out",
  "Deepest dip",
] as const;

export const SUPERSTAR_CUMULATIVE_ROWS: readonly SuperstarCumulativeTestRow[] = [
  { alertsCounted: "Every alert", trades: 209, total: 106810, losingTrades: 70, stoppedOut: 15, deepestDip: -32687 },
  { alertsCounted: "Up 50% or more", trades: 151, total: null, losingTrades: 45, stoppedOut: 14, deepestDip: -23995 },
  { alertsCounted: "Up 100% or more", trades: 97, total: 98956, losingTrades: 22, stoppedOut: 10, deepestDip: -20000 },
  { alertsCounted: "Up 150% or more", trades: 67, total: null, losingTrades: 17, stoppedOut: 7, deepestDip: -15534 },
  { alertsCounted: "Up 200% or more", trades: 36, total: 83633, losingTrades: 7, stoppedOut: 1, deepestDip: -11002 },
  { alertsCounted: "Up 300% or more", trades: 12, total: null, losingTrades: 1, stoppedOut: 0, deepestDip: -1457 },
];

export const SUPERSTAR_GOOD_TO_KNOW_TITLE = "Good to know";

export const SUPERSTAR_GOOD_TO_KNOW_ITEMS: readonly string[] = [
  "These are test results from past alerts, not a promise about future ones, and not advice.",
  "Borrow fees and commissions are not included, and the test assumes every stock could be borrowed.",
  "The 200% group is only 36 trades. A few bad trades would change that row a lot.",
  "A short can jump past its stop on news or a halt, so a real loss can be bigger than the test shows.",
];

/** Format a whole signed dollar figure (always keeping + or - signs, or "-" when null). */
export function formatSignedDollars(amount: number | null): string {
  if (amount === null || !Number.isFinite(amount)) return "-";
  if (amount > 0) return `+$${amount.toLocaleString("en-US")}`;
  if (amount < 0) return `-$${Math.abs(amount).toLocaleString("en-US")}`;
  return "$0";
}

/** Format a whole percentage figure, e.g. 81 -> "81%". */
export function formatWholePercent(pct: number): string {
  return `${pct}%`;
}

export type AboutStorageLike = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
};

/** Read remembered open/closed state for the About card (defaults to open; safe when storage throws). */
export function readSuperstarAboutOpen(storage: AboutStorageLike | null | undefined): boolean {
  if (!storage) return true;
  try {
    const raw = storage.getItem(SUPERSTAR_ABOUT_STORAGE_KEY);
    if (raw === "0" || raw === "false") return false;
    return true;
  } catch {
    return true;
  }
}

/** Persist open/closed state for the About card (no-op when storage is unavailable or throws). */
export function writeSuperstarAboutOpen(storage: AboutStorageLike | null | undefined, open: boolean): void {
  if (!storage) return;
  try {
    storage.setItem(SUPERSTAR_ABOUT_STORAGE_KEY, open ? "1" : "0");
  } catch {
    // Ignore storage failures (private mode, quota, disabled storage).
  }
}
