// How the live chart is drawn: the parts of the day, each on its own shade (on a chart of 4-hour candles,
// where each month begins instead), soft volume, the study lines, the monthly pivots as rows of dots and dashes,
// the candles as small rounded bodies,
// and Willy as a strip of water under them. A candle that closed at or above its open is glass (a
// pale body with a rim); one that closed lower is solid, so the two differ by more than their color.
// Every mark is drawn where its number says: nothing is smoothed, and a wick always runs from the
// body to the high and the low. A study that is switched off is not drawn and does not move the scale.
import type { CustomData, CustomSeriesOptions, CustomSeriesPricePlotValues, CustomSeriesWhitespaceData, ICustomSeriesPaneRenderer, ICustomSeriesPaneView, ISeriesPrimitive, PaneRendererCustomData, Time } from "lightweight-charts";
import { easternClock, easternDay, easternMinute, frameName, type Candle, type Frame } from "@/lib/liveChart/bars";
import { BIG_VOLUME, FLOOR, SURFACE, type WillyMark } from "@/lib/liveChart/willy";
import { dealPositions, visibleStrikes, warrantLabel, type DilutionView } from "@/lib/chatGainersDilution";
import { roundLevels, short, type AxisLevel } from "./levels";
import type { MissedPivot } from "@/lib/monthlyPivots";

export type Rgb = readonly [number, number, number];
export type Item = CustomData<Time> & { candle: Candle };
export const STUDIES = ["vwap", "sma", "daily", "ema", "pivot", "missed", "willy", "volume", "session", "dilution"] as const;
export type Study = (typeof STUDIES)[number];
/** Where things ended up, in pixels from the pane's top left, for what floats over the drawing. */
export type Placed = { deals: (number | undefined)[]; x: number | null; price: number | null; pivot: number | null; space: number; width: number; height: number };
export type Scene = {
  dilution?: DilutionView;
  colors: Record<"up" | "down" | "text" | "back" | "muted" | "sma" | "daily" | "vwap" | "ema" | "breach" | "deep" | "day" | "draw" | "pre" | "post", Rgb>;
  dark: boolean;
  font: string;
  fontSize: number;
  digits: number;
  /** The name written faintly behind everything, and how strong it is: 0 (none) to 1. */
  watermark: { symbol: string; name: string | null; shade: number };
  on: Record<Study, boolean>;
  frame: Frame;
  pivot: number | null;
  missed: MissedPivot[];
  /** Today's low and high so far: a missed pivot between them has been reached. */
  reached: readonly [number, number] | null;
  /** The height at the top that the floating panels cover: the hour names start under it. */
  top: number;
  /** The heights at the bottom that volume and the Willy strip stand in; 0 when one is off or does not fit. */
  volume: number;
  strip: number;
  /**
   * The numbers beside the parts under the candles. Whatever draws a part adds its own to the list in
   * draw(), and they appear at the right with the price numbers.
   */
  levels: AxisLevel[];
  /** Set by the numbers at the right: draws them again. They are drawn before the chart is, so a change needs it. */
  relevel?: () => void;
  /** The part of the day at the right edge, as `hours` numbers it. The price numbers stand on its shade. */
  edge: () => 0 | 1 | 2;
  /** The newest value of each line, tagged beside the price numbers, and the heights that other tags cover there. */
  tags: () => { values: { y: number; value: number; color: Rgb; plain?: boolean }[]; price: number | null; taken: [number, number][] };
  strikeLabels?: (labels: Map<number, { top: number; height: number; width: number }>) => void;
  placed: (at: Placed) => void;
};
type Data = PaneRendererCustomData<Time, Item>;
type Target = Parameters<ICustomSeriesPaneRenderer["draw"]>[0];
type ToY = Parameters<ICustomSeriesPaneRenderer["draw"]>[1];

const rgba = ([r, g, b]: Rgb, alpha = 1) => `rgba(${r},${g},${b},${alpha})`;
const blend = (a: Rgb, b: Rgb, share: number): Rgb => [0, 1, 2].map((i) => Math.round(a[i] * share + b[i] * (1 - share))) as unknown as Rgb;
/** 1 when the whole candle is before 9:30 AM, 2 from 4 PM, 0 with any of the regular session in it. */
export const hours = (t: number, frame: Frame) => (easternMinute(t) + frame <= 570 ? 1 : easternMinute(t) >= 960 ? 2 : 0);
/** A number for each month in New York. */
const monthOf = (t: number) => {
  const day = new Date(easternClock(t));
  return day.getUTCFullYear() * 12 + day.getUTCMonth();
};
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** The same number for a pivot's month, which is written "Aug 26". */
const monthNamed = (name: string) => (2000 + Number(name.slice(4))) * 12 + MONTHS.findIndex((month) => month.startsWith(name.slice(0, 3)));
/** A chart that shows months at a time: a day is only a few candles. */
export const long = (frame: Frame) => frame >= 240;
export const HOURS = ["Regular hours", "Pre-market", "After hours"] as const;
/** The shade behind a part of the day: warm before the open, cool after the close, none in the regular hours. */
const tint = ({ on, dark, colors, frame }: Scene, part: 0 | 1 | 2) => (part && on.session && !long(frame) ? rgba(part === 1 ? colors.pre : colors.post, dark ? 0.09 : 0.07) : null);

