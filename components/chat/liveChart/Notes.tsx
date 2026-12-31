"use client";
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type Ref } from "react";
import { flushSync } from "react-dom";
import { changeDrawings, drawingsOf, hearDrawings, isNote, NOTE_LENGTH, settleDrawings, type Note, type Point, type Spot } from "@/lib/liveChart/drawings";
import s from "./LiveChart.module.css";

/** What the chart asks of its notes. */
export type Pen = {
  /** Start a new note at this point. */
  write: (at: Point) => void;
  /** Throw away the note being written, and say whether there was one. */
  drop: () => boolean;
  /** The chart was drawn again: every note goes where its time and price are now. */
  place: () => void;
};
/** The note being written, and where it stands. A new one has no `id` yet. */
type Writing = Pick<Note, "text" | "x" | "y" | "w" | "of" | "at"> & { id: string | null };
/** `left` and `top` are where the box stood when the press began, `x` and `y` where it is now. */
type Drag = { note: Note; id: string; from: Point; left: number; top: number; x: number; y: number; moved: boolean; picked: boolean };
const DRAG = 4;
/** A new note has at least this much room to its right, or it starts further left. */
const ROOM = 200;
/** Where it stands until it has a time and price, and while it is dragged. */
const part = (n: number, whole?: number) => (whole ? `${(n / whole) * 100}%` : `${n}px`);
const stand = ({ x, y, w, of, at }: Pick<Note, "x" | "y" | "w" | "of" | "at">): CSSProperties => (at ? { maxWidth: `min(20em, ${w}px, 100%)` } : { left: `max(0px, min(${part(x, of?.w)}, 100% - var(--wide, 0px)))`, top: `max(0px, min(${part(y, of?.h)}, 100% - var(--high, 0px)))`, maxWidth: `min(20em, ${w}px, 100%)` });
const clamp = (n: number, high: number) => Math.min(Math.max(n, 0), Math.max(high, 0));

/** Makes a box as wide as its longest line: text that wrapped would otherwise leave it at its full width. */
function hug(box: HTMLElement | null) {
  const words = box?.querySelector("span");
  if (!box || !words) return;
  box.style.width = "";
  const range = document.createRange();
  range.selectNodeContents(words);
  const lines = [...range.getClientRects()];
  if (!lines.length) return;
  const { paddingLeft, paddingRight, borderLeftWidth, borderRightWidth } = getComputedStyle(box);
  const around = [paddingLeft, paddingRight, borderLeftWidth, borderRightWidth, getComputedStyle(words).paddingRight].reduce((sum, px) => sum + parseFloat(px), 0);
  box.style.width = `${Math.ceil(Math.max(...lines.map((line) => line.right)) - Math.min(...lines.map((line) => line.left)) + around)}px`;
  box.style.setProperty("--wide", `${box.offsetWidth}px`);
  box.style.setProperty("--high", `${box.offsetHeight}px`);
}

/**
 * The text notes on a chart. Each is held by its time and price, as the other drawings are, so it moves with the candles. Drag one to move it, click it to pick it, click it again to change its words.
 */
