"use client";
// Host page UI for /chat/studio?room=<slug> (owner only).
// Nothing connects and no devices are requested on page load; livekit-client is imported lazily
// only after the owner clicks "Start device check" (or "Reconnect").
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ChatBootstrap } from "@/lib/chatBootstrapTypes";
import { stageHandCountLabel, type StageHand } from "@/lib/chatStageHand";
import { CHAT_STAGE_EVENT, parseStageOnScreen, type ChatStageEventDetail } from "@/lib/chatStageLive";
import { stageElapsed } from "@/lib/chatStageMode";
import type { ChatLook } from "@/lib/chatTheme";
import type { ChatRoom } from "@/lib/publicChat";
import {
  DEFAULT_STUDIO_LAYOUT,
  DEFAULT_STUDIO_QUALITY,
  EMPTY_STUDIO_QUALITY_READINGS,
  STUDIO_LAYOUTS,
  STUDIO_NAME_MAX_LENGTH,
  STUDIO_QUALITY_ORDER,
  STUDIO_QUALITY_PRESETS,
  formatStudioQualityReadingsForCopy,
  type StudioBroadcastState,
  type StudioLayout,
  type StudioQualityPresetId,
  type StudioQualityReadings,
  type StudioWatcher,
} from "@/lib/studio";
import { ChatPollProvider } from "../ChatPoll";
import { ChatUpdatesProvider } from "../ChatUpdates";
import { useStageStatus } from "../hooks/useStageStatus";
import HostPanelPolls from "../popout/HostPanelPolls";
import HostPanelPopoutButton from "../popout/HostPanelPopoutButton";
import { useChatTheme } from "../room/useChatTheme";
import StageHands from "../stage/StageHands";
import handStyles from "../stage/StageHands.module.css";
import StageOnScreenControl from "../stage/StageOnScreenControl";
import StageStockPanel from "../stage/StageStockPanel";
import publicStyles from "../PublicChat.module.css";
import StudioChatPane from "./StudioChatPane";
import StudioGainersMini from "./StudioGainersMini";
import StudioStagePicture from "./StudioStagePicture";
import styles from "./Studio.module.css";
import { useStudioPhone } from "./useStudioPhone";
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

// Brief settle window after changing screen quality so the previous preset's bitrate doesn't stamp the new row.
const QUALITY_READING_SETTLE_MS = 1500;

function notifyStudioLive(room: ChatRoom, expect?: "live" | "stopped"): void {
  void fetch("/api/chat/studio/live", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    cache: "no-store",
    body: JSON.stringify(expect ? { room, expect } : { room }),
  }).catch(() => undefined);
}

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

type StudioHostClientProps = {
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
  fontVariableClass: string;
  defaultHostName: string;
};

