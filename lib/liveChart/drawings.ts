// What is put on the live chart by hand: trend lines, arrows, price levels, boxes and text notes. Each is
// held by time and price, so it stays on its candles as the chart moves. Each stock has its own,
// shared by the member's charts.
import { MINUTE } from "./bars";
import type { Shape } from "./drawingTypes";
export * from "./drawingTypes";
export * from "./drawingStore";

export type Point = { x: number; y: number };
/** The part of a drawing under a pointer: one of its corners, or the whole of it. */
export type Grip = "a" | "b" | "all";

type Timed = { t: number }[];

/** Where a time stands among the candles: on the one it falls in. Past the newest, and before the oldest, each is `frame` minutes. */
export function indexAt(candles: Timed, t: number, frame = 2): number {
  const step = frame * MINUTE;
  const last = candles.length - 1;
  if (last < 0) return 0;
  if (t >= candles[last].t) return last + Math.floor((t - candles[last].t) / step);
  if (t < candles[0].t) return Math.floor((t - candles[0].t) / step);
  let low = 0, high = last;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (candles[middle].t <= t) low = middle;
    else high = middle - 1;
  }
  return low;
}

/** The time at a place among the candles: the other way round. */
export function timeAt(candles: Timed, index: number, frame = 2): number {
  const step = frame * MINUTE;
  const last = candles.length - 1, at = Math.round(index);
  if (last < 0) return 0;
  if (at > last) return candles[last].t + (at - last) * step;
  if (at < 0) return candles[0].t + at * step;
  return candles[at].t;
}

const far = (p: Point, q: Point) => Math.hypot(p.x - q.x, p.y - q.y);
/** How far a point is from the piece of line between two others. */
function fromLine(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x, dy = b.y - a.y, length = dx * dx + dy * dy;
  const along = length ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length)) : 0;
  return far(p, { x: a.x + along * dx, y: a.y + along * dy });
}

/** As indexAt and timeAt, with the part of a candle's width between: a note stays exactly where it was let go. */
export function placeAt(candles: Timed, t: number, frame = 2): number {
  const index = indexAt(candles, t, frame);
  return index + Math.min(Math.max((t - timeAt(candles, index, frame)) / (frame * MINUTE), 0), 0.999);
}
export function momentAt(candles: Timed, place: number, frame = 2): number {
  const index = Math.floor(place);
  return Math.round(timeAt(candles, index, frame) + (place - index) * frame * MINUTE);
}

/** The part of a drawing within `reach` pixels of `p`, or null. `a` and `b` are where its corners are on the screen. */
export function gripAt(kind: Shape["kind"], p: Point, a: Point, b: Point, reach: number): Grip | null {
  if (kind === "level") return Math.abs(p.y - a.y) <= reach ? "all" : null;
  if (far(p, a) <= reach + 2) return "a";
  if (far(p, b) <= reach + 2) return "b";
  if (kind === "line" || kind === "arrow") return fromLine(p, a, b) <= reach ? "all" : null;
  // A box is taken by its edges, so that what is inside it can still be read and moved.
  const c = { x: b.x, y: a.y }, d = { x: a.x, y: b.y };
  return Math.min(fromLine(p, a, c), fromLine(p, c, b), fromLine(p, b, d), fromLine(p, d, a)) <= reach ? "all" : null;
}

/** An arrow's head: its tip and its two back corners, `size` long. On an arrow shorter than two heads it shrinks. Null: no length yet, so nowhere to point. */
export function arrowHead(a: Point, b: Point, size: number): [Point, Point, Point] | null {
  const length = far(a, b);
  if (!length) return null;
  const long = Math.min(size, length / 2), dx = (b.x - a.x) / length, dy = (b.y - a.y) / length, half = long * 0.45;
  const back = { x: b.x - dx * long, y: b.y - dy * long };
  return [b, { x: back.x - dy * half, y: back.y + dx * half }, { x: back.x + dy * half, y: back.y - dx * half }];
}