/** How far down a Willy value stands in the strip between `water` and H. */
const depthIn = (water: number, H: number, ry: number) => (v: number) => water + 7 * ry + (-v / 100) * (H - water - 14 * ry);
/** The water of the Willy strip from x to x + w, with its top at `water` and its bottom at H. */
function pour(ctx: CanvasRenderingContext2D, { colors: { back, breach, deep, text }, dark }: Scene, x: number, w: number, water: number, H: number, ry: number) {
  const depth = depthIn(water, H, ry);
  const surface = Math.round(depth(SURFACE)), floor = Math.round(depth(FLOOR));
  const fill = (color: string | CanvasGradient, y: number, h: number) => { ctx.fillStyle = color; ctx.fillRect(x, y, w, h); };
  fill(rgba(back, dark ? 0.35 : 0.5), water, H - water);
  const sea = ctx.createLinearGradient(0, surface, 0, H);
  sea.addColorStop(0, rgba(breach, 0.07));
  sea.addColorStop(1, rgba(breach, dark ? 0.3 : 0.22));
  fill(sea, surface, H - surface);
  fill(rgba(deep, 0.13), floor, H - floor);
  fill(rgba(text, 0.14), water, Math.max(1, Math.round(ry)));
  return { depth, surface, floor };
}

/** The newest value of each line, as a small tag at its height. Tags that would meet move apart, away from the price. */
function tag(ctx: CanvasRenderingContext2D, scene: Scene, W: number, floor: number, width: number, rx: number, ry: number) {
  const { values, price, taken } = scene.tags(), tall = scene.fontSize + 6, half = tall / 2, middle = price ?? 0;
  const put = (list: typeof values, way: 1 | -1) => {
    const filled = taken.map(([a, b]) => [a, b] as const);
    for (const { y: at, value, color, plain } of list) {
      let y = at;
      for (let moved = true; moved; ) {
        moved = false;
        for (const [a, b] of filled) if (y + half > a && y - half < b) { y = way === 1 ? b + half + 0.01 : a - half - 0.01; moved = true; }
      }
      if (y - half < 0 || y + half > floor) continue;
      filled.push([y - half - 1, y + half + 1]);
      ctx.beginPath();
      ctx.roundRect(3 * rx, Math.round((y - half) * ry), W - 6 * rx, Math.round(tall * ry), half * ry);
      ctx.fillStyle = rgba(plain ? scene.colors.back : color);
      ctx.fill();
      if (plain) {
        ctx.strokeStyle = rgba(color, 0.7);
        ctx.lineWidth = Math.max(1, Math.round(ry));
        ctx.stroke();
      }
      ctx.fillStyle = rgba(plain ? color : scene.colors.back);
      ctx.fillText(value.toFixed(scene.digits), W / 2, (y + 0.5) * ry, (width - 10) * rx);
    }
  };
  ctx.save();
  ctx.font = `650 ${scene.fontSize * ry}px ${scene.font}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  put(values.filter(({ y }) => y < middle).sort((a, b) => b.y - a.y), -1);
  put(values.filter(({ y }) => y >= middle).sort((a, b) => a.y - b.y), 1);
  ctx.restore();
}

/**
 * The strip with the price numbers, on the same ground as the chart beside it. The numbers stop where
 * volume and the Willy strip begin: under there a price means nothing, and each part has its own numbers.
 */
export function plushEdge(scene: Scene): ISeriesPrimitive<Time> {
  const views = [{
    renderer: () => ({
      draw: (target: Target) => target.useBitmapCoordinateSpace(({ context: ctx, bitmapSize: { width: W, height: H }, horizontalPixelRatio: rx, verticalPixelRatio: ry }) => {
        const water = H - Math.round(scene.strip * ry), low = water - (scene.volume + 6) * ry;
        ctx.save();
        if (scene.strip + scene.volume > 0) {
          const gone = ctx.createLinearGradient(0, low, 0, low + 12 * ry);
          gone.addColorStop(0, "rgba(0,0,0,0)");
          gone.addColorStop(1, "#000");
          ctx.globalCompositeOperation = "destination-out";
          ctx.fillStyle = gone;
          ctx.fillRect(0, low, W, H - low);
          ctx.globalCompositeOperation = "source-over";
        }
        if (scene.strip > 0) pour(ctx, scene, 0, W, water, H, ry);
        const shade = tint(scene, scene.edge());
        if (shade) {
          // Under the numbers, which are drawn already.
          ctx.globalCompositeOperation = "destination-over";
          ctx.fillStyle = shade;
          ctx.fillRect(0, 0, W, H);
        }
        ctx.restore();
        ctx.save();
        ctx.font = `${scene.fontSize * ry}px ${scene.font}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = rgba(scene.colors.muted);
        for (const { y, text } of scene.levels) ctx.fillText(text, W / 2, (y + 0.5) * ry, W - 6 * rx);
        ctx.restore();
        tag(ctx, scene, W, scene.strip + scene.volume > 0 ? low / ry : H / ry, W / rx, rx, ry);
      }),
    }),
  }];
  return {
    priceAxisPaneViews: () => views,
    attached: ({ requestUpdate }) => { scene.relevel = requestUpdate; },
    detached: () => { scene.relevel = undefined; },
  };
}
/** The marks as members know them, on the chart and in words. */
export const MARKS: Record<WillyMark, { tag: string; words: string }> = {
  free: { tag: "FREE", words: "Free Willy" },
  freeA: { tag: "FREE A", words: "Free Willy A" },
  splash: { tag: "SPLASH", words: "Splash" },
  bigSplash: { tag: "BIG SPLASH", words: "Big Splash" },
};
const rises = (mark: WillyMark) => mark === "free" || mark === "freeA";

