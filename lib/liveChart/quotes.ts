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
