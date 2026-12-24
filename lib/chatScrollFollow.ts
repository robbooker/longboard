/** Scroll-follow is a property of a visible pane, never of keyboard focus. */
export function chatPaneVisible(node: HTMLElement): boolean {
  if (
    document.hidden ||
    !node.isConnected ||
    !node.clientHeight ||
    !node.clientWidth ||
    !node.getClientRects().length
  )
    return false;
  const rect = node.getBoundingClientRect();
  return (
    getComputedStyle(node).visibility !== "hidden" &&
    rect.bottom > 0 &&
    rect.right > 0 &&
    rect.top < window.innerHeight &&
    rect.left < window.innerWidth
  );
}

/** Laid out and not hidden, though maybe off-screen (a phone's conversation at the start of its slide). */
export function chatPaneLaidOut(node: HTMLElement): boolean {
  return (
    !document.hidden &&
    node.isConnected &&
    node.clientHeight > 0 &&
    node.clientWidth > 0 &&
    getComputedStyle(node).visibility !== "hidden"
  );
}

export function chatPaneAtBottom(node: HTMLElement): boolean {
  return node.scrollHeight - node.scrollTop - node.clientHeight <= 2;
}

/**
 * Where a list stood before the phone was turned: the window's shape and the pane's width then, the
 * newest row, how far that row's lower edge lay under the pane's (0 or less: the reader had reached
 * the end), and whether the row was in view (at least NEWEST_SHOWN px of it, not a hairline).
 */
export type ChatPaneTail = { key: string; wide: boolean; width: number; row: Element; below: number; newest: boolean };
const NEWEST_SHOWN = 16;
function newestChatRow(node: HTMLElement): Element | null {
  let row = node.lastElementChild;
  while (row && row.tagName !== "ARTICLE") row = row.previousElementSibling;
  return row;
}
const windowWide = () => window.innerWidth > window.innerHeight;
/** A turn: the window went from upright to lying (or back) and the pane's width changed with it. */
const turnedSince = (node: HTMLElement, before: ChatPaneTail) =>
  before.wide !== windowWide() && before.width !== node.clientWidth;
/**
 * Notes where the list stands, for `keepChatPaneTail`. Call it on every scroll and after every
 * layout change the watcher handles, and drop the note (null) whenever the watcher is off: a note
 * must never be older than the last time the list was looked after. A pane turned since `held` was
 * taken keeps `held`: the watcher has not handled that turn yet (the browser's own scroll event can
 * come first).
 */
export function chatPaneTail(node: HTMLElement, key: string, held: ChatPaneTail | null = null): ChatPaneTail | null {
  if (held && held.key === key && turnedSince(node, held)) return held;
  const row = newestChatRow(node);
  if (!row) return null;
  const rect = row.getBoundingClientRect(),
    below = rect.bottom - node.getBoundingClientRect().bottom;
  return {
    key,
    wide: windowWide(),
    width: node.clientWidth,
    row,
    below,
    newest: rect.height - below >= Math.min(NEWEST_SHOWN, rect.height),
  };
}
/**
 * Turning a phone changes the pane's width and height at once, and the browser keeps the top of the
 * view where it was. A reader who had moved up a little (the short swipe that puts the keyboard
 * away does it) but still had the newest message in view lost it under the shorter pane. So after a
 * turn on a touch screen, if the newest row was in view and is still the newest row, the list keeps
 * its distance from its end; if the row is now shorter than that distance, the list goes to its end.
 * Everything else is left as the browser put it: a reader further up, a list whose newest row has
 * changed since the note (messages came or went while nobody looked after the list), a change of
 * height alone (keyboard, composer), and any change of width that is not a turn (a computer's
 * window, divider, panels or sidebar). Returns whether the list was moved; a caller whose list is
 * then at its end follows from there, as it would for a reader who scrolled there.
 */
export function keepChatPaneTail(node: HTMLElement, key: string, before: ChatPaneTail | null): boolean {
  if (!before || before.key !== key || !before.newest || !turnedSince(node, before)) return false;
  if (!window.matchMedia("(pointer: coarse)").matches) return false;
  const row = newestChatRow(node);
  // The row itself, not its id: a sent message keeps its row and changes its id when it is saved.
  if (!row || row !== before.row) return false;
  const rect = row.getBoundingClientRect(),
    top = node.scrollTop;
  if (before.below >= rect.height) node.scrollTop = node.scrollHeight;
  else node.scrollTop += rect.bottom - node.getBoundingClientRect().bottom - before.below;
  return Math.abs(node.scrollTop - top) >= 0.5;
}

