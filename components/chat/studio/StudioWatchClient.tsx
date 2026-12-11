"use client";
// Watch page UI for /chat/studio/watch?room=<slug> (future members' viewing page; owner-only for now).
// Nothing connects to LiveKit on page load: connects only after the user presses Join (once, so sound can start).
// Shows whichever source is live: Studio (wins if both are live), StreamYard (today's connection through useStageLink, drawn by StudioStreamYardPicture),
// or waiting — switching automatically without a reload.
import { useEffect, useId, useReducer, useRef, useState } from "react";
import type { ChatBootstrap } from "@/lib/chatBootstrapTypes";
import { stageHandCountLabel, type StageHand } from "@/lib/chatStageHand";
import { STAGE_GRACE_MS } from "@/lib/chatStageLink";
import { stageElapsed } from "@/lib/chatStageMode";
import type { ChatLook } from "@/lib/chatTheme";
import type { ChatRoom } from "@/lib/publicChat";
import { INITIAL_STUDIO_BROADCAST_STATE, selectStudioWatchSource } from "@/lib/studio";
import {
  classifyStudioTokenResponse,
  createStudioWatchState,
  studioWatchReducer,
  type StudioWatchAction,
  type StudioWatchState,
  type StudioWatchTokenOutcome,
} from "@/lib/studioWatch";
import { ChatUpdatesProvider } from "../ChatUpdates";
import { useStageStatus } from "../hooks/useStageStatus";
import { useChatTheme } from "../room/useChatTheme";
import StageHands from "../stage/StageHands";
import handStyles from "../stage/StageHands.module.css";
import StageStockPanel from "../stage/StageStockPanel";
import { useStageHand } from "../stage/useStageHand";
import publicStyles from "../PublicChat.module.css";
import StudioChatPane from "./StudioChatPane";
import StudioStagePicture from "./StudioStagePicture";
import StudioStreamYardPicture from "./StudioStreamYardPicture";
import styles from "./Studio.module.css";
import { useStudioHand } from "./useStudioHand";
import { useStudioPhone } from "./useStudioPhone";
import type {
  StudioConnectionState,
  StudioWatchSession,
  StudioWatchSnapshot,
} from "./studioLiveKit";

const EMPTY_SNAPSHOT: StudioWatchSnapshot = {
  hostPresent: false,
  broadcast: INITIAL_STUDIO_BROADCAST_STATE,
  cameraTrack: null,
  screenTrack: null,
};

type WatchTokenResult = { kind: "ok"; url: string; token: string } | StudioWatchTokenOutcome;

