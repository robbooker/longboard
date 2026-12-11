// Pure connection & retry state machine for the Studio watch page (/chat/studio/watch).
// No React, DOM, or LiveKit imports so it can be unit-tested directly with fake clocks.

export type StudioWatchPhase =
  | "idle"
  | "connecting"
  | "connected"
  | "waiting-retry"
  | "failed"
  | "replaced"
  | "removed"
  | "ended";

/** Mirrors components/chat/stage/stageLiveKit.ts disconnect reason mapping. */
export type StudioWatchDisconnectReason = "ended" | "removed" | "replaced" | "failed";

export type StudioWatchTokenOutcome =
  | { kind: "terminal"; status: number; message: string }
  | { kind: "rate_limited"; retryAfterMs?: number }
  | { kind: "not_live" }
  | { kind: "transient"; message?: string };

/** Bounded 409 not_live retry delays (4 attempts max). */
export const STUDIO_NOT_LIVE_DELAYS_MS = [1_500, 3_000, 6_000, 10_000] as const;

/** Exponential backoff for unexpected network/LiveKit failures (4 attempts max). */
export const STUDIO_TRANSIENT_DELAYS_MS = [2_000, 5_000, 15_000, 30_000] as const;

/** Minimum wait on HTTP 429 before the single automatic retry. */
export const STUDIO_RATE_LIMIT_MIN_MS = 60_000;

/** Hard client-side budget: at most 10 token requests in any 5 minutes without a user click. */
export const STUDIO_TOKEN_BUDGET_MAX = 10;
export const STUDIO_TOKEN_BUDGET_WINDOW_MS = 5 * 60_000;

export type StudioWatchState = {
  phase: StudioWatchPhase;
  joined: boolean;
  owner: boolean;
  studioLive: boolean;
  message: string;
  retryAt: number | null;
  retryKind: "not_live" | "rate_limited" | "transient" | null;
  notLiveAttempts: number;
  rateLimitAttempts: number;
  transientAttempts: number;
  /** True after a terminal 401/403/404 response: never auto-retries even on studioLive false->true. */
  terminal: boolean;
  /** Timestamps (ms) of token requests in the rolling 5-minute window since the last user click. */
  tokenRequestTimestamps: number[];
  /** Incremented whenever the UI should start a new token fetch + LiveKit connection. */
  connectSeq: number;
  /** Incremented whenever the UI should refresh /api/chat/stage/status. */
  refreshSeq: number;
};

export type StudioWatchAction =
  | { type: "USER_JOIN" }
  | { type: "USER_RETRY" }
  | { type: "STUDIO_STATUS"; studioLive: boolean }
  | { type: "CONNECTED" }
  | { type: "TOKEN_RESULT"; outcome: StudioWatchTokenOutcome }
  | { type: "DISCONNECTED"; reason: StudioWatchDisconnectReason }
  | { type: "GRACE_ENDED" }
  | { type: "RETRY_TIMER_FIRED" };

export function createStudioWatchState(options: { owner: boolean; studioLive?: boolean }): StudioWatchState {
  return {
    phase: "idle",
    joined: false,
    owner: options.owner,
    studioLive: options.studioLive === true,
    message: "",
    retryAt: null,
    retryKind: null,
    notLiveAttempts: 0,
    rateLimitAttempts: 0,
    transientAttempts: 0,
    terminal: false,
    tokenRequestTimestamps: [],
    connectSeq: 0,
    refreshSeq: 0,
  };
}

/** Parses Retry-After header (seconds or HTTP-date) into ms, or undefined if absent/invalid. */
export function parseRetryAfterMs(header: string | null | undefined, now = Date.now()): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (!trimmed) return undefined;
  if (/^\d+$/.test(trimmed)) {
    const secs = Number(trimmed);
    return Number.isFinite(secs) && secs >= 0 ? secs * 1000 : undefined;
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, dateMs - now);
  }
  return undefined;
}

