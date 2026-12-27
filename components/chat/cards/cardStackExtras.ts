// The parts of a card stack that are not needed to draw it, kept out of the multi views' first
// download and fetched just after a view has opened (CardStackFrame.tsx): the touch swipe along a
// stack, and the memory of where a card's own scrolling was left.
import { swipeLock, swipeMayStart, swipeOffset, swipeStep } from "@/lib/chatCardSwipe";

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** What the swipe needs to know about the stack right now, read fresh at each touch. */
export type CardSwipeState = { at: number; can: { prev: boolean; next: boolean }; go: (at: number) => boolean; peek: (side: "next" | "prev" | null) => void };

/**
 * Touch swipe on a pane's top bar and card strip (`zones`); `slide` is what follows the finger.
 * lib/chatCardSwipe.ts says why it starts there and not on the card itself. Returns the way to stop.
 */
export function attachCardSwipe(zones: readonly HTMLElement[], slide: HTMLElement, state: () => CardSwipeState): () => void {
  let drag: { pointer: number; x: number; y: number; at: number; width: number; locked: boolean; dx: number } | null = null;
  let swallowClick = false;
  const settle = (animate: boolean) => {
    if (animate && !reducedMotion()) {
      slide.style.transition = "transform .16s ease-out";
      slide.style.transform = "translateX(0)";
      const done = () => {
        slide.style.removeProperty("transition");
        slide.style.removeProperty("transform");
        slide.removeEventListener("transitionend", done);
      };
      slide.addEventListener("transitionend", done);
      // If the transition never runs (the node was hidden), still leave nothing behind.
      window.setTimeout(done, 260);
    } else {
      slide.style.removeProperty("transition");
      slide.style.removeProperty("transform");
    }
  };
  const down = (event: PointerEvent) => {
    if (event.pointerType === "mouse" || !event.isPrimary) return;
    swallowClick = false;
    if (!swipeMayStart(event.clientX, window.innerWidth)) return;
    drag = { pointer: event.pointerId, x: event.clientX, y: event.clientY, at: event.timeStamp, width: slide.offsetWidth || window.innerWidth, locked: false, dx: 0 };
  };
  const move = (event: PointerEvent) => {
    const current = drag;
    if (!current || current.pointer !== event.pointerId) return;
    const dx = event.clientX - current.x,
      dy = event.clientY - current.y;
    if (!current.locked) {
      const lock = swipeLock(dx, dy);
      if (lock === "abandon") drag = null;
      if (lock !== "swipe") return;
      current.locked = true;
      try {
        (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
      } catch {}
    }
    current.dx = dx;
    const { can, peek } = state();
    peek((dx < 0 ? can.next : can.prev) ? (dx < 0 ? "next" : "prev") : null);
    if (!reducedMotion()) slide.style.transform = `translateX(${swipeOffset(dx, can)}px)`;
  };
  const up = (event: PointerEvent) => {
    const current = drag;
    if (!current || current.pointer !== event.pointerId) return;
    drag = null;
    if (!current.locked) return;
    // The press that began the swipe is not also a press on the button under it.
    swallowClick = true;
    window.setTimeout(() => (swallowClick = false), 400);
    const { at, can, go, peek } = state();
    peek(null);
    const step = swipeStep(current.dx, event.timeStamp - current.at, current.width, can);
    settle(!(step && go(at + step)));
  };
  const cancel = (event: PointerEvent) => {
    const current = drag;
    if (!current || current.pointer !== event.pointerId) return;
    drag = null;
    state().peek(null);
    if (current.locked) settle(true);
  };
  const click = (event: Event) => {
    if (!swallowClick) return;
    swallowClick = false;
    event.preventDefault();
    event.stopPropagation();
  };
  for (const zone of zones) {
    zone.addEventListener("pointerdown", down);
    zone.addEventListener("pointermove", move);
    zone.addEventListener("pointerup", up);
    zone.addEventListener("pointercancel", cancel);
    zone.addEventListener("click", click, true);
  }
  return () => {
    for (const zone of zones) {
      zone.removeEventListener("pointerdown", down);
      zone.removeEventListener("pointermove", move);
      zone.removeEventListener("pointerup", up);
      zone.removeEventListener("pointercancel", cancel);
      zone.removeEventListener("click", click, true);
    }
  };
}

type ScrollSpot = { path: number[]; top: number; left: number };
/** Where each card's own scrolling was left, for as long as the page is open. Keyed by view, pane and card. */
const scrollSpots = new Map<string, ScrollSpot>();

/** The child-index path from `root` down to `node`. */
function pathTo(root: HTMLElement, node: HTMLElement): number[] | null {
  const path: number[] = [];
  for (let at: HTMLElement | null = node; at && at !== root; at = at.parentElement) {
    const parent: HTMLElement | null = at.parentElement;
    if (!parent) return null;
    path.unshift(Array.prototype.indexOf.call(parent.children, at));
  }
  return path;
}
function nodeAt(root: HTMLElement, path: number[]): HTMLElement | null {
  let at: Element | undefined = root;
  for (const index of path) at = at?.children[index];
  return at instanceof HTMLElement ? at : null;
}

/**
 * Anything that scrolls inside the card `root` (not a chat's message list, which has its own way
 * back): remembers the last thing scrolled, and puts it back when the card returns. Returns the way to stop.
 */
export function attachScrollMemory(root: HTMLElement, spotKey: string): () => void {
  const saved = scrollSpots.get(spotKey);
  let recording = !saved,
    frame = 0,
    tries = 0,
    timer = 0;
  const stopRestoring = () => {
    recording = true;
    window.clearTimeout(timer);
    for (const name of ["pointerdown", "wheel", "keydown", "touchstart"] as const) root.removeEventListener(name, stopRestoring, true);
  };
  if (saved) {
    for (const name of ["pointerdown", "wheel", "keydown", "touchstart"] as const) root.addEventListener(name, stopRestoring, { capture: true, passive: true });
    // The card loads what it shows after it mounts: wait until the thing that scrolled is back
    // and tall (or wide) enough, for up to five seconds, then leave it to the member.
    const attempt = () => {
      if (recording) return;
      const node = nodeAt(root, saved.path);
      if (node && node.scrollHeight - node.clientHeight >= saved.top - 1 && node.scrollWidth - node.clientWidth >= saved.left - 1) {
        node.scrollTop = saved.top;
        node.scrollLeft = saved.left;
        return stopRestoring();
      }
      if (++tries > 50) return stopRestoring();
      timer = window.setTimeout(attempt, 100);
    };
    attempt();
  }
  const onScroll = (event: Event) => {
    const node = event.target;
    if (!recording || !(node instanceof HTMLElement) || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!root.contains(node) || node.querySelector('article[id^="chat-message-"]')) return;
      const path = pathTo(root, node);
      if (!path) return;
      if (node.scrollTop < 1 && node.scrollLeft < 1) scrollSpots.delete(spotKey);
      else scrollSpots.set(spotKey, { path, top: node.scrollTop, left: node.scrollLeft });
    });
  };
  root.addEventListener("scroll", onScroll, { capture: true, passive: true });
  return () => {
    stopRestoring();
    cancelAnimationFrame(frame);
    root.removeEventListener("scroll", onScroll, true);
  };
}
