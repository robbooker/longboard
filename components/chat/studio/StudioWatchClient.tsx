"use client";
// Watch page UI for /chat/studio/watch?room=<slug> (future members' viewing page; owner-only for now).
// Nothing connects to LiveKit on page load: connects only after the user presses Join (once, so sound can start).
// Shows whichever source is live: Studio (wins if both are live), StreamYard (reusing StageVideo/useStageLink),
// or waiting — switching automatically without a reload.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ChatBootstrap } from "@/lib/chatBootstrapTypes";
import { stageHandCountLabel, type StageHand } from "@/lib/chatStageHand";
import { stageElapsed } from "@/lib/chatStageMode";
import type { ChatLook } from "@/lib/chatTheme";
import type { ChatRoom } from "@/lib/publicChat";
import { INITIAL_STUDIO_BROADCAST_STATE, selectStudioWatchSource } from "@/lib/studio";
import { ChatUpdatesProvider } from "../ChatUpdates";
import { useStageStatus } from "../hooks/useStageStatus";
import { useChatTheme } from "../room/useChatTheme";
import StageHands from "../stage/StageHands";
import handStyles from "../stage/StageHands.module.css";
import StageStockPanel from "../stage/StageStockPanel";
import StageVideo from "../stage/StageVideo";
import { useStageHand } from "../stage/useStageHand";
import publicStyles from "../PublicChat.module.css";
import StudioChatPane from "./StudioChatPane";
import StudioStagePicture from "./StudioStagePicture";
import styles from "./Studio.module.css";
import { useStudioHand } from "./useStudioHand";
import { useStudioPhone } from "./useStudioPhone";
import type {
  StudioConnectionState,
  StudioWatchSession,
  StudioWatchSnapshot,
} from "./studioLiveKit";

const RECONNECT_DELAYS_MS = [1500, 3000, 6000, 10000];

const EMPTY_SNAPSHOT: StudioWatchSnapshot = {
  hostPresent: false,
  broadcast: INITIAL_STUDIO_BROADCAST_STATE,
  cameraTrack: null,
  screenTrack: null,
};