async function fetchWatchToken(room: ChatRoom, tab: string, signal: AbortSignal): Promise<WatchTokenResult> {
  const res = await fetch("/api/chat/studio/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    cache: "no-store",
    body: JSON.stringify({ room, role: "watch", tab }),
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

type StudioWatchClientProps = {
  room: ChatRoom;
  roomLabel: string;
  accountId: string;
  initialTheme: ChatLook | null;
  appVersion: string;
  bootstrap: ChatBootstrap;
  allowedRooms: ChatRoom[];
  gainers: boolean;
  canCreatePolls: boolean;
  stageVideo: boolean;
  serverSession: boolean;
  isAdmin: boolean;
  owner: boolean;
  fontVariableClass: string;
};

function StudioWatchInner({
  room,
  roomLabel,
  accountId,
  initialTheme,
  appVersion,
  bootstrap,
  allowedRooms,
  gainers,
  canCreatePolls,
  stageVideo,
  serverSession,
  isAdmin,
  owner,
  fontVariableClass,
}: StudioWatchClientProps) {
  const { theme, palette } = useChatTheme(initialTheme, accountId);
  const phone = useStudioPhone();

  // Existing stage state & hostOnScreen stock from /api/chat/stage/status and CHAT_STAGE_EVENT.
  const stage = useStageStatus(stageVideo ? room : null);

  const sessionRef = useRef<StudioWatchSession | null>(null);
  const micAudioRef = useRef<HTMLAudioElement | null>(null);
  const screenAudioRef = useRef<HTMLAudioElement | null>(null);
  const areaRef = useRef<HTMLDivElement | null>(null);
  const tabRef = useRef("");
  const stageRefreshRef = useRef(stage.refresh);
  stageRefreshRef.current = stage.refresh;

  const [watchState, dispatch] = useReducer(
    (s: StudioWatchState, a: StudioWatchAction) => studioWatchReducer(s, a, Date.now()),
    { owner, studioLive: false },
    createStudioWatchState,
  );
  const [lkState, setLkState] = useState<StudioConnectionState>("disconnected");
  const [reconnectedNotice, setReconnectedNotice] = useState(false);
  const [watchers, setWatchers] = useState(0);
  const [studioHandsList, setStudioHandsList] = useState<StageHand[]>([]);
  const [localIdentity, setLocalIdentity] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<StudioWatchSnapshot>(EMPTY_SNAPSHOT);
  const [everLive, setEverLive] = useState(false);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [full, setFull] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const joined = watchState.joined;
  const connectionState: StudioConnectionState =
    watchState.phase === "connected"
      ? lkState === "reconnecting"
        ? "reconnecting"
        : "connected"
      : watchState.phase === "connecting"
        ? "connecting"
        : watchState.phase === "waiting-retry"
          ? "reconnecting"
          : "disconnected";

  // StreamYard player feed state (from StudioStreamYardPicture) + local elapsed start time.
  const [stageFeed, setStageFeed] = useState<{ live: boolean; viewers: number | null }>({
    live: false,
    viewers: null,
  });
  const [streamYardStartedAt, setStreamYardStartedAt] = useState<number | null>(null);

  // Stock panel viewer-local chip selection.
  const [picked, setPicked] = useState<string | null>(null);
  useEffect(() => {
    if (picked && picked === stage.onScreen) setPicked(null);
  }, [picked, stage.onScreen]);

  // Hands dropdown state (top bar count toggles the read-only Hands up list).
  const [handsOpen, setHandsOpen] = useState(false);
  const handsId = useId();

  const effectiveVolume = muted ? 0 : volume;
  const volumeRef = useRef(effectiveVolume);
  volumeRef.current = effectiveVolume;

  const source = selectStudioWatchSource({
    studioHostPresent: snapshot.hostPresent,
    studioLive: snapshot.broadcast.live,
    stageState: stage.state,
  });
  const isStudioLive = source === "studio";
  const isStreamYardLive = source === "streamyard";
  const isAnyLive = isStudioLive || isStreamYardLive;

  // Reuse today's StreamYard hand hook unchanged; use Studio hand hook in Studio mode.
  const stageHand = useStageHand(room);
  const studioHand = useStudioHand({
    room,
    connected: connectionState === "connected",
    localIdentity,
    hands: studioHandsList,
  });
  const activeHand = isStreamYardLive ? stageHand : studioHand;

  useEffect(() => {
    if (isAnyLive) setEverLive(true);
  }, [isAnyLive]);

  // Track StreamYard elapsed timer locally while StreamYard is active and joined.
  useEffect(() => {
    if (joined && isStreamYardLive) {
      setStreamYardStartedAt((prev) => prev ?? Date.now());
    } else {
      setStreamYardStartedAt(null);
      setStageFeed({ live: false, viewers: null });
    }
  }, [joined, isStreamYardLive]);

  // Close the hands popover if source switches or all hands are lowered.
  useEffect(() => {
    setHandsOpen(false);
  }, [source]);
  useEffect(() => {
    if (activeHand.count === 0) setHandsOpen(false);
  }, [activeHand.count]);

  const activeStartedAt = isStudioLive
    ? snapshot.broadcast.startedAt
    : isStreamYardLive
      ? streamYardStartedAt
      : null;

  // Keep audio element volume/mute in sync with slider & mute toggle.
  useEffect(() => {
    sessionRef.current?.setVolume(effectiveVolume);
    for (const el of [micAudioRef.current, screenAudioRef.current]) {
      if (!el) continue;
      el.volume = effectiveVolume;
      el.muted = effectiveVolume === 0;
    }
  }, [effectiveVolume]);

  // Elapsed live timer (both Studio and StreamYard modes).
  useEffect(() => {
    if (!joined || !isAnyLive || !activeStartedAt) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [joined, isAnyLive, activeStartedAt]);

  // Track fullscreen changes.
  useEffect(() => {
    const onFs = () => setFull(document.fullscreenElement === areaRef.current);
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, []);

  // Auto-hide brief "Reconnected" pill after 4 s.
  useEffect(() => {
    if (!reconnectedNotice) return;
    const id = setTimeout(() => setReconnectedNotice(false), 4000);
    return () => clearTimeout(id);
  }, [reconnectedNotice]);

  // Feed server stage.studio transitions into the pure state machine (false->true only; unchanged is a no-op).
  useEffect(() => {
    dispatch({ type: "STUDIO_STATUS", studioLive: stage.studio });
  }, [stage.studio]);

  // Refresh status whenever the state machine requests it (e.g. after 409 not_live or post-end grace).
  useEffect(() => {
    if (watchState.refreshSeq > 0) stageRefreshRef.current();
  }, [watchState.refreshSeq]);

  // Bounded backoff timer when waiting to retry.
  useEffect(() => {
    if (watchState.phase !== "waiting-retry" || watchState.retryAt === null) return;
    const delay = Math.max(0, watchState.retryAt - Date.now());
    const timer = setTimeout(() => dispatch({ type: "RETRY_TIMER_FIRED" }), delay);
    return () => clearTimeout(timer);
  }, [watchState.phase, watchState.retryAt]);

  // Initiate a token fetch + LiveKit connection ONLY when connectSeq advances (never on connectionState changes).
  useEffect(() => {
    if (watchState.connectSeq === 0) return;
    const controller = new AbortController();
    let cancelled = false;

    const run = async () => {
      tabRef.current ||= Math.random().toString(36).slice(2, 12).padEnd(8, "0");
      try {
        if (sessionRef.current) {
          const prev = sessionRef.current;
          sessionRef.current = null;
          await prev.disconnect();
        }
        if (cancelled) return;
        setLkState("connecting");

        const [{ connectStudioWatchSession }, tokenResult] = await Promise.all([
          import("./studioLiveKit"),
          fetchWatchToken(room, tabRef.current, controller.signal),
        ]);
        if (cancelled) return;

        if (tokenResult.kind !== "ok") {
          setLkState("disconnected");
          dispatch({ type: "TOKEN_RESULT", outcome: tokenResult });
          return;
        }

        const session = await connectStudioWatchSession({
          url: tokenResult.url,
          token: tokenResult.token,
          micAudioEl: micAudioRef.current,
          screenAudioEl: screenAudioRef.current,
          initialVolume: volumeRef.current,
          callbacks: {
            onConnectionState: (state, detail) => {
              if (cancelled) return;
              setLkState(state);
              if (state === "connected") {
                dispatch({ type: "CONNECTED" });
                if (detail === "Reconnected") setReconnectedNotice(true);
              }
            },
            onDisconnectedUnexpected: (reason) => {
              if (cancelled) return;
              sessionRef.current = null;
              setLkState("disconnected");
              dispatch({ type: "DISCONNECTED", reason });
            },
            onWatcherCount: setWatchers,
            onHands: setStudioHandsList,
            onLocalIdentity: setLocalIdentity,
            onAudioPlaybackBlocked: setAudioBlocked,
            onHostSnapshot: setSnapshot,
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
      controller.abort();
    };
  }, [watchState.connectSeq, room]);

  // Non-owners disconnect 25 s (STAGE_GRACE_MS) after Studio ends, unless the host resumes in time.
  useEffect(() => {
    if (owner || watchState.phase !== "connected" || isStudioLive) return;
    const timer = setTimeout(() => {
      const s = sessionRef.current;
      sessionRef.current = null;
      if (s) void s.disconnect();
      setLkState("disconnected");
      setSnapshot(EMPTY_SNAPSHOT);
      setWatchers(0);
      setStudioHandsList([]);
      setLocalIdentity(null);
      dispatch({ type: "GRACE_ENDED" });
    }, STAGE_GRACE_MS);
    return () => clearTimeout(timer);
  }, [owner, watchState.phase, isStudioLive]);

  // Disconnect on unmount.
  useEffect(() => {
    return () => {
      const s = sessionRef.current;
      sessionRef.current = null;
      if (s) void s.disconnect();
    };
  }, []);

  const handleJoin = () => {
    dispatch({ type: "USER_JOIN" });
  };

  const handleRetry = () => {
    dispatch({ type: "USER_RETRY" });
  };

  const handleStartAudio = async () => {
    setMuted(false);
    if (volume === 0) setVolume(1);
    await sessionRef.current?.startAudio();
  };

  const toggleFull = () => {
    const area = areaRef.current;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
    } else if (area?.requestFullscreen) {
      void area.requestFullscreen().catch(() => undefined);
    }
  };

  // The picture is playing here, from either source.
  const pictureLive = isStudioLive || (joined && isStreamYardLive && stageFeed.live);
  const silent = muted || volume === 0;
  const watchingLabel = !joined
    ? stage.studio || isStreamYardLive
      ? "Live · press Join"
      : owner
        ? "Ready to join"
        : "Waiting"
    : isStreamYardLive
      ? stageFeed.viewers !== null
        ? `${stageFeed.viewers} watching`
        : "Connecting…"
      : connectionState === "connected"
        ? `${watchers} watching`
        : !owner && !stage.studio
          ? "Waiting"
          : "Connecting…";

  return (
    <div
      className={`${publicStyles.themeScope} ${styles.root} ${fontVariableClass}`}
      data-theme={theme}
      data-palette={palette}
      data-stage-root={room}
      data-studio-watch={room}
      data-studio-source={source}
      data-studio-phone={phone ? "true" : undefined}
    >
      <header className={`${styles.topBar} ${handStyles.anchor}`}>
        <span className={styles.appMark} aria-hidden="true">
          RB
        </span>
        <h1 className={styles.roomName}># {roomLabel}</h1>
        {(isAnyLive || stage.studio) && (
          <>
            <span className={styles.liveBadge} role="status" data-studio-live-badge>
              <i aria-hidden="true" />
              LIVE
            </span>
            {joined && activeStartedAt && (
              <span className={`${styles.mono} ${styles.secondary}`} aria-label="Time live" data-studio-elapsed>
                {stageElapsed(now - activeStartedAt)}
              </span>
            )}
          </>
        )}
        {!isStreamYardLive && connectionState === "reconnecting" && (
          <span className={`${styles.statusPill} ${styles.statusPillWarn}`} role="status">
            Reconnecting…
          </span>
        )}
        {!isStreamYardLive && reconnectedNotice && connectionState === "connected" && (
          <span className={`${styles.statusPill} ${styles.statusPillOk}`} role="status">
            Reconnected
          </span>
        )}
        <span className={styles.spacer} />
        <span className={`${styles.mono} ${styles.secondary}`} data-studio-watching>
          {watchingLabel}
        </span>

        {joined && activeHand.connected && (isAnyLive || activeHand.raised) && (
          <>
            {activeHand.error && (
              <span className={handStyles.barError} role="alert" data-studio-hand-error>
                {activeHand.error}
              </span>
            )}
            <span className={handStyles.count} role="status" data-studio-hand-count={activeHand.count}>
              {activeHand.count > 0 && (
                <button
                  type="button"
                  className={handStyles.countButton}
                  aria-expanded={handsOpen}
                  aria-controls={handsId}
                  data-studio-hands-toggle
                  onClick={() => setHandsOpen((open) => !open)}
                >
                  {stageHandCountLabel(activeHand.count)}
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true">
                    <path d={handsOpen ? "M6 15l6-6 6 6" : "M6 9l6 6 6-6"} />
                  </svg>
                </button>
              )}
            </span>
            {handsOpen && activeHand.count > 0 && (
              <div
                id={handsId}
                className={handStyles.panel}
                data-studio-hands-panel
                onKeyDown={(event) => {
                  if (event.key === "Escape") setHandsOpen(false);
                }}
              >
                <StageHands hands={activeHand.hands} busy={false} error="" />
                <button
                  type="button"
                  className={handStyles.close}
                  data-studio-hands-close
                  onClick={() => setHandsOpen(false)}
                >
                  Close
                </button>
              </div>
            )}
            <button
              type="button"
              className={`${styles.barButton} ${activeHand.raised ? styles.btnActive : ""}`}
              aria-pressed={activeHand.raised}
              aria-busy={activeHand.busy || undefined}
              data-studio-hand={activeHand.raised ? "up" : "down"}
              onClick={activeHand.toggle}
            >
              {activeHand.raised ? "Lower hand" : "Raise hand"}
            </button>
          </>
        )}

        <a href={`/chat?room=${room}`} className={styles.barButton} data-studio-back>
          Back to room
        </a>
      </header>

      <section className={styles.stageColumn} aria-label="Live broadcast">
        {/* Keep Studio audio elements mounted across mode transitions so Studio session refs stay valid. */}
        <audio ref={micAudioRef} autoPlay hidden />
        <audio ref={screenAudioRef} autoPlay hidden />

        <div className={styles.player} data-live={pictureLive ? "true" : undefined}>
          {joined && isStreamYardLive ? (
            <StudioStreamYardPicture
              room={room}
              video={stageVideo}
              stageState={stage.state}
              onStageRefresh={stage.refresh}
              volume={effectiveVolume}
              listening={effectiveVolume > 0}
              areaRef={areaRef}
              onFeed={setStageFeed}
              onSoundWanted={() => {
                setMuted(false);
                if (volume === 0) setVolume(1);
              }}
            />
          ) : (
            <StudioStagePicture
              areaRef={areaRef}
              cameraTrack={isStudioLive ? snapshot.cameraTrack : null}
              screenTrack={isStudioLive ? snapshot.screenTrack : null}
              layout={snapshot.broadcast.layout}
              name={isStudioLive ? snapshot.broadcast.name : ""}
              live={isStudioLive}
              overlayTop={
                isStudioLive && audioBlocked ? (
                  <button
                    type="button"
                    className={styles.soundPrompt}
                    onClick={() => void handleStartAudio()}
                    data-studio-turn-sound-on
                  >
                    Turn sound on
                  </button>
                ) : null
              }
              placeholder={
                <div className={styles.videoPlaceholder} role="status">
                  {!joined ? (
                    !owner && !stage.studio && !isStreamYardLive ? (
                      <>
                        <span className={styles.videoTitle}># {roomLabel}</span>
                        <span className={styles.videoSubtitle} data-studio-waiting-message>
                          The broadcast has not started.
                        </span>
                      </>
                    ) : (
                      <>
                        <span className={styles.videoTitle}># {roomLabel}</span>
                        <span className={styles.videoSubtitle}>
                          {stage.studio || isStreamYardLive
                            ? "A broadcast is live. Press Join to watch with sound."
                            : "Press Join to connect and enable sound."}
                        </span>
                        {watchState.message && <span className={styles.errorBanner}>{watchState.message}</span>}
                        <button
                          type="button"
                          className={styles.primaryAction}
                          onClick={handleJoin}
                          data-studio-join
                        >
                          Join
                        </button>
                      </>
                    )
                  ) : watchState.phase === "connecting" ? (
                    <span className={styles.videoTitle}>Connecting…</span>
                  ) : watchState.phase === "waiting-retry" ? (
                    <span className={styles.videoTitle}>Reconnecting…</span>
                  ) : watchState.phase === "replaced" ? (
                    <>
                      <span className={styles.videoTitle} data-studio-replaced>
                        This webinar was opened on another screen.
                      </span>
                      <button
                        type="button"
                        className={styles.primaryAction}
                        onClick={handleRetry}
                        data-studio-watch-here
                      >
                        Watch here instead
                      </button>
                    </>
                  ) : watchState.phase === "removed" ? (
                    <span className={styles.videoTitle} data-studio-removed>
                      {watchState.message || "You were disconnected from this broadcast."}
                    </span>
                  ) : watchState.phase === "failed" ? (
                    watchState.terminal ? (
                      <span className={styles.videoTitle} data-studio-terminal-error>
                        {watchState.message || "This broadcast is not available."}
                      </span>
                    ) : (
                      <>
                        <span className={styles.videoTitle}>
                          {watchState.message || "Disconnected from the broadcast."}
                        </span>
                        <button
                          type="button"
                          className={styles.primaryAction}
                          onClick={handleRetry}
                          data-studio-try-again
                        >
                          Try again
                        </button>
                      </>
                    )
                  ) : watchState.phase === "ended" || watchState.phase === "idle" ? (
                    everLive ? (
                      <span className={styles.videoTitle} data-studio-ended-message>
                        The broadcast has ended or been interrupted. It will start again here if it comes back.
                      </span>
                    ) : (
                      <span className={styles.videoTitle} data-studio-waiting-message>
                        The broadcast has not started.
                      </span>
                    )
                  ) : isStudioLive ? (
                    <span className={styles.videoTitle}>
                      Live — waiting for host camera or screen share
                    </span>
                  ) : everLive ? (
                    <span className={styles.videoTitle} data-studio-ended-message>
                      The broadcast has ended or been interrupted. It will start again here if it comes back.
                    </span>
                  ) : (
                    <span className={styles.videoTitle} data-studio-waiting-message>
                      The broadcast has not started.
                    </span>
                  )}
                </div>
              }
            />
          )}

            <div className={styles.playerControls}>
              <button
                type="button"
                className={styles.playerButton}
                aria-label={silent ? "Unmute" : "Mute"}
                aria-pressed={silent}
                disabled={!joined}
                onClick={() => {
                  if (silent) {
                    if (volume === 0) setVolume(1);
                    setMuted(false);
                    void sessionRef.current?.startAudio();
                  } else {
                    setMuted(true);
                  }
                }}
              >
                {silent ? "Unmute" : "Mute"}
              </button>

              <input
                type="range"
                className={styles.volume}
                aria-label="Volume"
                min={0}
                max={1}
                step={0.05}
                value={effectiveVolume}
                disabled={!joined}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  setVolume(next);
                  setMuted(next === 0);
                }}
              />

              <div className={styles.scrub} data-off={!pictureLive ? "true" : undefined} aria-hidden="true">
                <span className={styles.scrubFill} />
              </div>

              <span className={`${styles.mono} ${styles.scrubLabel}`} data-off={!pictureLive ? "true" : undefined}>
                {pictureLive ? "LIVE" : connectionState === "reconnecting" ? "RECONNECTING" : "WAITING"}
              </span>

              <button
                type="button"
                className={styles.playerButton}
                aria-label={full ? "Leave full screen" : "Full screen"}
                disabled={!pictureLive}
                onClick={toggleFull}
              >
                {full ? "Exit full screen" : "Full screen"}
              </button>
            </div>
          </div>

        <div className={styles.stagePanelSlot}>
          <StageStockPanel
            room={room}
            gainers={gainers}
            host={stage.onScreen}
            picked={picked}
            onPick={setPicked}
            samples={false}
          />
        </div>
      </section>

      <StudioChatPane
        initialTheme={initialTheme}
        appVersion={appVersion}
        accountId={accountId}
        bootstrap={bootstrap}
        allowedRooms={allowedRooms}
        canCreatePolls={canCreatePolls}
        serverSession={serverSession}
        isAdmin={isAdmin}
        room={room}
        popout={false}
        liveChat={stage.state === "live" || stage.studio}
        fontVariableClass={fontVariableClass}
      />
    </div>
  );
}

export default function StudioWatchClient(props: StudioWatchClientProps) {
  return (
    <ChatUpdatesProvider
      accountId={props.accountId}
      room={props.room}
      rooms={[props.room]}
      serverSession={props.serverSession}
      pollingRoom
    >
      <StudioWatchInner {...props} />
    </ChatUpdatesProvider>
  );
}
