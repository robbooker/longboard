// Willy, Rob Booker's own Williams %R, with its Free Willy and Splash marks. A port of the TradingView
// script (willy.pine), with the script's own settings, so the two agree on the same bars:
//  - Willy is where the close sits in the range of the last 21 candles: 0 at the top, -100 at the
//    bottom. Above -20 is above the surface, -80 and under is on the floor. Day Willy is the same for
//    the day's range so far, from the first pre-market candle.
//  - Free Willy: from the floor to above the surface within 12 candles. An "A" when price also touched
//    the 200 SMA on the way down (within 12 candles before the floor).
//  - Splash: back under the surface after at least 5 candles above it. A Big Splash when the volume of
//    one of those candles was 3 or more times its 50-candle average.
// Marks are for finished candles only. Pure functions.
import type { Bar } from "./bars";

export type WillyMark = "free" | "freeA" | "splash" | "bigSplash";
export type Willy = { willy: number | null; dayWilly: number | null; rvol: number | null; heavy: boolean; mark: WillyMark | null };

export const WILLY_LENGTH = 21;
export const SURFACE = -20;
export const FLOOR = -80;
const JUMP = 12;
const PINNED = 5;
const VOLUME_LENGTH = 50;
export const BIG_VOLUME = 3;
/** How many candles before a candle its mark can depend on, beyond the 200 SMA's own. */
export const WILLY_WARMUP = 2 * JUMP + VOLUME_LENGTH;

const place = (high: number, low: number, close: number) => (high > low ? (-100 * (high - close)) / (high - low) : null);

/** One Willy for each candle. `sma` is each candle's 200 SMA, `dayOf` its trading day; the last candle has a mark only when it is `finished`. */
export function willyOf(bars: Bar[], sma: (number | null)[], dayOf: (t: number) => number, finished: boolean): Willy[] {
  let floorAt = -Infinity, touchAt = -Infinity, pinned = 0, peak = 0, volume = 0;
  let day = NaN, dayHigh = 0, dayLow = 0;
  let before: number | null = null;
  return bars.map((bar, i) => {
    let high = -Infinity, low = Infinity;
    if (i >= WILLY_LENGTH - 1) for (let k = i - WILLY_LENGTH + 1; k <= i; k++) {
      high = Math.max(high, bars[k].h);
      low = Math.min(low, bars[k].l);
    }
    const willy = place(high, low, bar.c);
    if (dayOf(bar.t) !== day) [day, dayHigh, dayLow] = [dayOf(bar.t), bar.h, bar.l];
    else [dayHigh, dayLow] = [Math.max(dayHigh, bar.h), Math.min(dayLow, bar.l)];
    volume += bar.v - (i >= VOLUME_LENGTH ? bars[i - VOLUME_LENGTH].v : 0);
    const rvol = i >= VOLUME_LENGTH - 1 && volume > 0 ? (bar.v * VOLUME_LENGTH) / volume : null;

    const above = willy !== null && willy >= SURFACE;
    const [pinnedBefore, peakBefore] = [pinned, peak];
    [pinned, peak] = above ? [pinned + 1, Math.max(peak, rvol ?? 0)] : [0, 0];
    if (willy !== null && willy <= FLOOR) floorAt = i;
    const average = sma[i];
    if (average !== null && bar.l <= average) touchAt = i;

    let mark: WillyMark | null = null;
    if (willy !== null && (finished || i < bars.length - 1)) {
      if (!above && pinnedBefore >= PINNED) mark = peakBefore >= BIG_VOLUME ? "bigSplash" : "splash";
      else if (before !== null && before <= SURFACE && willy > SURFACE && i - floorAt <= JUMP) mark = i - touchAt <= i - floorAt + JUMP ? "freeA" : "free";
    }
    before = willy;
    return { willy, dayWilly: place(dayHigh, dayLow, bar.c), rvol, heavy: above && rvol !== null && rvol >= BIG_VOLUME, mark };
  });
}
