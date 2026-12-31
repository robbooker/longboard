import { symbolOf } from "./bars";

/** The most stocks a watchlist holds. */
export const MOST_WATCHED = 50;
/** A stock's newest price, and how far it is from the last regular close in percent. Null when there is none. */
export type Quote = { price: number | null; change: number | null };

/** A list of symbols, each once, or null when it is not one, has something else in it, or is too long. */
export function watchable(list: unknown): string[] | null {
  if (!Array.isArray(list) || list.length > MOST_WATCHED) return null;
  const symbols = list.map((one) => (typeof one === "string" ? symbolOf(one) : null));
  return symbols.every((one): one is string => !!one) ? [...new Set(symbols)] : null;
}

/** One stock put on a watchlist, or taken off it. */
export type Change = { symbol: string; add: boolean };
/** The most changes sent at once. The rest have the next turn. */
export const MOST_CHANGES = 100;
export function changeOf(one: unknown): Change | null {
  const { symbol, add } = (one ?? {}) as { symbol?: unknown; add?: unknown };
  const name = typeof symbol === "string" ? symbolOf(symbol) : null;
  return name && typeof add === "boolean" ? { symbol: name, add } : null;
}
/** The list after some changes. A stock keeps its place when it is added again, and a full list takes no more. */
export function withChanges(symbols: string[], changes: Change[]): string[] {
  return changes.reduce((list, { symbol, add }) => (!add ? list.filter((one) => one !== symbol) : list.includes(symbol) || list.length >= MOST_WATCHED ? list : [...list, symbol]), symbols);
}
