"use client";
// Studio live video player inside a Dual, Quad or Six view video card.
// Reuses the existing Studio watch token route (/api/chat/studio/token, role "watch", seat 2),
// LiveKit connection helper (connectStudioWatchSession with adaptiveStream sized to the card),
// retry/error state machine (lib/studioWatch.ts), and compositor (StudioStagePicture).
// Keeps the card to picture + minimal controls + "Open full view" link (no stock panel, hands, or polls).
import { useCallback, useEffect, useId, useReducer, useRef, useState } from "react";
import { STAGE_GRACE_MS, STAGE_HIDDEN_MS } from "@/lib/chatStageLink";
import type { ChatRoom } from "@/lib/publicChat";
import { INITIAL_STUDIO_BROADCAST_STATE } from "@/lib/studio";
import {
  STUDIO_CARD_ADAPTIVE_STREAM,
  STUDIO_CARD_SEAT,
  shouldStudioCardAutoRetryEnded,
  studioCardClaims,
  studioCardConnectActions,
  studioCardConnectionDecision,
  studioCardShouldHoldClaim,
  studioWatchHref,
} from "@/lib/studioCard";
import {
  classifyStudioTokenResponse,
  createStudioWatchState,
  studioWatchReducer,
  type StudioWatchAction,
  type StudioWatchState,
  type StudioWatchTokenOutcome,
} from "@/lib/studioWatch";
import StudioStagePicture from "../studio/StudioStagePicture";
import studioStyles from "../studio/Studio.module.css";
import type { StudioConnectionState, StudioWatchSession, StudioWatchSnapshot, connectStudioWatchSession } from "../studio/studioLiveKit";
import cardStyles from "./cards.module.css";

const EMPTY_SNAPSHOT: StudioWatchSnapshot = {
  hostPresent: false,
  broadcast: INITIAL_STUDIO_BROADCAST_STATE,
  cameraTrack: null,
  screenTrack: null,
};

const icon = { width: 18, height: 18, viewBox: "0 0 24 24", "aria-hidden": true } as const;
const line = { fill: "none", stroke: "currentColor", strokeWidth: 2 } as const;

type StudioWatchConnect = typeof connectStudioWatchSession;

/** The connection to use: LiveKit. (Outside a production build, a browser test may supply its own, as stage/stageFeed.ts does.) */
async function studioCardConnect(): Promise<StudioWatchConnect> {
  if (process.env.NODE_ENV !== "production") {
    const fake = (window as unknown as { __chatStudioWatchForTests?: StudioWatchConnect }).__chatStudioWatchForTests;
    if (fake) return fake;
  }
  return (await import("../studio/studioLiveKit")).connectStudioWatchSession;
}

type WatchTokenResult = { kind: "ok"; url: string; token: string } | StudioWatchTokenOutcome;

async function fetchCardWatchToken(
  room: ChatRoom,
  tab: string,
  signal: AbortSignal,
): Promise<WatchTokenResult> {
  const res = await fetch("/api/chat/studio/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    cache: "no-store",
    body: JSON.stringify({ room, role: "watch", tab, seat: STUDIO_CARD_SEAT }),
    signal,
  });
  const data = (await res.json().catch(() => null)) as { url?: string; token?: string; error?: string } | null;
  if (!res.ok) {
    return classifyStudioTokenResponse(res.status, data?.error, res.headers.get("retry-after"));
  }
  if (!data?.url || !data?.token) {
    return { kind: "transient", message: "Could not connect to the broadcast." };
  }
  return { kind: "ok", url: data.url, token: data.token };
}