function StudioHostInner({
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
  fontVariableClass,
  defaultHostName,
}: StudioHostClientProps) {
  const { theme, palette } = useChatTheme(initialTheme, accountId);
  const phone = useStudioPhone();

  // Learn existing StreamYard state and room on-screen stock via existing stage status + signal.
  const stage = useStageStatus(stageVideo ? room : null);

  const sessionRef = useRef<StudioHostSession | null>(null);
  const handsSectionRef = useRef<HTMLDivElement | null>(null);
  const [entered, setEntered] = useState(false);
  const [connectionState, setConnectionState] = useState<StudioConnectionState>("disconnected");
  const [connectionLost, setConnectionLost] = useState(false);
  const [watchers, setWatchers] = useState<StudioWatcher[]>([]);
  const [hands, setHands] = useState<StageHand[]>([]);
  const [handBusy, setHandBusy] = useState(false);
  const [handError, setHandError] = useState("");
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
  const qualityRef = useRef<StudioQualityPresetId>(DEFAULT_STUDIO_QUALITY);
  qualityRef.current = quality;
  const qualityChangedAtRef = useRef(0);

  const [health, setHealth] = useState<StudioHealthSnapshot | null>(null);
  const [qualityReadings, setQualityReadings] = useState<StudioQualityReadings>({
    ...EMPTY_STUDIO_QUALITY_READINGS,
  });
  const [copiedReadings, setCopiedReadings] = useState(false);
  const [copiedWatchers, setCopiedWatchers] = useState(false);

  // Stock panel state + host on-screen controls (/api/chat/stage/on-screen).
  const [picked, setPicked] = useState<string | null>(null);
  useEffect(() => {
    if (picked && picked === stage.onScreen) setPicked(null);
  }, [picked, stage.onScreen]);
  const [hostStockBusy, setHostStockBusy] = useState(false);
  const [hostStockError, setHostStockError] = useState("");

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

  // Keep server live truth, club/public-webinar live chat (last_live_at), and attendance fresh every 60 s while live.
  useEffect(() => {
    if (!isLive) return;
    const id = setInterval(() => notifyStudioLive(room), 60_000);
    return () => clearInterval(id);
  }, [isLive, room]);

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

  // Refresh WebRTC health stats every 2 s while connected, and record last MB/viewer/min per quality preset.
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
        if (!active) return;
        setHealth(snap);
        if (
          isLive &&
          snap.viewerBps > 0 &&
          snap.viewerMbPerMinLabel !== "—" &&
          snap.atMs - qualityChangedAtRef.current >= QUALITY_READING_SETTLE_MS
        ) {
          const activeQuality = qualityRef.current;
          setQualityReadings((prev) =>
            prev[activeQuality] === snap.viewerMbPerMinLabel
              ? prev
              : { ...prev, [activeQuality]: snap.viewerMbPerMinLabel },
          );
        }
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
            onWatchers: setWatchers,
            onHands: setHands,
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
      qualityChangedAtRef.current = started;
      await session.goLive({
        live: true,
        startedAt: started,
        layout,
        name: effectiveName,
      });
      setStartedAt(started);
      setIsLive(true);
      setConfirmEnd(false);
      notifyStudioLive(room, "live");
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
      notifyStudioLive(room, "stopped");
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

  // Screen sharing does not exist in every browser (none on an iPad or a phone). Known only once
  // the page is in the browser, so the button is not switched off in the server's first draw.
  const [canShareScreen, setCanShareScreen] = useState(true);
  useEffect(() => {
    setCanShareScreen(typeof navigator.mediaDevices?.getDisplayMedia === "function");
  }, []);

  const handleStartScreen = async () => {
    const session = sessionRef.current;
    if (!session) return;
    setError("");
    setBusy("screen");
    try {
      qualityChangedAtRef.current = Date.now();
      await session.startScreen(quality);
    } catch (err) {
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
    qualityChangedAtRef.current = Date.now();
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

  // "Copied" notes: one timer per button, replaced on a second press and cleared when the page goes.
  const copyTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const copyMounted = useRef(true);
  const copyTimer = (key: string, done: () => void) => {
    // The clipboard answers later: by then the page may be gone, and no timer is started.
    if (!copyMounted.current) return;
    clearTimeout(copyTimers.current[key]);
    copyTimers.current[key] = setTimeout(done, 2200);
  };
  useEffect(() => {
    copyMounted.current = true;
    const timers = copyTimers.current;
    return () => {
      copyMounted.current = false;
      Object.values(timers).forEach(clearTimeout);
    };
  }, []);

  const handleCopyWatchLink = async () => {
    const watchUrl = `${window.location.origin}/chat/studio/watch?room=${room}`;
    try {
      await navigator.clipboard.writeText(watchUrl);
      if (!copyMounted.current) return;
      setCopiedLink(true);
      copyTimer("link", () => setCopiedLink(false));
    } catch {
      if (copyMounted.current) setError(`Watch link: ${watchUrl}`);
    }
  };

  const handleCopyReadings = async () => {
    const text = formatStudioQualityReadingsForCopy(qualityReadings);
    try {
      await navigator.clipboard.writeText(text);
      if (!copyMounted.current) return;
      setCopiedReadings(true);
      copyTimer("readings", () => setCopiedReadings(false));
    } catch {
      if (copyMounted.current) setError("Could not copy readings to clipboard.");
    }
  };

  const handleCopyWatchers = async () => {
    if (watchers.length === 0) return;
    const text = watchers.map((w) => w.name).join("\n");
    try {
      await navigator.clipboard.writeText(text);
      if (!copyMounted.current) return;
      setCopiedWatchers(true);
      copyTimer("watchers", () => setCopiedWatchers(false));
    } catch {
      if (copyMounted.current) setError("Could not copy watcher list to clipboard.");
    }
  };

  // Existing admin route /api/chat/stage/on-screen, identical to StageMode.tsx.
  const setForEveryone = async (symbol: string | null) => {
    setHostStockBusy(true);
    setHostStockError("");
    try {
      const response = await fetch("/api/chat/stage/on-screen", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ room, symbol }),
      });
      const body = (await response.json().catch(() => null)) as { onScreen?: unknown; error?: unknown } | null;
      const onScreen = response.ok ? parseStageOnScreen(body?.onScreen) : null;
      if (!onScreen) {
        setHostStockError(
          body?.error === "not_started"
            ? "This room’s live video isn’t set up yet. Open the room’s stage once to set up the stream key, then try again."
            : "Couldn’t change the stock on screen. Please try again.",
        );
        return false;
      }
      const detail: ChatStageEventDetail = { room, onScreen };
      window.dispatchEvent(new CustomEvent(CHAT_STAGE_EVENT, { detail }));
      setPicked(null);
      return true;
    } catch {
      setHostStockError("Couldn’t change the stock on screen. Please try again.");
      return false;
    } finally {
      setHostStockBusy(false);
    }
  };

  const hostStockControls = stageVideo
    ? { ready: stage.state !== "off" || stage.studio, busy: hostStockBusy, error: hostStockError, set: setForEveryone }
    : undefined;
  // Whether the stock panel drew anything (it leaves itself out with no rows and no stock on screen).
  const stockSlotRef = useRef<HTMLDivElement>(null);
  const [stockPanelEmpty, setStockPanelEmpty] = useState(false);
  useEffect(() => {
    const slot = stockSlotRef.current;
    if (!slot) return;
    const check = () => setStockPanelEmpty(slot.childElementCount === 0);
    check();
    const observer = new MutationObserver(check);
    observer.observe(slot, { childList: true });
    return () => observer.disconnect();
  }, []);

  const postStudioHand = async (payload: Record<string, unknown>, failed: string) => {
    setHandBusy(true);
    setHandError("");
    try {
      const response = await fetch("/api/chat/studio/hand", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ room, ...payload }),
      });
      if (!response.ok) {
        setHandError(failed);
      }
    } catch {
      setHandError(failed);
    } finally {
      setHandBusy(false);
    }
  };

  const handleLowerHand = (hand: StageHand) => {
    const identity = hand.identities[0];
    if (!identity) return;
    void postStudioHand({ identity, raised: false }, "Couldn’t lower that hand. Please try again.");
  };

  const handleLowerAllHands = () => {
    void postStudioHand({ all: true, raised: false }, "Couldn’t lower the hands. Please try again.");
  };

  const videoDevices = devices.filter((d) => d.kind === "videoinput");
  const audioDevices = devices.filter((d) => d.kind === "audioinput");
  const connected = connectionState === "connected";
  const bothLive = isLive && stage.state === "live";

  return (
    <div
      className={`${publicStyles.themeScope} ${styles.root} ${styles.rootHost} ${fontVariableClass}`}
      data-theme={theme}
      data-palette={palette}
      data-studio-host={room}
      data-studio-phone={phone ? "true" : undefined}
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
              <span className={`${styles.mono} ${styles.secondary}`} aria-label="Time live" data-studio-elapsed>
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
          {watchers.length} watching
        </span>
        {hands.length > 0 && (
          <span className={handStyles.count} role="status" data-studio-hand-count={hands.length}>
            {stageHandCountLabel(hands.length)}
          </span>
        )}
        <button
          type="button"
          className={styles.barButton}
          data-studio-hands-jump
          onClick={() => handsSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" })}
        >
          Hands up{hands.length > 0 ? ` (${hands.length})` : ""}
        </button>
        <HostPanelPopoutButton
          room={room}
          className={styles.barButton}
          label="Pop out host panel"
          icon={false}
        />
        <button type="button" className={styles.barButton} onClick={() => void handleCopyWatchLink()}>
          {copiedLink ? "Watch link copied" : "Copy watch link"}
        </button>
        <a href={`/chat?room=${room}`} className={styles.barButton} data-studio-back>
          Back to room
        </a>
      </header>

      <section className={`${styles.stageColumn} ${styles.stageColumnHost}`} aria-label="Studio preview and controls">
        {bothLive && (
          <p className={styles.streamYardWarn} role="status" data-studio-streamyard-warning>
            StreamYard is also live in this room.
          </p>
        )}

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
                <div
                  className={styles.meterTrack}
                  role="meter"
                  aria-label="Microphone level"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={micLevel}
                >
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
                    disabled={!entered || busy !== null || !canShareScreen}
                    onClick={() => void handleStartScreen()}
                  >
                    Share screen
                  </button>
                  <span className={styles.hintText} data-studio-share-note>
                    {canShareScreen
                      ? "Tip: share a tab or a window. For sound, pick a Chrome tab."
                      : "This device’s browser can’t share a screen (iPads and phones can’t). Camera and microphone work here; share your screen from a computer."}
                  </span>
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
            <span>Watching: {watchers.length}</span>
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

          {/* Session MB/viewer/min readings table by quality preset (Sharp / Standard / Light) */}
          <div className={styles.readingsBox} data-studio-quality-readings>
            <div className={styles.readingsHead}>
              <span className={styles.groupLabel}>Last reading by quality (this session)</span>
              <button
                type="button"
                className={styles.btnSmall}
                onClick={() => void handleCopyReadings()}
                data-studio-copy-readings
              >
                {copiedReadings ? "Readings copied" : "Copy readings"}
              </button>
            </div>
            <table className={`${styles.readingsTable} ${styles.mono}`}>
              <tbody>
                {STUDIO_QUALITY_ORDER.map((id) => (
                  <tr key={id} data-studio-reading-row={id} data-active={quality === id ? "true" : undefined}>
                    <th scope="row">{STUDIO_QUALITY_PRESETS[id].label}</th>
                    <td>{qualityReadings[id] ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* Stock panel (same component as today's stage, with owner on-screen control) */}
        <div className={styles.stagePanelSlot} ref={stockSlotRef}>
          <StageStockPanel
            room={room}
            gainers={gainers}
            host={stage.onScreen}
            picked={picked}
            onPick={setPicked}
            samples={false}
            controls={hostStockControls}
          />
        </div>
        {/* The panel (and the "Set" box inside it) is left out while today's table has no rows and
            nothing is on screen. The host still needs a way to put the first stock up. */}
        {stockPanelEmpty && hostStockControls && (
          <div className={styles.stagePanelSlot}>
            <StageOnScreenControl host={stage.onScreen} controls={hostStockControls} />
          </div>
        )}

        {/* Host extras: Watching now, Hands up, Polls */}
        <div className={styles.hostExtrasGrid}>
          <section className={styles.hostCard} aria-label="Watching now" data-studio-watchers-panel>
            <div className={styles.hostCardHead}>
              <h2 className={styles.onlyYouLabel}>Watching now · {watchers.length}</h2>
              <button
                type="button"
                className={styles.btnSmall}
                disabled={watchers.length === 0}
                onClick={() => void handleCopyWatchers()}
                data-studio-copy-watchers
              >
                {copiedWatchers ? "Copied" : "Copy list"}
              </button>
            </div>
            {watchers.length > 0 ? (
              <ul className={styles.watcherList} data-studio-watcher-list>
                {watchers.map((watcher) => (
                  <li key={watcher.memberId} className={styles.watcherRow}>
                    {watcher.name}
                  </li>
                ))}
              </ul>
            ) : (
              <p className={styles.emptyCardNote}>
                {entered ? "Nobody is watching yet." : "Start device check to see who is watching."}
              </p>
            )}
          </section>

          <div ref={handsSectionRef} className={styles.hostCard}>
            <StageHands
              hands={hands}
              busy={handBusy}
              error={handError}
              onLower={handleLowerHand}
              onLowerAll={handleLowerAllHands}
            />
          </div>

          <div className={`${styles.hostCard} ${styles.hostPollsCard}`}>
            <HostPanelPolls room={room} canCreate={canCreatePolls} />
          </div>
        </div>
      </section>

      <div className={styles.hostSideColumn}>
        {gainers && <StudioGainersMini phone={phone} />}
        <StudioChatPane
          initialTheme={initialTheme}
          appVersion={appVersion}
          accountId={accountId}
          bootstrap={bootstrap}
          allowedRooms={allowedRooms}
          canCreatePolls={canCreatePolls}
          serverSession={serverSession}
          isAdmin
          room={room}
          popout={false}
          fontVariableClass={fontVariableClass}
        />
      </div>
    </div>
  );
}

export default function StudioHostClient(props: StudioHostClientProps) {
  return (
    <ChatUpdatesProvider
      accountId={props.accountId}
      room={props.room}
      rooms={[props.room]}
      serverSession={props.serverSession}
      pollingRoom
    >
      <ChatPollProvider>
        <StudioHostInner {...props} />
      </ChatPollProvider>
    </ChatUpdatesProvider>
  );
}
