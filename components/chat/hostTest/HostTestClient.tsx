"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  HOST_TEST_DELAY_WINDOW_MS,
  HOST_TEST_MAX_HISTORY_SAMPLES,
  HOST_TEST_ROOM,
  computeOneWayDelayMs,
  formatWallClockMs,
  pushCapped,
  summarizeWindow,
  type HostTestRole,
  type WindowStats,
} from "@/lib/hostTest";
import { detectSupportedVideoCodecs } from "./clockCanvas";
import type { HostTestSession } from "./hostTestLiveKit";
import styles from "./HostTest.module.css";
import SendView from "./SendView";
import WatchView from "./WatchView";
import type {
  CameraSettings,
  ClockSyncStatus,
  ConnectionUiState,
  DelayMeasurement,
  DeviceOption,
  GrantedScreenInfo,
  GrantedTrackInfo,
  HostTestExportPayload,
  HostTestLogEntry,
  HostVideoCodec,
  InboundStatsSnapshot,
  MicSettings,
  OutboundStatsSnapshot,
  RemoteTrackEntry,
  ScreenSettings,
  StatsHistoryEntry,
} from "./types";

const MAX_DELAY_SERIES = 3_600;
const MAX_LOG_ENTRIES = 5_000;

function formatSummaryText(payload: HostTestExportPayload, delaySummary: WindowStats | null): string {
  const lines: string[] = [
    `Host test summary (${payload.mode}) — room: ${payload.room}`,
    `Exported: ${payload.exportedAt}`,
    `Samples recorded: ${payload.statsHistory.length} | Log entries: ${payload.eventLog.length}`,
  ];

  if (payload.mode === "send") {
    if (payload.settings.camera) {
      const c = payload.settings.camera;
      lines.push(
        `Camera cfg: ${c.resolution} @ ${c.frameRate}fps codec=${c.codec} simulcast=${c.simulcast ? "on" : "off"}`,
      );
    }
    if (payload.granted.camera) {
      const g = payload.granted.camera;
      lines.push(`Camera granted: ${g.label} (${g.width ?? "?"}x${g.height ?? "?"}@${g.frameRate ?? "?"})`);
    }
    if (payload.settings.screen) {
      const s = payload.settings.screen;
      lines.push(
        `Screen cfg: max=${s.maxResolution} @ ${s.frameRate}fps hint=${s.contentHint} codec=${s.codec} maxBitrate=${s.maxBitrateMbps}Mbps askAudio=${s.askAudio ? "yes" : "no"}`,
      );
    }
    if (payload.granted.screen) {
      const gs = payload.granted.screen;
      lines.push(
        `Screen granted: surface=${gs.displaySurface} ${gs.width ?? "?"}x${gs.height ?? "?"}@${gs.frameRate ?? "?"} audio=${gs.hasAudio ? "yes" : "no"}`,
      );
    }
    const last = payload.statsHistory[payload.statsHistory.length - 1];
    if (last && last.mode === "send") {
      const ob = last.outbound;
      lines.push(
        `Latest upload: ${ob.totalUploadMbps.toFixed(2)} Mbps | avail=${
          ob.availableOutgoingBitrateBps != null
            ? `${(ob.availableOutgoingBitrateBps / 1e6).toFixed(2)} Mbps`
            : "—"
        } | rtt=${ob.connectionRttMs != null ? `${ob.connectionRttMs.toFixed(1)} ms` : "—"}`,
      );
      for (const t of ob.tracks) {
        lines.push(
          `  - ${t.source}/${t.trackName}${t.rid ? `[${t.rid}]` : ""}: ${t.codec ?? "?"} enc=${t.encoderImplementation ?? "?"} ${
            t.kind === "video" ? `${t.width ?? "?"}x${t.height ?? "?"}@${t.fps?.toFixed(1) ?? "?"}` : "audio"
          } ${t.bitrateBps != null ? `${Math.round(t.bitrateBps / 1000)}kbps` : "—"} lim=${t.qualityLimitationReason ?? "—"} encMs=${t.avgEncodeMs?.toFixed(2) ?? "—"}`,
        );
      }
    }
  } else {
    if (delaySummary) {
      lines.push(
        `Delay (30s): now=${Math.round(delaySummary.current)}ms median=${Math.round(delaySummary.median)}ms min=${Math.round(delaySummary.min)}ms max=${Math.round(delaySummary.max)}ms (n=${delaySummary.count})`,
      );
    }
    if (payload.clockSync?.best) {
      lines.push(
        `Clock sync: offset=${payload.clockSync.best.offsetMs.toFixed(1)}ms rtt=${payload.clockSync.best.rttMs.toFixed(1)}ms`,
      );
    }
    const last = payload.statsHistory[payload.statsHistory.length - 1];
    if (last && last.mode === "watch") {
      for (const t of last.inbound.tracks) {
        lines.push(
          `  - ${t.source}/${t.trackName} (${t.kind}): ${t.codec ?? "?"} ${
            t.kind === "video" ? `${t.width ?? "?"}x${t.height ?? "?"}@${t.fps?.toFixed(1) ?? "?"}` : "audio"
          } ${t.bitrateBps != null ? `${Math.round(t.bitrateBps / 1000)}kbps` : "—"} lost=${t.packetsLost ?? 0} jbuf=${t.jitterBufferDelayMs?.toFixed(1) ?? "—"}ms drop=${t.framesDropped ?? 0} freeze=${t.freezeCount ?? 0}`,
        );
      }
    }
    const gaps = payload.eventLog.filter((e) => e.event === "video_gap_end");
    if (gaps.length) {
      lines.push(`Frame gaps (>500ms): ${gaps.length}`);
      for (const g of gaps.slice(-5)) {
        lines.push(`  - ${g.wallTime} ${g.detail}`);
      }
    }
  }

  return lines.join("\n");
}

