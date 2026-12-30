// How the live chart is drawn: the hours outside the regular session as haze, soft volume, the two
// study lines with a shadow under them, the monthly pivot as a row of dots, and the candles as small
// rounded bodies. A candle that closed at or above its open is glass (a pale body with a rim); one
// that closed lower is solid, so the two differ by more than their color. Every mark is drawn where
// its number says: nothing is smoothed, and a wick always runs from the body to the high and the low.
import type { CustomData, CustomSeriesOptions, CustomSeriesPricePlotValues, CustomSeriesWhitespaceData, ICustomSeriesPaneRenderer, ICustomSeriesPaneView, PaneRendererCustomData, Time } from "lightweight-charts";
import { easternDay, easternMinute, type Candle } from "@/lib/liveChart/bars";

export type Rgb = readonly [number, number, number];
export type Item = CustomData<Time> & { candle: Candle };
/** Where things ended up, in pixels from the pane's top left, for what floats over the drawing. */
export type Placed = { x: number | null; price: number | null; pivot: number | null; space: number; width: number; height: number };
export type Scene = {
  colors: Record<"up" | "down" | "text" | "back" | "muted" | "sma" | "vwap", Rgb>;
  dark: boolean;
  font: string;
  fontSize: number;
  pivot: number | null;
  /** The height at the top that the floating panels cover: the hour names start under it. */
  top: number;
  placed: (at: Placed) => void;
};
type Data = PaneRendererCustomData<Time, Item>;
type Target = Parameters<ICustomSeriesPaneRenderer["draw"]>[0];
type ToY = Parameters<ICustomSeriesPaneRenderer["draw"]>[1];

const rgba = ([r, g, b]: Rgb, alpha = 1) => `rgba(${r},${g},${b},${alpha})`;
const blend = (a: Rgb, b: Rgb, share: number): Rgb => [0, 1, 2].map((i) => Math.round(a[i] * share + b[i] * (1 - share))) as unknown as Rgb;
/** 1 before 9:30 AM, 2 from 4 PM, 0 in the regular session. */
export const hours = (t: number) => (easternMinute(t) < 570 ? 1 : easternMinute(t) >= 960 ? 2 : 0);
export const HOURS = ["", "Pre-market", "After hours"] as const;
/** The share of the height that volume stands in. */
export const VOLUME_SHARE = 0.16;

