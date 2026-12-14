// Pure helpers for showing a Studio broadcast inside a Dual / Quad / Six view video card.
// No React, DOM, or LiveKit imports so every rule can be unit-tested directly.
import type { StageState } from "./chatStageLive";
import type { ChatRoom } from "./publicChat";
import {
  STUDIO_TOKEN_BUDGET_MAX,
  type StudioWatchAction,
  type StudioWatchPhase,
  type StudioWatchState,
} from "./studioWatch";

/** Which live source a Dual / Quad / Six video card should show. */
export type LiveVideoCardSource = "studio" | "streamyard" | "off";

/**
 * Pure decision for which source a LiveVideoCard shows:
 * - Studio wins whenever `studio` is true (which is only true when CHAT_STUDIO_MEMBER_ROOMS enables
 *   the room and Studio is live on the server), matching selectStudioWatchSource on the watch page.
 * - Otherwise StreamYard plays while `stageState === "live"`.
 * - Otherwise the card is idle ("off") and holds no connection.
 */
export function selectLiveVideoCardSource(input: {
  studio: boolean;
  stageState: StageState;
}): LiveVideoCardSource {
  if (input.studio) return "studio";
  if (input.stageState === "live") return "streamyard";
  return "off";
}

/** Whether a Studio card should connect right now, and why not when it should not. */
export type StudioCardConnectionDecision = "connect" | "not-live" | "hidden" | "other-card";

export type StudioCardConnectionInput = {
  /** Server reported Studio is live for this room (false whenever the switch is off or Studio is not live). */
  studio: boolean;
  /** Card is visible or still within the short hidden grace period. */
  held: boolean;
  /** This card currently holds the single-connection claim for this room. */
  hasClaim: boolean;
  /** Browser tab has been hidden past the idle limit while not listening. */
  tabHiddenDisconnected?: boolean;
};

export function studioCardConnectionDecision(input: StudioCardConnectionInput): StudioCardConnectionDecision {
  if (!input.studio) return "not-live";
  if (!input.held || input.tabHiddenDisconnected) return "hidden";
  if (!input.hasClaim) return "other-card";
  return "connect";
}

/**
 * Whether a mounted Studio card should currently hold (or queue for) the single-connection claim.
 * A card in failed, replaced, removed, or ended releases its claim so another card on the same
 * room can play; a refused or hidden-tab-disconnected card also holds no claim.
 */
export function studioCardShouldHoldClaim(input: {
  studio: boolean;
  tabHiddenDisconnected: boolean;
  phase: StudioWatchPhase;
  refused: boolean;
}): boolean {
  if (!input.studio || input.tabHiddenDisconnected || input.refused) return false;
  return (
    input.phase !== "failed" &&
    input.phase !== "replaced" &&
    input.phase !== "removed" &&
    input.phase !== "ended"
  );
}

/**
 * Whether a card in the `ended` phase should automatically retry once: only when Studio is still
 * reported live by a newer status answer than the one seen when `ended` began, no prior ended
 * auto-retry has fired yet, and the card has not been terminally refused.
 */
export function shouldStudioCardAutoRetryEnded(input: {
  phase: StudioWatchPhase;
  studio: boolean;
  refused: boolean;
  alreadyRetried: boolean;
  answeredAt: number;
  endedAtAnswer: number;
}): boolean {
  return (
    input.phase === "ended" &&
    input.studio &&
    !input.refused &&
    !input.alreadyRetried &&
    input.answeredAt > input.endedAtAnswer
  );
}

/**
 * Exact reducer actions to dispatch when a card transitions into the connecting state so that
 * `connectSeq` advances by exactly 1 both on initial mount (`STUDIO_STATUS(true)` then `USER_JOIN`)
 * and on re-claim / recovery after `STUDIO_STATUS(false)` (where `STUDIO_STATUS(true)` alone
 * initiates the auto-connect while already joined).
 */
export function studioCardConnectActions(
  state: Pick<StudioWatchState, "joined" | "phase" | "studioLive" | "terminal" | "tokenRequestTimestamps">,
): StudioWatchAction[] {
  if (state.terminal) return [];
  const statusAloneConnects =
    state.joined &&
    !state.studioLive &&
    (state.phase === "idle" || state.phase === "ended" || state.phase === "failed") &&
    state.tokenRequestTimestamps.length < STUDIO_TOKEN_BUDGET_MAX;
  if (statusAloneConnects) {
    return [{ type: "STUDIO_STATUS", studioLive: true }];
  }
  return [{ type: "STUDIO_STATUS", studioLive: true }, { type: "USER_JOIN" }];
}