export default function HostTestClient({ initialMode }: { initialMode: HostTestRole }) {
  const mode = initialMode;
  const [connectionState, setConnectionState] = useState<ConnectionUiState>("disconnected");
  const [error, setError] = useState<string | null>(null);
  const [copiedNotice, setCopiedNotice] = useState(false);

  const sessionRef = useRef<HostTestSession | null>(null);
  const [sessionState, setSessionState] = useState<HostTestSession | null>(null);

  // Capabilities & devices (enumerated without requesting permission)
  const [supportedCodecs, setSupportedCodecs] = useState<HostVideoCodec[]>(["vp8", "h264"]);
  const [devices, setDevices] = useState<DeviceOption[]>([]);

  // Send settings
  const [cameraSettings, setCameraSettings] = useState<CameraSettings>({
    deviceId: "",
    resolution: "720p",
    frameRate: 30,
    simulcast: true,
    codec: "vp8",
  });
  const [micSettings, setMicSettings] = useState<MicSettings>({
    deviceId: "",
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  });
  const [screenSettings, setScreenSettings] = useState<ScreenSettings>({
    askAudio: true,
    maxResolution: "1080p",
    frameRate: 15,
    contentHint: "detail",
    codec: "vp8",
    maxBitrateMbps: 4,
  });

  // Active send states & granted info
  const [cameraActive, setCameraActive] = useState(false);
  const [micActive, setMicActive] = useState(false);
  const [micMuted, setMicMuted] = useState(false);
  const [screenActive, setScreenActive] = useState(false);
  const [clockActive, setClockActive] = useState(false);
  const [grantedCamera, setGrantedCamera] = useState<GrantedTrackInfo | null>(null);
  const [grantedMic, setGrantedMic] = useState<GrantedTrackInfo | null>(null);
  const [grantedScreen, setGrantedScreen] = useState<GrantedScreenInfo | null>(null);

  // Watch state
  const [audioPlaybackBlocked, setAudioPlaybackBlocked] = useState(false);
  const [remoteTracks, setRemoteTracks] = useState<RemoteTrackEntry[]>([]);
  const [clockSync, setClockSync] = useState<ClockSyncStatus>({
    lastSyncAtMs: null,
    best: null,
    repliesInLastBurst: 0,
    burstAttempts: 0,
  });
  const clockSyncRef = useRef<ClockSyncStatus>(clockSync);
  clockSyncRef.current = clockSync;

  const [lastDecodedSenderMs, setLastDecodedSenderMs] = useState<number | null>(null);
  const delaySeriesRef = useRef<DelayMeasurement[]>([]);
  const [delaySummary, setDelaySummary] = useState<WindowStats | null>(null);
  const delaySummaryRef = useRef<WindowStats | null>(null);
  delaySummaryRef.current = delaySummary;

  // Stats & history (~30 min cap)
  const [outboundStats, setOutboundStats] = useState<OutboundStatsSnapshot | null>(null);
  const [inboundStats, setInboundStats] = useState<InboundStatsSnapshot | null>(null);
  const statsHistoryRef = useRef<StatsHistoryEntry[]>([]);
  const [historyCount, setHistoryCount] = useState(0);

  // Event log
  const [eventLog, setEventLog] = useState<HostTestLogEntry[]>([]);
  const eventLogRef = useRef<HostTestLogEntry[]>([]);

  const appendLog = useCallback((event: string, detail: string) => {
    const atMs = Date.now();
    const entry: HostTestLogEntry = {
      atMs,
      wallTime: formatWallClockMs(atMs),
      isoTime: new Date(atMs).toISOString(),
      event,
      detail,
    };
    const next = pushCapped(eventLogRef.current, entry, MAX_LOG_ENTRIES);
    eventLogRef.current = next;
    setEventLog(next);
  }, []);

  const refreshDevices = useCallback(async () => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      setDevices(
        list.map((d) => ({
          deviceId: d.deviceId,
          label: d.label,
          kind: d.kind,
        })),
      );
    } catch {
      // Non-fatal
    }
  }, []);

  // Detect supported codecs & enumerate devices (without prompting for permissions) on mount.
  useEffect(() => {
    const codecs = detectSupportedVideoCodecs();
    setSupportedCodecs(codecs);
    setCameraSettings((prev) => (codecs.includes(prev.codec) ? prev : { ...prev, codec: codecs[0] }));
    setScreenSettings((prev) => (codecs.includes(prev.codec) ? prev : { ...prev, codec: codecs[0] }));
    void refreshDevices();

    const onDevChange = () => {
      appendLog("devicechange", "navigator.mediaDevices devicechange fired");
      void refreshDevices();
    };
    navigator.mediaDevices?.addEventListener?.("devicechange", onDevChange);
    return () => {
      navigator.mediaDevices?.removeEventListener?.("devicechange", onDevChange);
    };
  }, [appendLog, refreshDevices]);

  // Clean up LiveKit room on unmount or mode switch.
  useEffect(() => {
    return () => {
      const s = sessionRef.current;
      sessionRef.current = null;
      if (s) void s.disconnect();
    };
  }, [mode]);

  // Once-a-second WebRTC stats polling while connected.
  useEffect(() => {
    if (connectionState !== "connected" || !sessionState) return;
    let active = true;

    const poll = async () => {
      if (!active || !sessionRef.current) return;
      try {
        if (mode === "send") {
          const snap = await sessionRef.current.collectOutboundStats();
          if (!active) return;
          setOutboundStats(snap);
          statsHistoryRef.current = pushCapped(
            statsHistoryRef.current,
            { mode: "send", atMs: snap.atMs, outbound: snap },
            HOST_TEST_MAX_HISTORY_SAMPLES,
          );
          setHistoryCount(statsHistoryRef.current.length);
        } else {
          const snap = await sessionRef.current.collectInboundStats();
          if (!active) return;
          setInboundStats(snap);

          // Recompute 30s delay window summary
          const cutoff = Date.now() - HOST_TEST_DELAY_WINDOW_MS;
          const recent = delaySeriesRef.current.filter((d) => d.atMs >= cutoff).map((d) => d.delayMs);
          const summary = summarizeWindow(recent);
          setDelaySummary(summary);

          statsHistoryRef.current = pushCapped(
            statsHistoryRef.current,
            {
              mode: "watch",
              atMs: snap.atMs,
              inbound: snap,
              delaySummary: summary,
              syncRttMs: clockSyncRef.current.best?.rttMs ?? null,
            },
            HOST_TEST_MAX_HISTORY_SAMPLES,
          );
          setHistoryCount(statsHistoryRef.current.length);
        }
      } catch {
        // Ignore transient stats errors during reconnect/disconnect
      }
    };

    const id = setInterval(() => void poll(), 1_000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [connectionState, sessionState, mode]);

  const handleDecodedClockFrame = useCallback((senderFrameMs: number, watchNowMs: number) => {
    setLastDecodedSenderMs(senderFrameMs);
    const best = clockSyncRef.current.best;
    if (!best) return;
    const delayMs = computeOneWayDelayMs(senderFrameMs, watchNowMs, best.offsetMs);
    // Reject obvious decoding glitches (> 60s off) so a single corrupted frame never poisons min/max
    if (!Number.isFinite(delayMs) || delayMs < -5_000 || delayMs > 60_000) return;

    const sample: DelayMeasurement = {
      atMs: watchNowMs,
      senderFrameMs,
      delayMs,
      offsetMs: best.offsetMs,
      syncRttMs: best.rttMs,
    };
    delaySeriesRef.current = pushCapped(delaySeriesRef.current, sample, MAX_DELAY_SERIES);

    const cutoff = watchNowMs - HOST_TEST_DELAY_WINDOW_MS;
    const recent = delaySeriesRef.current.filter((d) => d.atMs >= cutoff).map((d) => d.delayMs);
    setDelaySummary(summarizeWindow(recent));
  }, []);

  const handleConnect = async () => {
    if (sessionRef.current || connectionState === "connecting") return;
    setError(null);
    setConnectionState("connecting");

    try {
      const res = await fetch("/api/chat/host-test/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: mode }),
      });
      const body = (await res.json().catch(() => null)) as { url?: string; token?: string; error?: string } | null;
      if (!res.ok || !body?.url || !body?.token) {
        const msg = body?.error ? `Token error: ${body.error} (${res.status})` : `Token error (${res.status})`;
        setError(msg);
        setConnectionState("disconnected");
        appendLog("token_error", msg);
        return;
      }

      // Lazily load livekit-client only when the owner explicitly presses Connect.
      const { connectHostTestSession } = await import("./hostTestLiveKit");
      const session = await connectHostTestSession({
        url: body.url,
        token: body.token,
        role: mode,
        callbacks: {
          onConnectionState: (state) => {
            setConnectionState(state);
            if (state === "disconnected") {
              sessionRef.current = null;
              setSessionState(null);
              setCameraActive(false);
              setMicActive(false);
              setMicMuted(false);
              setScreenActive(false);
              setClockActive(false);
            }
          },
          onLog: appendLog,
          onRemoteTracksChanged: setRemoteTracks,
          onAudioPlaybackBlocked: setAudioPlaybackBlocked,
          onClockSync: setClockSync,
          onCameraEnded: () => setCameraActive(false),
          onMicEnded: () => {
            setMicActive(false);
            setMicMuted(false);
          },
          onScreenEnded: () => setScreenActive(false),
          onDevicesChanged: () => void refreshDevices(),
        },
      });
      sessionRef.current = session;
      setSessionState(session);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to connect";
      setError(msg);
      setConnectionState("disconnected");
      appendLog("connect_error", msg);
    }
  };

  const handleDisconnect = async () => {
    const s = sessionRef.current;
    sessionRef.current = null;
    setSessionState(null);
    setCameraActive(false);
    setMicActive(false);
    setMicMuted(false);
    setScreenActive(false);
    setClockActive(false);
    setRemoteTracks([]);
    setAudioPlaybackBlocked(false);
    if (s) {
      await s.disconnect();
    }
    setConnectionState("disconnected");
  };

  const buildExportPayload = useCallback((): HostTestExportPayload => {
    return {
      exportedAt: new Date().toISOString(),
      mode,
      room: HOST_TEST_ROOM,
      userAgent: typeof navigator !== "undefined" ? navigator.userAgent : "",
      settings:
        mode === "send"
          ? { camera: cameraSettings, mic: micSettings, screen: screenSettings }
          : {},
      granted:
        mode === "send"
          ? { camera: grantedCamera, mic: grantedMic, screen: grantedScreen }
          : {},
      ...(mode === "watch" ? { clockSync: clockSyncRef.current } : {}),
      delaySeries: delaySeriesRef.current,
      statsHistory: statsHistoryRef.current,
      eventLog: eventLogRef.current,
    };
  }, [mode, cameraSettings, micSettings, screenSettings, grantedCamera, grantedMic, grantedScreen]);

  const handleDownloadResults = () => {
    const payload = buildExportPayload();
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    a.href = url;
    a.download = `host-test-${mode}-${stamp}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1_000);
  };

  const handleCopySummary = async () => {
    const text = formatSummaryText(buildExportPayload(), delaySummaryRef.current);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedNotice(true);
      setTimeout(() => setCopiedNotice(false), 2_000);
    } catch {
      setError("Could not copy to clipboard");
    }
  };

  const badgeClass = useMemo(() => {
    switch (connectionState) {
      case "connected":
        return styles.badgeConnected;
      case "connecting":
        return styles.badgeConnecting;
      case "reconnecting":
        return styles.badgeReconnecting;
      default:
        return styles.badgeDisconnected;
    }
  }, [connectionState]);

  const wrapAction = async (label: string, fn: () => Promise<void>) => {
    setError(null);
    try {
      await fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(`${label}: ${msg}`);
      appendLog("error", `${label}: ${msg}`);
    }
  };

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div className={styles.titleGroup}>
          <h1 className={styles.title}>Host test</h1>
          <nav className={styles.modeTabs} aria-label="Mode">
            <Link
              href="/chat/host-test"
              className={`${styles.modeTab} ${mode === "send" ? styles.modeTabActive : ""}`}
            >
              Send
            </Link>
            <Link
              href="/chat/host-test?mode=watch"
              className={`${styles.modeTab} ${mode === "watch" ? styles.modeTabActive : ""}`}
            >
              Watch
            </Link>
          </nav>
          <span className={`${styles.badge} ${badgeClass}`}>{connectionState}</span>
          <span className={styles.muted}>room: {HOST_TEST_ROOM}</span>
        </div>

        <div className={styles.actions}>
          {connectionState === "disconnected" ? (
            <button
              type="button"
              className={`${styles.btn} ${styles.btnPrimary}`}
              onClick={() => void handleConnect()}
            >
              Connect
            </button>
          ) : (
            <button
              type="button"
              className={`${styles.btn} ${styles.btnDanger}`}
              onClick={() => void handleDisconnect()}
            >
              Disconnect
            </button>
          )}
          <button type="button" className={styles.btn} onClick={handleDownloadResults}>
            Download results ({historyCount}s)
          </button>
          <button type="button" className={styles.btn} onClick={() => void handleCopySummary()}>
            {copiedNotice ? "Copied!" : "Copy summary"}
          </button>
        </div>
      </header>

      {error && (
        <div className={styles.errorBanner} role="alert">
          <span>{error}</span>
          <button type="button" className={styles.btn} onClick={() => setError(null)}>
            Dismiss
          </button>
        </div>
      )}

      {mode === "send" ? (
        <SendView
          connectionState={connectionState}
          session={sessionState}
          supportedCodecs={supportedCodecs}
          devices={devices}
          onRefreshDevices={refreshDevices}
          cameraSettings={cameraSettings}
          onCameraSettingsChange={setCameraSettings}
          micSettings={micSettings}
          onMicSettingsChange={setMicSettings}
          screenSettings={screenSettings}
          onScreenSettingsChange={setScreenSettings}
          cameraActive={cameraActive}
          micActive={micActive}
          micMuted={micMuted}
          screenActive={screenActive}
          clockActive={clockActive}
          grantedCamera={grantedCamera}
          grantedMic={grantedMic}
          grantedScreen={grantedScreen}
          outboundStats={outboundStats}
          onStartCamera={(previewEl) =>
            wrapAction("Start camera", async () => {
              if (!sessionRef.current) return;
              const info = await sessionRef.current.startCamera(cameraSettings, previewEl);
              setGrantedCamera(info);
              setCameraActive(true);
              void refreshDevices();
            })
          }
          onStopCamera={() =>
            wrapAction("Stop camera", async () => {
              if (!sessionRef.current) return;
              await sessionRef.current.stopCamera();
              setCameraActive(false);
            })
          }
          onSwitchCameraDevice={(deviceId, previewEl) =>
            wrapAction("Switch camera", async () => {
              if (!sessionRef.current) return;
              const info = await sessionRef.current.switchCameraDevice(
                { ...cameraSettings, deviceId },
                previewEl,
              );
              if (info) setGrantedCamera(info);
            })
          }
          onStartMic={() =>
            wrapAction("Start mic", async () => {
              if (!sessionRef.current) return;
              const info = await sessionRef.current.startMic(micSettings);
              setGrantedMic(info);
              setMicActive(true);
              setMicMuted(false);
              void refreshDevices();
            })
          }
          onStopMic={() =>
            wrapAction("Stop mic", async () => {
              if (!sessionRef.current) return;
              await sessionRef.current.stopMic();
              setMicActive(false);
              setMicMuted(false);
            })
          }
          onToggleMicMute={() =>
            wrapAction("Mute mic", async () => {
              if (!sessionRef.current) return;
              const muted = await sessionRef.current.setMicMuted(!micMuted);
              setMicMuted(muted);
            })
          }
          onSwitchMicDevice={(deviceId) =>
            wrapAction("Switch mic", async () => {
              if (!sessionRef.current) return;
              const info = await sessionRef.current.switchMicDevice({ ...micSettings, deviceId });
              if (info) setGrantedMic(info);
            })
          }
          onUpdateMicProcessing={(next) =>
            wrapAction("Update mic constraints", async () => {
              if (!sessionRef.current) return;
              const info = await sessionRef.current.updateMicProcessing(next);
              if (info) setGrantedMic(info);
            })
          }
          onStartScreen={(previewEl) =>
            wrapAction("Start screen", async () => {
              if (!sessionRef.current) return;
              const info = await sessionRef.current.startScreen(screenSettings, previewEl);
              setGrantedScreen(info);
              setScreenActive(true);
            })
          }
          onStopScreen={() =>
            wrapAction("Stop screen", async () => {
              if (!sessionRef.current) return;
              await sessionRef.current.stopScreen();
              setScreenActive(false);
            })
          }
          onStartClock={() =>
            wrapAction("Start clock track", async () => {
              if (!sessionRef.current) return;
              await sessionRef.current.startClockTrack();
              setClockActive(true);
            })
          }
          onStopClock={() =>
            wrapAction("Stop clock track", async () => {
              if (!sessionRef.current) return;
              await sessionRef.current.stopClockTrack();
              setClockActive(false);
            })
          }
        />
      ) : (
        <WatchView
          connectionState={connectionState}
          session={sessionState}
          audioPlaybackBlocked={audioPlaybackBlocked}
          onStartAudio={() =>
            wrapAction("Start audio", async () => {
              if (!sessionRef.current) return;
              await sessionRef.current.startAudio();
            })
          }
          remoteTracks={remoteTracks}
          inboundStats={inboundStats}
          clockSync={clockSync}
          delaySummary={delaySummary}
          lastDecodedSenderMs={lastDecodedSenderMs}
          onDecodedClockFrame={handleDecodedClockFrame}
          onSyncClockNow={() =>
            wrapAction("Sync clock", async () => {
              if (!sessionRef.current) return;
              await sessionRef.current.runClockSyncBurst();
            })
          }
          onFrameGap={appendLog}
        />
      )}

      {/* Event log (both modes) */}
      <section className={styles.section}>
        <div className={styles.sectionHeader}>
          <h2 className={styles.sectionTitle}>Event log ({eventLog.length})</h2>
          <button
            type="button"
            className={styles.btn}
            onClick={() => {
              eventLogRef.current = [];
              setEventLog([]);
            }}
          >
            Clear log
          </button>
        </div>
        <div className={styles.logList}>
          {!eventLog.length ? (
            <div className={styles.muted}>No events yet. Press Connect when ready.</div>
          ) : (
            [...eventLog].reverse().map((entry, idx) => (
              <div key={`${entry.atMs}-${idx}`} className={styles.logRow}>
                <span className={styles.logTime}>{entry.wallTime}</span>
                <span className={styles.logEvent}>{entry.event}</span>
                <span className={styles.logDetail}>{entry.detail}</span>
              </div>
            ))
          )}
        </div>
      </section>
    </main>
  );
}
