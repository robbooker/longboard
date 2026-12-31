import type { IChartApi, ISeriesApi, ISeriesPrimitive, Logical, SeriesAttachedParameter, Time } from "lightweight-charts";
import { arrowHead, canUndo, changeDrawings, drawingsOf, gripAt, hearDrawings, openDrawings, indexAt, isShape, momentAt, placeAt, timeAt, undoDrawings, type Drawing, type Grip, type Kind, type Point, type Shape, type Spot } from "@/lib/liveChart/drawings";
import { alertLines, type AlertHooks } from "./alertLines";
import { listen } from "./alertStore";
import type { Rgb } from "./plush";

/** What the buttons need to know: the tool in hand, which drawing is picked, how many there are, and whether there is a step back. */
export type Drawn = { tool: Kind | "alert" | null; picked: string | null; alert?: string | null; count: number; back: boolean };
type Place = AlertHooks & { symbol: string; candles: () => { t: number }[]; /** How many minutes a candle is. */ frame: () => number; /** The bottom of the prices, in pixels. */ floor: () => number; colors: () => { line: Rgb; back: Rgb }; digits: () => number; /** A note was asked for at this point. */ write: (at: Point) => void; /** The chart was drawn again: the notes follow. */ redrawn: () => void };
/** `b` waits for a second click when the first was not a drag. */
type Action = { grip: Grip; drawing: Shape; from: Point; at: Spot; index: number; fresh: boolean; moved: boolean; waiting: boolean };

const REACH = 6, THUMB = 16, DRAG = 5;
const css = ([r, g, b]: Rgb, alpha = 1) => `rgba(${r},${g},${b},${alpha})`;

