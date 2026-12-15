import { describe, expect, it, vi } from "vitest";
import {
  STUDIO_CARD_ADAPTIVE_STREAM,
  STUDIO_CARD_SEAT,
  createStudioCardClaimRegistry,
  selectLiveVideoCardSource,
  shouldStudioCardAutoRetryEnded,
  studioCardConnectActions,
  studioCardConnectionDecision,
  studioCardShouldHoldClaim,
  studioWatchHref,
} from "@/lib/studioCard";
import {
  STUDIO_NOT_LIVE_DELAYS_MS,
  STUDIO_RATE_LIMIT_MIN_MS,
  classifyStudioTokenResponse,
  createStudioWatchState,
  studioWatchReducer,
  type StudioWatchPhase,
} from "@/lib/studioWatch";

describe("selectLiveVideoCardSource", () => {
  it("picks studio whenever studio is live, including when StreamYard is also live", () => {
    expect(selectLiveVideoCardSource({ studio: true, stageState: "off" })).toBe("studio");
    expect(selectLiveVideoCardSource({ studio: true, stageState: "waiting" })).toBe("studio");
    expect(selectLiveVideoCardSource({ studio: true, stageState: "live" })).toBe("studio");
  });

  it("falls back to streamyard or off when studio is false (switch off or not live)", () => {
    expect(selectLiveVideoCardSource({ studio: false, stageState: "live" })).toBe("streamyard");
    expect(selectLiveVideoCardSource({ studio: false, stageState: "waiting" })).toBe("off");
    expect(selectLiveVideoCardSource({ studio: false, stageState: "off" })).toBe("off");
  });
});

describe("studioCardConnectionDecision", () => {
  it("connects only when studio is live, card is held, tab is not hidden-disconnected, and card holds the claim", () => {
    expect(
      studioCardConnectionDecision({ studio: true, held: true, hasClaim: true, tabHiddenDisconnected: false }),
    ).toBe("connect");
  });

  it("never connects when studio is false", () => {
    expect(studioCardConnectionDecision({ studio: false, held: true, hasClaim: true })).toBe("not-live");
    expect(studioCardConnectionDecision({ studio: false, held: false, hasClaim: false })).toBe("not-live");
  });

  it("does not connect when the card is hidden past grace or tab is hidden-disconnected", () => {
    expect(studioCardConnectionDecision({ studio: true, held: false, hasClaim: true })).toBe("hidden");
    expect(
      studioCardConnectionDecision({ studio: true, held: true, hasClaim: true, tabHiddenDisconnected: true }),
    ).toBe("hidden");
  });

  it("reports other-card when another card holds the single-connection claim for the room", () => {
    expect(studioCardConnectionDecision({ studio: true, held: true, hasClaim: false })).toBe("other-card");
  });
});

describe("studioCardShouldHoldClaim", () => {
  it("holds claim only during active phases when studio is live, not hidden-disconnected, and not refused", () => {
    const activePhases: StudioWatchPhase[] = ["idle", "connecting", "connected", "waiting-retry"];
    for (const phase of activePhases) {
      expect(
        studioCardShouldHoldClaim({ studio: true, tabHiddenDisconnected: false, phase, refused: false }),
      ).toBe(true);
    }
  });

  it("releases claim in failed, replaced, removed, and ended phases", () => {
    const stoppedPhases: StudioWatchPhase[] = ["failed", "replaced", "removed", "ended"];
    for (const phase of stoppedPhases) {
      expect(
        studioCardShouldHoldClaim({ studio: true, tabHiddenDisconnected: false, phase, refused: false }),
      ).toBe(false);
    }
  });

  it("releases claim when studio is off, tab is hidden-disconnected, or card was terminally refused", () => {
    expect(
      studioCardShouldHoldClaim({ studio: false, tabHiddenDisconnected: false, phase: "connected", refused: false }),
    ).toBe(false);
    expect(
      studioCardShouldHoldClaim({ studio: true, tabHiddenDisconnected: true, phase: "connected", refused: false }),
    ).toBe(false);
    expect(
      studioCardShouldHoldClaim({ studio: true, tabHiddenDisconnected: false, phase: "idle", refused: true }),
    ).toBe(false);
  });
});

