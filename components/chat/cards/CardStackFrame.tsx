"use client";
// Card stacks in the multi views (Dual, Quad, Six): the top bar, the card strip under it and the
// body of one pane. The pane holds a stack of cards (lib/chatCardStacks.ts) and this draws the one
// being shown. Only that card is mounted: a card swiped away is gone from the page, with its live
// connections, video, sound and timers, until the member comes back to it.
//
// Moving along the stack:
//  - touch: swipe the top bar or the card strip left or right (lib/chatCardSwipe.ts says why there
//    and not on the card itself);
//  - the small arrows and the dots in the card strip;
//  - keyboard: with a dot focused, Left and Right (and Home and End).
// One step past the last card is the new card page.
//
// Coming back to a card puts it where it was left: a chat goes back to the message being read
// (PublicChat's own jump, through `resume`), and anything else that scrolls (a table, a feed) is
// scrolled back. Typed drafts are kept by the composers themselves.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { stackPageLabel } from "@/lib/chatCardStacks";
import { CardPlace } from "./cardPlace";
import styles from "./CardStackFrame.module.css";

/** What a chat card needs to come back to where it was (PublicChat's `pane`). */
export type CardResume = {
  /** The message being read when the card was left; null when it was at the newest message. */
  resumeAt: string | null;
  /** The card reports the message being read (null: at the newest message). */
  onReadingSpot: (messageId: string | null) => void;
};

/** Where each chat card was left, for as long as the page is open. Keyed by view, pane and card. */
const readingSpots = new Map<string, string | null>();

// The touch swipe and the scroll memory (cardStackExtras.ts) are not needed to draw a stack, so
// they are fetched once, just after the first stack is on the page, rather than with it.
type Extras = typeof import("./cardStackExtras");
let extras: Extras | null = null,
  extrasLoading: Promise<Extras> | null = null;
/** Runs `attach` with the extras, at once if they are here already. Returns the way to undo it. */
function withExtras(attach: (extras: Extras) => () => void): () => void {
  if (extras) return attach(extras);
  let stop: (() => void) | null = null,
    cancelled = false;
  extrasLoading ??= import("./cardStackExtras");
  void extrasLoading.then(
    (loaded) => {
      extras = loaded;
      if (!cancelled) stop = attach(loaded);
    },
    () => {
      // Could not be fetched (offline): the arrows and dots still work. Tried again by the next card.
      extrasLoading = null;
    },
  );
  return () => {
    cancelled = true;
    stop?.();
  };
}