/** Classifies a non-OK /api/chat/studio/token HTTP response into a watch state machine outcome. */
export function classifyStudioTokenResponse(
  status: number,
  errorCode: string | undefined,
  retryAfterHeader?: string | null,
  now = Date.now(),
): StudioWatchTokenOutcome {
  if (status === 401) {
    return { kind: "terminal", status, message: "Please sign in again to watch." };
  }
  if (status === 403) {
    return { kind: "terminal", status, message: "You don’t have access to this broadcast." };
  }
  if (status === 404) {
    return {
      kind: "terminal",
      status,
      message:
        errorCode === "video_off"
          ? "Live video is not configured on this server."
          : "This broadcast is not available.",
    };
  }
  if (status === 429) {
    return { kind: "rate_limited", retryAfterMs: parseRetryAfterMs(retryAfterHeader, now) };
  }
  if (status === 409) {
    return { kind: "not_live" };
  }
  return { kind: "transient", message: "Could not connect to the broadcast." };
}

function pruneBudget(timestamps: readonly number[], now: number): number[] {
  const cutoff = now - STUDIO_TOKEN_BUDGET_WINDOW_MS;
  return timestamps.filter((t) => t > cutoff && t <= now);
}

function startAutoConnect(state: StudioWatchState, now: number): StudioWatchState {
  const recent = pruneBudget(state.tokenRequestTimestamps, now);
  if (recent.length >= STUDIO_TOKEN_BUDGET_MAX) {
    return {
      ...state,
      phase: "failed",
      message: "Too many connection attempts. Press Try again when ready.",
      retryAt: null,
      retryKind: null,
      tokenRequestTimestamps: recent,
    };
  }
  return {
    ...state,
    phase: "connecting",
    message: "",
    retryAt: null,
    retryKind: null,
    tokenRequestTimestamps: [...recent, now],
    connectSeq: state.connectSeq + 1,
  };
}