describe("shouldStudioCardAutoRetryEnded", () => {
  const base = {
    phase: "ended" as StudioWatchPhase,
    studio: true,
    refused: false,
    alreadyRetried: false,
    answeredAt: 2000,
    endedAtAnswer: 1000,
  };

  it("returns true only when ended, studio still live, not refused, not yet retried, and status answer is newer", () => {
    expect(shouldStudioCardAutoRetryEnded(base)).toBe(true);
    expect(shouldStudioCardAutoRetryEnded({ ...base, answeredAt: 1000 })).toBe(false);
    expect(shouldStudioCardAutoRetryEnded({ ...base, alreadyRetried: true })).toBe(false);
    expect(shouldStudioCardAutoRetryEnded({ ...base, studio: false })).toBe(false);
    expect(shouldStudioCardAutoRetryEnded({ ...base, refused: true })).toBe(false);
    expect(shouldStudioCardAutoRetryEnded({ ...base, phase: "failed" })).toBe(false);
  });
});

describe("card reducer dispatch order and retry bounds", () => {
  it("STUDIO_STATUS(true) then USER_JOIN gives exactly one connect", () => {
    const now = 1_700_000_000_000;
    let state = createStudioWatchState({ owner: false, studioLive: false });

    state = studioWatchReducer(state, { type: "STUDIO_STATUS", studioLive: true }, now);
    expect(state.connectSeq).toBe(0);
    expect(state.phase).toBe("idle");

    state = studioWatchReducer(state, { type: "USER_JOIN" }, now);
    expect(state.connectSeq).toBe(1);
    expect(state.phase).toBe("connecting");
    expect(state.joined).toBe(true);

    // Unchanged STUDIO_STATUS(true) does not trigger another connect.
    state = studioWatchReducer(state, { type: "STUDIO_STATUS", studioLive: true }, now + 1_000);
    expect(state.connectSeq).toBe(1);
  });

  it("releasing claim in ended/failed/replaced and retrying resets to idle before re-claiming", () => {
    const now = 1_700_000_000_000;
    let state = createStudioWatchState({ owner: false, studioLive: false });
    state = studioWatchReducer(state, { type: "STUDIO_STATUS", studioLive: true }, now);
    state = studioWatchReducer(state, { type: "USER_JOIN" }, now);
    state = studioWatchReducer(state, { type: "CONNECTED" }, now + 500);
    state = studioWatchReducer(state, { type: "DISCONNECTED", reason: "ended" }, now + 1_000);
    expect(state.phase).toBe("ended");

    // Claim is released -> STUDIO_STATUS(false) -> USER_RETRY resets to idle without connecting yet.
    state = studioWatchReducer(state, { type: "STUDIO_STATUS", studioLive: false }, now + 1_100);
    state = studioWatchReducer(state, { type: "USER_RETRY" }, now + 1_200);
    expect(state.phase).toBe("idle");
    expect(state.connectSeq).toBe(1);

    // Once re-claim succeeds, studioCardConnectActions connects exactly once (not twice).
    for (const action of studioCardConnectActions(state)) {
      state = studioWatchReducer(state, action, now + 1_300);
    }
    expect(state.phase).toBe("connecting");
    expect(state.connectSeq).toBe(2);
  });

  it("bounds 409 not_live retries to STUDIO_NOT_LIVE_DELAYS_MS then latches failed", () => {
    let now = 1_700_000_000_000;
    let state = createStudioWatchState({ owner: false, studioLive: false });
    state = studioWatchReducer(state, { type: "STUDIO_STATUS", studioLive: true }, now);
    state = studioWatchReducer(state, { type: "USER_JOIN" }, now);
    expect(state.connectSeq).toBe(1);

    for (let i = 0; i < STUDIO_NOT_LIVE_DELAYS_MS.length; i++) {
      state = studioWatchReducer(
        state,
        { type: "TOKEN_RESULT", outcome: classifyStudioTokenResponse(409, "not_live") },
        now,
      );
      expect(state.phase).toBe("waiting-retry");
      expect(state.retryAt).toBe(now + STUDIO_NOT_LIVE_DELAYS_MS[i]);
      expect(state.refreshSeq).toBe(i + 1);
      now = state.retryAt!;
      state = studioWatchReducer(state, { type: "RETRY_TIMER_FIRED" }, now);
      expect(state.phase).toBe("connecting");
      expect(state.connectSeq).toBe(i + 2);
    }

    // Final 409 latches failed with no further auto-retry.
    state = studioWatchReducer(
      state,
      { type: "TOKEN_RESULT", outcome: classifyStudioTokenResponse(409, "not_live") },
      now,
    );
    expect(state.phase).toBe("failed");
    expect(state.retryAt).toBeNull();
    expect(state.connectSeq).toBe(STUDIO_NOT_LIVE_DELAYS_MS.length + 1);
  });

  it("bounds 429 rate_limited to a single retry after at least 60 s then latches failed", () => {
    let now = 1_700_000_000_000;
    let state = createStudioWatchState({ owner: false, studioLive: false });
    state = studioWatchReducer(state, { type: "STUDIO_STATUS", studioLive: true }, now);
    state = studioWatchReducer(state, { type: "USER_JOIN" }, now);
    expect(state.connectSeq).toBe(1);

    // First 429 with short Retry-After still waits at least STUDIO_RATE_LIMIT_MIN_MS (60 s).
    state = studioWatchReducer(
      state,
      { type: "TOKEN_RESULT", outcome: classifyStudioTokenResponse(429, "rate_limited", "10", now) },
      now,
    );
    expect(state.phase).toBe("waiting-retry");
    expect(state.retryAt).toBe(now + STUDIO_RATE_LIMIT_MIN_MS);

    now = state.retryAt!;
    state = studioWatchReducer(state, { type: "RETRY_TIMER_FIRED" }, now);
    expect(state.phase).toBe("connecting");
    expect(state.connectSeq).toBe(2);

    // Second 429 latches failed with no further retry.
    state = studioWatchReducer(
      state,
      { type: "TOKEN_RESULT", outcome: classifyStudioTokenResponse(429, "rate_limited", "90", now) },
      now,
    );
    expect(state.phase).toBe("failed");
    expect(state.retryAt).toBeNull();
    expect(state.connectSeq).toBe(2);
  });

  it("latches 404 as terminal with zero retries even across studioLive false->true", () => {
    let now = 1_700_000_000_000;
    let state = createStudioWatchState({ owner: false, studioLive: false });
    state = studioWatchReducer(state, { type: "STUDIO_STATUS", studioLive: true }, now);
    state = studioWatchReducer(state, { type: "USER_JOIN" }, now);
    expect(state.connectSeq).toBe(1);

    state = studioWatchReducer(
      state,
      { type: "TOKEN_RESULT", outcome: classifyStudioTokenResponse(404, "not_found") },
      now,
    );
    expect(state.phase).toBe("failed");
    expect(state.terminal).toBe(true);
    expect(state.retryAt).toBeNull();

    now += 60_000;
    state = studioWatchReducer(state, { type: "STUDIO_STATUS", studioLive: false }, now);
    state = studioWatchReducer(state, { type: "STUDIO_STATUS", studioLive: true }, now + 1_000);
    expect(state.phase).toBe("failed");
    expect(state.terminal).toBe(true);
    expect(state.connectSeq).toBe(1);
  });
});

