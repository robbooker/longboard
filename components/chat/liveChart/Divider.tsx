"use client";
import { useRef, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import s from "./Charts.module.css";

/** Each chart keeps at least this much width (the same number is in Charts.module.css). */
const LEAST_PX = 300;
/** The left chart's part of the width, in the places where it is not half. Kept on this device. */
const SHARE = "liveChart.share";
function kept(): Record<string, number> {
  try {
    const all: unknown = JSON.parse(localStorage.getItem(SHARE) ?? "{}");
    return all && typeof all === "object" ? (all as Record<string, number>) : {};
  } catch {
    return {};
  }
}
export function keptShare(place: string) {
  const share = kept()[place];
  return typeof share === "number" && share > 0 && share < 1 ? share : 0.5;
}
function keepShare(place: string, share: number) {
  try {
    localStorage.setItem(SHARE, JSON.stringify({ ...kept(), [place]: share }));
  } catch { /* it lasts until the page is closed */ }
}

/** The line between two charts: drag it, or use the left and right arrow keys. A double click makes them even again. */
export function Divider({ charts, place, share, change }: { charts: RefObject<HTMLDivElement | null>; place: string; share: number; change: (share: number) => void }) {
  const drag = useRef<{ from: number; width: number; share: number; now: number } | null>(null);
  const width = () => charts.current?.clientWidth ?? 0;
  const inside = (next: number, all: number) => {
    const least = Math.min(0.5, LEAST_PX / Math.max(1, all));
    return Math.min(1 - least, Math.max(least, next));
  };
  const settle = (next: number) => { change(next); keepShare(place, next); };
  const move = (event: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    d.now = inside(d.share + (event.clientX - d.from) / d.width, d.width);
    // Straight to the page while it moves: the charts only have to be drawn again, not worked out again.
    charts.current!.style.setProperty("--share", String(d.now));
  };
  const end = (keep: boolean) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    if (keep && d.now !== d.share) settle(d.now);
    else charts.current?.style.setProperty("--share", String(share));
  };
  const key = (event: KeyboardEvent) => {
    const by = event.key === "ArrowLeft" ? -0.02 : event.key === "ArrowRight" ? 0.02 : 0;
    if (!by) return;
    event.preventDefault();
    settle(inside(inside(share, width()) + by, width()));
  };
  return (
    <div
      className={s.divider} role="separator" aria-orientation="vertical" aria-label="Room for each chart" tabIndex={0}
      aria-valuenow={Math.round(share * 100)} aria-valuemin={0} aria-valuemax={100} title="Drag to give one chart more room. Double click to make them even."
      onPointerDown={(event) => {
        if (event.button !== 0 || !width()) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        const now = inside(share, width());
        drag.current = { from: event.clientX, width: width(), share: now, now };
      }}
      onPointerMove={move} onPointerUp={() => end(true)} onPointerCancel={() => end(false)} onLostPointerCapture={() => end(true)}
      onDoubleClick={() => settle(0.5)} onKeyDown={key}
    />
  );
}