export default function StudioCardVideo({
  room,
  roomLabel,
  studioLive,
  studioAnsweredAt,
  onStageRefresh,
  soundOn,
  refused,
}: {
  room: ChatRoom;
  roomLabel: string;
  /** True only while the server reports Studio is live for this room (and the switch is on). */
  studioLive: boolean;
  /** Timestamp of the latest status answer for this room from useStageLiveRooms. */
  studioAnsweredAt: number;
  /** Ask the shared room status reader to check this room again. */
  onStageRefresh: () => void;
  /** Persists the member's sound choice across brief drops in the same card. */
  soundOn: { current: boolean };
  /** Persists a terminal 401/403/404 refusal across hide/show remounts for the same room. */
  refused: { current: boolean };
}) {
  const cardId = useId();
  const sessionRef = useRef<StudioWatchSession | null>(null);
  const micAudioRef = useRef<HTMLAudioElement | null>(null);
  const screenAudioRef = useRef<HTMLAudioElement | null>(null);
  const areaRef = useRef<HTMLDivElement | null>(null);
  const tabRef = useRef("");
  const stageRefreshRef = useRef(onStageRefresh);
  stageRefreshRef.current = onStageRefresh;
  const studioLiveRef = useRef(studioLive);
  studioLiveRef.current = studioLive;
  const prevHiddenRef = useRef(false);
  const tabHiddenDisconnectedRef = useRef(false);

  const [muted, setMuted] = useState(() => !soundOn.current);
  const [askSound, setAskSound] = useState(() => !soundOn.current);
  const [volume, setVolume] = useState(1);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [full, setFull] = useState(false);
  const [lkState, setLkState] = useState<StudioConnectionState>("disconnected");
  const [snapshot, setSnapshot] = useState<StudioWatchSnapshot>(EMPTY_SNAPSHOT);
  const [tabHidden, setTabHidden] = useState(false);
  const [tabHiddenDisconnected, setTabHiddenDisconnected] = useState(false);
  const [claimStatus, setClaimStatus] = useState<"pending" | "holder" | "other-card">("pending");
  const [isRefused, setIsRefused] = useState(() => refused.current);

  const [watchState, dispatch] = useReducer(
    (s: StudioWatchState, a: StudioWatchAction) => studioWatchReducer(s, a, Date.now()),
    { owner: false, studioLive: false },
    createStudioWatchState,
  );

  // Remember terminal 401/403/404 refusals on the parent ref so remounts do not re-fetch tokens.
  useEffect(() => {
    if (watchState.terminal) {
      refused.current = true;
      setIsRefused(true);
    }
  }, [watchState.terminal, refused]);

  const effectiveVolume = muted ? 0 : volume;
  const silent = muted || volume === 0;
  const volumeRef = useRef(effectiveVolume);
  volumeRef.current = effectiveVolume;

  useEffect(() => {
    if (!muted) setAskSound(false);
    soundOn.current = !muted;
  }, [muted, soundOn]);

  // Track browser tab visibility so a muted hidden tab disconnects after STAGE_HIDDEN_MS.
  // Never force a status read on mount or on ordinary tab refocus: refresh only on a real
  // hidden-to-visible transition when this card had actually disconnected due to being hidden.
  useEffect(() => {
    const initialHidden = document.visibilityState === "hidden";
    prevHiddenRef.current = initialHidden;
    setTabHidden(initialHidden);
    const onVisibilityChange = () => {
      const hidden = document.visibilityState === "hidden";
      const wasHidden = prevHiddenRef.current;
      prevHiddenRef.current = hidden;
      setTabHidden(hidden);
      if (wasHidden && !hidden && tabHiddenDisconnectedRef.current) {
        tabHiddenDisconnectedRef.current = false;
        setTabHiddenDisconnected(false);
        stageRefreshRef.current();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, []);

  const listening = !silent && !audioBlocked;
  useEffect(() => {
    if (!tabHidden || listening || !studioLive) return;
    const timer = setTimeout(() => {
      tabHiddenDisconnectedRef.current = true;
      setTabHiddenDisconnected(true);
    }, STAGE_HIDDEN_MS);
    return () => clearTimeout(timer);
  }, [tabHidden, listening, studioLive]);

  // Single-connection claim per room: if the same room is open in two cards, only one connects.
  // Release the claim when not playing (failed, replaced, removed, ended, refused, or hidden-disconnected).
  const wantsClaim = studioCardShouldHoldClaim({
    studio: studioLive,
    tabHiddenDisconnected,
    phase: watchState.phase,
    refused: isRefused,
  });
  useEffect(() => {
    if (!wantsClaim) {
      studioCardClaims.release(cardId);
      setClaimStatus("pending");
      return;
    }
    const sync = () => setClaimStatus(studioCardClaims.isHolder(room, cardId) ? "holder" : "other-card");
    const unsubscribe = studioCardClaims.subscribe(sync);
    setClaimStatus(studioCardClaims.claim(room, cardId) ? "holder" : "other-card");
    return () => {
      unsubscribe();
      studioCardClaims.release(cardId, room);
      setClaimStatus("pending");
    };
  }, [wantsClaim, room, cardId]);

  const decision = studioCardConnectionDecision({
    studio: studioLive,
    held: true,
    hasClaim: claimStatus === "holder",
    tabHiddenDisconnected,
  });
  const shouldConnect = decision === "connect" && !isRefused;
  const shouldConnectRef = useRef(shouldConnect);
  shouldConnectRef.current = shouldConnect;
  const watchStateRef = useRef(watchState);
  watchStateRef.current = watchState;

  // Drive the watch state machine when this card should connect or stop connecting.
  useEffect(() => {
    if (shouldConnect) {
      if (refused.current) return;
      for (const action of studioCardConnectActions(watchStateRef.current)) {
        dispatch(action);
      }
    } else {
      dispatch({ type: "STUDIO_STATUS", studioLive: false });
      setLkState("disconnected");
      setSnapshot(EMPTY_SNAPSHOT);
      setAudioBlocked(false);
    }
  }, [shouldConnect, room, refused]);

  // Refresh shared room status whenever the state machine requests it (e.g. after 409 not_live or grace end).
  useEffect(() => {
    if (watchState.refreshSeq > 0) stageRefreshRef.current();
  }, [watchState.refreshSeq]);

  // Bounded backoff timer when waiting to retry.
  useEffect(() => {
    if (!shouldConnect || watchState.phase !== "waiting-retry" || watchState.retryAt === null) return;
    const delay = Math.max(0, watchState.retryAt - Date.now());
    const timer = setTimeout(() => dispatch({ type: "RETRY_TIMER_FIRED" }), delay);
    return () => clearTimeout(timer);
  }, [shouldConnect, watchState.phase, watchState.retryAt]);

  // Lock audio elements to the card's mute/volume state (including if LiveKit resets element volume on attach).
  const holdAudio = useCallback((el: HTMLAudioElement) => {
    const v = volumeRef.current;
    const shouldMute = v === 0;
    if (el.muted !== shouldMute) el.muted = shouldMute;
    if (el.volume !== v) el.volume = v;
  }, []);

  useEffect(() => {
    sessionRef.current?.setVolume(effectiveVolume);
    const elements = [micAudioRef.current, screenAudioRef.current].filter((el): el is HTMLAudioElement => !!el);
    const keep = (event: Event) => holdAudio(event.currentTarget as HTMLAudioElement);
    for (const el of elements) {
      holdAudio(el);
      el.addEventListener("volumechange", keep);
    }
    return () => {
      for (const el of elements) el.removeEventListener("volumechange", keep);
    };
  }, [effectiveVolume, holdAudio, snapshot]);

  // Fetch watch token and connect to LiveKit only when shouldConnect is true and connectSeq advances.
  // Cleanup runs on unmount, room change, shouldConnect turning false, or a new connect attempt.
  useEffect(() => {
    if (!shouldConnect || watchState.connectSeq === 0) return;
    const controller = new AbortController();
    let cancelled = false;

    const disconnectCurrent = () => {
      const prev = sessionRef.current;
      sessionRef.current = null;
      if (prev) void prev.disconnect();
    };

    const onPageHide = () => {
      cancelled = true;
      controller.abort();
      disconnectCurrent();
    };
    window.addEventListener("pagehide", onPageHide);

    const run = async () => {
      tabRef.current ||= Math.random().toString(36).slice(2, 12).padEnd(8, "0");
      try {
        disconnectCurrent();
        if (cancelled) return;
        setLkState("connecting");

        const [connect, tokenResult] = await Promise.all([
          studioCardConnect(),
          fetchCardWatchToken(room, tabRef.current, controller.signal),
        ]);
        if (cancelled) return;

        if (tokenResult.kind !== "ok") {
          setLkState("disconnected");
          dispatch({ type: "TOKEN_RESULT", outcome: tokenResult });
          return;
        }

        const session = await connect({
          url: tokenResult.url,
          token: tokenResult.token,
          micAudioEl: micAudioRef.current,
          screenAudioEl: screenAudioRef.current,
          initialVolume: volumeRef.current,
          adaptiveStream: STUDIO_CARD_ADAPTIVE_STREAM,
          signal: controller.signal,
          callbacks: {
            onConnectionState: (state) => {
              if (cancelled) return;
              setLkState(state);
              if (state === "connected") {
                dispatch({ type: "CONNECTED" });
              }
            },
            onDisconnectedUnexpected: (reason) => {
              if (cancelled) return;
              sessionRef.current = null;
              setLkState("disconnected");
              dispatch({ type: "DISCONNECTED", reason });
              if (reason === "ended") stageRefreshRef.current();
            },
            onWatcherCount: () => undefined,
            onHands: () => undefined,
            onLocalIdentity: () => undefined,
            onAudioPlaybackBlocked: (blocked) => {
              if (!cancelled) setAudioBlocked(blocked);
            },
            onHostSnapshot: (next) => {
              if (!cancelled) setSnapshot(next);
            },
          },
        });

        if (cancelled) {
          await session.disconnect();
          return;
        }
        sessionRef.current = session;
        dispatch({ type: "CONNECTED" });
      } catch {
        if (cancelled) return;
        setLkState("disconnected");
        dispatch({
          type: "TOKEN_RESULT",
          outcome: { kind: "transient", message: "Could not connect to the broadcast." },
        });
      }
    };

    void run();
    return () => {
      cancelled = true;
      window.removeEventListener("pagehide", onPageHide);
      controller.abort();
      disconnectCurrent();
    };
  }, [shouldConnect, watchState.connectSeq, room]);

  const isStudioPictureLive = snapshot.hostPresent && snapshot.broadcast.live;
  const hasVideoTracks = Boolean(snapshot.cameraTrack || snapshot.screenTrack);
  const pictureLive = isStudioPictureLive && hasVideoTracks;

  // When the host stops broadcasting while we are connected, ask the status endpoint immediately so
  // LiveVideoCard can return to the normal idle card without waiting for a reload.
  const sawLiveRef = useRef(false);
  useEffect(() => {
    if (isStudioPictureLive) {
      sawLiveRef.current = true;
      return;
    }
    if (sawLiveRef.current) {
      sawLiveRef.current = false;
      stageRefreshRef.current();
    }
  }, [isStudioPictureLive]);

  // Disconnect after STAGE_GRACE_MS (25 s) if Studio is no longer live on the room.
  useEffect(() => {
    if (!shouldConnect || watchState.phase !== "connected" || isStudioPictureLive) return;
    const timer = setTimeout(() => {
      const s = sessionRef.current;
      sessionRef.current = null;
      if (s) void s.disconnect();
      setLkState("disconnected");
      setSnapshot(EMPTY_SNAPSHOT);
      dispatch({ type: "GRACE_ENDED" });
    }, STAGE_GRACE_MS);
    return () => clearTimeout(timer);
  }, [shouldConnect, watchState.phase, isStudioPictureLive]);

  // Track fullscreen changes for this card's video area.
  useEffect(() => {
    const onFs = () => setFull(document.fullscreenElement === areaRef.current);
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, []);

  const tapForSound = () => {
    const nextVolume = volume === 0 ? 1 : volume;
    if (volume === 0) setVolume(1);
    setMuted(false);
    setAskSound(false);
    soundOn.current = true;
    volumeRef.current = nextVolume;
    for (const el of [micAudioRef.current, screenAudioRef.current]) {
      if (!el) continue;
      el.muted = false;
      el.volume = nextVolume;
    }
    sessionRef.current?.setVolume(nextVolume);
    void sessionRef.current?.startAudio();
  };

  const toggleFull = () => {
    const area = areaRef.current;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
    } else if (area?.requestFullscreen) {
      void area.requestFullscreen().catch(() => undefined);
    }
  };

  const endedAtAnswerRef = useRef(studioAnsweredAt);
  const endedAutoRetriedRef = useRef(false);
  const prevPhaseRef = useRef(watchState.phase);

  const requestRetry = useCallback((options?: { resetEndedAutoRetry?: boolean }) => {
    if (options?.resetEndedAutoRetry) endedAutoRetriedRef.current = false;
    if (shouldConnectRef.current) {
      // Already holds the claim (e.g. restored from bfcache): retry immediately.
      dispatch({ type: "STUDIO_STATUS", studioLive: true });
      dispatch({ type: "USER_RETRY" });
    } else {
      // Claim was released while not playing: transition to idle so the claim effect re-claims first.
      dispatch({ type: "STUDIO_STATUS", studioLive: false });
      dispatch({ type: "USER_RETRY" });
    }
  }, []);
  const requestRetryRef = useRef(requestRetry);
  requestRetryRef.current = requestRetry;

  // Auto-retry once if the card entered `ended`, Studio is still live, and a later status answer confirms live.
  useEffect(() => {
    const prevPhase = prevPhaseRef.current;
    prevPhaseRef.current = watchState.phase;
    if (watchState.phase === "connected") {
      endedAutoRetriedRef.current = false;
      return;
    }
    if (prevPhase !== "ended" && watchState.phase === "ended") {
      endedAtAnswerRef.current = studioAnsweredAt;
      return;
    }
    if (
      shouldStudioCardAutoRetryEnded({
        phase: watchState.phase,
        studio: studioLive,
        refused: isRefused,
        alreadyRetried: endedAutoRetriedRef.current,
        answeredAt: studioAnsweredAt,
        endedAtAnswer: endedAtAnswerRef.current,
      })
    ) {
      endedAutoRetriedRef.current = true;
      requestRetryRef.current();
    }
  }, [watchState.phase, studioLive, isRefused, studioAnsweredAt]);

  // Back-forward cache restore: reconnect via USER_RETRY when persisted (unless refused or not live).
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      if (!studioLiveRef.current || refused.current) return;
      requestRetryRef.current({ resetEndedAutoRetry: true });
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, [refused]);

  const handleRetry = () => {
    requestRetry({ resetEndedAutoRetry: true });
  };

  const fullViewHref = studioWatchHref(room);
  const reconnecting =
    watchState.phase === "waiting-retry" || (watchState.phase === "connected" && lkState === "reconnecting");

  if (decision === "other-card" && claimStatus === "other-card") {
    return (
      <p className={cardStyles.liveVideoNote} role="status" data-studio-card-other>
        <strong>Live in the other card</strong>
        <a
          href={fullViewHref}
          target="_blank"
          rel="noopener noreferrer"
          className={cardStyles.studioNoteLink}
          data-studio-card-full-view
        >
          Open full view
        </a>
      </p>
    );
  }

  if (decision === "hidden") {
    return (
      <p className={cardStyles.liveVideoNote} role="status" data-studio-card-hidden>
        <span>The video plays here when this card is shown.</span>
      </p>
    );
  }

  return (
    <div
      className={`${studioStyles.player} ${cardStyles.studioFill}`}
      data-studio-card-video={room}
      data-studio-card-live={isStudioPictureLive || undefined}
    >
      <audio ref={micAudioRef} autoPlay hidden muted={silent} />
      <audio ref={screenAudioRef} autoPlay hidden muted={silent} />

      <div className={cardStyles.studioPlayerBar}>
        <span className={cardStyles.studioLiveBadge} data-off={!isStudioPictureLive || undefined}>
          <i aria-hidden="true" />
          {isStudioPictureLive ? "LIVE" : "VIDEO"}
        </span>
        <strong className={cardStyles.studioRoomName}># {roomLabel}</strong>
        {reconnecting && (
          <span className={cardStyles.studioStatusNote} role="status">
            Reconnecting...
          </span>
        )}
      </div>

      <div className={cardStyles.studioStageWrap}>
        <StudioStagePicture
          areaRef={areaRef}
          cameraTrack={isStudioPictureLive ? snapshot.cameraTrack : null}
          screenTrack={isStudioPictureLive ? snapshot.screenTrack : null}
          layout={snapshot.broadcast.layout}
          name={isStudioPictureLive ? snapshot.broadcast.name : ""}
          live={isStudioPictureLive}
          overlayTop={
            isStudioPictureLive && (audioBlocked || askSound) ? (
              <button
                type="button"
                className={cardStyles.studioSoundPrompt}
                onClick={tapForSound}
                data-stage-sound
                data-studio-card-sound
              >
                <svg {...icon} {...line}>
                  <path d="M4 9v6h4l5 4V5L8 9z" />
                  <path d="M17 9l5 6M22 9l-5 6" />
                </svg>
                Tap for sound
              </button>
            ) : null
          }
          placeholder={
            <div className={studioStyles.videoPlaceholder} role="status" data-studio-card-placeholder>
              {watchState.phase === "replaced" ? (
                <>
                  <span className={studioStyles.videoTitle}>This broadcast is open on another screen.</span>
                  <button
                    type="button"
                    className={cardStyles.studioRetryButton}
                    onClick={handleRetry}
                    data-studio-card-retry
                  >
                    Watch here instead
                  </button>
                </>
              ) : watchState.phase === "removed" ? (
                <span className={studioStyles.videoTitle}>
                  {watchState.message || "You were disconnected from this broadcast."}
                </span>
              ) : isRefused || (watchState.phase === "failed" && watchState.terminal) ? (
                <span className={studioStyles.videoTitle}>
                  {watchState.message || "This broadcast is not available."}
                </span>
              ) : watchState.phase === "failed" ? (
                <>
                  <span className={studioStyles.videoTitle}>
                    {watchState.message || "Could not connect to the live video."}
                  </span>
                  <button
                    type="button"
                    className={cardStyles.studioRetryButton}
                    onClick={handleRetry}
                    data-studio-card-retry
                  >
                    Try again
                  </button>
                </>
              ) : watchState.phase === "ended" ? (
                <>
                  <span className={studioStyles.videoTitle}>The broadcast has ended.</span>
                  <button
                    type="button"
                    className={cardStyles.studioRetryButton}
                    onClick={handleRetry}
                    data-studio-card-retry
                  >
                    Try again
                  </button>
                </>
              ) : isStudioPictureLive ? (
                <span className={studioStyles.videoTitle}>Live. Waiting for host camera or screen share.</span>
              ) : reconnecting ? (
                <span className={studioStyles.videoTitle}>Reconnecting...</span>
              ) : (
                <span className={studioStyles.videoTitle}>Connecting to the live video...</span>
              )}
            </div>
          }
        />
      </div>

      <div className={cardStyles.studioControls}>
        <button
          type="button"
          className={cardStyles.studioControlButton}
          aria-label={silent ? "Unmute" : "Mute"}
          aria-pressed={silent}
          disabled={!isStudioPictureLive}
          onClick={() => {
            if (silent) {
              tapForSound();
            } else {
              setMuted(true);
            }
          }}
        >
          <svg {...icon} {...line}>
            <path d="M4 9v6h4l5 4V5L8 9z" />
            {silent ? <path d="M17 9l5 6M22 9l-5 6" /> : <path d="M16.5 8.5a5 5 0 0 1 0 7" />}
          </svg>
        </button>

        <input
          type="range"
          className={cardStyles.studioVolume}
          aria-label="Volume"
          min={0}
          max={1}
          step={0.05}
          value={muted ? 0 : volume}
          disabled={!isStudioPictureLive}
          onChange={(event) => {
            const next = Number(event.target.value);
            setVolume(next);
            setMuted(next === 0);
            if (next > 0) {
              setAskSound(false);
              soundOn.current = true;
              void sessionRef.current?.startAudio();
            }
          }}
        />

        <span className={cardStyles.studioSpacer} />

        <a
          href={fullViewHref}
          target="_blank"
          rel="noopener noreferrer"
          className={cardStyles.studioFullLink}
          data-studio-card-full-view
        >
          Open full view
        </a>

        <button
          type="button"
          className={cardStyles.studioControlButton}
          aria-label={full ? "Leave full screen" : "Full screen"}
          disabled={!pictureLive}
          onClick={toggleFull}
        >
          <svg {...icon} {...line}>
            <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
          </svg>
        </button>
      </div>
    </div>
  );
}
