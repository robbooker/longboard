// #591 Gainer Balloons fallback table sorting. Reuses the Gainers Table's sort direction cycle
// and storage parsing (lib/chatGainersFacts.ts) so both gainers tables behave the same way.
import {
  firstSortDir,
  nextSort,
  parseSort,
  type GainersSortDir,
} from "@/lib/chatGainersFacts";

export type BalloonsListRow = {
  ticker: string;
  pctChange: number | null;
  volume: number | null;
};

export type BalloonsListSortKey = "symbol" | "change" | "volume";
export type BalloonsListSortDir = GainersSortDir;
/** null: the default order (biggest volume first, then ticker A–Z). */
export type BalloonsListSort = { key: BalloonsListSortKey; dir: BalloonsListSortDir } | null;

export const BALLOONS_LIST_COLUMNS: readonly {
  key: BalloonsListSortKey;
  name: string;
  number: boolean;
}[] = [
  { key: "symbol", name: "Ticker", number: false },
  { key: "change", name: "Change", number: true },
  { key: "volume", name: "Volume", number: true },
];

export const BALLOONS_LIST_SORT_STORAGE = "rb-balloons-list-sort-v1";

const LIST_KEYS: readonly BalloonsListSortKey[] = ["symbol", "change", "volume"];
const isListKey = (key: string): key is BalloonsListSortKey =>
  (LIST_KEYS as readonly string[]).includes(key);

/** First click direction: Ticker A–Z, numbers biggest first (same rule as Gainers Table). */
export const firstListSortDir = (key: BalloonsListSortKey): BalloonsListSortDir => firstSortDir(key);

/** Click cycle: first direction -> reversed -> null (default order). */
export function nextListSort(current: BalloonsListSort, key: BalloonsListSortKey): BalloonsListSort {
  const next = nextSort(current, key);
  return next && isListKey(next.key) ? { key: next.key, dir: next.dir } : null;
}

/** Reads a remembered sort choice from storage; returns null for invalid or unknown keys. */
export function parseListSort(value: unknown): BalloonsListSort {
  const parsed = parseSort(value);
  return parsed && isListKey(parsed.key) ? { key: parsed.key, dir: parsed.dir } : null;
}

const SUFFIX_MULTIPLIER: Readonly<Record<string, number>> = {
  K: 1e3,
  M: 1e6,
  B: 1e9,
  T: 1e12,
};

const DISPLAY_NUMBER_RE = /^([+-]?)\$?(\d[\d,]*(?:\.\d+)?|\.\d+)\s*([KMBT])?%?$/i;

/**
 * Parses a raw number or formatted display value ("+45.0%", "-3.2%", "$2.50", "949.2K", "1.20M", "1.5B")
 * into a finite number, or null for dashes, blanks, and non-finite values.
 */
export function parseSortableNumber(value: number | string | null | undefined): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed === "-" || trimmed === "—" || trimmed === "–") return null;
  const match = DISPLAY_NUMBER_RE.exec(trimmed);
  if (!match) return null;
  const [, sign, digits, suffix] = match;
  const base = Number(digits.replaceAll(",", ""));
  if (!Number.isFinite(base)) return null;
  const mult = suffix ? SUFFIX_MULTIPLIER[suffix.toUpperCase()] : 1;
  const signed = sign === "-" ? -base * mult : base * mult;
  return Number.isFinite(signed) ? signed : null;
}

const collator = new Intl.Collator("en-US", { sensitivity: "base", numeric: true });

const normalizeText = (value: string | null | undefined): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return !trimmed || trimmed === "-" || trimmed === "—" || trimmed === "–" ? null : trimmed;
};

/**
 * Compares two sortable values. Missing/null/dash values always sort last in both directions.
 * Returns 0 on ties so callers can preserve original order (stable sort) or apply a tie-breaker.
 */
export function compareSortValues(
  a: number | string | null,
  b: number | string | null,
  dir: BalloonsListSortDir,
): number {
  const x = typeof a === "number" ? (Number.isFinite(a) ? a : null) : normalizeText(a);
  const y = typeof b === "number" ? (Number.isFinite(b) ? b : null) : normalizeText(b);
  if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
  const order =
    typeof x === "number" && typeof y === "number"
      ? x === y
        ? 0
        : x < y
          ? -1
          : 1
      : collator.compare(String(x), String(y));
  return order * (dir === "asc" ? 1 : -1);
}

/** Default fallback table order: biggest volume first (missing last), then ticker A–Z. */
export function compareDefaultListRows(a: BalloonsListRow, b: BalloonsListRow): number {
  return (
    compareSortValues(parseSortableNumber(a.volume), parseSortableNumber(b.volume), "desc") ||
    compareSortValues(a.ticker, b.ticker, "asc")
  );
}

function rowSortValue(key: BalloonsListSortKey, row: BalloonsListRow): number | string | null {
  switch (key) {
    case "symbol":
      return normalizeText(row.ticker);
    case "change":
      return parseSortableNumber(row.pctChange);
    case "volume":
      return parseSortableNumber(row.volume);
  }
}

/**
 * Returns a new array of fallback-table rows in the chosen sort order.
 * Missing/dash values sort last in both directions; ties keep their input order (stable).
 * When sort is null, keeps the default order (biggest volume first, then ticker A–Z).
 */
export function sortBalloonsListRows(
  rows: readonly BalloonsListRow[],
  sort: BalloonsListSort,
): BalloonsListRow[] {
  const copy = [...rows];
  if (!sort) return copy.sort(compareDefaultListRows);
  return copy.sort((a, b) => compareSortValues(rowSortValue(sort.key, a), rowSortValue(sort.key, b), sort.dir));
}

/** True when two row snapshots hold the exact same tickers and values in the same order. */
export function sameListRows(a: readonly BalloonsListRow[], b: readonly BalloonsListRow[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].ticker !== b[i].ticker || a[i].pctChange !== b[i].pctChange || a[i].volume !== b[i].volume)
      return false;
  }
  return true;
}
