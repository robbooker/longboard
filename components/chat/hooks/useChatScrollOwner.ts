"use client";
import { useCallback, useMemo, useRef } from "react";
import {
  initialScrollState,
  scrollLayout,
  scrollFollowing,
  scrollReducer,
  type ScrollEvent,
  type ScrollJump,
} from "@/lib/chatScrollOwner";
import { resetChatRowWindow } from "@/lib/chatRowWindow";

const rows = (node: HTMLElement) => node.querySelectorAll<HTMLElement>('article[id^="chat-message-"]');
const message = (node: HTMLElement, id: string) =>
  node.querySelector<HTMLElement>(`[id="chat-message-${CSS.escape(id)}"]`);

const offset = (node: HTMLElement, row: HTMLElement) =>
  row.getBoundingClientRect().top - node.getBoundingClientRect().top;
/** Where a row's top (or bottom) edge sits in the pane. */
const edgeOffset = (node: HTMLElement, row: HTMLElement, edge: "top" | "bottom") =>
  edge === "top" ? offset(node, row) : row.getBoundingClientRect().bottom - node.getBoundingClientRect().top;

/** The first row still in view: its position is what the reader is looking at. */
function firstVisible(node: HTMLElement) {
  const all = rows(node),
    top = node.getBoundingClientRect().top;
  let low = 0,
    high = all.length - 1,
    found: HTMLElement | null = null;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (all[middle].getBoundingClientRect().bottom > top) {
      found = all[middle];
      high = middle - 1;
    } else low = middle + 1;
  }
  return found;
}

/** Moves `target` to the top of the pane, or to its middle. */
function moveTo(node: HTMLElement, target: HTMLElement, align: "top" | "center") {
  const offset = target.getBoundingClientRect().top - node.getBoundingClientRect().top;
  node.scrollTop += align === "top" ? offset : offset - (node.clientHeight - target.offsetHeight) / 2;
}

/**
 * The room's scroll owner (A1). The only thing that moves the room's list: it holds the bottom
 * while following, leaves a reader alone, and applies requested jumps (the unread opening, pins,
 * search and deep-link hits, history page restores) once their targets render. The room calls
 * `layout()` after every layout change, or `hold()` while the list must stay still. `onLand`
 * lets the caller take over a landed jump (pins add their highlight); `onBottom` runs after each
 * move to the bottom.
 */
export function useChatScrollOwner(
  onLand?: (jump: ScrollJump, target: HTMLElement, node: HTMLElement) => boolean,
  onBottom?: (node: HTMLElement) => void,
) {
  const state = useRef(initialScrollState);
  // The row a reader sees and where, so rows added or dropped above it can't move them.
  const anchor = useRef<{ row: HTMLElement; offset: number; edge: "top" | "bottom" } | null>(null);
  /**
   * Records the reader's visible row; the room calls this on every scroll. #473: a history page
   * holds the row by its bottom edge (its message text), since joining older messages from the
   * same person can take the name line off its top.
   */
  const remember = useCallback((node: HTMLElement, edge: "top" | "bottom" = "top") => {
    const row = firstVisible(node);
    anchor.current = row ? { row, offset: edgeOffset(node, row, edge), edge } : null;
  }, []);
  const land = useRef(onLand),
    bottom = useRef(onBottom);
  land.current = onLand;
  bottom.current = onBottom;
  const dispatch = useCallback((event: ScrollEvent) => {
    state.current = scrollReducer(state.current, event);
    return state.current.request;
  }, []);
  /**
   * Puts the row the reader last saw back where it was. Native scroll anchoring does not hold the
   * list when the server window drops its oldest row, and iOS Safari has none at all, so rows
   * above that grow (images, reactions, edits) would slide the reader's row; this is the one
   * anchoring every browser gets. Where native anchoring already held the row the shift is 0.
   */
  const hold = useCallback(
    (node: HTMLElement) => {
      const held = anchor.current;
      if (held?.row.isConnected) {
        const shift = edgeOffset(node, held.row, held.edge) - held.offset;
        if (Math.abs(shift) >= 0.5) node.scrollTop += shift;
      }
      remember(node);
    },
    [remember],
  );
  /** Holds the bottom while following and applies a pending jump once its target renders. */
  const layout = useCallback(
    (node: HTMLElement) => {
      if (state.current.mode === "reading") {
        hold(node);
        return false;
      }
      const jump = state.current.jump;
      const step = scrollLayout(state.current, (t) =>
        "messageId" in t ? !!message(node, t.messageId) : rows(node).length > 0,
      );
      state.current = step.state;
      if (step.action.type === "none") return false;
      if (step.action.type === "bottom") {
        node.scrollTop = node.scrollHeight;
        remember(node);
        bottom.current?.(node);
        return true;
      }
      if (!jump) return false;
      // Far rows may hold stale sizes; render them for real so the jump measures exact positions.
      resetChatRowWindow(node);
      const all = rows(node);
      const target =
        step.action.type === "message"
          ? message(node, step.action.messageId)
          : step.action.edge === "first"
            ? all[0]
            : all[all.length - 1];
      if (!target) return false;
      if (!land.current?.(jump, target, node))
        moveTo(node, target, step.action.type === "message" ? step.action.align : "top");
      remember(node);
      return true;
    },
    [remember, hold],
  );
  return useMemo(
    () => ({
      dispatch,
      layout,
      hold,
      remember,
      /** The id of the latest requested jump, for give-up checks. */
      request: () => state.current.request,
      jumping: () => state.current.mode === "jumping",
      /** Stuck to the newest message: read receipts count and new content keeps the bottom in view. */
      following: () => scrollFollowing(state.current),
      /** The message a reader is looking at (the first row in view), or null while following or with none. */
      readingSpot: () => {
        if (scrollFollowing(state.current)) return null;
        const id = anchor.current?.row.isConnected ? anchor.current.row.id : "";
        return id.startsWith("chat-message-") ? id.slice(13) : null;
      },
    }),
    [dispatch, layout, hold, remember],
  );
}
