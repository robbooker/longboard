// The swipe that moves along a card stack (lib/chatCardStacks.ts), as plain arithmetic so it can be
// tested without a browser. components/chat/cards/CardStackFrame.tsx feeds it pointer positions.
//
// The swipe starts only on the pane's top bar and its card strip, never on the card itself. Inside
// a card a sideways drag already means something else: swiping a message to reply, scrolling a wide
// table or a chart, scrubbing a video. On the bar nothing scrolls, so the only thing to rule out is
// a drag that is really up-and-down or a press that never travels.

/** Sideways travel before a drag counts as a swipe at all. */
export const SWIPE_LOCK_PX = 10;
/** Up-and-down travel that says the finger is not swiping the stack. */
export const SWIPE_ABANDON_PX = 14;
/** A swipe must be this much more sideways than up-and-down. */
export const SWIPE_SLOPE = 1.5;
/** A quick flick moves a card with less travel than a slow drag. */
export const SWIPE_FLICK_PX = 28;
export const SWIPE_FLICK_SPEED = 0.45; // px per ms
/**
 * Touches this close to the screen's left or right edge are left alone: phones and tablets use
 * that strip for their own "back" swipe, and two things must never answer one swipe.
 */
export const SWIPE_SCREEN_EDGE_PX = 24;

export type SwipeLock = "wait" | "swipe" | "abandon";

/** What a drag is, from how far it has travelled. Once "swipe" or "abandon", the caller keeps it. */
export function swipeLock(dx: number, dy: number): SwipeLock {
  const across = Math.abs(dx),
    down = Math.abs(dy);
  if (across >= SWIPE_LOCK_PX && across > down * SWIPE_SLOPE) return "swipe";
  if (down >= SWIPE_ABANDON_PX && down >= across) return "abandon";
  return "wait";
}

/** How far a slow drag must travel to move a card: about a fifth of the pane, within sensible ends. */
export const swipeDistance = (width: number) => Math.min(120, Math.max(48, width * 0.2));

/**
 * Where a finished swipe goes: 1 (next card, finger moved left), -1 (previous) or 0 (stay).
 * `can` says which ways there is somewhere to go.
 */
export function swipeStep(dx: number, elapsedMs: number, width: number, can: { prev: boolean; next: boolean }): 1 | -1 | 0 {
  const across = Math.abs(dx);
  const flick = across >= SWIPE_FLICK_PX && elapsedMs > 0 && across / elapsedMs >= SWIPE_FLICK_SPEED;
  if (across < swipeDistance(width) && !flick) return 0;
  if (dx < 0) return can.next ? 1 : 0;
  return can.prev ? -1 : 0;
}

/** How far the card is drawn dragged: with the finger, or held back when there is nowhere to go. */
export function swipeOffset(dx: number, can: { prev: boolean; next: boolean }): number {
  return (dx < 0 ? can.next : can.prev) ? dx : dx * 0.2;
}

/** May a touch at `x` start a stack swipe? Not from the screen's own edge strips. */
export const swipeMayStart = (x: number, screenWidth: number) => x >= SWIPE_SCREEN_EDGE_PX && x <= screenWidth - SWIPE_SCREEN_EDGE_PX;