/** Observe late media/layout changes and visibility returns without acquiring focus. */
export function watchChatPaneLayout(node: HTMLElement, update: () => void): () => void {
  const visibleUpdate = () => {
    if (chatPaneVisible(node)) update();
  };
  visibleUpdate();
  const resize = new ResizeObserver(visibleUpdate);
  resize.observe(node);
  for (const child of Array.from(node.children)) resize.observe(child);
  // P7: rows added later are observed as they arrive (observing reports their first size, which
  // runs the update), so callers need not rebuild this watcher for every message change.
  const rows = new MutationObserver((changes) => {
    for (const change of changes) {
      change.addedNodes.forEach((added) => {
        if (added instanceof Element && added.parentNode === node) resize.observe(added);
      });
      change.removedNodes.forEach((removed) => {
        if (removed instanceof Element) resize.unobserve(removed);
      });
    }
  });
  rows.observe(node, { childList: true });
  const intersection = new IntersectionObserver(visibleUpdate);
  intersection.observe(node);
  document.addEventListener("visibilitychange", visibleUpdate);
  return () => {
    rows.disconnect();
    resize.disconnect();
    intersection.disconnect();
    document.removeEventListener("visibilitychange", visibleUpdate);
  };
}

export type ChatScrollIntent = {
  top: number;
  height: number;
  viewport: number;
  expires: number;
  gesture?: { until: number; kind: "touch" | "pointer" };
};
export function chatPaneScrollIntent(
  node: HTMLElement,
  held: false | "touch" | "pointer" = false,
): ChatScrollIntent {
  return {
    top: node.scrollTop,
    height: node.scrollHeight,
    viewport: node.clientHeight,
    expires: Date.now() + 1000,
    ...(held ? { gesture: { until: Infinity, kind: held } } : {}),
  };
}
/**
 * #478: the intent for a wheel event. React's wheel listener is passive, so the browser has often
 * already applied this wheel's scroll when the handler runs: scrollTop is the position after it, and
 * the scroll event that follows saw no movement, so a room kept following and the next layout change
 * (a new message, a picture loading) took the reader back to the bottom. The starting point is where
 * the pane was last seen instead: the live intent's position (every scroll event moves it on), or for
 * a fresh wheel a pixel back from here against the wheel's direction, which is known either way (as
 * #363 found for the replies panel). A list that changed size starts from where it is now.
 */
export function chatPaneWheelIntent(
  node: HTMLElement,
  previous: ChatScrollIntent | null,
  deltaY: number,
): ChatScrollIntent {
  const next = chatPaneScrollIntent(node);
  const live =
    previous &&
    Math.max(previous.expires, previous.gesture?.until ?? 0) >= Date.now() &&
    previous.height === node.scrollHeight &&
    previous.viewport === node.clientHeight;
  return { ...next, top: live ? previous.top : node.scrollTop - Math.sign(deltaY) };
}
/**
 * A message arriving under a finger or a held scrollbar changes the list, not the gesture. While it is
 * held, the intent carries on from the new geometry; anything else (a released or wheel intent) ends.
 */
export function chatPaneHeldIntent(intent: ChatScrollIntent | null, node: HTMLElement): ChatScrollIntent | null {
  return intent?.gesture?.until === Infinity ? { ...chatPaneScrollIntent(node), gesture: intent.gesture } : null;
}
/** Focus and control activation are not scroll intent; native scrollbar presses are. */
export function chatScrollPointer(target: EventTarget | null, touch = false): boolean {
  return !(
    typeof Element !== "undefined" &&
    target instanceof Element &&
    target.closest(
      touch
        ? 'input,textarea,select,[contenteditable="true"]'
        : 'input,textarea,select,button,a,[role="button"],[contenteditable="true"]',
    )
  );
}
export function chatScrollKey(key: string, target: EventTarget | null): boolean {
  return (
    ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(key) &&
    !(
      typeof Element !== "undefined" &&
      target instanceof Element &&
      target.closest('input,textarea,select,[contenteditable="true"]')
    )
  );
}
/** Intent alone is not motion. Layout/anchoring changes cannot resume a paused reader. */
export function chatPaneFollowingScroll(
  node: HTMLElement,
  following: boolean,
  intent: ChatScrollIntent | null,
): { following: boolean; intent: ChatScrollIntent | null; direction: "up" | "down" | null } {
  if (!intent || Math.max(intent.expires, intent.gesture?.until ?? 0) < Date.now())
    return { following, intent: null, direction: null };
  if (intent.height !== node.scrollHeight || intent.viewport !== node.clientHeight)
    return { following, intent: chatPaneHeldIntent(intent, node), direction: null };
  const next = { ...chatPaneScrollIntent(node), gesture: intent.gesture },
    delta = next.top - intent.top;
  if (delta < -0.5) return { following: false, intent: next, direction: "up" };
  if (delta > 0.5)
    return {
      following: node.scrollHeight - node.scrollTop - node.clientHeight <= 48,
      intent: next,
      direction: "down",
    };
  return { following, intent: next, direction: null };
}