export default function Notes({ chart, symbol, picked, pick, drawing, writes, ref }: { /** Turns a place on the chart into a time and price, and back. */ chart: () => { spotAt: (p: Point) => Spot | null; pointAt: (at: Spot) => Point | null } | undefined; symbol: string; picked: string | null; pick: (id: string) => void; /** A tool is in hand: the pointer is for the chart. */ drawing: boolean; writes: (on: boolean) => void; ref: Ref<Pen> }) {
  const area = useRef<HTMLDivElement>(null);
  const [notes, setNotes] = useState<Note[]>(() => drawingsOf(symbol).filter(isNote));
  const [writing, setWriting] = useState<Writing | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  useEffect(() => {
    const read = () => setNotes(drawingsOf(symbol).filter(isNote));
    read();
    return hearDrawings((changed, switched) => {
      if (switched) { setDrag(null); setWriting(null); }
      if (changed === symbol || changed === null) read();
    });
  }, [symbol]);
  /** The room beside the prices and above the times, where a hand can put a note. */
  const room = () => {
    const all = area.current!, css = getComputedStyle(all), px = (name: string) => parseFloat(css.getPropertyValue(name)) || 0;
    return { width: all.clientWidth - px("--axis"), height: all.clientHeight - px("--foot") };
  };
  const size = () => ({ w: area.current!.clientWidth, h: area.current!.clientHeight });
  /** Straight on the boxes: React would be late for a chart that moves under a hand. */
  const place = () => {
    const all = area.current, on = chart();
    if (!all || !on) return;
    for (const box of all.querySelectorAll<HTMLElement>("[data-t]")) {
      const at = on.pointAt({ t: Number(box.dataset.t), price: Number(box.dataset.price) });
      if (!at) continue;
      // The one being written is all in sight, also as it grows. The others go where their candles go.
      const { width, height } = "writing" in box.dataset ? room() : { width: Infinity, height: Infinity };
      const left = width < Infinity ? clamp(at.x, width - box.offsetWidth) : at.x, top = height < Infinity ? clamp(at.y, height - box.offsetHeight) : at.y;
      Object.assign(box.style, { left: `${left}px`, top: `${top}px` });
    }
  };
  useImperativeHandle(ref, () => ({
    place,
    write({ x, y }) {
      const { width, height } = room(), left = clamp(x - 12, width - ROOM);
      // Drawn at once, inside the press that asked for it: a phone opens its keyboard only then.
      const top = clamp(y - 16, height - 32);
      flushSync(() => setWriting({ id: null, text: "", x: left, y: top, w: width - left, of: size(), at: chart()?.spotAt({ x: left, y: top }) ?? undefined }));
    },
    drop() {
      if (!writing) return false;
      setWriting(null);
      if (writing.id !== null) changeDrawings(symbol, drawingsOf(symbol).filter((one) => one.id !== writing.id));
      return true;
    },
  }));
  const busy = writing !== null;
  useEffect(() => {
    writes(busy);
    return () => writes(false);
  }, [busy, writes]);
  // Again when the letters or the chart change size.
  useLayoutEffect(() => {
    const all = area.current;
    if (!all) return;
    const fit = () => all.querySelectorAll<HTMLElement>("[data-note]").forEach(hug);
    fit();
    const sizes = new ResizeObserver(fit);
    sizes.observe(all);
    void document.fonts?.ready.then(fit);
    return () => sizes.disconnect();
  }, [notes, writing?.id]);

  // A note from before notes moved with the candles takes the time and price of where it stands, once the chart has come to rest.
  const settle = useRef(() => {});
  useLayoutEffect(() => {
    settle.current = () => {
      const old = new Map<string, Spot>(), on = chart();
      for (const note of drag || !on ? [] : notes) {
        const box = note.at ? null : area.current?.querySelector<HTMLElement>(`[data-note="${note.id}"]`);
        if (!box) continue;
        const { left, top } = spotOf(box), at = on!.spotAt({ x: left, y: top });
        if (at) old.set(note.id, at);
      }
      if (old.size) settleDrawings(symbol, drawingsOf(symbol).map((one) => (isNote(one) && !one.at && old.has(one.id) ? { ...one, at: old.get(one.id)! } : one)));
    };
  });
  const loose = notes.some((note) => !note.at);
  useEffect(() => {
    if (!loose) return;
    const timer = setInterval(() => settle.current(), 1000);
    return () => clearInterval(timer);
  }, [loose]);
  // After each render: a box that is new, or was let go, has no place of its own yet.
  useLayoutEffect(place);
  const spotOf = (box: HTMLElement) => {
    const inner = box.getBoundingClientRect(), outer = area.current!.getBoundingClientRect();
    return { left: inner.left - outer.left, top: inner.top - outer.top };
  };
  /** The words are finished. The box is picked only when Enter said so: after a press elsewhere, that is where the pointer is. */
  function done(keep: boolean, picks = false) {
    const box = area.current?.querySelector<HTMLElement>("[data-writing]");
    if (!writing || !box) return;
    const { id, x, y, w, of } = writing, text = writing.text.trim(), list = drawingsOf(symbol);
    const before = notes.find((note) => note.id === id), at = id === null ? chart()?.spotAt({ x: spotOf(box).left, y: spotOf(box).top }) ?? writing.at : writing.at;
    setWriting(null);
    if (!keep || text === (before?.text ?? "")) return;
    if (!text) return changeDrawings(symbol, list.filter((one) => one.id !== id));
    if (id === null || !before) {
      const note: Note = { id: id ?? crypto.randomUUID(), kind: "text", text, x, y, w, of, ...(at && { at }) };
      changeDrawings(symbol, [...list, note]);
      return picks ? pick(note.id) : undefined;
    }
    changeDrawings(symbol, list.map((one) => (one.id === id ? { ...one, text, w } : one)));
    if (picks) pick(id);
  }
  // A chart that closes, or changes its stock, while a note is written keeps what there is of it.
  const finish = useRef(() => {});
  useLayoutEffect(() => { finish.current = () => done(true); });
  useLayoutEffect(() => () => finish.current(), []);

  // Moved since it was written, it may have more room to its right now, or less.
  const edit = (note: Note, box: HTMLElement) => {
    const w = Math.max(room().width - spotOf(box).left, box.offsetWidth);
    flushSync(() => setWriting({ id: note.id, text: note.text, x: note.x, y: note.y, w, of: note.of, at: note.at }));
  };
  const down = (event: PointerEvent<HTMLElement>, note: Note) => {
    if (!event.isPrimary || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const { left, top } = spotOf(event.currentTarget);
    setDrag({ note, id: note.id, from: { x: event.clientX, y: event.clientY }, left, top, x: left, y: top, moved: false, picked: picked === note.id });
  };
  /** The drag as it stands with the pointer here. Counted from where it began, so no step on the way can be missed. */
  const dragged = (event: PointerEvent<HTMLElement>, from: Drag): Drag => {
    const x = event.clientX - from.from.x, y = event.clientY - from.from.y, box = event.currentTarget;
    if (!from.moved && Math.hypot(x, y) < DRAG) return from;
    const { width, height } = room();
    return { ...from, x: clamp(from.left + x, width - box.offsetWidth), y: clamp(from.top + y, height - box.offsetHeight), moved: true };
  };
  const move = (event: PointerEvent<HTMLElement>) => { if (drag) setDrag(dragged(event, drag)); };
  const up = (event: PointerEvent<HTMLElement>, note: Note) => {
    if (!drag) return;
    const last = dragged(event, drag);
    setDrag(null);
    if (last.moved) {
      const list = drawingsOf(symbol), moved: Note = { ...note, x: last.x, y: last.y, of: size(), at: chart()?.spotAt({ x: last.x, y: last.y }) ?? undefined };
      changeDrawings(symbol, list.some((one) => one.id === note.id) ? list.map((one) => one.id === note.id ? moved : one) : [...list, moved]);
    } else if (drag.picked) return edit(note, event.currentTarget);
    pick(note.id);
  };

  const paper = (at: Writing) => (
    <div key={`writing ${at.id}`} className={s.text} data-writing data-t={at.at?.t} data-price={at.at?.price} style={stand(at)}>
      <span aria-hidden="true">{`${at.text || "Type a note"}\u200b`}</span>
      <textarea
        autoFocus value={at.text} aria-label="Note" placeholder="Type a note" maxLength={NOTE_LENGTH} rows={1}
        onFocus={(event) => event.target.setSelectionRange(at.text.length, at.text.length)}
        onChange={(event) => setWriting({ ...at, text: event.target.value })}
        onBlur={() => done(true)}
        onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
          // The keys belong to the note, not to the page's shortcuts.
          event.stopPropagation();
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") done(false);
          // Enter finishes. Shift and Enter, or Enter on a phone's keyboard, starts a new line.
          else if (event.key === "Enter" && !event.shiftKey && !matchMedia("(pointer: coarse)").matches) {
            event.preventDefault();
            done(true, true);
          }
        }}
      />
    </div>
  );
  // Keep the pointer target and editor mounted even if another device removed the note.
  const shown = drag && !notes.some((one) => one.id === drag.id) ? [...notes, drag.note] : notes;
  return (
    <div ref={area} className={s.texts} data-drawing={drawing || undefined}>
      {shown.map((note) => {
        if (writing?.id === note.id) return null;
        const at = drag?.id === note.id && drag.moved ? drag : null, held = at ? undefined : note.at;
        return (
          <div
            key={note.id} className={s.text} data-note={note.id} data-t={held?.t} data-price={held?.price} role="button" tabIndex={0} title="Drag to move, click twice to edit" data-picked={picked === note.id || undefined}
            style={stand(at ? { ...at, w: note.w } : note)}
            onPointerDown={(event) => down(event, note)} onPointerMove={move} onPointerUp={(event) => up(event, note)} onPointerCancel={() => setDrag(null)}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") { event.preventDefault(); edit(note, event.currentTarget); }
              else if ((event.key === "Delete" || event.key === "Backspace") && picked !== note.id) { event.preventDefault(); changeDrawings(symbol, drawingsOf(symbol).filter((one) => one.id !== note.id)); }
            }}
          >
            <span>{note.text}</span>
          </div>
        );
      })}
      {writing && paper(writing)}
    </div>
  );
}
