"use client";
// Host page UI for /chat/studio?room=<slug> (owner only).
// Nothing connects and no devices are requested on page load; livekit-client is imported lazily
// only after the owner clicks "Start device check" (or "Reconnect").
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { stageElapsed } from "@/lib/chatStageMode";
import type { ChatBootstrap } from "@/lib/chatBootstrapTypes";
import type { ChatLook } from "@/lib/chatTheme";
import type { ChatRoom } from "@/lib/publicChat";
import {
  DEFAULT_STUDIO_LAYOUT,
  DEFAULT_STUDIO_QUALITY,
  STUDIO_LAYOUTS,
  STUDIO_NAME_MAX_LENGTH,
  STUDIO_QUALITY_ORDER,
  STUDIO_QUALITY_PRESETS,
  type StudioBroadcastState,
  type StudioLayout,
  type StudioQualityPresetId,
} from "@/lib/studio";
import { useChatTheme } from "../room/useChatTheme";
import publicStyles from "../PublicChat.module.css";
import StudioChatPane from "./StudioChatPane";
import StudioStagePicture from "./StudioStagePicture";
import styles from "./Studio.module.css";
import type {
  StudioConnectionState,
  StudioHealthSnapshot,
  StudioHostSession,
  StudioHostTrackState,
} from "./studioLiveKit";

type DeviceItem = { deviceId: string; label: string; kind: MediaDeviceKind };

const EMPTY_TRACKS: StudioHostTrackState = {
  cameraTrack: null,
  screenTrack: null,
  micMediaStreamTrack: null,
  micMuted: true,
  cameraDeviceId: null,
  micDeviceId: null,
  screenInfo: null,
};

async function fetchHostToken(room: ChatRoom): Promise<{ url: string; token: string }> {
  const res = await fetch("/api/chat/studio/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    cache: "no-store",
    body: JSON.stringify({ room, role: "host" }),
  });
  const data = (await res.json().catch(() => null)) as { url?: string; token?: string; error?: string } | null;
  if (!res.ok || !data?.url || !data?.token) {
    if (data?.error === "video_off") throw new Error("Live video is not configured on this server.");
    if (data?.error === "rate_limited") throw new Error("Too many connection attempts. Please wait a minute.");
    throw new Error("Could not connect to Studio. Please try again.");
  }
  return { url: data.url, token: data.token };
}

function useMicLevel(track: MediaStreamTrack | null, muted: boolean): number {
  const [level, setLevel] = useState(0);

  useEffect(() => {
    if (!track || muted || track.readyState !== "live") {
      setLevel(0);
      return;
    }

    let cancelled = false;
    let raf = 0;
    let ctx: AudioContext | null = null;

    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      ctx = new AudioCtx();
      const source = ctx.createMediaStreamSource(new MediaStream([track]));
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.6;
      source.connect(analyser);

      const data = new Uint8Array(analyser.fftSize);
      const tick = () => {
        if (cancelled) return;
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) {
          const norm = (data[i] - 128) / 128;
          sum += norm * norm;
        }
        const rms = Math.sqrt(sum / data.length);
        // Scale conversational speech (rms ~0.02..0.25) smoothly into 0..100%.
        const pct = Math.min(100, Math.round(rms * 360));
        setLevel(pct);
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    } catch {
      setLevel(0);
    }

    return () => {
      cancelled = true;
      if (raf) cancelAnimationFrame(raf);
      if (ctx) void ctx.close().catch(() => undefined);
    };
  }, [track, muted]);

  return level;
}