export default function CardStackFrame({
  place,
  labels,
  at,
  full,
  cardKey,
  memoryKey,
  onGo,
  onRemove,
  headerClassName,
  bodyClassName,
  header,
  children,
}: {
  /** "pane 1", "card 3": how the view names this spot. */
  place: string;
  /** Every card in the stack, in order, by name. */
  labels: readonly string[];
  /** The page being shown; `labels.length` is the new card page. */
  at: number;
  /** The stack holds as many cards as it may. */
  full: boolean;
  /** What the card being shown is ("" on the new card page). Changes when another card shows. */
  cardKey: string;
  /** This spot in this view, e.g. "quad:0". */
  memoryKey: string;
  /** Shows another page. False when the view would not (a message is still sending). */
  onGo: (at: number) => boolean;
  /** Takes the card being shown out of the stack. Leave out where the view has its own control. */
  onRemove?: () => void;
  headerClassName: string;
  bodyClassName: string;
  header: ReactNode;
  children: (resume: CardResume) => ReactNode;
}) {
  const pages = labels.length + 1;
  const can = { prev: at > 0, next: at < labels.length };
  const slide = useRef<HTMLDivElement>(null),
    card = useRef<HTMLDivElement>(null),
    strip = useRef<HTMLDivElement>(null);
  const [enter, setEnter] = useState<"next" | "prev" | null>(null);
  const [peek, setPeek] = useState<"next" | "prev" | null>(null);
  const spotKey = `${memoryKey}|${cardKey}`;

  const go = useCallback(
    (target: number) => {
      const next = Math.min(Math.max(target, 0), labels.length);
      if (next === at) return false;
      if (!onGo(next)) return false;
      setEnter(next > at ? "next" : "prev");
      return true;
    },
    [at, labels.length, onGo],
  );

  // ---- Touch swipe on the top bar and the card strip.
  const head = useRef<HTMLElement>(null);
  const swipe = useRef({ at, can, go, peek: setPeek });
  swipe.current = { at, can, go, peek: setPeek };
  useEffect(() => withExtras((loaded) => (head.current && strip.current && slide.current ? loaded.attachCardSwipe([head.current, strip.current], slide.current, () => swipe.current) : () => undefined)), []);

  // ---- Keyboard on the dots: the focused dot is the page being shown, and follows it.
  const refocus = useRef(false);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const target = event.key === "ArrowRight" ? at + 1 : event.key === "ArrowLeft" ? at - 1 : event.key === "Home" ? 0 : event.key === "End" ? labels.length : null;
    if (target === null) return;
    event.preventDefault();
    event.stopPropagation();
    refocus.current = true;
    if (!go(target)) refocus.current = false;
  };
  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    strip.current?.querySelector<HTMLElement>('[aria-current="true"]')?.focus({ preventScroll: true });
  }, [at]);

  // ---- Keyboard focus follows a change of card. Adding a card takes away the box whose button was
  // pressed, and removing the last card takes away the remove button: without this the focus falls
  // to the page and a keyboard or screen reader user starts again from the top. Whether the focus
  // was in this pane is read while the old card is still on the page (once it is gone, it is too late).
  const focusWas = useRef({ key: cardKey, at, inside: false });
  if (focusWas.current.key !== cardKey || focusWas.current.at !== at) {
    const active = typeof document === "undefined" ? null : document.activeElement;
    focusWas.current = { key: cardKey, at, inside: !!active && (!!strip.current?.contains(active) || !!slide.current?.contains(active)) };
  }
  useEffect(() => {
    if (!focusWas.current.inside) return;
    focusWas.current.inside = false;
    if (document.activeElement && document.activeElement !== document.body) return;
    // The new card page: its choice list. A card: its dot in the strip, which names it ("Card 3 of
    // 3: LB") and is where the arrow keys work. (Not the card's message box: on a tablet that would
    // bring the keyboard up over the card just added.)
    const box = () => card.current?.querySelector<HTMLElement>("[data-new-card-select], [data-card-picker] input:checked, [data-card-picker] input");
    const dot = () => strip.current?.querySelector<HTMLElement>('[aria-current="true"]');
    if (cardKey) return dot()?.focus({ preventScroll: true });
    // An empty stack: the list in the pane's top bar is where the next card is chosen.
    if (!labels.length) return (head.current?.querySelector<HTMLElement>("select") ?? dot())?.focus({ preventScroll: true });
    // The new card page's box may still be on its way (it is fetched when first needed): wait a
    // moment for it, unless the member has put the focus somewhere meanwhile.
    let frame = 0,
      tries = 0;
    const attempt = () => {
      if (document.activeElement && document.activeElement !== document.body) return;
      const target = box();
      if (target || ++tries > 90) return (target ?? dot())?.focus({ preventScroll: true });
      frame = requestAnimationFrame(attempt);
    };
    attempt();
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when the card showing changes, with the stack as it then is
  }, [cardKey, at]);

  // ---- Where the card was left.
  const resume = useRef<{ key: string; value: CardResume } | null>(null);
  if (resume.current?.key !== spotKey)
    resume.current = {
      key: spotKey,
      value: {
        resumeAt: cardKey ? (readingSpots.get(spotKey) ?? null) : null,
        onReadingSpot: (messageId) => void (cardKey && readingSpots.set(spotKey, messageId)),
      },
    };
  // Anything else that scrolls inside the card (not a chat's message list, which has its own way
  // back): remember the last thing scrolled, and put it back when the card returns.
  useLayoutEffect(() => {
    const root = card.current;
    if (!root || !cardKey) return;
    return withExtras((loaded) => loaded.attachScrollMemory(root, spotKey));
  }, [spotKey, cardKey]);

  const current = stackPageLabel(at, labels);
  const peekAt = peek === "next" ? at + 1 : at - 1;
  return (
    <>
      <header ref={head} className={`${headerClassName} ${styles.zone}`} data-card-swipe-zone="">
        {header}
      </header>
      <div
        ref={strip}
        className={`${styles.strip} ${styles.zone}`}
        role="group"
        aria-label={`Cards in ${place}`}
        data-card-strip
        data-card-at={at + 1}
        data-card-count={labels.length}
        onKeyDown={onKeyDown}
        data-card-swipe-zone=""
      >
        <button type="button" className={styles.arrow} aria-label="Previous card" title="Previous card" tabIndex={-1} disabled={!can.prev} onClick={() => go(at - 1)}>
          ‹
        </button>
        <span className={styles.dots}>
          {Array.from({ length: pages }, (_, page) => (
            <button
              key={page}
              type="button"
              className={styles.dot}
              data-new={page === labels.length || undefined}
              aria-label={stackPageLabel(page, labels)}
              title={page === labels.length ? "New card" : labels[page]}
              aria-current={page === at ? "true" : undefined}
              tabIndex={page === at ? 0 : -1}
              onClick={() => go(page)}
            >
              <span aria-hidden="true">{page === labels.length ? "+" : ""}</span>
            </button>
          ))}
        </span>
        <button type="button" className={styles.arrow} aria-label="Next card" title={at === labels.length - 1 ? "New card" : "Next card"} tabIndex={-1} disabled={!can.next} onClick={() => go(at + 1)}>
          ›
        </button>
        <span className={styles.where} aria-hidden="true">
          {at < labels.length ? `${at + 1} of ${labels.length}` : full ? "Full" : "New card"}
        </span>
        {/* Said once per change, for screen readers: "Card 2 of 4: ShortScout". */}
        <span className={styles.srOnly} role="status" data-card-status>
          {current}
        </span>
        {onRemove && at < labels.length && (
          <button type="button" className={styles.remove} aria-label={`Remove ${labels[at]} from ${place}`} title="Remove this card" onClick={onRemove}>
            ✕
          </button>
        )}
      </div>
      <div className={bodyClassName}>
        {peek && (
          <div className={styles.peek} data-side={peek} data-card-peek aria-hidden="true">
            {peekAt >= labels.length ? "New card" : labels[peekAt]}
          </div>
        )}
        <div ref={slide} className={styles.slide}>
          <div ref={card} key={cardKey || "new"} className={styles.card} data-enter={enter ?? undefined} data-stack-card={cardKey || "new"}>
            <CardPlace.Provider value={memoryKey}>{children(resume.current.value)}</CardPlace.Provider>
          </div>
        </div>
      </div>
    </>
  );
}