function draw(target: Target, toY: ToY, { bars, barSpacing, visibleRange }: Data, scene: Scene) {
  target.useBitmapCoordinateSpace(({ context: ctx, bitmapSize: { width: W, height: H }, horizontalPixelRatio: rx, verticalPixelRatio: ry }) => {
    const last = bars[bars.length - 1];
    scene.placed({
      x: last && visibleRange && visibleRange.to >= bars.length ? last.x : null,
      price: last ? toY(last.originalData.candle.c) : null,
      pivot: scene.pivot === null ? null : toY(scene.pivot),
      space: barSpacing, width: W / rx, height: H / ry,
    });
    if (!visibleRange || visibleRange.to <= visibleRange.from) return;
    const { from, to } = visibleRange;
    const { up, down, text, back, muted, sma, vwap } = scene.colors;
    const candle = (i: number) => bars[i].originalData.candle;
    const first = bars[from].x;
    const X = (i: number) => Math.round((first + (i - from) * barSpacing) * rx);
    const Y = (price: number) => Math.round((toY(price) ?? 0) * ry);
    const half = (barSpacing * rx) / 2;
    const shadow = `rgba(0,0,0,${scene.dark ? 0.42 : 0.13})`;

    // The hours outside 9:30 to 4, each with its name, and a fine line where one day ends.
    const haze = ctx.createLinearGradient(0, 0, 0, H);
    haze.addColorStop(0, rgba(text, 0.035));
    haze.addColorStop(1, rgba(text, 0.1));
    ctx.font = `600 ${scene.fontSize * ry}px ${scene.font}`;
    ctx.textBaseline = "top";
    for (let i = from + 1, start = from; i <= to; i++) {
      const a = candle(start).t, b = i < to ? candle(i).t : null;
      const nextDay = b !== null && easternDay(b) !== easternDay(a);
      if (b !== null && hours(b) === hours(a) && !nextDay) continue;
      const x0 = X(start) - half, x1 = X(i - 1) + half;
      if (hours(a)) {
        ctx.fillStyle = haze;
        ctx.fillRect(x0, 0, x1 - x0, H);
        const name = HOURS[hours(a)], x = Math.max(x0, 0) + 10 * rx;
        if (x + ctx.measureText(name).width < x1 - 6 * rx) {
          ctx.fillStyle = rgba(muted);
          ctx.fillText(name, x, (scene.top + 6) * ry);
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

    // Volume: a soft bar with a firm top edge, which is the part that is read.
    let most = 0;
    for (let i = from; i < to; i++) most = Math.max(most, candle(i).v);
    if (most > 0) {
      const tall = H * VOLUME_SHARE;
      const bodies = [new Path2D(), new Path2D()], tops = [new Path2D(), new Path2D()];
      const lip = Math.max(1, Math.round(2 * ry));
      for (let i = from; i < to; i++) {
        const c = candle(i);
        if (c.v <= 0) continue;
        const h = Math.max(1, Math.round((c.v / most) * tall)), left = X(i) - Math.floor(body / 2), r = Math.min(corner, h);
        const which = c.c >= c.o ? 0 : 1;
        bodies[which].roundRect(left, H - h, body, h, [r, r, 0, 0]);
        tops[which].roundRect(left, H - h, body, Math.min(h, lip), [r, r, 0, 0]);
      }
      [up, down].forEach((color, which) => {
        const fade = ctx.createLinearGradient(0, H - tall, 0, H);
        fade.addColorStop(0, rgba(color, which ? 0.5 : 0.3));
        fade.addColorStop(1, rgba(color, which ? 0.2 : 0.1));
        ctx.fillStyle = fade;
        ctx.fill(bodies[which]);
        ctx.fillStyle = rgba(color, 0.9);
        ctx.fill(tops[which]);
      });
    }

    // The monthly pivot: a row of dots from edge to edge.
    ctx.lineCap = ctx.lineJoin = "round";
    if (scene.pivot !== null) {
      const y = Y(scene.pivot);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
      ctx.setLineDash([0.01, 7 * rx]);
      ctx.lineWidth = 2.6 * ry;
      ctx.strokeStyle = rgba(text, 0.7);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // The 200 SMA and the VWAP, point to point, each lifted off the page by a shadow. The VWAP starts again each day.
    const study = (value: (c: Candle) => number | null, color: Rgb, daily: boolean) => {
      const path = new Path2D();
      let pen = false;
      for (let i = Math.max(0, from - 1); i < Math.min(bars.length, to + 1); i++) {
        const v = value(candle(i));
        if (v === null || (daily && i > 0 && easternDay(candle(i).t) !== easternDay(candle(i - 1).t))) pen = false;
        if (v === null) continue;
        const y = (toY(v) ?? 0) * ry;
        if (pen) path.lineTo(X(i), y);
        else path.moveTo(X(i), y);
        pen = true;
      }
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
    study((c) => c.sma, sma, false);
    study((c) => c.vwap, vwap, true);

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
  });
}

/** One series holds everything a candle carries: its prices, its volume, and both studies as they stood at it. */
export function plushView(scene: Scene, defaults: CustomSeriesOptions): ICustomSeriesPaneView<Time, Item, CustomSeriesOptions> {
  let data: Data = { bars: [], barSpacing: 6, visibleRange: null };
  const renderer: ICustomSeriesPaneRenderer = { draw: (target, toY) => draw(target, toY, data, scene) };
  return {
    renderer: () => renderer,
    update: (next) => { data = next; },
    // The lines stay in view with the candles: the scale covers them too.
    priceValueBuilder({ candle: c }): CustomSeriesPricePlotValues {
      return [Math.min(c.l, c.sma ?? c.l, c.vwap ?? c.l), Math.max(c.h, c.sma ?? c.h, c.vwap ?? c.h), c.c];
    },
    isWhitespace: (item): item is CustomSeriesWhitespaceData<Time> => !("candle" in item),
    defaultOptions: () => defaults,
  };
}
