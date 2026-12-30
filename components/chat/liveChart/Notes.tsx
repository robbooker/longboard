"use client";
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type Ref } from "react";
import { flushSync } from "react-dom";
import { changeDrawings, drawingsOf, hearDrawings, isNote, NOTE_LENGTH, type Note, type Point } from "@/lib/liveChart/drawings";
import s from "./LiveChart.module.css";

/** What the chart asks of its notes. */
export type Pen = {
  /** Start a new note at this point. */
  write: (at: Point) => void;
  /** Throw away the note being written, and say whether there was one. */
  drop: () => boolean;
};
/** The note being written. A new one has no `id` yet, and stands at this place in pixels. */
type Writing = { id: string; text: string } | { id: null; text: string; left: number; top: number };
/** `left` and `top` are where the box stood when the press began, `x` and `y` where it is now. */
type Drag = { id: string; from: Point; left: number; top: number; x: number; y: number; moved: boolean; picked: boolean };
const DRAG = 4;
/** A new note has at least this much room to its right, or it starts further left. */
const ROOM = 200;
/** The same share of the chart's window and of the box itself, so the box always stands inside. */
const stand = ({ x, y }: Note): CSSProperties => ({ left: `${x * 100}%`, top: `${y * 100}%`, transform: `translate(${-x * 100}%, ${-y * 100}%)` });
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
}

/**
 * The text notes on a chart. Each stays where it was left in the chart's window while the candles move
 * behind it. Drag one to move it, click it to pick it, click it again to change its words.
 */
