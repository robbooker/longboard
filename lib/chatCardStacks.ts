// Card stacks for the multi views (Dual, Quad, Six). Each pane (Dual, Quad) or card spot (Six) holds
// an ordered stack of cards and shows one of them; swiping, the arrows or the dots move along the
// stack, and one step past the last card is the "new card" page, where the member picks what to add.
// Only the card being shown is ever mounted, so a stack of eight costs the same as one card.
//
// The same card may be in several stacks, and on screen in two of them at once. Within one stack a
// card appears once: adding one that is already there just shows it.
//
// Nothing here knows React or what a card is: Quad's cards are its saved keys ("room:main"), Six's
// are its { type, source } slots. Callers pass `keyOf` to say when two cards are the same.

/** The most cards one stack holds. */
export const STACK_CAP = 8;
export const STACK_FULL_NOTE = `That's ${STACK_CAP} cards here, which is the most one spot holds. Remove one to add another.`;

/**
 * One stack. `at` is the card being shown; `at === cards.length` is the new card page (which is
 * also all an empty stack has).
 */
export type CardStack<T> = { cards: T[]; at: number };

export const emptyStack = <T>(): CardStack<T> => ({ cards: [], at: 0 });

const clampAt = (at: unknown, length: number, allowNewPage: boolean) => {
  const last = allowNewPage ? length : Math.max(0, length - 1);
  return typeof at === "number" && Number.isInteger(at) ? Math.min(Math.max(at, 0), last) : 0;
};

/**
 * A stack from loose parts: repeats within it dropped (the first one stays), no more than the cap,
 * and `at` brought back in range. A saved stack never opens on the new card page.
 */
export function stackOf<T>(cards: readonly T[], at: unknown, keyOf: (card: T) => string): CardStack<T> {
  const seen = new Set<string>(),
    kept: T[] = [];
  let shown = typeof at === "number" && Number.isInteger(at) ? at : 0,
    target: string | null = null;
  if (shown >= 0 && shown < cards.length) target = keyOf(cards[shown]);
  for (const card of cards) {
    const key = keyOf(card);
    if (seen.has(key) || kept.length >= STACK_CAP) continue;
    seen.add(key);
    kept.push(card);
  }
  if (target !== null) {
    const found = kept.findIndex((card) => keyOf(card) === target);
    shown = found >= 0 ? found : kept.length - 1;
  }
  return { cards: kept, at: clampAt(shown, kept.length, false) };
}

/** The card being shown, or null on the new card page. */
export const visibleCard = <T>(stack: CardStack<T>): T | null => stack.cards[stack.at] ?? null;
export const onNewCardPage = <T>(stack: CardStack<T>) => stack.at >= stack.cards.length;
export const stackIsFull = <T>(stack: CardStack<T>) => stack.cards.length >= STACK_CAP;
/** Pages in the stack: its cards and the new card page. */
export const stackPages = <T>(stack: CardStack<T>) => stack.cards.length + 1;

/** Shows page `at` (the new card page is `cards.length`). */
export function stackGo<T>(stack: CardStack<T>, at: number): CardStack<T> {
  const next = clampAt(at, stack.cards.length, true);
  return next === stack.at ? stack : { cards: stack.cards, at: next };
}

/** One page forward (1) or back (-1). The ends do not wrap. */
export const stackStep = <T>(stack: CardStack<T>, delta: 1 | -1) => stackGo(stack, stack.at + delta);

export type StackAddResult = "added" | "shown" | "full";

/**
 * Adds a card at the end and shows it. One already in the stack is shown where it is; a full
 * stack is left as it was.
 */
export function stackAdd<T>(stack: CardStack<T>, card: T, keyOf: (card: T) => string): { stack: CardStack<T>; result: StackAddResult } {
  const existing = stack.cards.findIndex((c) => keyOf(c) === keyOf(card));
  if (existing >= 0) return { stack: stackGo(stack, existing), result: "shown" };
  if (stackIsFull(stack)) return { stack, result: "full" };
  return { stack: { cards: [...stack.cards, card], at: stack.cards.length }, result: "added" };
}

/**
 * Puts a card in place of the one being shown (on the new card page: adds it). One already in the
 * stack is shown where it is, and the card being shown stays in the stack.
 */
export function stackReplace<T>(stack: CardStack<T>, card: T, keyOf: (card: T) => string): { stack: CardStack<T>; result: StackAddResult | "replaced" } {
  if (onNewCardPage(stack)) return stackAdd(stack, card, keyOf);
  const existing = stack.cards.findIndex((c) => keyOf(c) === keyOf(card));
  if (existing >= 0) return { stack: stackGo(stack, existing), result: "shown" };
  return { stack: { cards: stack.cards.map((c, i) => (i === stack.at ? card : c)), at: stack.at }, result: "replaced" };
}

/**
 * Finds room for a card whatever the stack holds (Booker Bot, a name pressed in a chat): one already
 * there is shown; else it is added; else, the stack being full, it takes the place of the card
 * being shown, or of the last card while the stack's "full" page is showing. Never refuses.
 */