describe("createStudioCardClaimRegistry (single connection per room)", () => {
  it("allows only one card per room and promotes a waiting card when the holder releases", () => {
    const registry = createStudioCardClaimRegistry();
    const onChange = vi.fn();
    const unsub = registry.subscribe(onChange);

    expect(registry.claim("club", "card-1")).toBe(true);
    expect(registry.holder("club")).toBe("card-1");
    expect(registry.isHolder("club", "card-1")).toBe(true);
    expect(onChange).toHaveBeenCalledTimes(1);

    // Second card for the same room is refused and queued.
    expect(registry.claim("club", "card-2")).toBe(false);
    expect(registry.holder("club")).toBe("card-1");
    expect(registry.isHolder("club", "card-2")).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(2);

    // Repeating claims is idempotent and does not spuriously notify.
    expect(registry.claim("club", "card-1")).toBe(true);
    expect(registry.claim("club", "card-2")).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(2);

    // Releasing holder promotes card-2 automatically.
    registry.release("card-1", "club");
    expect(registry.holder("club")).toBe("card-2");
    expect(registry.isHolder("club", "card-1")).toBe(false);
    expect(registry.isHolder("club", "card-2")).toBe(true);
    expect(onChange).toHaveBeenCalledTimes(3);

    // Releasing card-2 leaves the room unclaimed.
    registry.release("card-2", "club");
    expect(registry.holder("club")).toBeNull();
    expect(onChange).toHaveBeenCalledTimes(4);

    unsub();
  });

  it("allows independent connections for different rooms and releases the old room on room switch", () => {
    const registry = createStudioCardClaimRegistry();

    expect(registry.claim("club", "card-1")).toBe(true);
    expect(registry.claim("main", "card-2")).toBe(true);
    expect(registry.holder("club")).toBe("card-1");
    expect(registry.holder("main")).toBe("card-2");

    // card-3 queues behind card-1 in club.
    expect(registry.claim("club", "card-3")).toBe(false);

    // card-1 switches from club to social -> releases club (promoting card-3) and claims social.
    expect(registry.claim("social", "card-1")).toBe(true);
    expect(registry.holder("social")).toBe("card-1");
    expect(registry.holder("club")).toBe("card-3");
    expect(registry.holder("main")).toBe("card-2");
  });

  it("removes a waiting card on release without disturbing the holder", () => {
    const registry = createStudioCardClaimRegistry();

    expect(registry.claim("club", "card-1")).toBe(true);
    expect(registry.claim("club", "card-2")).toBe(false);
    expect(registry.claim("club", "card-3")).toBe(false);

    // card-2 unmounts while waiting; card-1 still holds club and card-3 is next in line.
    registry.release("card-2");
    expect(registry.holder("club")).toBe("card-1");

    registry.release("card-1");
    expect(registry.holder("club")).toBe("card-3");
  });

  it("clears all claims and notifies on reset", () => {
    const registry = createStudioCardClaimRegistry();
    const onChange = vi.fn();
    registry.subscribe(onChange);

    registry.claim("club", "card-1");
    onChange.mockClear();

    registry.reset();
    expect(registry.holder("club")).toBeNull();
    expect(onChange).toHaveBeenCalledTimes(1);

    // Resetting an already empty registry does not notify.
    registry.reset();
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});

describe("Studio card constants and watch href", () => {
  it("uses seat 2, 1x adaptive stream with background pause, and a valid watch URL", () => {
    expect(STUDIO_CARD_SEAT).toBe(2);
    expect(STUDIO_CARD_ADAPTIVE_STREAM).toEqual({
      pixelDensity: 1,
      pauseVideoInBackground: true,
    });
    expect(studioWatchHref("club")).toBe("/chat/studio/watch?room=club");
    expect(studioWatchHref("public-webinar")).toBe("/chat/studio/watch?room=public-webinar");
  });
});