export default function Notes({ symbol, picked, pick, drawing, writes, ref }: { symbol: string; picked: string | null; pick: (id: string) => void; /** A tool is in hand: the pointer is for the chart. */ drawing: boolean; writes: (on: boolean) => void; ref: Ref<Pen> }) {
  const area = useRef<HTMLDivElement>(null);
  const [notes, setNotes] = useState<Note[]>(() => drawingsOf(symbol).filter(isNote));
  const [writing, setWriting] = useState<Writing | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  useEffect(() => {
    const read = () => setNotes(drawingsOf(symbol).filter(isNote));
    read();
    return hearDrawings((changed) => { if (changed === symbol || changed === null) read(); });
  }, [symbol]);
  useImperativeHandle(ref, () => ({
    write({ x, y }) {
      const { clientWidth, clientHeight } = area.current!;
      // Drawn at once, inside the press that asked for it: a phone opens its keyboard only then.
      flushSync(() => setWriting({ id: null, text: "", left: clamp(x - 12, clientWidth - ROOM), top: clamp(y - 16, clientHeight - 32) }));
    },
    drop() {
      if (!writing) return false;
      setWriting(null);
      if (writing.id !== null) changeDrawings(symbol, drawingsOf(symbol).filter((one) => one.id !== writing.id));
      return true;
    },
  }), [symbol, writing]);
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
    const size = new ResizeObserver(fit);
    size.observe(all);
    void document.fonts?.ready.then(fit);
    return () => size.disconnect();
  }, [notes, writing?.id]);

  /** Where a box stands, as a share of the room it has to move in. */
  const placed = (box: HTMLElement, left: number, top: number) => {
    const { clientWidth, clientHeight } = area.current!;
    const share = (at: number, room: number) => (room > 0 ? clamp(at / room, 1) : 0);
    return { x: share(left, clientWidth - box.offsetWidth), y: share(top, clientHeight - box.offsetHeight) };
  };
  const spotOf = (box: HTMLElement) => {
    const inner = box.getBoundingClientRect(), outer = area.current!.getBoundingClientRect();
    return { left: inner.left - outer.left, top: inner.top - outer.top };
  };
  /** The words are finished. The box is picked only when Enter said so: after a press elsewhere, that is where the pointer is. */
  function done(keep: boolean, picks = false) {
    const box = area.current?.querySelector<HTMLElement>("[data-writing]");
    if (!writing || !box) return;
    const { id } = writing, text = writing.text.trim(), list = drawingsOf(symbol);
    const before = notes.find((note) => note.id === id);
    hug(box);
    const at = writing.id === null ? placed(box, writing.left, writing.top) : null;
    setWriting(null);
    if (!keep || text === (before?.text ?? "")) return;
    if (!text) return changeDrawings(symbol, list.filter((one) => one.id !== id));
    if (at) {
      const note: Note = { id: crypto.randomUUID(), kind: "text", text, ...at };
      changeDrawings(symbol, [...list, note]);
      return picks ? pick(note.id) : undefined;
    }
    changeDrawings(symbol, list.map((one) => (one.id === id ? { ...one, text } : one)));
    if (picks && id) pick(id);
  }
  // A chart that closes, or changes its stock, while a note is written keeps what there is of it.
  const finish = useRef(() => {});
  useLayoutEffect(() => { finish.current = () => done(true); });
  useLayoutEffect(() => () => finish.current(), []);

  const edit = (note: Note) => flushSync(() => setWriting({ id: note.id, text: note.text }));
  const down = (event: PointerEvent<HTMLElement>, note: Note) => {
    if (!event.isPrimary || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const { left, top } = spotOf(event.currentTarget);
    setDrag({ id: note.id, from: { x: event.clientX, y: event.clientY }, left, top, x: left, y: top, moved: false, picked: picked === note.id });
  };
  /** The drag as it stands with the pointer here. Counted from where it began, so no step on the way can be missed. */
  const dragged = (event: PointerEvent<HTMLElement>, from: Drag): Drag => {
    const x = event.clientX - from.from.x, y = event.clientY - from.from.y, box = event.currentTarget;
    if (!from.moved && Math.hypot(x, y) < DRAG) return from;
    const { clientWidth, clientHeight } = area.current!;
    return { ...from, x: clamp(from.left + x, clientWidth - box.offsetWidth), y: clamp(from.top + y, clientHeight - box.offsetHeight), moved: true };
  };
  const move = (event: PointerEvent<HTMLElement>) => { if (drag) setDrag(dragged(event, drag)); };
  const up = (event: PointerEvent<HTMLElement>, note: Note) => {
    if (!drag) return;
    const last = dragged(event, drag);
    setDrag(null);
    if (last.moved) {
      const at = placed(event.currentTarget, last.x, last.y);
      changeDrawings(symbol, drawingsOf(symbol).map((one) => (one.id === note.id ? { ...note, ...at } : one)));
    } else if (drag.picked) return edit(note);
    pick(note.id);
  };

  const paper = (at: Writing, style: CSSProperties) => (
    <div key={`writing ${at.id}`} className={s.text} data-writing style={style}>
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
  return (
    <div ref={area} className={s.texts} data-drawing={drawing || undefined}>
      {notes.map((note) => {
        if (writing?.id === note.id) return paper(writing, stand(note));
        const at = drag?.id === note.id && drag.moved ? drag : null;
        return (
          <div
            key={note.id} className={s.text} data-note role="button" tabIndex={0} title="Drag to move, click twice to edit" data-picked={picked === note.id || undefined}
            style={at ? { left: at.x, top: at.y } : stand(note)}
            onPointerDown={(event) => down(event, note)} onPointerMove={move} onPointerUp={(event) => up(event, note)} onPointerCancel={() => setDrag(null)}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") { event.preventDefault(); edit(note); }
              else if ((event.key === "Delete" || event.key === "Backspace") && picked !== note.id) { event.preventDefault(); changeDrawings(symbol, drawingsOf(symbol).filter((one) => one.id !== note.id)); }
            }}
          >
            <span>{note.text}</span>
          </div>
        );
      })}
      {writing && writing.id === null && paper(writing, { left: writing.left, top: writing.top, maxWidth: `min(20em, 100% - ${writing.left}px)` })}
    </div>
  );
}
