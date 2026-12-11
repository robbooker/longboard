import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  STUDIO_NOT_LIVE_DELAYS_MS,
  STUDIO_RATE_LIMIT_MIN_MS,
  STUDIO_TOKEN_BUDGET_MAX,
  STUDIO_TOKEN_BUDGET_WINDOW_MS,
  STUDIO_TRANSIENT_DELAYS_MS,
  classifyStudioTokenResponse,
  createStudioWatchState,
  parseRetryAfterMs,
  studioWatchReducer,
  type StudioWatchAction,
  type StudioWatchState,
} from "@/lib/studioWatch";

/** Small test harness that drives the pure state machine on fake timers. */
function driver(options: { owner: boolean; studioLive?: boolean }) {
  let state: StudioWatchState = createStudioWatchState(options);
  let timer: ReturnType<typeof setTimeout> | null = null;
  const sends: number[] = [];

  const schedule = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (state.phase === "waiting-retry" && state.retryAt !== null) {
      const delay = Math.max(0, state.retryAt - Date.now());
      timer = setTimeout(() => {
        timer = null;
        dispatch({ type: "RETRY_TIMER_FIRED" });
      }, delay);
    }
  };

  const dispatch = (action: StudioWatchAction) => {
    const prevSeq = state.connectSeq;
    state = studioWatchReducer(state, action, Date.now());
    if (state.connectSeq > prevSeq) {
      sends.push(Date.now());
    }
    schedule();
    return state;
  };

  const cleanup = () => {
    if (timer) clearTimeout(timer);
  };

  return {
    get state() {
      return state;
    },
    sends,
    dispatch,
    cleanup,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-11T16:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("#620 Studio watch state machine — retries, latching, terminal states, and hard budget", () => {
  it("classifies HTTP status codes and Retry-After headers accurately", () => {
    expect(classifyStudioTokenResponse(401, "unauthenticated")).toEqual({
      kind: "terminal",
      status: 401,
      message: "Please sign in again to watch.",
    });
    expect(classifyStudioTokenResponse(403, "member_required")).toEqual({
      kind: "terminal",
      status: 403,
      message: "You don’t have access to this broadcast.",
    });
    expect(classifyStudioTokenResponse(404, "video_off")).toEqual({
      kind: "terminal",
      status: 404,
      message: "Live video is not configured on this server.",
    });
    expect(classifyStudioTokenResponse(404, "not_found")).toEqual({
      kind: "terminal",
      status: 404,
      message: "This broadcast is not available.",
    });
    expect(classifyStudioTokenResponse(429, "rate_limited", "90")).toEqual({
      kind: "rate_limited",
      retryAfterMs: 90_000,
    });
    expect(classifyStudioTokenResponse(409, "not_live")).toEqual({ kind: "not_live" });
    expect(classifyStudioTokenResponse(503, "unavailable")).toEqual({
      kind: "transient",
      message: "Could not connect to the broadcast.",
    });
    expect(parseRetryAfterMs("120")).toBe(120_000);
    expect(parseRetryAfterMs("bogus")).toBeUndefined();
    expect(parseRetryAfterMs(null)).toBeUndefined();
  });

  it("401/403/404 are terminal: no retry, latched even across studioLive false->true, cleared only by user click", () => {
    for (const status of [401, 403, 404]) {
      const d = driver({ owner: false, studioLive: true });
      d.dispatch({ type: "USER_JOIN" });
      expect(d.sends).toHaveLength(1);
      d.dispatch({ type: "TOKEN_RESULT", outcome: classifyStudioTokenResponse(status, "err") });
      expect(d.state.phase).toBe("failed");
      expect(d.state.terminal).toBe(true);
      expect(d.state.retryAt).toBeNull();

      // Advancing timers and flipping studioLive false->true MUST NOT send another token request.
      vi.advanceTimersByTime(10 * 60_000);
      d.dispatch({ type: "STUDIO_STATUS", studioLive: false });
      d.dispatch({ type: "STUDIO_STATUS", studioLive: true });
      expect(d.sends).toHaveLength(1);

      // Explicit user click clears terminal latch and tries once.
      d.dispatch({ type: "USER_RETRY" });
      expect(d.state.phase).toBe("connecting");
      expect(d.sends).toHaveLength(2);
      d.cleanup();
    }
  });

  it("429 waits at least 60 s (or Retry-After if larger), retries ONCE, then latches", () => {
    const d = driver({ owner: false, studioLive: true });
    d.dispatch({ type: "USER_JOIN" });
    expect(d.sends).toHaveLength(1);

    // First 429 with 90 s Retry-After hint -> waits 90 s.
    d.dispatch({ type: "TOKEN_RESULT", outcome: { kind: "rate_limited", retryAfterMs: 90_000 } });
    expect(d.state.phase).toBe("waiting-retry");
    expect(d.state.retryKind).toBe("rate_limited");
    vi.advanceTimersByTime(89_999);
    expect(d.sends).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(d.sends).toHaveLength(2);
    expect(d.state.phase).toBe("connecting");

    // Second 429 -> latches failed, no further retries.
    d.dispatch({ type: "TOKEN_RESULT", outcome: { kind: "rate_limited", retryAfterMs: 30_000 } });
    expect(d.state.phase).toBe("failed");
    expect(d.state.retryAt).toBeNull();
    vi.advanceTimersByTime(10 * 60_000);
    expect(d.sends).toHaveLength(2);
    d.cleanup();

    // Without Retry-After, waits at least STUDIO_RATE_LIMIT_MIN_MS (60 s).
    const d2 = driver({ owner: false, studioLive: true });
    d2.dispatch({ type: "USER_JOIN" });
    d2.dispatch({ type: "TOKEN_RESULT", outcome: { kind: "rate_limited", retryAfterMs: 5_000 } });
    vi.advanceTimersByTime(STUDIO_RATE_LIMIT_MIN_MS - 1);
    expect(d2.sends).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(d2.sends).toHaveLength(2);
    d2.cleanup();
  });

  it("409 not_live uses bounded backoff, does NOT reset counter on unchanged studioLive, and latches until studioLive changes", () => {
    const d = driver({ owner: false, studioLive: true });
    d.dispatch({ type: "USER_JOIN" });
    expect(d.sends).toHaveLength(1);

    for (let i = 0; i < STUDIO_NOT_LIVE_DELAYS_MS.length; i++) {
      // Unchanged studioLive=true ticks must never reset notLiveAttempts or send early.
      d.dispatch({ type: "STUDIO_STATUS", studioLive: true });
      d.dispatch({ type: "TOKEN_RESULT", outcome: { kind: "not_live" } });
      expect(d.state.phase).toBe("waiting-retry");
      expect(d.state.notLiveAttempts).toBe(i + 1);
      expect(d.state.refreshSeq).toBe(i + 1);
      vi.advanceTimersByTime(STUDIO_NOT_LIVE_DELAYS_MS[i] - 1);
      expect(d.sends).toHaveLength(i + 1);
      vi.advanceTimersByTime(1);
      expect(d.sends).toHaveLength(i + 2);
    }

    // After the 4th retry also returns 409 -> latches failed (no 5th automatic retry!).
    d.dispatch({ type: "TOKEN_RESULT", outcome: { kind: "not_live" } });
    expect(d.state.phase).toBe("failed");
    expect(d.state.retryAt).toBeNull();
    // Repeated unchanged studioLive=true does NOT reconnect!
    d.dispatch({ type: "STUDIO_STATUS", studioLive: true });
    vi.advanceTimersByTime(10 * 60_000);
    expect(d.sends).toHaveLength(5);

    // Genuine false -> true transition clears latch and retries.
    d.dispatch({ type: "STUDIO_STATUS", studioLive: false });
    d.dispatch({ type: "STUDIO_STATUS", studioLive: true });
    expect(d.state.phase).toBe("connecting");
    expect(d.sends).toHaveLength(6);
    d.cleanup();
  });

  it("unexpected network/LiveKit failure uses exponential backoff (2s, 5s, 15s, 30s), max 4 attempts, then latches", () => {
    expect([...STUDIO_TRANSIENT_DELAYS_MS]).toEqual([2_000, 5_000, 15_000, 30_000]);
    const d = driver({ owner: false, studioLive: true });
    d.dispatch({ type: "USER_JOIN" });
    expect(d.sends).toHaveLength(1);

    for (let i = 0; i < STUDIO_TRANSIENT_DELAYS_MS.length; i++) {
      d.dispatch({ type: "TOKEN_RESULT", outcome: { kind: "transient" } });
      expect(d.state.phase).toBe("waiting-retry");
      vi.advanceTimersByTime(STUDIO_TRANSIENT_DELAYS_MS[i] - 1);
      expect(d.sends).toHaveLength(i + 1);
      vi.advanceTimersByTime(1);
      expect(d.sends).toHaveLength(i + 2);
    }

    // 5th failure latches failed; no further requests even after hours.
    d.dispatch({ type: "TOKEN_RESULT", outcome: { kind: "transient" } });
    expect(d.state.phase).toBe("failed");
    vi.advanceTimersByTime(60 * 60_000);
    expect(d.sends).toHaveLength(5);
    d.cleanup();
  });

  it("DUPLICATE_IDENTITY -> replaced and PARTICIPANT_REMOVED -> removed are both terminal (never auto-reconnect, even for owner)", () => {
    for (const owner of [false, true]) {
      const d1 = driver({ owner, studioLive: true });
      d1.dispatch({ type: "USER_JOIN" });
      d1.dispatch({ type: "CONNECTED" });
      d1.dispatch({ type: "DISCONNECTED", reason: "replaced" });
      expect(d1.state.phase).toBe("replaced");
      expect(d1.state.retryAt).toBeNull();
      vi.advanceTimersByTime(10 * 60_000);
      d1.dispatch({ type: "STUDIO_STATUS", studioLive: false });
      d1.dispatch({ type: "STUDIO_STATUS", studioLive: true });
      expect(d1.sends).toHaveLength(1);
      // Clicking "Watch here instead" (USER_RETRY) reconnects cleanly.
      d1.dispatch({ type: "USER_RETRY" });
      expect(d1.state.phase).toBe("connecting");
      expect(d1.sends).toHaveLength(2);
      d1.cleanup();

      const d2 = driver({ owner, studioLive: true });
      d2.dispatch({ type: "USER_JOIN" });
      d2.dispatch({ type: "CONNECTED" });
      d2.dispatch({ type: "DISCONNECTED", reason: "removed" });
      expect(d2.state.phase).toBe("removed");
      expect(d2.state.retryAt).toBeNull();
      vi.advanceTimersByTime(10 * 60_000);
      d2.dispatch({ type: "STUDIO_STATUS", studioLive: false });
      d2.dispatch({ type: "STUDIO_STATUS", studioLive: true });
      expect(d2.sends).toHaveLength(1);
      d2.cleanup();
    }
  });

  it("enforces the hard budget: never sends more than 10 token requests in any 5 minutes without a user click", () => {
    const d = driver({ owner: false, studioLive: true });
    // One initial user click (request #1).
    d.dispatch({ type: "USER_JOIN" });
    expect(d.sends).toHaveLength(1);

    // Repeatedly flap studioLive false->true and fail 4x transient errors with NO user click.
    for (let round = 0; round < 10; round++) {
      if (d.state.phase === "connecting") {
        d.dispatch({ type: "TOKEN_RESULT", outcome: { kind: "transient" } });
      }
      if (d.state.phase === "waiting-retry" && d.state.retryAt !== null) {
        vi.advanceTimersByTime(d.state.retryAt - Date.now());
      } else if (d.state.phase === "failed") {
        vi.advanceTimersByTime(1_000);
        d.dispatch({ type: "STUDIO_STATUS", studioLive: false });
        d.dispatch({ type: "STUDIO_STATUS", studioLive: true });
      }
    }

    // Must NEVER exceed STUDIO_TOKEN_BUDGET_MAX (10) within the 5-minute window!
    expect(d.sends.length).toBeLessThanOrEqual(STUDIO_TOKEN_BUDGET_MAX);
    expect(d.sends.length).toBe(STUDIO_TOKEN_BUDGET_MAX);
    expect(d.state.phase).toBe("failed");

    // Additional studioLive flaps inside the same 5-minute window still send 0 requests.
    for (let i = 0; i < 5; i++) {
      d.dispatch({ type: "STUDIO_STATUS", studioLive: false });
      d.dispatch({ type: "STUDIO_STATUS", studioLive: true });
    }
    expect(d.sends.length).toBe(STUDIO_TOKEN_BUDGET_MAX);

    // Once the 5-minute window passes, automatic reconnect on false->true works again.
    vi.advanceTimersByTime(STUDIO_TOKEN_BUDGET_WINDOW_MS + 1);
    d.dispatch({ type: "STUDIO_STATUS", studioLive: false });
    d.dispatch({ type: "STUDIO_STATUS", studioLive: true });
    expect(d.sends.length).toBe(STUDIO_TOKEN_BUDGET_MAX + 1);

    // And an explicit user click always works even immediately after hitting budget.
    d.dispatch({ type: "TOKEN_RESULT", outcome: { kind: "terminal", status: 403, message: "Denied" } });
    d.dispatch({ type: "USER_RETRY" });
    expect(d.state.phase).toBe("connecting");
    d.cleanup();
  });
});