export function stackPlace<T>(stack: CardStack<T>, card: T, keyOf: (card: T) => string): { stack: CardStack<T>; result: "added" | "shown" | "replaced" } {
  const added = stackAdd(stack, card, keyOf);
  if (added.result !== "full") return { stack: added.stack, result: added.result };
  const at = onNewCardPage(stack) ? stack.cards.length - 1 : stack.at;
  return { stack: { cards: stack.cards.map((c, i) => (i === at ? card : c)), at }, result: "replaced" };
}

/** One thing a member did to a stack, kept so that it can be done again on a newer copy of the stack. */
export type StackEdit<T> = { kind: "add" | "place" | "replace"; card: T } | { kind: "remove" };

/**
 * Does `edit` to `stack`. `was` is the key of the card that was showing when the member acted (null:
 * the new card page was). The stack may be a newer copy than the one they were looking at (saved
 * from another device meanwhile), so the edit is done to the card they meant, wherever it is now:
 *  - "add": added and shown (one already there is shown); a full stack is left alone ("full");
 *  - "place": as stackPlace, never refused;
 *  - "replace": in place of the card that was showing. If that card has gone, or none was showing,
 *    the new one is added instead, so nothing else is lost ("full" if there is no room);
 *  - "remove": takes out the card that was showing. If it has already gone: nothing ("none").
 */
export function applyStackEdit<T>(stack: CardStack<T>, edit: StackEdit<T>, was: string | null, keyOf: (card: T) => string): { stack: CardStack<T>; result: StackAddResult | "replaced" | "removed" | "none" } {
  const at = was === null ? -1 : stack.cards.findIndex((card) => keyOf(card) === was);
  if (edit.kind === "remove") return at < 0 ? { stack, result: "none" } : { stack: stackRemove(stack, at), result: "removed" };
  const from = at < 0 ? stackGo(stack, stack.cards.length) : stackGo(stack, at);
  if (edit.kind === "add") return stackAdd(from, edit.card, keyOf);
  if (edit.kind === "place") return stackPlace(at < 0 ? stack : from, edit.card, keyOf);
  return stackReplace(from, edit.card, keyOf);
}

/**
 * `fresh` stacks (a newer saved copy) showing, in each spot, the card `mine` shows there, where the
 * fresh stack still has it. Which card of a stack is showing belongs to each device: flipping
 * through a stack here must not move it on the member's other screens, nor theirs move this one.
 */
export function keepStackPositions<T>(fresh: readonly CardStack<T>[], mine: readonly CardStack<T>[], keyOf: (card: T) => string): CardStack<T>[] {
  return fresh.map((stack, i) => {
    const shown = mine[i] ? visibleCard(mine[i]) : null;
    const at = shown === null ? -1 : stack.cards.findIndex((card) => keyOf(card) === keyOf(shown));
    return at < 0 || at === stack.at ? stack : { cards: stack.cards, at };
  });
}

/** The cards of each stack and their order, leaving out which one is showing: what a save is for. */
export const stacksStructure = <T>(stacks: readonly CardStack<T>[], keyOf: (card: T) => string): string => JSON.stringify(stacks.map((stack) => stack.cards.map(keyOf)));

/**
 * Takes the card at `at` out (default: the one being shown). The card after it slides into view;
 * taking out the last one shows the card before it; an emptied stack is on its new card page.
 */
export function stackRemove<T>(stack: CardStack<T>, at = stack.at): CardStack<T> {
  if (at < 0 || at >= stack.cards.length) return stack;
  const cards = stack.cards.filter((_, i) => i !== at);
  const shown = stack.at > at ? stack.at - 1 : stack.at;
  // On the new card page, stay on it; otherwise never land on it by removing.
  return { cards, at: onNewCardPage(stack) ? cards.length : clampAt(shown, cards.length, false) };
}

/**
 * Drops the cards `keep` refuses (ones the member can no longer open). The card being shown stays
 * the one shown when it is kept; otherwise the nearest kept card before it, else the first.
 * Returns the same object when nothing was dropped.
 */
export function stackFilter<T>(stack: CardStack<T>, keep: (card: T) => boolean): CardStack<T> {
  const flags = stack.cards.map(keep);
  if (flags.every(Boolean)) return stack;
  const cards = stack.cards.filter((_, i) => flags[i]);
  if (onNewCardPage(stack)) return { cards, at: cards.length };
  const before = flags.slice(0, stack.at).filter(Boolean).length;
  return { cards, at: clampAt(flags[stack.at] ? before : before - 1, cards.length, false) };
}

/** Where `card` is in the stack, or -1. */
export const stackIndexOf = <T>(stack: CardStack<T>, card: T, keyOf: (card: T) => string) =>
  stack.cards.findIndex((c) => keyOf(c) === keyOf(card));

/** Strict shape check on something read from storage: { cards: [...], at: n }. */
export function isStackShape(value: unknown): value is { cards: unknown[]; at: unknown } {
  return !!value && typeof value === "object" && !Array.isArray(value) && Array.isArray((value as { cards?: unknown }).cards);
}

/** What the pager says about a page, for screen readers: "Card 2 of 4: ShortScout". */
export function stackPageLabel(at: number, labels: readonly string[]): string {
  return at >= labels.length ? "New card" : `Card ${at + 1} of ${labels.length}: ${labels[at]}`;
}