async function fetchWatchToken(room: ChatRoom): Promise<{ url: string; token: string }> {
  const res = await fetch("/api/chat/studio/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    cache: "no-store",
    body: JSON.stringify({ room, role: "watch" }),
  });
  const data = (await res.json().catch(() => null)) as { url?: string; token?: string; error?: string } | null;
  if (!res.ok || !data?.url || !data?.token) {
    if (data?.error === "video_off") throw new Error("Live video is not configured on this server.");
    if (data?.error === "rate_limited") throw new Error("Too many connection attempts. Please wait a minute.");
    throw new Error("Could not connect to the broadcast.");
  }
  return { url: data.url, token: data.token };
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
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectAttemptsRef = useRef(0);
  const unmountedRef = useRef(false);

  const [joined, setJoined] = useState(false);
  const [connectionState, setConnectionState] = useState<StudioConnectionState>("disconnected");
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
  const [error, setError] = useState("");

  // StreamYard player feed state (when StageVideo is mounted) + local elapsed start time.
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

  const connectWithFreshToken = useCallback(async () => {
    if (unmountedRef.current) return;
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    setError("");
    setConnectionState("connecting");

    try {
      if (sessionRef.current) {
        await sessionRef.current.disconnect();
        sessionRef.current = null;
      }
      const [{ connectStudioWatchSession }, { url, token }] = await Promise.all([
        import("./studioLiveKit"),
        fetchWatchToken(room),
      ]);
      if (unmountedRef.current) return;

      const session = await connectStudioWatchSession({
        url,
        token,
        micAudioEl: micAudioRef.current,
        screenAudioEl: screenAudioRef.current,
        initialVolume: volumeRef.current,
        callbacks: {
          onConnectionState: (state, detail) => {
            setConnectionState(state);
            if (state === "connected" && detail === "Reconnected") {
              setReconnectedNotice(true);
            }
          },
          onDisconnectedUnexpected: () => {
            if (unmountedRef.current) return;
            const attempt = reconnectAttemptsRef.current;
            if (attempt < RECONNECT_DELAYS_MS.length) {
              reconnectAttemptsRef.current = attempt + 1;
              setConnectionState("reconnecting");
              reconnectTimerRef.current = setTimeout(() => {
                void connectWithFreshToken();
              }, RECONNECT_DELAYS_MS[attempt]);
            } else {
              setError("Connection was interrupted. Press Reconnect to try again.");
            }
          },
          onWatcherCount: setWatchers,
          onHands: setStudioHandsList,
          onLocalIdentity: setLocalIdentity,
          onAudioPlaybackBlocked: setAudioBlocked,
          onHostSnapshot: setSnapshot,
        },
      });

      if (unmountedRef.current) {
        await session.disconnect();
        return;
      }

      sessionRef.current = session;
      reconnectAttemptsRef.current = 0;
    } catch (err) {
      setConnectionState("disconnected");
      setError(err instanceof Error ? err.message : "Could not connect to the broadcast.");
    }
  }, [room]);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      const s = sessionRef.current;
      sessionRef.current = null;
      if (s) void s.disconnect();
    };
  }, []);

  const handleJoin = () => {
    setJoined(true);
    reconnectAttemptsRef.current = 0;
    void connectWithFreshToken();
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

  // The StreamYard player (StageVideo) keeps its own sound state and always starts at full volume.
  // So a viewer's choice survives a switch between the two sources, their choice is put on that
  // player's own volume slider once it is playing, and what they then change there is read back.
  const streamYardWrapRef = useRef<HTMLDivElement>(null);
  const streamYardSoundSet = useRef(false);
  const streamYardShown = joined && isStreamYardLive;
  const streamYardSlider = () =>
    streamYardWrapRef.current?.querySelector<HTMLInputElement>('input[type="range"][aria-label="Volume"]') ?? null;
  useEffect(() => {
    if (!streamYardShown) {
      streamYardSoundSet.current = false;
      return;
    }
    if (streamYardSoundSet.current || !stageFeed.live) return;
    const slider = streamYardSlider();
    if (!slider || slider.disabled) return;
    streamYardSoundSet.current = true;
    const wanted = String(volumeRef.current);
    if (Number(slider.value) === Number(wanted)) return;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(slider, wanted);
    slider.dispatchEvent(new Event("input", { bubbles: true }));
  }, [streamYardShown, stageFeed.live]);
  const readStreamYardSound = () => {
    // After the player has handled the click or the slider move.
    setTimeout(() => {
      const slider = streamYardSlider();
      if (!slider || slider.disabled || !streamYardSoundSet.current) return;
      const next = Number(slider.value);
      if (!Number.isFinite(next)) return;
      if (next === 0) setMuted(true);
      else {
        setVolume(next);
        setMuted(false);
      }
    }, 0);
  };

  const silent = muted || volume === 0;
  const watchingLabel = !joined
    ? isStreamYardLive
      ? "Live · press Join"
      : "Ready to join"
    : isStreamYardLive
      ? stageFeed.viewers !== null
        ? `${stageFeed.viewers} watching`
        : "Connecting…"
      : `${watchers} watching`;

  return (
    <div
      className={`${publicStyles.themeScope} ${styles.root} ${fontVariableClass}`}
      data-theme={theme}
      data-palette={palette}
      data-studio-watch={room}
      data-studio-source={source}
      data-studio-phone={phone ? "true" : undefined}
    >
      <header className={`${styles.topBar} ${handStyles.anchor}`}>
        <span className={styles.appMark} aria-hidden="true">
          RB
        </span>
        <h1 className={styles.roomName}># {roomLabel}</h1>
        {isAnyLive && (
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

        {joined && isStreamYardLive ? (
          <div
            className={styles.streamYardPlayerWrap}
            data-studio-streamyard-player
            ref={streamYardWrapRef}
            onInputCapture={readStreamYardSound}
            onClickCapture={readStreamYardSound}
          >
            <StageVideo
              roomId={room}
              roomLabel={roomLabel}
              admin={false}
              video={stageVideo}
              stageState={stage.state}
              onStageRefresh={stage.refresh}
              onFeed={setStageFeed}
            />
          </div>
        ) : (
          <div className={styles.player} data-live={isStudioLive ? "true" : undefined}>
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
                    <>
                      <span className={styles.videoTitle}># {roomLabel}</span>
                      <span className={styles.videoSubtitle}>
                        {isStreamYardLive
                          ? "A broadcast is live. Press Join to watch with sound."
                          : "Press Join to connect and enable sound."}
                      </span>
                      {error && <span className={styles.errorBanner}>{error}</span>}
                      <button
                        type="button"
                        className={styles.primaryAction}
                        onClick={handleJoin}
                        data-studio-join
                      >
                        Join
                      </button>
                    </>
                  ) : connectionState === "connecting" ? (
                    <span className={styles.videoTitle}>Connecting…</span>
                  ) : connectionState === "disconnected" ? (
                    <>
                      <span className={styles.videoTitle}>
                        {error || "Disconnected from the broadcast."}
                      </span>
                      <button
                        type="button"
                        className={styles.primaryAction}
                        onClick={handleJoin}
                      >
                        Reconnect
                      </button>
                    </>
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

              <div className={styles.scrub} data-off={!isStudioLive ? "true" : undefined} aria-hidden="true">
                <span className={styles.scrubFill} />
              </div>

              <span className={`${styles.mono} ${styles.scrubLabel}`} data-off={!isStudioLive ? "true" : undefined}>
                {isStudioLive ? "LIVE" : connectionState === "reconnecting" ? "RECONNECTING" : "WAITING"}
              </span>

              <button
                type="button"
                className={styles.playerButton}
                aria-label={full ? "Leave full screen" : "Full screen"}
                disabled={!isStudioLive}
                onClick={toggleFull}
              >
                {full ? "Exit full screen" : "Full screen"}
              </button>
            </div>
          </div>
        )}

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
