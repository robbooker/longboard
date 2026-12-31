// What is put on the live chart by hand: trend lines, arrows, price levels, boxes and text notes. A shape is
// held by time and price, so it stays on its candles as the chart moves. A note is held by its place
// in the chart's window, so it stays where it was left until someone moves it. Each stock has its
// own, kept on this device and shared by every chart open on it.
import { MINUTE } from "./bars";

export const SHAPES = ["line", "arrow", "level", "box"] as const;
/** The longest a note can be. */
export const NOTE_LENGTH = 500;
export type Spot = { t: number; price: number };
/** A level uses only the price of `a`. An arrow points at `b`. */
export type Shape = { id: string; kind: (typeof SHAPES)[number]; a: Spot; b: Spot };
/**
 * `x` and `y` are pixels from the top left corner of a chart as large as `of`: on a larger or smaller one the note has the same place in
 * proportion, so beside a second chart, or in another window, it is where it was put. Without `of`, an older note, they are pixels on any chart.
 * `w` is the widest its box may be.
 */
export type Note = { id: string; kind: "text"; text: string; x: number; y: number; w: number; of?: { w: number; h: number } };
export type Drawing = Shape | Note;
export type Kind = Drawing["kind"];
export const isShape = (one: Drawing): one is Shape => one.kind !== "text";
export const isNote = (one: Drawing): one is Note => one.kind === "text";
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

const KEPT = "liveChart.drawings";
const number = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const spot = (value: unknown): value is Spot => !!value && number((value as Spot).t) && number((value as Spot).price);
const pixels = (value: unknown) => number(value) && value >= 0;
const drawing = (value: unknown): value is Drawing => {
  const d = value as Drawing | null;
  if (!d || typeof d.id !== "string") return false;
  return isNote(d) ? typeof d.text === "string" && pixels(d.x) && pixels(d.y) && pixels(d.w) && (d.of === undefined || (!!d.of && number(d.of.w) && d.of.w > 0 && number(d.of.h) && d.of.h > 0)) : SHAPES.includes(d.kind) && spot(d.a) && spot(d.b);
};

function everything(): Record<string, unknown> {
  try {
    const all: unknown = JSON.parse(localStorage.getItem(KEPT) ?? "{}");
    return all && typeof all === "object" && !Array.isArray(all) ? (all as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
/** Without storage, or when it is full, drawings last until the page is closed. */
const here = new Map<string, Drawing[]>();
/** The lists before the last changes, newest last: what Undo goes back through. */
const before = new Map<string, Drawing[][]>();
const STEPS = 50;
const heard = new Set<(symbol: string | null) => void>();

export function drawingsOf(symbol: string): Drawing[] {
  let list = here.get(symbol);
  if (!list) {
    const kept = everything()[symbol];
    here.set(symbol, (list = Array.isArray(kept) ? kept.filter(drawing) : []));
  }
  return list;
}

function keep(symbol: string, list: Drawing[]) {
  here.set(symbol, list);
  const all = everything();
  if (list.length) all[symbol] = list;
  else delete all[symbol];
  try {
    localStorage.setItem(KEPT, JSON.stringify(all));
  } catch { /* they stay on the page */ }
  heard.forEach((tell) => tell(symbol));
}

export function changeDrawings(symbol: string, list: Drawing[]) {
  before.set(symbol, [...(before.get(symbol) ?? []).slice(1 - STEPS), drawingsOf(symbol)]);
  keep(symbol, list);
}
export const canUndo = (symbol: string) => !!before.get(symbol)?.length;
/** One step back: the last thing drawn, moved or deleted. */
export function undoDrawings(symbol: string) {
  const last = before.get(symbol)?.pop();
  if (last) keep(symbol, last);
}

/** Hear which stock's drawings changed, on any chart on this device, until the returned function is called. Null: any of them may have. */
export function hearDrawings(tell: (symbol: string | null) => void): () => void {
  const other = (event: StorageEvent) => {
    if (event.key !== KEPT && event.key !== null) return;
    here.clear();
    // Changed in another tab: stepping back here would undo its work.
    before.clear();
    tell(null);
  };
  heard.add(tell);
  addEventListener("storage", other);
  return () => {
    heard.delete(tell);
    removeEventListener("storage", other);
  };
}
