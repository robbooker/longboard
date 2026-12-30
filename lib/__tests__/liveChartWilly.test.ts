import { describe, expect, it } from "vitest";
import { withStudies, todayWithStudies, type Bar, type Minutes } from "@/lib/liveChart/bars";
import { willyOf } from "@/lib/liveChart/willy";

const START = Date.parse("2026-12-30T14:30:00Z");
/** Candles that close at these prices, each reaching 0.01 beyond its close, with a volume of 100 unless told otherwise. */
const at = (closes: number[], volumes: Record<number, number> = {}): Bar[] =>
  closes.map((c, i) => ({ t: START + i * 120_000, o: c, h: c + 0.01, l: c - 0.01, c, v: volumes[i] ?? 100 }));
const flat = (n: number, price: number) => Array<number>(n).fill(price);
const none = (bars: Bar[]) => bars.map(() => null);
const oneDay = () => 1;
const marks = (bars: Bar[], sma: (number | null)[] = none(bars), finished = true) =>
  willyOf(bars, sma, oneDay, finished).flatMap(({ mark }, i) => (mark ? [[i, mark]] : []));

describe("Willy", () => {
  it("is where the close sits in the last 21 candles, and in the day so far", () => {
    const bars = [{ t: 0, o: 5, h: 10, l: 5, c: 5, v: 1 }, ...at(flat(20, 6)), ...at([7])];
    const willy = willyOf(bars, none(bars), (t) => (t === 0 ? 0 : 1), true);
    expect(willy[19].willy).toBeNull();
    expect(willy[20].willy).toBeCloseTo(-80, 10); // 10 high, 5 low, 6 close
    expect(willy[21].willy).toBeCloseTo((-100 * 0.01) / 1.02, 10); // the 10 is out of the range by now
    expect(willy[0].dayWilly).toBe(-100);
    expect(willy[21].dayWilly).toBeCloseTo((-100 * 0.01) / 1.02, 10); // a new day starts again
  });

  it("marks a Free Willy from the floor to above the surface within 12 candles, on a finished candle only", () => {
    const quick = at([...flat(21, 3), 2, ...flat(11, 2.5), 3.2]);
    expect(marks(quick)).toEqual([[33, "free"]]);
    expect(marks(quick, none(quick), false)).toEqual([]);
    const slow = at([...flat(21, 3), 2, ...flat(12, 2.5), 3.2]);
    expect(marks(slow)).toEqual([]);
  });

  it("calls it an A when price touched the 200 SMA up to 12 candles before the floor", () => {
    const bars = at([...flat(24, 3), 2, 2.5, 3.2]);
    const touching = (i: number) => bars.map((bar, k) => (k === i ? bar.l : 1));
    expect(marks(bars, touching(24))).toEqual([[26, "freeA"]]);
    expect(marks(bars, touching(12))).toEqual([[26, "freeA"]]);
    expect(marks(bars, touching(11))).toEqual([[26, "free"]]);
  });

  it("marks a Splash after 5 candles above the surface, and a Big Splash when one had 3 times its average volume", () => {
    const run = [...flat(50, 2.5), 3, 3.1, 3.2, 3.3, 3.4, 2.7];
    expect(marks(at(run))).toEqual([[55, "splash"]]);
    expect(marks(at(run, { 52: 320 }))).toEqual([[55, "bigSplash"]]);
    expect(marks(at(run, { 52: 300 }))).toEqual([[55, "splash"]]); // its own volume is in the average
    expect(marks(at([...flat(50, 2.5), 3, 3.1, 3.2, 3.3, 2.7]))).toEqual([]);
    expect(willyOf(at(run, { 52: 320 }), none(at(run)), oneDay, true).map((w) => w.heavy).indexOf(true)).toBe(52);
  });
});

describe("the live chart's studies", () => {
  it("starts the 9 EMA from the average of nine closes", () => {
    const ema = withStudies(at([1, 2, 3, 4, 5, 6, 7, 8, 9, 15])).map((c) => c.ema);
    expect(ema.slice(0, 8)).toEqual(flat(8, 0).map(() => null));
    expect(ema[8]).toBeCloseTo(5, 10);
    expect(ema[9]).toBeCloseTo(7, 10);
  });

  it("gives today the same marks as the whole history does, and the moving candle none", () => {
    // A long wave, so that marks fall all along it, on both sides of the day's start.
    const all = at(Array.from({ length: 700 }, (_, i) => 5 + Math.sin(i / 7) + Math.sin(i / 45)), { 333: 900, 555: 900, 640: 900 });
    const cut = 500;
    const minutes: Minutes = new Map();
    for (const bar of all.slice(cut)) {
      minutes.set(bar.t, { ...bar, done: true });
      minutes.set(bar.t + 60_000, { ...bar, t: bar.t + 60_000, o: bar.c, v: 0, done: true });
    }
    const whole = withStudies(all).slice(cut);
    const today = todayWithStudies(all.slice(0, cut), minutes);
    expect(whole.filter((c) => c.mark).length).toBeGreaterThan(3);
    expect(today.map((c) => c.mark)).toEqual(whole.map((c) => c.mark));
    expect(today.map((c) => c.willy)).toEqual(whole.map((c) => c.willy));
    today.forEach((c, i) => expect(c.ema).toBeCloseTo(whole[i].ema!, 8));

    const marked = whole.findIndex((c) => c.mark);
    const upTo: Minutes = new Map([...minutes].filter(([t]) => t <= whole[marked].t + 60_000));
    expect(todayWithStudies(all.slice(0, cut), upTo).at(-1)!.mark).toBe(whole[marked].mark);
    upTo.get(whole[marked].t + 60_000)!.done = false;
    expect(todayWithStudies(all.slice(0, cut), upTo).at(-1)!.mark).toBeNull();
  });
});