/** Drawing by hand on the chart: takes the pointer only while a tool is in hand or on a drawing. */
export function handDrawings(chart: IChartApi, series: ISeriesApi<"Custom">, box: HTMLElement, place: Place, told: (drawn: Drawn) => void) {
  const scale = chart.timeScale();
  const { symbol } = place;
  let tool: Kind | "alert" | null = null;
  let picked: string | null = null;
  let action: Action | null = null;
  /** The last press was on a drawing or with a tool, not on the candles. */
  let mine = false;
  let redraw = () => {};

  const x = (t: number) => scale.logicalToCoordinate(indexAt(place.candles(), t, place.frame()) as Logical);
  const y = (price: number) => series.priceToCoordinate(price);
  function corners({ a, b }: Shape): [Point, Point] | null {
    const spots = [x(a.t), y(a.price), x(b.t), y(b.price)];
    return spots.some((n) => n === null) ? null : [{ x: spots[0]!, y: spots[1]! }, { x: spots[2]!, y: spots[3]! }];
  }
  /** Those kept, with the one in hand as it is now. */
  const all = (): Drawing[] => {
    const kept = drawingsOf(symbol);
    if (!action) return kept;
    const { drawing, fresh } = action;
    return fresh || !kept.some((one) => one.id === drawing.id) ? [...kept, drawing] : kept.map((one) => (one.id === drawing.id ? drawing : one));
  };
  function tell() {
    const list = drawingsOf(symbol);
    if (picked && !action && !list.some(({ id }) => id === picked)) picked = null;
    told({ tool, picked, alert: bells.selected(), count: list.length, back: canUndo(symbol) });
    redraw();
  }
  /** While something is drawn or moved the chart itself stays still. */
  function hold() {
    const free = !tool && !action && !bells.active();
    chart.applyOptions({ handleScroll: { pressedMouseMove: free, horzTouchDrag: free, vertTouchDrag: false } });
    box.style.touchAction = free ? "" : "none";
    box.style.cursor = tool === "text" ? "text" : tool ? "crosshair" : "";
  }

  const point = (event: MouseEvent): Point => {
    const { left, top } = box.getBoundingClientRect();
    return { x: event.clientX - left, y: event.clientY - top };
  };
  const inside = (p: Point) => p.x >= 0 && p.x < scale.width() && p.y >= 0 && p.y < place.floor();
  function spot(p: Point): { at: Spot; index: number } | null {
    const logical = scale.coordinateToLogical(p.x), price = series.coordinateToPrice(Math.min(Math.max(p.y, 0), place.floor()));
    if (logical === null || price === null) return null;
    const index = Math.round(logical);
    return { index, at: { t: timeAt(place.candles(), index, place.frame()), price } };
  }
  const bells = alertLines(symbol, box, place, y, (p) => spot(p)?.at.price, place.digits, place.floor);
  function menu(event: MouseEvent) {
    const p = point(event);
    if (!inside(p) || !place.candles().length) return;
    event.preventDefault();
    take(null);
    bells.menu(p, () => take("alert"));
  }
  function hover(event: PointerEvent) {
    if (tool === "alert" && !bells.active() && inside(point(event))) bells.move(point(event));
  }
  function under(p: Point, reach: number): { drawing: Shape; grip: Grip } | null {
    if (!inside(p)) return null;
    // The picked one first, then the newest.
    const list = all().filter(isShape).sort((one, two) => Number(one.id === picked) - Number(two.id === picked));
    for (const drawing of list.reverse()) {
      const at = corners(drawing);
      const grip = at && gripAt(drawing.kind, p, ...at, reach);
      if (grip) return { drawing, grip };
    }
    return null;
  }

  function follow(on: boolean) {
    const set = on ? window.addEventListener : window.removeEventListener;
    set("pointermove", moved as EventListener);
    set("pointerup", letGo as EventListener);
    set("pointercancel", dropped);
  }
  /** Waits for the press that says where a note goes to end. */
  function pen(on: boolean) {
    const set = on ? window.addEventListener : window.removeEventListener;
    set("pointerup", landed as EventListener);
    set("pointercancel", landed as EventListener);
  }
  function landed(event: PointerEvent) {
    if (!event.isPrimary) return;
    pen(false);
    if (event.type !== "pointerup" || tool !== "text") return;
    take(null);
    place.write(point(event));
  }
  function start(next: Action) {
    action = next;
    picked = next.drawing.id;
    hold();
    follow(true);
    tell();
  }
  function end() {
    action = null;
    follow(false);
    hold();
  }
  function done() {
    if (!action) return;
    const { drawing, fresh, moved: changed } = action;
    const next = all();
    end();
    if (fresh) tool = null;
    hold();
    if (fresh || changed) changeDrawings(symbol, next);
    picked = drawing.id;
    tell();
  }
  function dropped() {
    if (bells.active()) {
      bells.reset();
      end();
      return tell();
    }
    if (!action) return;
    if (action.fresh) picked = null;
    end();
    tell();
  }

  function pressed(event: PointerEvent) {
    if (!event.isPrimary || event.button !== 0) return;
    const p = point(event);
    mine = !!action;
    if (action?.waiting) {
      moved(event);
      action.waiting = false;
      return;
    }
    if (action || bells.active() || !inside(p)) return;
    const here = spot(p);
    if (!here) return;
    const line = !tool && bells.hit(p, event.pointerType === "mouse" ? REACH : THUMB);
    if (tool === "alert" || line) {
      mine = true;
      picked = null;
      bells.start(p, line || undefined);
      hold();
      follow(true);
      return tell();
    }
    if (bells.selected()) {
      bells.reset();
      tell();
    }
    if (tool === "text") {
      // On letting go: until then a press would take the keyboard away from the note again.
      mine = true;
      return pen(true);
    }
    if (tool) {
      mine = true;
      const { at, index } = here;
      return start({ grip: tool === "level" ? "all" : "b", drawing: { id: crypto.randomUUID(), kind: tool, a: at, b: at }, from: p, at, index, fresh: true, moved: false, waiting: false });
    }
    const hit = under(p, event.pointerType === "mouse" ? REACH : THUMB);
    if (hit) {
      mine = true;
      return start({ ...hit, from: p, ...here, fresh: false, moved: false, waiting: false });
    }
    if (picked) {
      picked = null;
      tell();
    }
  }
  function moved(event: PointerEvent) {
    if (bells.active() && event.isPrimary) return bells.move(point(event));
    if (!action || !event.isPrimary) return;
    const p = point(event), here = spot(p);
    if (!here) return;
    if (!action.moved && Math.hypot(p.x - action.from.x, p.y - action.from.y) < DRAG) return;
    action.moved = true;
    const { drawing, grip } = action;
    if (grip === "all") {
      const candles = place.candles(), frame = place.frame(), by = here.index - action.index, up = here.at.price - action.at.price;
      const shift = (from: Spot): Spot => ({ t: by ? timeAt(candles, indexAt(candles, from.t, frame) + by, frame) : from.t, price: from.price + up });
      action.drawing = { ...drawing, a: shift(drawing.a), b: shift(drawing.b) };
      Object.assign(action, here);
    } else action.drawing = { ...drawing, [grip]: here.at };
    redraw();
  }
  function letGo(event: PointerEvent) {
    if (bells.active() && event.isPrimary) {
      bells.finish();
      tool = null;
      end();
      return tell();
    }
    if (!action || !event.isPrimary) return;
    // A click, not a drag: the other end follows the pointer until the next click.
    if (action.fresh && action.drawing.kind !== "level" && !action.moved) action.waiting = true;
    else if (!action.waiting) done();
  }
  function key(event: KeyboardEvent) {
    if (event.defaultPrevented) return;
    if (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable]")) return;
    if (event.key === "Escape" && (action || tool || picked || bells.selected())) {
      dropped();
      picked = null;
      take(null);
    } else if ((event.key === "Delete" || event.key === "Backspace") && (picked || bells.selected()) && !action) remove();
    else return;
    event.preventDefault();
  }
  // A thumb on a drawing is not the chart's: held still, it would turn the chart to reading candles and leave it there.
  const mineAlone = (event: TouchEvent) => {
    if (!action && !bells.active() && tool !== "text") return;
    event.stopPropagation();
    if (event.cancelable) event.preventDefault();
  };
  // A press anywhere else lets go of the drawing, so Delete never reaches it from another chart or the page.
  const section = box.closest("[data-live-chart]");
  const elsewhere = (event: PointerEvent) => {
    if ((!picked && !bells.selected()) || action || bells.active() || (event.target instanceof Node && section?.contains(event.target))) return;
    picked = null;
    bells.reset();
    tell();
  };

  /** Take a tool in hand, or put it down. */
  function take(next: Drawn["tool"]) {
    if (action || bells.active()) dropped();
    bells.reset();
    tool = next;
    if (next) picked = null;
    hold();
    tell();
  }
  /** Delete the picked drawing, or all of them when none is. */
  function remove() {
    const id = bells.selected();
    if (id) {
      if (bells.active()) end();
      bells.remove(id);
      return tell();
    }
    const list = drawingsOf(symbol), gone = picked;
    if (action || !list.length) return;
    picked = null;
    changeDrawings(symbol, gone ? list.filter(({ id }) => id !== gone) : []);
  }

  /** Draws them all. A picture of the chart shows none as picked. */
  function paint(ctx: CanvasRenderingContext2D, rx: number, ry: number, picture = false) {
    if (!picture) {
      bells.paint();
      place.redrawn();
    }
    const { line, back: behind } = place.colors();
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, scale.width() * rx, place.floor() * ry);
    ctx.clip();
    ctx.lineCap = ctx.lineJoin = "round";
    for (const drawing of all().filter(isShape)) {
      const at = corners(drawing);
      if (!at) continue;
      const chosen = !picture && drawing.id === picked;
      const [a, b] = at.map((p) => ({ x: p.x * rx, y: p.y * ry }));
      ctx.strokeStyle = css(line);
      ctx.lineWidth = (chosen ? 2.5 : 2) * rx;
      ctx.beginPath();
      if (drawing.kind === "level") {
        ctx.moveTo(0, a.y);
        ctx.lineTo(scale.width() * rx, a.y);
      } else if (drawing.kind === "line") {
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      } else if (drawing.kind === "arrow") {
        const head = arrowHead(a, b, 14 * rx);
        if (!head) continue;
        const [tip, left, right] = head;
        ctx.moveTo(a.x, a.y);
        ctx.lineTo((left.x + right.x) / 2, (left.y + right.y) / 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(tip.x, tip.y);
        ctx.lineTo(left.x, left.y);
        ctx.lineTo(right.x, right.y);
        ctx.closePath();
        ctx.fillStyle = css(line);
        ctx.fill();
      } else {
        ctx.rect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(a.x - b.x), Math.abs(a.y - b.y));
        ctx.fillStyle = css(line, 0.13);
        ctx.fill();
      }
      ctx.stroke();
      if (!chosen) continue;
      ctx.fillStyle = css(behind);
      // An arrow's tip stays in sight: its handle is the tail's alone, though the tip can be dragged too.
      for (const p of drawing.kind === "level" ? [{ x: (scale.width() * rx) / 2, y: a.y }] : drawing.kind === "arrow" ? [a] : [a, b]) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, 5 * rx, 0, 2 * Math.PI);
        ctx.fill();
        ctx.stroke();
      }
    }
    ctx.restore();
  }
  const lines: ISeriesPrimitive<Time> = {
    attached: ({ requestUpdate }: SeriesAttachedParameter<Time>) => { redraw = requestUpdate; },
    hitTest(px, py) {
      if (tool || action) return null;
      const p = { x: px, y: py };
      if (inside(p) && bells.hit(p, REACH)) return { cursorStyle: "ns-resize", externalId: "alert", zOrder: "top" };
      return under(p, REACH) ? { cursorStyle: "pointer", externalId: "drawing", zOrder: "top" } : null;
    },
    paneViews: () => [{
      zOrder: () => "top",
      renderer: () => ({
        draw: (target) => target.useBitmapCoordinateSpace(({ context, horizontalPixelRatio, verticalPixelRatio }) => paint(context, horizontalPixelRatio, verticalPixelRatio)),
      }),
    }],
    // A level says its price on the price scale.
    priceAxisViews: () => all().filter(isShape).filter(({ kind }) => kind === "level").map(({ a }) => ({
      coordinate: () => y(a.price) ?? -100,
      text: () => a.price.toFixed(place.digits()),
      textColor: () => css(place.colors().back),
      backColor: () => css(place.colors().line),
      visible: () => (y(a.price) ?? -1) >= 0 && y(a.price)! <= place.floor(),
    })),
  };
  series.attachPrimitive(lines);
  const unlisten = listen(() => {
    const moving = bells.active();
    bells.refresh();
    if (moving && !bells.active()) end();
    tell();
  });
  box.addEventListener("contextmenu", menu);
  box.addEventListener("pointermove", hover);
  box.addEventListener("pointerdown", pressed, true);
  for (const name of ["touchstart", "touchmove"] as const) box.addEventListener(name, mineAlone, { passive: false, capture: true });
  document.addEventListener("pointerdown", elsewhere, true);
  document.addEventListener("keydown", key);
  const close = openDrawings(symbol);
  const deaf = hearDrawings((changed, switched) => {
    if (switched) dropped();
    if (changed === symbol || changed === null) tell();
  });
  tell();

  /** The width of a candle and where the first one stands, or null before there is one. */
  const across = () => {
    const first = scale.logicalToCoordinate(0 as Logical), second = scale.logicalToCoordinate(1 as Logical);
    return first === null || second === null || first === second || !place.candles().length ? null : { first, step: second - first };
  };
  return {
    take,
    /** The time and price under a point of the chart, and the other way round. Null: nothing is drawn yet. */
    spotAt(p: Point): Spot | null {
      const wide = across(), price = series.coordinateToPrice(p.y);
      return wide && price !== null ? { t: momentAt(place.candles(), (p.x - wide.first) / wide.step, place.frame()), price } : null;
    },
    pointAt(at: Spot): Point | null {
      const wide = across(), top = y(at.price);
      return wide && top !== null ? { x: wide.first + placeAt(place.candles(), at.t, place.frame()) * wide.step, y: top } : null;
    },
    /** Pick one, as a click on it does. */
    pick(id: string) {
      take(null);
      picked = id;
      tell();
    },
    remove,
    /** One step back: the last thing drawn, moved or deleted. */
    undo() {
      if (action) return dropped();
      picked = null;
      undoDrawings(symbol);
    },
    paint,
    /** Whether the last press was for a drawing, so a tap there reads no candle. */
    took: () => mine,
    end() {
      follow(false);
      pen(false);
      deaf();
      close();
      unlisten();
      place.menu(null);
      place.levels([]);
      box.removeEventListener("contextmenu", menu);
      box.removeEventListener("pointermove", hover);
      box.removeEventListener("pointerdown", pressed, true);
      for (const name of ["touchstart", "touchmove"] as const) box.removeEventListener(name, mineAlone, true);
      document.removeEventListener("pointerdown", elsewhere, true);
      document.removeEventListener("keydown", key);
      box.style.touchAction = box.style.cursor = "";
    },
  };
}
