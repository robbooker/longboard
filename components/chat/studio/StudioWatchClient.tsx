"use client";
// Watch page UI for /chat/studio/watch?room=<slug> (future members' viewing page; owner-only for now).
// Nothing connects on page load: connects only after the user presses Join (so sound can start).
import { useCallback, useEffect, useRef, useState } from "react";
import { stageElapsed } from "@/lib/chatStageMode";
import type { ChatBootstrap } from "@/lib/chatBootstrapTypes";
import type { ChatLook } from "@/lib/chatTheme";
import type { ChatRoom } from "@/lib/publicChat";
import { INITIAL_STUDIO_BROADCAST_STATE } from "@/lib/studio";
import { useChatTheme } from "../room/useChatTheme";
import publicStyles from "../PublicChat.module.css";
import StudioChatPane from "./StudioChatPane";
import StudioStagePicture from "./StudioStagePicture";
import styles from "./Studio.module.css";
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

export default function StudioWatchClient({
  room,
  roomLabel,
  accountId,
  initialTheme,
  appVersion,
  bootstrap,
  allowedRooms,
  serverSession,
  isAdmin,
  fontVariableClass,
}: {
  room: ChatRoom;
  roomLabel: string;
  accountId: string;
  initialTheme: ChatLook | null;
  appVersion: string;
  bootstrap: ChatBootstrap;
  allowedRooms: ChatRoom[];
  serverSession: boolean;
  isAdmin: boolean;
  fontVariableClass: string;
}) {
  const { theme, palette } = useChatTheme(initialTheme, accountId);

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
  const [snapshot, setSnapshot] = useState<StudioWatchSnapshot>(EMPTY_SNAPSHOT);
  const [everLive, setEverLive] = useState(false);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [full, setFull] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState("");

  const effectiveVolume = muted ? 0 : volume;
  const volumeRef = useRef(effectiveVolume);
  volumeRef.current = effectiveVolume;

  const isLive = snapshot.hostPresent && snapshot.broadcast.live;
  const startedAt = snapshot.broadcast.startedAt;

  useEffect(() => {
    if (isLive) setEverLive(true);
  }, [isLive]);

  // Keep audio element volume/mute in sync with slider & mute toggle.
  useEffect(() => {
    sessionRef.current?.setVolume(effectiveVolume);
    for (const el of [micAudioRef.current, screenAudioRef.current]) {
      if (!el) continue;
      el.volume = effectiveVolume;
      el.muted = effectiveVolume === 0;
    }
  }, [effectiveVolume]);

  // Elapsed live timer.
  useEffect(() => {
    if (!isLive || !startedAt) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [isLive, startedAt]);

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
      setJoined(true);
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

  const silent = muted || volume === 0;

  return (
    <div
      className={`${publicStyles.themeScope} ${styles.root} ${fontVariableClass}`}
      data-theme={theme}
      data-palette={palette}
      data-studio-watch={room}
    >
      <header className={styles.topBar}>
        <span className={styles.appMark} aria-hidden="true">
          RB
        </span>
        <h1 className={styles.roomName}># {roomLabel}</h1>
        {isLive && (
          <>
            <span className={styles.liveBadge} role="status" data-studio-live-badge>
              <i aria-hidden="true" />
              LIVE
            </span>
            {startedAt && (
              <span className={`${styles.mono} ${styles.secondary}`} aria-label="Time live">
                {stageElapsed(now - startedAt)}
              </span>
            )}
          </>
        )}
        {connectionState === "reconnecting" && (
          <span className={`${styles.statusPill} ${styles.statusPillWarn}`} role="status">
            Reconnecting…
          </span>
        )}
        {reconnectedNotice && connectionState === "connected" && (
          <span className={`${styles.statusPill} ${styles.statusPillOk}`} role="status">
            Reconnected
          </span>
        )}
        <span className={styles.spacer} />
        <span className={`${styles.mono} ${styles.secondary}`} data-studio-watching>
          {joined ? `${watchers} watching` : "Ready to join"}
        </span>
      </header>

      <section className={styles.stageColumn} aria-label="Live broadcast">
        <div className={styles.player} data-live={isLive ? "true" : undefined}>
          {/* Separate audio elements for microphone and shared tab sound */}
          <audio ref={micAudioRef} autoPlay hidden />
          <audio ref={screenAudioRef} autoPlay hidden />

          <StudioStagePicture
            areaRef={areaRef}
            cameraTrack={isLive ? snapshot.cameraTrack : null}
            screenTrack={isLive ? snapshot.screenTrack : null}
            layout={snapshot.broadcast.layout}
            name={isLive ? snapshot.broadcast.name : ""}
            live={isLive}
            overlayTop={
              isLive && audioBlocked ? (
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
                {!joined && connectionState !== "connecting" ? (
                  <>
                    <span className={styles.videoTitle}># {roomLabel}</span>
                    <span className={styles.videoSubtitle}>
                      Press Join to connect and enable sound.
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
                ) : isLive ? (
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

            <div className={styles.scrub} data-off={!isLive ? "true" : undefined} aria-hidden="true">
              <span className={styles.scrubFill} />
            </div>

            <span className={`${styles.mono} ${styles.scrubLabel}`} data-off={!isLive ? "true" : undefined}>
              {isLive ? "LIVE" : connectionState === "reconnecting" ? "RECONNECTING" : "WAITING"}
            </span>

            <button
              type="button"
              className={styles.playerButton}
              aria-label={full ? "Leave full screen" : "Full screen"}
              disabled={!isLive}
              onClick={toggleFull}
            >
              {full ? "Exit full screen" : "Full screen"}
            </button>
          </div>
        </div>
      </section>

      <StudioChatPane
        initialTheme={initialTheme}
        appVersion={appVersion}
        accountId={accountId}
        bootstrap={bootstrap}
        allowedRooms={allowedRooms}
        serverSession={serverSession}
        isAdmin={isAdmin}
        room={room}
        popout={false}
        fontVariableClass={fontVariableClass}
      />
    </div>
  );
}
