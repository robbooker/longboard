import { frameOf, symbolOf, type Frame } from "./bars";

/**
 * A link to one chart, /chat?page=live-chart:DFLI:240. The stock and the time frame are part of the page's
 * name, so they come through the sign-in and a change of room in one piece. Letters, digits, dots and
 * colons only: it can never lead anywhere else.
 */
export const chartPage = (symbol: string, frame: Frame) => `live-chart:${symbol}:${frame}`;

/** The chart a page's name asks for, or null for every other name. */
export function linkedChart(page: unknown): { symbol: string; frame: Frame } | null {
  if (typeof page !== "string") return null;
  const [app, name, length, ...more] = page.split(":");
  const symbol = symbolOf(name ?? ""), frame = frameOf(length);
  return app === "live-chart" && !more.length && symbol && frame && chartPage(symbol, frame) === page ? { symbol, frame } : null;
}