export default function StudioHostClient({
  room,
  roomLabel,
  accountId,
  initialTheme,
  appVersion,
  bootstrap,
  allowedRooms,
  serverSession,
  fontVariableClass,
  defaultHostName,
}: {
  room: ChatRoom;
  roomLabel: string;
  accountId: string;
  initialTheme: ChatLook | null;
  appVersion: string;
  bootstrap: ChatBootstrap;
  allowedRooms: ChatRoom[];
  serverSession: boolean;
  fontVariableClass: string;
  defaultHostName: string;
}) {
  const { theme, palette } = useChatTheme(initialTheme, accountId);

  const sessionRef = useRef<StudioHostSession | null>(null);
  const [entered, setEntered] = useState(false);
  const [connectionState, setConnectionState] = useState<StudioConnectionState>("disconnected");
  const [connectionLost, setConnectionLost] = useState(false);
  const [watchers, setWatchers] = useState(0);
  const [tracks, setTracks] = useState<StudioHostTrackState>(EMPTY_TRACKS);
  const [devices, setDevices] = useState<DeviceItem[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState("");
  const [selectedMicId, setSelectedMicId] = useState("");

  const [isLive, setIsLive] = useState(false);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [confirmEnd, setConfirmEnd] = useState(false);

  const [layout, setLayout] = useState<StudioLayout>(DEFAULT_STUDIO_LAYOUT);
  const [nameText, setNameText] = useState(defaultHostName);
  const [nameOn, setNameOn] = useState(Boolean(defaultHostName));
  const [quality, setQuality] = useState<StudioQualityPresetId>(DEFAULT_STUDIO_QUALITY);

  const [health, setHealth] = useState<StudioHealthSnapshot | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [copiedLink, setCopiedLink] = useState(false);

  const nameInputId = useId();
  const effectiveName = nameOn ? nameText.trim() : "";

  const broadcastStateRef = useRef<StudioBroadcastState>({
    live: false,
    startedAt: null,
    layout: DEFAULT_STUDIO_LAYOUT,
    name: defaultHostName,
  });
  broadcastStateRef.current = {
    live: isLive,
    startedAt,
    layout,
    name: effectiveName,
  };

  const micLevel = useMicLevel(tracks.micMediaStreamTrack, tracks.micMuted);

  const refreshDevices = useCallback(async () => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      setDevices(
        list
          .filter((d) => d.kind === "videoinput" || d.kind === "audioinput")
          .map((d) => ({ deviceId: d.deviceId, label: d.label, kind: d.kind })),
      );
    } catch {
      // Ignore device enumeration errors.
    }
  }, []);

  // Elapsed timer while live.
  useEffect(() => {
    if (!isLive || !startedAt) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [isLive, startedAt]);

  // Warn before closing/reloading while live.
  useEffect(() => {
    if (!isLive) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [isLive]);

  // Auto-cancel two-step End confirmation after 8 seconds.
  useEffect(() => {
    if (!confirmEnd) return;
    const id = setTimeout(() => setConfirmEnd(false), 8000);
    return () => clearTimeout(id);
  }, [confirmEnd]);

  // Propagate layout & name changes to LiveKit participant attributes while connected.
  useEffect(() => {
    const session = sessionRef.current;
    if (!session || connectionState !== "connected") return;
    const timer = setTimeout(() => {
      void session.updateAttributes(broadcastStateRef.current).catch(() => undefined);
    }, 180);
    return () => clearTimeout(timer);
  }, [layout, effectiveName, connectionState]);

  // Refresh WebRTC health stats every 2 s while connected.
  useEffect(() => {
    const session = sessionRef.current;
    if (!session || connectionState === "disconnected") {
      setHealth(null);
      return;
    }
    let active = true;
    const poll = async () => {
      try {
        const snap = await session.collectHealthStats();
        if (active) setHealth(snap);
      } catch {
        // Ignore transient stats errors.
      }
    };
    void poll();
    const id = setInterval(() => void poll(), 2000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [connectionState, isLive]);

  // Disconnect and release local devices on unmount.
  useEffect(() => {
    return () => {
      const s = sessionRef.current;
      sessionRef.current = null;
      if (s) void s.disconnect(true);
    };
  }, []);

  const openSession = useCallback(
    async (withInitialDevices: boolean) => {
      setError("");
      setConnectionLost(false);
      setBusy("connect");
      try {
        if (sessionRef.current) {
          await sessionRef.current.disconnect(true);
          sessionRef.current = null;
        }
        const [{ connectStudioHostSession }, { url, token }] = await Promise.all([
          import("./studioLiveKit"),
          fetchHostToken(room),
        ]);

        const session = await connectStudioHostSession({
          url,
          token,
          initialAttributes: { ...broadcastStateRef.current, live: false, startedAt: null },
          initialPreset: quality,
          callbacks: {
            onConnectionState: (state) => {
              setConnectionState(state);
              if (state === "disconnected") {
                setIsLive(false);
                setStartedAt(null);
                setConfirmEnd(false);
                setConnectionLost(true);
              } else if (state === "connected") {
                setConnectionLost(false);
              }
            },
            onWatcherCount: setWatchers,
            onTracksChanged: (next) => {
              setTracks(next);
              if (next.cameraDeviceId) setSelectedCameraId(next.cameraDeviceId);
              if (next.micDeviceId) setSelectedMicId(next.micDeviceId);
            },
            onDevicesChanged: () => void refreshDevices(),
            onCameraEnded: () => setError("Camera stopped unexpectedly."),
            onMicEnded: () => setError("Microphone stopped unexpectedly."),
            onScreenEnded: () => undefined,
          },
        });

        sessionRef.current = session;
        setEntered(true);

        if (withInitialDevices) {
          const issues: string[] = [];
          try {
            await session.startCamera(selectedCameraId || undefined);
          } catch {
            issues.push("camera");
          }
          try {
            await session.startMic(selectedMicId || undefined, false);
          } catch {
            issues.push("microphone");
          }
          if (issues.length > 0) {
            setError(`Could not open ${issues.join(" and ")}. Check browser permissions or turn them on below.`);
          }
        }
        await refreshDevices();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not connect to Studio.");
      } finally {
        setBusy(null);
      }
    },
    [quality, refreshDevices, room, selectedCameraId, selectedMicId],
  );

  const handleGoLive = async () => {
    const session = sessionRef.current;
    if (!session || connectionState !== "connected") {
      setError("Connect to Studio before going live.");
      return;
    }
    setError("");
    setBusy("live");
    try {
      const started = Date.now();
      await session.goLive({
        live: true,
        startedAt: started,
        layout,
        name: effectiveName,
      });
      setStartedAt(started);
      setIsLive(true);
      setConfirmEnd(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not go live.");
    } finally {
      setBusy(null);
    }
  };

  const handleConfirmEnd = async () => {
    const session = sessionRef.current;
    setConfirmEnd(false);
    setBusy("end");
    setError("");
    try {
      if (session) {
        await session.endBroadcast({
          live: false,
          startedAt: null,
          layout,
          name: effectiveName,
        });
      }
      setIsLive(false);
      setStartedAt(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not end broadcast.");
    } finally {
      setBusy(null);
    }
  };

  const handleToggleMic = async () => {
    const session = sessionRef.current;
    if (!session) return;
    setError("");
    setBusy("mic");
    try {
      if (!tracks.micMediaStreamTrack) {
        await session.startMic(selectedMicId || undefined, false);
        await refreshDevices();
      } else {
        await session.setMicMuted(!tracks.micMuted);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update microphone.");
    } finally {
      setBusy(null);
    }
  };

  const handleToggleCamera = async () => {
    const session = sessionRef.current;
    if (!session) return;
    setError("");
    setBusy("camera");
    try {
      if (tracks.cameraTrack) {
        await session.stopCamera();
      } else {
        await session.startCamera(selectedCameraId || undefined);
        await refreshDevices();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update camera.");
    } finally {
      setBusy(null);
    }
  };

  const handleStartScreen = async () => {
    const session = sessionRef.current;
    if (!session) return;
    setError("");
    setBusy("screen");
    try {
      await session.startScreen(quality);
    } catch (err) {
      // User cancelling the browser screen picker throws NotAllowedError / AbortError; don't show alarming error.
      const name = err instanceof Error ? err.name : "";
      if (name !== "NotAllowedError" && name !== "AbortError") {
        setError(err instanceof Error ? err.message : "Could not start screen share.");
      }
    } finally {
      setBusy(null);
    }
  };

  const handleStopScreen = async () => {
    const session = sessionRef.current;
    if (!session) return;
    setError("");
    setBusy("screen");
    try {
      await session.stopScreen();
    } finally {
      setBusy(null);
    }
  };

  const handleQualityChange = async (next: StudioQualityPresetId) => {
    setQuality(next);
    const session = sessionRef.current;
    if (!session || !tracks.screenTrack) return;
    setBusy("quality");
    try {
      await session.applyScreenQuality(next);
    } catch {
      setError("Could not change screen quality on the active share.");
    } finally {
      setBusy(null);
    }
  };

  const handleSwitchCamera = async (deviceId: string) => {
    setSelectedCameraId(deviceId);
    const session = sessionRef.current;
    if (!session || !tracks.cameraTrack) return;
    setBusy("cam-switch");
    try {
      await session.switchCamera(deviceId);
    } catch {
      setError("Could not switch camera device.");
    } finally {
      setBusy(null);
    }
  };

  const handleSwitchMic = async (deviceId: string) => {
    setSelectedMicId(deviceId);
    const session = sessionRef.current;
    if (!session || !tracks.micMediaStreamTrack) return;
    setBusy("mic-switch");
    try {
      await session.switchMic(deviceId);
    } catch {
      setError("Could not switch microphone device.");
    } finally {
      setBusy(null);
    }
  };

  const handleCopyWatchLink = async () => {
    const watchUrl = `${window.location.origin}/chat/studio/watch?room=${room}`;
    try {
      await navigator.clipboard.writeText(watchUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2200);
    } catch {
      setError(`Watch link: ${watchUrl}`);
    }
  };

  const videoDevices = devices.filter((d) => d.kind === "videoinput");
  const audioDevices = devices.filter((d) => d.kind === "audioinput");
  const connected = connectionState === "connected";

  return (
    <div
      className={`${publicStyles.themeScope} ${styles.root} ${fontVariableClass}`}
      data-theme={theme}
      data-palette={palette}
      data-studio-host={room}
    >
      <header className={styles.topBar}>
        <span className={styles.appMark} aria-hidden="true">
          RB
        </span>
        <h1 className={styles.roomName}># {roomLabel}</h1>
        {isLive ? (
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
        ) : (
          <span className={styles.statusPill} role="status">
            Not live. Only you can see this.
          </span>
        )}
        {connectionState === "reconnecting" && (
          <span className={`${styles.statusPill} ${styles.statusPillWarn}`} role="status">
            Reconnecting…
          </span>
        )}
        <span className={styles.spacer} />
        <span className={`${styles.mono} ${styles.secondary}`} data-studio-watching>
          {watchers} watching
        </span>
        <button type="button" className={styles.barButton} onClick={() => void handleCopyWatchLink()}>
          {copiedLink ? "Watch link copied" : "Copy watch link"}
        </button>
      </header>

      <section className={`${styles.stageColumn} ${styles.stageColumnHost}`} aria-label="Studio preview and controls">
        <div className={styles.player} data-live={isLive ? "true" : undefined}>
          <StudioStagePicture
            cameraTrack={tracks.cameraTrack}
            screenTrack={tracks.screenTrack}
            layout={layout}
            name={effectiveName}
            live={isLive}
            placeholder={
              <div className={styles.videoPlaceholder}>
                {!entered ? (
                  <>
                    <span className={styles.videoTitle}>Studio device check</span>
                    <span className={styles.videoSubtitle}>
                      Check your camera, microphone, screen share, and layout before going live. Nothing is
                      sent to viewers until you press Go live.
                    </span>
                    <button
                      type="button"
                      className={styles.primaryAction}
                      disabled={busy !== null}
                      onClick={() => void openSession(true)}
                    >
                      {busy === "connect" ? "Opening studio…" : "Start device check"}
                    </button>
                  </>
                ) : connectionLost ? (
                  <>
                    <span className={styles.videoTitle}>Connection lost</span>
                    <span className={styles.videoSubtitle}>
                      The broadcast will not restart by itself. Reconnect, then press Go live when ready.
                    </span>
                    <button
                      type="button"
                      className={styles.primaryAction}
                      disabled={busy !== null}
                      onClick={() => void openSession(true)}
                    >
                      {busy === "connect" ? "Reconnecting…" : "Reconnect studio"}
                    </button>
                  </>
                ) : (
                  <>
                    <span className={styles.videoTitle}>No video active</span>
                    <span className={styles.videoSubtitle}>
                      Turn on your camera or start a screen share below.
                    </span>
                  </>
                )}
              </div>
            }
          />
        </div>

        {/* Host-only control panel */}
        <section className={styles.hostPanel} aria-label="Host controls">
          <div className={styles.hostPanelHead}>
            <h2 className={styles.onlyYouLabel}>Only you see this</h2>
            <span className={styles.spacer} />
            {!entered ? (
              <button
                type="button"
                className={styles.btn}
                disabled={busy !== null}
                onClick={() => void openSession(true)}
              >
                {busy === "connect" ? "Opening…" : "Start device check"}
              </button>
            ) : connectionLost ? (
              <button
                type="button"
                className={styles.btn}
                disabled={busy !== null}
                onClick={() => void openSession(true)}
              >
                {busy === "connect" ? "Reconnecting…" : "Reconnect"}
              </button>
            ) : !isLive ? (
              <button
                type="button"
                className={styles.btnGoLive}
                disabled={!connected || busy !== null}
                onClick={() => void handleGoLive()}
                data-studio-go-live
              >
                {busy === "live" ? "Going live…" : "Go live"}
              </button>
            ) : confirmEnd ? (
              <div className={styles.controlRow}>
                <button
                  type="button"
                  className={styles.btnDangerConfirm}
                  disabled={busy !== null}
                  onClick={() => void handleConfirmEnd()}
                  data-studio-end-confirm
                >
                  {busy === "end" ? "Ending…" : "Confirm end broadcast"}
                </button>
                <button
                  type="button"
                  className={styles.btn}
                  disabled={busy !== null}
                  onClick={() => setConfirmEnd(false)}
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                className={styles.btnDanger}
                disabled={busy !== null}
                onClick={() => setConfirmEnd(true)}
                data-studio-end
              >
                End broadcast
              </button>
            )}
          </div>

          {connectionLost && (
            <p className={styles.errorBanner} role="alert">
              Connection lost. The broadcast will not restart automatically — reconnect and press Go live when ready.
            </p>
          )}

          {error && (
            <p className={styles.errorBanner} role="alert">
              {error}
            </p>
          )}

          {/* Primary media controls: Mic + meter, Camera, Screen share */}
          <div className={styles.controlRow}>
            <div className={styles.controlGroup}>
              <button
                type="button"
                className={`${styles.btn} ${tracks.micMuted || !tracks.micMediaStreamTrack ? styles.btnMuted : ""}`}
                disabled={!entered || busy !== null}
                aria-pressed={!tracks.micMuted && Boolean(tracks.micMediaStreamTrack)}
                onClick={() => void handleToggleMic()}
              >
                {!tracks.micMediaStreamTrack ? "Mic off" : tracks.micMuted ? "Mic muted" : "Mic on"}
              </button>
              <div className={styles.meterWrap} title="Microphone level">
                <div className={styles.meterTrack} role="meter" aria-label="Microphone level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={micLevel}>
                  <div
                    className={`${styles.meterFill} ${tracks.micMuted ? styles.meterFillMuted : ""}`}
                    style={{ width: `${micLevel}%` }}
                  />
                </div>
              </div>
            </div>

            <div className={styles.controlGroup}>
              <button
                type="button"
                className={`${styles.btn} ${!tracks.cameraTrack ? styles.btnMuted : ""}`}
                disabled={!entered || busy !== null}
                aria-pressed={Boolean(tracks.cameraTrack)}
                onClick={() => void handleToggleCamera()}
              >
                {tracks.cameraTrack ? "Camera on" : "Camera off"}
              </button>
            </div>

            <div className={styles.controlGroup}>
              {!tracks.screenTrack ? (
                <>
                  <button
                    type="button"
                    className={styles.btn}
                    disabled={!entered || busy !== null}
                    onClick={() => void handleStartScreen()}
                  >
                    Share screen
                  </button>
                  <span className={styles.hintText}>For sound, pick a Chrome tab.</span>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className={styles.btnDanger}
                    disabled={busy !== null}
                    onClick={() => void handleStopScreen()}
                  >
                    Stop sharing
                  </button>
                  {tracks.screenInfo && (
                    <span className={styles.sharingInfo} data-studio-sharing-info>
                      Sharing: {tracks.screenInfo.surface}, sound: {tracks.screenInfo.hasAudio ? "yes" : "no"}
                    </span>
                  )}
                </>
              )}
            </div>
          </div>

          {/* Layout, Name on screen, Screen quality */}
          <div className={styles.controlRow}>
            <div className={styles.controlGroup} role="group" aria-label="Layout">
              <span className={styles.groupLabel}>Layout</span>
              {STUDIO_LAYOUTS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`${styles.btn} ${layout === opt.id ? styles.btnActive : ""}`}
                  aria-pressed={layout === opt.id}
                  onClick={() => setLayout(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className={styles.controlGroup}>
              <label htmlFor={nameInputId} className={styles.groupLabel}>
                Name
              </label>
              <input
                id={nameInputId}
                type="text"
                className={styles.textInput}
                maxLength={STUDIO_NAME_MAX_LENGTH}
                placeholder="Name on screen"
                value={nameText}
                onChange={(e) => setNameText(e.target.value)}
              />
              <label className={styles.checkboxLabel}>
                <input
                  type="checkbox"
                  checked={nameOn}
                  onChange={(e) => setNameOn(e.target.checked)}
                />
                Show
              </label>
            </div>

            <div className={styles.controlGroup} role="group" aria-label="Screen quality">
              <span className={styles.groupLabel}>Screen quality</span>
              {STUDIO_QUALITY_ORDER.map((id) => {
                const preset = STUDIO_QUALITY_PRESETS[id];
                return (
                  <button
                    key={id}
                    type="button"
                    className={`${styles.btn} ${quality === id ? styles.btnActive : ""}`}
                    aria-pressed={quality === id}
                    title={preset.summary}
                    disabled={busy === "quality"}
                    onClick={() => void handleQualityChange(id)}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Device pickers (available before and while live) */}
          <div className={styles.controlRow}>
            <label className={styles.fieldInline}>
              <span>Camera</span>
              <select
                className={styles.select}
                value={selectedCameraId}
                disabled={!entered || busy !== null}
                onChange={(e) => void handleSwitchCamera(e.target.value)}
              >
                <option value="">Default camera</option>
                {videoDevices.map((d, i) => (
                  <option key={d.deviceId || `cam-${i}`} value={d.deviceId}>
                    {d.label || `Camera ${i + 1}`}
                  </option>
                ))}
              </select>
            </label>

            <label className={styles.fieldInline}>
              <span>Microphone</span>
              <select
                className={styles.select}
                value={selectedMicId}
                disabled={!entered || busy !== null}
                onChange={(e) => void handleSwitchMic(e.target.value)}
              >
                <option value="">Default microphone</option>
                {audioDevices.map((d, i) => (
                  <option key={d.deviceId || `mic-${i}`} value={d.deviceId}>
                    {d.label || `Microphone ${i + 1}`}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {/* Health line (refreshed every 2s from WebRTC stats) */}
          <div className={`${styles.healthLine} ${styles.mono}`} data-studio-health>
            <span>
              Connection:{" "}
              {connectionState === "connected"
                ? "connected"
                : connectionState === "reconnecting"
                  ? "reconnecting…"
                  : connectionState === "connecting"
                    ? "connecting…"
                    : "not connected"}
            </span>
            <span>Watching: {watchers}</span>
            {isLive && health && (
              <>
                <span>Upload: {health.totalUploadMbps.toFixed(2)} Mbps</span>
                {health.sentVideoSummaries.map((item) => (
                  <span key={item}>{item}</span>
                ))}
                <span>{health.viewerMbPerMinLabel}</span>
                {health.warnings.map((warn) => (
                  <span key={warn} className={styles.healthWarning} role="alert">
                    Warning: {warn}
                  </span>
                ))}
              </>
            )}
          </div>
        </section>
      </section>

      <StudioChatPane
        initialTheme={initialTheme}
        appVersion={appVersion}
        accountId={accountId}
        bootstrap={bootstrap}
        allowedRooms={allowedRooms}
        serverSession={serverSession}
        isAdmin
        room={room}
        popout={false}
        fontVariableClass={fontVariableClass}
      />
    </div>
  );
}