function draw(target: Target, toY: ToY, { bars, barSpacing, visibleRange }: Data, scene: Scene) {
  target.useBitmapCoordinateSpace(({ context: ctx, bitmapSize: { width: W, height: H }, horizontalPixelRatio: rx, verticalPixelRatio: ry }) => {
    const last = bars[bars.length - 1];
    const dilution = scene.on.dilution ? scene.dilution : undefined;
    const days = new Map<number, number>();
    if (dilution?.deals.length && visibleRange) {
      for (let i = visibleRange.from; i < visibleRange.to; i++) {
        const { x, originalData } = bars[i];
        if (x < 0 || x > W / rx) continue;
        const date = easternDay(originalData.candle.t);
        if (!days.has(date)) days.set(date, x);
      }
    }
    scene.placed({
      deals: dilution ? dealPositions(dilution.deals, days) : [],
      x: last && visibleRange && visibleRange.to >= bars.length ? last.x : null,
      price: last ? toY(last.originalData.candle.c) : null,
      pivot: scene.pivot === null ? null : toY(scene.pivot),
      space: barSpacing, width: W / rx, height: H / ry,
    });
    if (!visibleRange || visibleRange.to <= visibleRange.from) { scene.strikeLabels?.(new Map()); return; }
    const { from, to } = visibleRange;
    const { on } = scene;
    const { up, down, text, back, muted, sma, daily, vwap, ema, breach, deep, day } = scene.colors;
    const candle = (i: number) => bars[i].originalData.candle;
    const first = bars[from].x;
    const X = (i: number) => Math.round((first + (i - from) * barSpacing) * rx);
    const Y = (price: number) => Math.round((toY(price) ?? 0) * ry);
    const half = (barSpacing * rx) / 2;
    const shadow = `rgba(0,0,0,${scene.dark ? 0.42 : 0.13})`;
    // From the bottom up: the Willy strip, volume, then the candles.
    const strip = Math.round(scene.strip * ry), water = H - strip;
    const room = Math.round(scene.volume * ry), ground = water - room;
    const ceiling = (scene.top + 6) * ry;
    const levels: AxisLevel[] = [];
    // The lines of the price numbers end with the candles: under them they would seem to belong to other numbers.
    if (H > ground) {
      ctx.save();
      ctx.globalCompositeOperation = "destination-out";
      ctx.fillRect(0, ground, W, H - ground);
      ctx.restore();
    }
    const small = `600 ${scene.fontSize * ry}px ${scene.font}`;
    const months = long(scene.frame);
    /** Where a month begins on the chart: a pivot counts from there on. */
    const begins = (month: number) => {
      let low = 0, high = bars.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (monthOf(candle(middle).t) < month) low = middle + 1;
        else high = middle;
      }
      return low === 0 ? 0 : Math.max(0, X(low) - half);
    };

    // The watermark: the symbol, and under it the time frame, in the middle of the room the candles have.
    if (scene.watermark.shade > 0) {
      const { symbol, name, shade } = scene.watermark, room = ground - ceiling;
      const face = (weight: number, size: number) => { ctx.font = `${weight} ${size}px ${scene.font}`; };
      face(750, 100);
      const size = Math.min(room * 0.4, 170 * ry, (W * 0.62 * 100) / ctx.measureText(symbol).width);
      if (size >= 12 * ry) {
        ctx.save();
        ctx.fillStyle = rgba(text, shade * 0.4);
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        face(750, size);
        ctx.fillText(symbol, W / 2, ceiling + room / 2 - size * 0.14);
        const under = name ? `${name} · ${frameName(scene.frame)}` : frameName(scene.frame);
        face(600, 100);
        face(600, Math.min(size * 0.2, (W * 0.7 * 100) / ctx.measureText(under).width));
        ctx.fillText(under, W / 2, ceiling + room / 2 + size * 0.5);
        ctx.restore();
      }
    }

    // The parts of the day, each with its shade and its name, and a fine line where one day ends.
    ctx.font = small;
    ctx.textBaseline = "top";
    for (let i = from + 1, start = from; i <= to; i++) {
      const a = candle(start).t, b = i < to ? candle(i).t : null;
      const nextDay = b !== null && (months ? monthOf(b) !== monthOf(a) : easternDay(b) !== easternDay(a));
      const part = months ? 0 : hours(a, scene.frame);
      if (b !== null && (months || hours(b, scene.frame) === part) && !nextDay) continue;
      // The newest part goes on to the edge.
      const x0 = X(start) - half, x1 = b === null ? W : X(i - 1) + half;
      if (on.session || months) {
        const shade = tint(scene, part);
        if (shade) {
          ctx.fillStyle = shade;
          ctx.fillRect(x0, 0, x1 - x0, H);
        }
        const name = months ? MONTHS[monthOf(a) % 12] : HOURS[part], x = Math.max(x0, 0) + 10 * rx;
        if (x + ctx.measureText(name).width < x1 - 6 * rx) {
          ctx.fillStyle = rgba(muted);
          ctx.fillText(name, x, ceiling);
        }
      }
      if (nextDay) {
        ctx.fillStyle = rgba(text, 0.22);
        for (let y = 0; y < H; y += 6 * ry) ctx.fillRect(Math.round(x1), y, Math.max(1, Math.round(rx)), 2 * ry);
      }
      start = i;
    }

    // One width for a candle's body and its volume.
    const wide = Math.max(1, Math.min(Math.floor(barSpacing * 0.72), 26));
    const wick = Math.max(1, Math.round(Math.min(2, Math.max(1, wide * 0.16)) * rx));
    let body = Math.max(1, Math.round(wide * rx));
    if ((body - wick) % 2) body += 1;
    const plush = body >= 5 * rx;
    const rim = plush ? Math.max(1, Math.round(1.5 * rx)) : 1;
    const corner = plush ? Math.min(body * 0.32, 5 * rx) : 0;
    ctx.lineCap = ctx.lineJoin = "round";

    // Volume: a soft bar with a firm top edge. A candle with three times its average or more is solid,
    // and the average itself runs through the bars as a line.
    if (room > 0) {
      const average = (c: Candle) => (c.rvol !== null && c.rvol > 0 ? c.v / c.rvol : null);
      let most = 0;
      for (let i = from; i < to; i++) most = Math.max(most, candle(i).v, average(candle(i)) ?? 0);
      const tall = room - 4 * ry;
      if (most > 0 && tall > 0) {
        ctx.fillStyle = rgba(text, 0.08);
        for (const v of roundLevels(most, tall / ry, scene.fontSize * 1.6)) {
          const y = Math.round(water - (v / most) * tall);
          levels.push({ y: y / ry, text: short(v) });
          ctx.fillRect(0, y, W, Math.max(1, Math.round(ry)));
        }
        const bodies = [new Path2D(), new Path2D()], heavy = [new Path2D(), new Path2D()], tops = [new Path2D(), new Path2D()];
        const lip = Math.max(1, Math.round(2 * ry));
        for (let i = from; i < to; i++) {
          const c = candle(i);
          if (c.v <= 0) continue;
          const h = Math.max(1, Math.round((c.v / most) * tall)), left = X(i) - Math.floor(body / 2), r = Math.min(corner, h);
          const which = c.c >= c.o ? 0 : 1;
          (c.rvol !== null && c.rvol >= BIG_VOLUME ? heavy : bodies)[which].roundRect(left, water - h, body, h, [r, r, 0, 0]);
          tops[which].roundRect(left, water - h, body, Math.min(h, lip), [r, r, 0, 0]);
        }
        [up, down].forEach((color, which) => {
          const fade = ctx.createLinearGradient(0, water - tall, 0, water);
          fade.addColorStop(0, rgba(color, which ? 0.5 : 0.3));
          fade.addColorStop(1, rgba(color, which ? 0.2 : 0.1));
          ctx.fillStyle = fade;
          ctx.fill(bodies[which]);
          ctx.fillStyle = rgba(color, 0.9);
          ctx.fill(tops[which]);
          ctx.fill(heavy[which]);
        });
        const line = new Path2D();
        let pen = false;
        for (let i = Math.max(0, from - 1); i < Math.min(bars.length, to + 1); i++) {
          const a = average(candle(i));
          if (a === null) { pen = false; continue; }
          const y = water - (a / most) * tall;
          if (pen) line.lineTo(X(i), y);
          else line.moveTo(X(i), y);
          pen = true;
        }
        ctx.strokeStyle = rgba(text, 0.6);
        ctx.lineWidth = 1.25 * ry;
        ctx.stroke(line);
      }
    }

    if (strip > 0) {
      const depth = depthIn(water, H, ry);
      for (const v of [SURFACE, (SURFACE + FLOOR) / 2, FLOOR]) levels.push({ y: Math.round(depth(v)) / ry, text: `−${-v}` });
    }
    if (JSON.stringify(levels) !== JSON.stringify(scene.levels)) {
      scene.levels = levels;
      scene.relevel?.();
    }

    // Missed monthly pivots: a quiet dashed line with its month. One that today's prices have reached is
    // fainter and says so. When none is in view, the nearest above and below are named at the edges.
    if (on.missed && scene.missed.length) {
      ctx.font = small;
      ctx.textAlign = "right";
      const right = W - 8 * rx;
      const reached = (price: number) => scene.reached !== null && price >= scene.reached[0] && price <= scene.reached[1];
      let above: MissedPivot | null = null, below: MissedPivot | null = null, seen = 0;
      for (const pivot of scene.missed) {
        const y = Y(pivot.price);
        if (y < ceiling) { if (!reached(pivot.price) && (!above || pivot.price < above.price)) above = pivot; continue; }
        if (y > ground - 4 * ry) { if (!reached(pivot.price) && (!below || pivot.price > below.price)) below = pivot; continue; }
        const done = reached(pivot.price);
        const start = begins(monthNamed(pivot.month));
        if (start >= W) continue;
        if (!done) seen++;
        ctx.beginPath();
        ctx.moveTo(start, y + 0.5);
        ctx.lineTo(W, y + 0.5);
        ctx.setLineDash(done ? [2 * rx, 6 * rx] : [7 * rx, 5 * rx]);
        ctx.lineWidth = Math.max(1, Math.round(1.25 * ry));
        ctx.lineCap = "butt";
        ctx.strokeStyle = rgba(text, done ? 0.3 : 0.5);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.lineCap = "round";
        ctx.textBaseline = "bottom";
        ctx.fillStyle = rgba(muted);
        ctx.fillText(`${done ? "Reached" : "Missed"} pivot ${pivot.month}  ${pivot.price.toFixed(scene.digits)}`, right, y - 3 * ry);
      }
      if (!seen) {
        ctx.fillStyle = rgba(muted);
        ctx.textBaseline = "top";
        if (above) ctx.fillText(`↑ Missed pivot ${above.month}  ${above.price.toFixed(scene.digits)}`, right, ceiling);
        ctx.textBaseline = "bottom";
        if (below) ctx.fillText(`↓ Missed pivot ${below.month}  ${below.price.toFixed(scene.digits)}`, right, ground - 6 * ry);
      }
      ctx.textAlign = "left";
    }

    // The current monthly pivot: a row of dots from edge to edge.
    if (on.pivot && scene.pivot !== null) {
      const y = Y(scene.pivot);
      ctx.beginPath();
      ctx.moveTo(last ? begins(monthOf(last.originalData.candle.t)) : 0, y);
      ctx.lineTo(W, y);
      ctx.setLineDash([0.01, 7 * rx]);
      ctx.lineWidth = 2.6 * ry;
      ctx.strokeStyle = rgba(text, 0.7);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // The study lines, point to point. The VWAP starts again each day.
    const trace = (value: (c: Candle) => number | null, y: (v: number) => number, daily = false) => {
      const path = new Path2D();
      let pen = false;
      for (let i = Math.max(0, from - 1); i < Math.min(bars.length, to + 1); i++) {
        const v = value(candle(i));
        if (v === null || (daily && i > 0 && easternDay(candle(i).t) !== easternDay(candle(i - 1).t))) pen = false;
        if (v === null) continue;
        if (pen) path.lineTo(X(i), y(v));
        else path.moveTo(X(i), y(v));
        pen = true;
      }
      return path;
    };
    const price = (v: number) => (toY(v) ?? 0) * ry;
    // The 200 SMA and the VWAP are each lifted off the page by a shadow.
    const study = (path: Path2D, color: Rgb) => {
      ctx.save();
      ctx.translate(0, 3 * ry);
      ctx.strokeStyle = shadow;
      ctx.lineWidth = 4.5 * ry;
      ctx.stroke(path);
      ctx.restore();
      ctx.strokeStyle = rgba(color);
      ctx.lineWidth = 2.25 * ry;
      ctx.stroke(path);
    };
    if (on.sma) study(trace((c) => c.sma, price), sma);
    if (on.daily) {
      study(trace((c) => c.daily, price), daily);
      // Often far from the candles: when it is out of sight, its place is named at the edge it is beyond.
      const value = candle(to - 1).daily, y = value === null ? null : price(value);
      if (value !== null && y !== null && (y < ceiling || y > ground)) {
        const row = (scene.fontSize + 6) * ry;
        ctx.font = small;
        ctx.textAlign = "right";
        ctx.textBaseline = y < ceiling ? "top" : "bottom";
        ctx.fillStyle = rgba(daily);
        ctx.fillText(`${y < ceiling ? "↑" : "↓"} Daily 200 SMA  ${value.toFixed(scene.digits)}`, W - 8 * rx, y < ceiling ? ceiling + row : ground - 6 * ry - row);
        ctx.textAlign = "left";
      }
    }
    if (on.vwap) study(trace((c) => c.vwap, price, true), vwap);
    // The 9 EMA runs through the candles, so it is one fine line under them.
    if (on.ema) {
      ctx.strokeStyle = rgba(ema, 0.85);
      ctx.lineWidth = 1.5 * ry;
      ctx.stroke(trace((c) => c.ema, price));
    }

    // The candles.
    const under = new Path2D(), wicks = [new Path2D(), new Path2D()], solid = [new Path2D(), new Path2D()];
    const glass = new Path2D(), rims = new Path2D(), shine = [new Path2D(), new Path2D()];
    const flat = Math.max(1, Math.round(ry));
    for (let i = from; i < to; i++) {
      const c = candle(i), which = c.c >= c.o ? 0 : 1;
      const left = X(i) - Math.floor(body / 2), stem = left + (body - wick) / 2;
      const open = Y(c.o), close = Y(c.c), high = Y(c.h), low = Y(c.l);
      const top = Math.min(open, close), tall = Math.max(Math.abs(open - close), flat), r = Math.min(corner, tall / 2);
      if (high < top) wicks[which].rect(stem, high, wick, top - high);
      if (low > top + tall) wicks[which].rect(stem, top + tall, wick, low - top - tall);
      if (plush) under.roundRect(left + Math.round(1.5 * rx), top + Math.round(2.5 * ry), body, tall, r);
      if (which === 0 && body >= 3 && tall >= 2 * rim + 1) {
        glass.roundRect(left, top, body, tall, r);
        rims.roundRect(left + rim / 2, top + rim / 2, body - rim, tall - rim, Math.max(0, r - rim / 2));
      } else solid[which].roundRect(left, top, body, tall, r);
      const inset = rim + Math.round(ry);
      if (plush && tall >= 7 * ry) shine[which].roundRect(left + rim + Math.round(rx / 2), top + inset, Math.max(1, Math.round(body * 0.2)), tall - 2 * inset, body);
    }
    ctx.fillStyle = shadow;
    ctx.fill(under);
    [up, down].forEach((color, which) => {
      ctx.fillStyle = rgba(color);
      ctx.fill(wicks[which]);
      ctx.fill(solid[which]);
    });
    ctx.fillStyle = rgba(blend(up, back, 0.2));
    ctx.fill(glass);
    ctx.strokeStyle = rgba(up);
    ctx.lineWidth = rim;
    ctx.stroke(rims);
    ctx.fillStyle = `rgba(255,255,255,${scene.dark ? 0.2 : 0.75})`;
    ctx.fill(shine[0]);
    ctx.fillStyle = "rgba(255,255,255,0.3)";
    ctx.fill(shine[1]);

    if (dilution && last) {
      const strikes = visibleStrikes(dilution.warrants, last.originalData.candle.c, toY, ceiling / ry, ground / ry);
      ctx.save();
      ctx.font = small;
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.lineWidth = ry;
      ctx.strokeStyle = rgba(breach, 0.85);
      ctx.setLineDash([5 * rx, 4 * rx]);
      const right = W - 7 * rx, gap = (scene.fontSize + 5) * ry;
      const links = new Map<number, { top: number; height: number; width: number }>();
      const labels: number[] = [];
      for (const { warrant, y } of strikes) {
        const line = y * ry;
        ctx.beginPath();
        ctx.moveTo(0, line);
        ctx.lineTo(W, line);
        ctx.stroke();
        const text = warrantLabel(warrant);
        const width = ctx.measureText(text).width + 6 * rx;
        let center = Math.max(ceiling + gap / 2, line - gap / 2);
        for (let step = 1; step <= 8 && labels.some(other => Math.abs(other - center) < gap - 0.1); step++) {
          const offset = Math.ceil(step / 2) * gap * (step % 2 ? 1 : -1);
          center = Math.max(ceiling + gap / 2, Math.min(ground - gap / 2, line - gap / 2 + offset));
        }
        links.set(dilution.warrants.indexOf(warrant), { top: (center - gap / 2) / ry, height: gap / ry, width: width / rx });
        labels.push(center);
        ctx.fillStyle = rgba(back, 0.94);
        ctx.fillRect(right - width, center - gap / 2, width + 3 * rx, gap);
        ctx.fillStyle = rgba(breach);
        ctx.fillText(text, right, center);
      }
      scene.strikeLabels?.(links);
      ctx.restore();
    }

    if (!on.willy) return;

    // The marks on the candles: FREE under one, SPLASH over one, each on a short stem. A tag stays clear of
    // every candle it spans, and steps further out when the tag before it is in the way.
    ctx.font = `700 ${scene.fontSize * 0.92 * ry}px ${scene.font}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const tagTall = Math.round((scene.fontSize + 7) * ry), step = tagTall + 3 * ry;
    const taken: number[][] = [[], []];
    for (let i = from; i < to; i++) {
      const c = candle(i);
      if (!c.mark) continue;
      const rising = rises(c.mark), color = rising ? breach : deep, x = X(i), side = rising ? 0 : 1;
      const tip = rising ? Y(c.l) + 3 * ry : Y(c.h) - 3 * ry;
      if (barSpacing < 2.5) {
        // Too many candles for words: a small arrow.
        const s = 4 * rx, y = rising ? tip + 2 * ry : tip - 2 * ry;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x - s, y + (rising ? 1.6 : -1.6) * s);
        ctx.lineTo(x + s, y + (rising ? 1.6 : -1.6) * s);
        ctx.closePath();
        ctx.fillStyle = rgba(color);
        ctx.fill();
        continue;
      }
      const tag = MARKS[c.mark].tag, width = Math.round(ctx.measureText(tag).width + 13 * rx);
      const left = Math.min(Math.max(x - width / 2, 2 * rx), W - width - 2 * rx);
      const reach = Math.ceil((width / 2 + half) / (barSpacing * rx));
      let edge = tip;
      for (let k = Math.max(from, i - reach); k < Math.min(to, i + reach + 1); k++) edge = rising ? Math.max(edge, Y(candle(k).l)) : Math.min(edge, Y(candle(k).h));
      let row = taken[side].findIndex((end) => end <= left - 3 * rx);
      if (row < 0) row = taken[side].length < 3 ? taken[side].length : 0;
      taken[side][row] = left + width;
      const y = rising ? Math.min(edge + 8 * ry + row * step, water - tagTall - 2 * ry) : Math.max(edge - 8 * ry - tagTall - row * step, scene.top * ry + 3 * ry);
      ctx.strokeStyle = rgba(color);
      ctx.lineWidth = Math.max(1, Math.round(1.25 * rx));
      ctx.beginPath();
      ctx.moveTo(x, tip);
      ctx.lineTo(x, rising ? y : y + tagTall);
      ctx.stroke();
      ctx.beginPath();
      ctx.roundRect(left, y, width, tagTall, tagTall / 2);
      ctx.fillStyle = rgba(back);
      ctx.fill();
      ctx.lineWidth = Math.max(1, Math.round(1.5 * rx));
      ctx.stroke();
      ctx.fillStyle = rgba(text);
      ctx.fillText(tag, left + width / 2, y + tagTall / 2 + ry / 2);
    }
    ctx.textAlign = "left";
    if (strip <= 0) return;

    // Willy, as water. 0 is the top of the strip and -100 the bottom: above the surface (-20) is air, and
    // the water darkens down to the floor (-80). The line is exact: it only changes color where it crosses.
    const { depth, surface, floor } = pour(ctx, scene, 0, W, water, H, ry);
    // Heavy volume while above the surface, behind the lines.
    ctx.fillStyle = rgba(day, 0.2);
    for (let i = from; i < to; i++) if (candle(i).heavy) ctx.fillRect(X(i) - half, water, 2 * half, strip);
    ctx.lineWidth = Math.max(1, Math.round(ry));
    ctx.lineCap = "butt";
    for (const [y, color, dash] of [[surface, breach, []], [floor, deep, [4 * rx, 4 * rx]]] as const) {
      ctx.beginPath();
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(W, y + 0.5);
      ctx.setLineDash([...dash]);
      ctx.strokeStyle = rgba(color, 0.75);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.lineCap = "round";

    // Day Willy: a fine line of its own.
    ctx.strokeStyle = rgba(day);
    ctx.lineWidth = 1.25 * ry;
    if (!months) ctx.stroke(trace((c) => c.dayWilly, depth, true));

    // Willy: its back out of the water is filled, and so is its dive under the floor.
    const line = trace((c) => c.willy, depth);
    const fill = (level: number, top: number, bottom: number, color: Rgb) => {
      const area = new Path2D();
      let start = -1;
      for (let i = Math.max(0, from - 1); i <= Math.min(bars.length, to + 1); i++) {
        const v = i < Math.min(bars.length, to + 1) ? candle(i).willy : null;
        if (v === null) {
          if (start >= 0) { area.lineTo(X(i - 1), level); area.closePath(); }
          start = -1;
        } else if (start < 0) { start = i; area.moveTo(X(i), level); area.lineTo(X(i), depth(v)); }
        else area.lineTo(X(i), depth(v));
      }
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, top, W, bottom - top);
      ctx.clip();
      ctx.fillStyle = rgba(color, 0.3);
      ctx.fill(area);
      ctx.strokeStyle = rgba(color);
      ctx.lineWidth = 2 * ry;
      ctx.stroke(line);
      ctx.restore();
    };
    fill(surface, water, surface, breach);
    fill(floor, floor, H, deep);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, surface, W, floor - surface);
    ctx.clip();
    ctx.strokeStyle = rgba(muted);
    ctx.lineWidth = 2 * ry;
    ctx.stroke(line);
    ctx.restore();

    // The marks in the water: a Free Willy rises from the floor, a Splash leaves rings on the surface.
    for (let i = from; i < to; i++) {
      const mark = candle(i).mark;
      if (!mark) continue;
      const x = X(i);
      if (rises(mark)) {
        const s = 4.5 * rx, y = H - 3 * ry;
        ctx.beginPath();
        ctx.moveTo(x, y - 1.7 * s);
        ctx.lineTo(x - s, y);
        ctx.lineTo(x + s, y);
        ctx.closePath();
        ctx.fillStyle = rgba(breach);
        ctx.fill();
        if (mark === "freeA") {
          ctx.beginPath();
          ctx.arc(x, y - 1.7 * s - 4 * ry, 2 * rx, 0, 2 * Math.PI);
          ctx.fill();
        }
      } else {
        ctx.strokeStyle = rgba(deep);
        ctx.lineWidth = Math.max(1, 1.5 * ry);
        for (let ring = 0; ring < (mark === "bigSplash" ? 3 : 2); ring++) {
          ctx.globalAlpha = 1 - ring * 0.3;
          ctx.beginPath();
          ctx.ellipse(x, surface, (5 + ring * 5) * rx, (1.6 + ring * 1.5) * ry, 0, 0, 2 * Math.PI);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      }
    }
  });
}

/** One series holds everything a candle carries: its prices, its volume, and its studies as they stood at it. */
export function plushView(scene: Scene, defaults: CustomSeriesOptions): ICustomSeriesPaneView<Time, Item, CustomSeriesOptions> {
  let data: Data = { bars: [], barSpacing: 6, visibleRange: null };
  const renderer: ICustomSeriesPaneRenderer = { draw: (target, toY) => draw(target, toY, data, scene) };
  return {
    renderer: () => renderer,
    update: (next) => { data = next; },
    // The lines that are switched on stay in view with the candles: the scale covers them too.
    priceValueBuilder({ candle: c }): CustomSeriesPricePlotValues {
      const lines = [scene.on.sma ? c.sma : null, scene.on.vwap ? c.vwap : null, scene.on.ema ? c.ema : null].filter((v): v is number => v !== null);
      return [Math.min(c.l, ...lines), Math.max(c.h, ...lines), c.c];
    },
    isWhitespace: (item): item is CustomSeriesWhitespaceData<Time> => !("candle" in item),
    defaultOptions: () => defaults,
  };
}