export function studioWatchReducer(
  state: StudioWatchState,
  action: StudioWatchAction,
  now = Date.now(),
): StudioWatchState {
  switch (action.type) {
    case "USER_JOIN":
    case "USER_RETRY": {
      const reset: StudioWatchState = {
        ...state,
        joined: true,
        terminal: false,
        message: "",
        retryAt: null,
        retryKind: null,
        notLiveAttempts: 0,
        rateLimitAttempts: 0,
        transientAttempts: 0,
      };
      if (!reset.owner && !reset.studioLive) {
        return { ...reset, phase: "idle" };
      }
      // Explicit user click always resets the auto-request budget and initiates one attempt.
      return {
        ...reset,
        phase: "connecting",
        tokenRequestTimestamps: [now],
        connectSeq: reset.connectSeq + 1,
      };
    }

    case "STUDIO_STATUS": {
      const becameLive = !state.studioLive && action.studioLive;
      const becameNotLive = state.studioLive && !action.studioLive;
      const next: StudioWatchState = { ...state, studioLive: action.studioLive };

      if (becameNotLive && !next.owner) {
        if (next.phase === "waiting-retry") {
          return {
            ...next,
            phase: "ended",
            retryAt: null,
            retryKind: null,
            message: "",
          };
        }
        return next;
      }

      if (becameLive && next.joined && !next.owner) {
        // Terminal auth/access errors, seat takeovers, and server removals never auto-reconnect.
        if (next.terminal || next.phase === "replaced" || next.phase === "removed") {
          return next;
        }
        if (next.phase === "idle" || next.phase === "ended" || next.phase === "failed") {
          const cleared: StudioWatchState = {
            ...next,
            notLiveAttempts: 0,
            rateLimitAttempts: 0,
            transientAttempts: 0,
          };
          return startAutoConnect(cleared, now);
        }
      }

      return next;
    }

    case "CONNECTED": {
      return {
        ...state,
        phase: "connected",
        message: "",
        retryAt: null,
        retryKind: null,
        notLiveAttempts: 0,
        rateLimitAttempts: 0,
        transientAttempts: 0,
      };
    }

    case "TOKEN_RESULT": {
      if (state.phase !== "connecting") return state;
      const { outcome } = action;
      if (outcome.kind === "terminal") {
        return {
          ...state,
          phase: "failed",
          terminal: true,
          message: outcome.message,
          retryAt: null,
          retryKind: null,
        };
      }
      if (outcome.kind === "rate_limited") {
        if (state.rateLimitAttempts >= 1) {
          return {
            ...state,
            phase: "failed",
            message: "Too many connection attempts. Please wait a minute and try again.",
            retryAt: null,
            retryKind: null,
          };
        }
        const delay = Math.max(STUDIO_RATE_LIMIT_MIN_MS, outcome.retryAfterMs ?? STUDIO_RATE_LIMIT_MIN_MS);
        return {
          ...state,
          phase: "waiting-retry",
          rateLimitAttempts: state.rateLimitAttempts + 1,
          retryKind: "rate_limited",
          retryAt: now + delay,
          message: "Too many connection attempts. Retrying shortly…",
        };
      }
      if (outcome.kind === "not_live") {
        const refreshed: StudioWatchState = { ...state, refreshSeq: state.refreshSeq + 1 };
        if (refreshed.notLiveAttempts < STUDIO_NOT_LIVE_DELAYS_MS.length && (refreshed.owner || refreshed.studioLive)) {
          const delay = STUDIO_NOT_LIVE_DELAYS_MS[refreshed.notLiveAttempts];
          return {
            ...refreshed,
            phase: "waiting-retry",
            notLiveAttempts: refreshed.notLiveAttempts + 1,
            retryKind: "not_live",
            retryAt: now + delay,
            message: "",
          };
        }
        return {
          ...refreshed,
          phase: "failed",
          retryAt: null,
          retryKind: null,
          message: "The broadcast is not live yet.",
        };
      }
      // Transient (5xx / network / LiveKit connect failure).
      if (state.transientAttempts < STUDIO_TRANSIENT_DELAYS_MS.length && (state.owner || state.studioLive)) {
        const delay = STUDIO_TRANSIENT_DELAYS_MS[state.transientAttempts];
        return {
          ...state,
          phase: "waiting-retry",
          transientAttempts: state.transientAttempts + 1,
          retryKind: "transient",
          retryAt: now + delay,
          message: outcome.message ?? "Could not connect to the broadcast.",
        };
      }
      return {
        ...state,
        phase: "failed",
        retryAt: null,
        retryKind: null,
        message: outcome.message ?? "Could not connect to the broadcast.",
      };
    }

    case "DISCONNECTED": {
      if (action.reason === "replaced") {
        return {
          ...state,
          phase: "replaced",
          retryAt: null,
          retryKind: null,
          message: "This webinar was opened on another screen.",
        };
      }
      if (action.reason === "removed") {
        return {
          ...state,
          phase: "removed",
          retryAt: null,
          retryKind: null,
          message: "You were disconnected from this broadcast.",
        };
      }
      if (action.reason === "ended") {
        return {
          ...state,
          phase: "ended",
          retryAt: null,
          retryKind: null,
          message: "",
        };
      }
      // Unexpected drop ("failed").
      if (!state.owner && !state.studioLive) {
        return {
          ...state,
          phase: "ended",
          retryAt: null,
          retryKind: null,
          message: "",
        };
      }
      if (state.transientAttempts < STUDIO_TRANSIENT_DELAYS_MS.length) {
        const delay = STUDIO_TRANSIENT_DELAYS_MS[state.transientAttempts];
        return {
          ...state,
          phase: "waiting-retry",
          transientAttempts: state.transientAttempts + 1,
          retryKind: "transient",
          retryAt: now + delay,
          message: "",
        };
      }
      return {
        ...state,
        phase: "failed",
        retryAt: null,
        retryKind: null,
        message: "Connection was interrupted.",
      };
    }

    case "GRACE_ENDED": {
      return {
        ...state,
        phase: "ended",
        retryAt: null,
        retryKind: null,
        message: "",
        refreshSeq: state.refreshSeq + 1,
      };
    }

    case "RETRY_TIMER_FIRED": {
      if (state.phase !== "waiting-retry") return state;
      if (!state.owner && !state.studioLive) {
        return {
          ...state,
          phase: "ended",
          retryAt: null,
          retryKind: null,
          message: "",
        };
      }
      return startAutoConnect(state, now);
    }
  }
}
