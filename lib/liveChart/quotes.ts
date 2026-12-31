/** The most stocks a watchlist holds. */
export const MOST_WATCHED = 50;
/** A stock's newest price, and how far it is from the last regular close in percent. Null when there is none. */
export type Quote = { price: number | null; change: number | null };
