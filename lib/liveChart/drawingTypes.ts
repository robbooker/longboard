export const SHAPES = ["line", "arrow", "level", "box"] as const;
/** The longest a note can be. */
export const NOTE_LENGTH = 500;
export type Spot = { t: number; price: number };
/** A level uses only the price of `a`. An arrow points at `b`. */
export type Shape = { id: string; kind: (typeof SHAPES)[number]; a: Spot; b: Spot };
/**
 * `at` is the time and price of its top left corner. A note from before notes moved with the candles has none until it is next on show: then
 * `x` and `y` say where it stands. They are pixels from the top left corner of a chart as large as `of`: on a larger or smaller one the note has the same place in
 * proportion, so beside a second chart, or in another window, it is where it was put. Without `of`, an older note, they are pixels on any chart.
 * `w` is the widest its box may be.
 */
export type Note = { id: string; kind: "text"; text: string; x: number; y: number; w: number; of?: { w: number; h: number }; at?: Spot };
export type Drawing = Shape | Note;
export type Kind = Drawing["kind"];
export const isShape = (one: Drawing): one is Shape => one.kind !== "text";
export const isNote = (one: Drawing): one is Note => one.kind === "text";

const number = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const spot = (value: unknown): value is Spot => !!value && number((value as Spot).t) && number((value as Spot).price);
const pixels = (value: unknown) => number(value) && value >= 0;
export const drawing = (value: unknown): value is Drawing => {
  const d = value as Drawing | null;
  if (!d || typeof d.id !== "string") return false;
  return isNote(d) ? typeof d.text === "string" && pixels(d.x) && pixels(d.y) && pixels(d.w) && (d.at === undefined || spot(d.at)) && (d.of === undefined || (!!d.of && number(d.of.w) && d.of.w > 0 && number(d.of.h) && d.of.h > 0)) : SHAPES.includes(d.kind) && spot(d.a) && spot(d.b);
};

export const uuid = (id: unknown): id is string => typeof id === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id);
export type Change = { symbol: string; id: string; drawing: Drawing | null };
export const BATCH = 100;