/** Video cards ask for seat 2 so a full watch tab (seat 1) and a card do not race for seat 1. */
export const STUDIO_CARD_SEAT = 2;

/**
 * Adaptive stream settings for a card player: cap pixelDensity to 1x CSS pixels so the card
 * subscribes at a resolution suited to its box rather than full Retina/4K size, and pause video
 * automatically when backgrounded.
 */
export const STUDIO_CARD_ADAPTIVE_STREAM = {
  pixelDensity: 1,
  pauseVideoInBackground: true,
} as const;

/** Link to the full Studio watch page for a room. */
export const studioWatchHref = (room: ChatRoom): string => `/chat/studio/watch?room=${encodeURIComponent(room)}`;

export type StudioCardClaimRegistry = {
  /** Register `cardId` as wanting a Studio connection for `room`. Returns true if `cardId` holds the claim. */
  claim: (room: ChatRoom, cardId: string) => boolean;
  /** Release `cardId` from `room` (or from every room it held/waited on if `room` is omitted). */
  release: (cardId: string, room?: ChatRoom) => void;
  /** The cardId currently holding the connection claim for `room`, or null. */
  holder: (room: ChatRoom) => string | null;
  /** True when `cardId` currently holds the connection claim for `room`. */
  isHolder: (room: ChatRoom, cardId: string) => boolean;
  /** Subscribe to claim ownership changes. Returns an unsubscribe function. */
  subscribe: (listener: () => void) => () => void;
  /** Clear all claims and waiters (for tests). */
  reset: () => void;
};

/**
 * Enforces at most one active Studio LiveKit connection per room across all mounted cards in the page.
 * If the same room is somehow open in two cards at once, the first card holds the connection and the
 * second waits (showing "Live in the other card"). If the holder unmounts, hides, changes room, or
 * stops, the next waiting card for that room automatically takes over.
 */
export function createStudioCardClaimRegistry(): StudioCardClaimRegistry {
  const holders = new Map<ChatRoom, string>();
  const waiters = new Map<ChatRoom, string[]>();
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const listener of [...listeners]) listener();
  };

  const removeCardFromRoom = (room: ChatRoom, cardId: string): boolean => {
    let changed = false;
    const queue = waiters.get(room);
    if (queue) {
      const idx = queue.indexOf(cardId);
      if (idx >= 0) {
        queue.splice(idx, 1);
        if (queue.length === 0) waiters.delete(room);
        changed = true;
      }
    }
    if (holders.get(room) === cardId) {
      const nextQueue = waiters.get(room);
      const promoted = nextQueue?.shift();
      if (promoted) {
        holders.set(room, promoted);
        if (nextQueue && nextQueue.length === 0) waiters.delete(room);
      } else {
        holders.delete(room);
      }
      changed = true;
    }
    return changed;
  };

  const removeCardEverywhereExcept = (cardId: string, keepRoom?: ChatRoom): boolean => {
    let changed = false;
    const rooms = new Set<ChatRoom>([...holders.keys(), ...waiters.keys()]);
    for (const room of rooms) {
      if (room === keepRoom) continue;
      if (removeCardFromRoom(room, cardId)) changed = true;
    }
    return changed;
  };

  return {
    claim(room, cardId) {
      let changed = removeCardEverywhereExcept(cardId, room);
      const current = holders.get(room);
      if (current === cardId) {
        if (changed) notify();
        return true;
      }
      if (!current) {
        holders.set(room, cardId);
        changed = true;
        notify();
        return true;
      }
      const queue = waiters.get(room) ?? [];
      if (!queue.includes(cardId)) {
        queue.push(cardId);
        waiters.set(room, queue);
        changed = true;
      }
      if (changed) notify();
      return false;
    },

    release(cardId, room) {
      const changed = room ? removeCardFromRoom(room, cardId) : removeCardEverywhereExcept(cardId);
      if (changed) notify();
    },

    holder(room) {
      return holders.get(room) ?? null;
    },

    isHolder(room, cardId) {
      return holders.get(room) === cardId;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    reset() {
      const hadAny = holders.size > 0 || waiters.size > 0;
      holders.clear();
      waiters.clear();
      if (hadAny) notify();
    },
  };
}

/** Shared client-side claim registry used by Dual / Quad / Six Studio video cards. */
export const studioCardClaims = createStudioCardClaimRegistry();
