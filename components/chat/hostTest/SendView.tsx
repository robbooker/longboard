"use client";

import { useEffect, useRef, useState } from "react";
import { formatWallClockMs } from "@/lib/hostTest";
import type { HostTestSession } from "./hostTestLiveKit";
import styles from "./HostTest.module.css";
import type {
  CameraFpsOption,
  CameraResolutionOption,
  CameraSettings,
  ConnectionUiState,
  DeviceOption,
  GrantedScreenInfo,
  GrantedTrackInfo,
  HostVideoCodec,
  MicSettings,
  OutboundStatsSnapshot,
  ScreenBitrateMbps,
  ScreenContentHint,
  ScreenFpsOption,
  ScreenResolutionOption,
  ScreenSettings,
} from "./types";

type Props = {
  connectionState: ConnectionUiState;
  session: HostTestSession | null;
  supportedCodecs: HostVideoCodec[];
  devices: DeviceOption[];
  onRefreshDevices: () => Promise<void>;
  cameraSettings: CameraSettings;
  onCameraSettingsChange: (next: CameraSettings) => void;
  micSettings: MicSettings;
  onMicSettingsChange: (next: MicSettings) => void;
  screenSettings: ScreenSettings;
  onScreenSettingsChange: (next: ScreenSettings) => void;
  cameraActive: boolean;
  micActive: boolean;
  micMuted: boolean;
  screenActive: boolean;
  clockActive: boolean;
  grantedCamera: GrantedTrackInfo | null;
  grantedMic: GrantedTrackInfo | null;
  grantedScreen: GrantedScreenInfo | null;
  outboundStats: OutboundStatsSnapshot | null;
  onStartCamera: (previewEl: HTMLVideoElement | null) => Promise<void>;
  onStopCamera: () => Promise<void>;
  onSwitchCameraDevice: (deviceId: string, previewEl: HTMLVideoElement | null) => Promise<void>;
  onStartMic: () => Promise<void>;
  onStopMic: () => Promise<void>;
  onToggleMicMute: () => Promise<void>;
  onSwitchMicDevice: (deviceId: string) => Promise<void>;
  onUpdateMicProcessing: (next: MicSettings) => Promise<void>;
  onStartScreen: (previewEl: HTMLVideoElement | null) => Promise<void>;
  onStopScreen: () => Promise<void>;
  onStartClock: () => Promise<void>;
  onStopClock: () => Promise<void>;
};

function fmtBps(bps: number | null): string {
  if (bps === null) return "—";
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(2)} Mbps`;
  return `${Math.round(bps / 1_000)} kbps`;
}

export default function SendView({
  connectionState,
  session,
  supportedCodecs,
  devices,
  onRefreshDevices,
  cameraSettings,
  onCameraSettingsChange,
  micSettings,
  onMicSettingsChange,
  screenSettings,
  onScreenSettingsChange,
  cameraActive,
  micActive,
  micMuted,
  screenActive,
  clockActive,
  grantedCamera,
  grantedMic,
  grantedScreen,
  outboundStats,
  onStartCamera,
  onStopCamera,
  onSwitchCameraDevice,
  onStartMic,
  onStopMic,
  onToggleMicMute,
  onSwitchMicDevice,
  onUpdateMicProcessing,
  onStartScreen,
  onStopScreen,
  onStartClock,
  onStopClock,
}: Props) {
  const connected = connectionState === "connected";
  const cameraVideoRef = useRef<HTMLVideoElement | null>(null);
  const screenVideoRef = useRef<HTMLVideoElement | null>(null);
  const [showBigClock, setShowBigClock] = useState(false);
  const [bigClockNow, setBigClockNow] = useState<number>(() => Date.now());
  const [busy, setBusy] = useState<string | null>(null);

  const videoDevices = devices.filter((d) => d.kind === "videoinput");
  const audioDevices = devices.filter((d) => d.kind === "audioinput");

  useEffect(() => {
    if (session && cameraActive) {
      session.attachCameraPreview(cameraVideoRef.current);
    }
  }, [session, cameraActive]);

  useEffect(() => {
    if (session && screenActive) {
      session.attachScreenPreview(screenVideoRef.current);
    }
  }, [session, screenActive]);

  useEffect(() => {
    if (!showBigClock) return;
    let raf = 0;
    const tick = () => {
      setBigClockNow(Date.now());
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [showBigClock]);

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      {showBigClock && (
        <div className={styles.bigClock} aria-label="Visible delay clock">
          <div className={styles.bigClockTime}>{formatWallClockMs(bigClockNow)}</div>
          <div className={styles.bigClockEpoch}>epoch ms: {bigClockNow}</div>
        </div>
      )}

      <div className={styles.grid3}>
        {/* Camera card */}
        <section className={styles.card}>
          <div className={styles.sectionHeader}>
            <h2 className={styles.sectionTitle}>Camera</h2>
            <div className={styles.actions}>
              <button
                type="button"
                className={styles.btn}
                onClick={() => void onRefreshDevices()}
              >
                Refresh devices
              </button>
              {!cameraActive ? (
                <button
                  type="button"
                  className={`${styles.btn} ${styles.btnPrimary}`}
                  disabled={!connected || busy !== null}
                  onClick={() => void run("cam", () => onStartCamera(cameraVideoRef.current))}
                >
                  Start camera
                </button>
              ) : (
                <button
                  type="button"
                  className={`${styles.btn} ${styles.btnDanger}`}
                  disabled={busy !== null}
                  onClick={() => void run("cam", onStopCamera)}
                >
                  Stop camera
                </button>
              )}
            </div>
          </div>

          <div className={styles.formRow}>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>Device (switchable while live)</span>
              <select
                className={styles.select}
                value={cameraSettings.deviceId}
                onChange={(e) => {
                  const deviceId = e.target.value;
                  onCameraSettingsChange({ ...cameraSettings, deviceId });
                  if (cameraActive) {
                    void run("cam-switch", () =>
                      onSwitchCameraDevice(deviceId, cameraVideoRef.current),
                    );
                  }
                }}
              >
                <option value="">Default camera</option>
                {videoDevices.map((d, i) => (
                  <option key={d.deviceId || `cam-${i}`} value={d.deviceId}>
                    {d.label || `Camera ${i + 1}`}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className={styles.formRow}>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>Resolution</span>
              <select
                className={styles.select}
                value={cameraSettings.resolution}
                disabled={cameraActive}
                onChange={(e) =>
                  onCameraSettingsChange({
                    ...cameraSettings,
                    resolution: e.target.value as CameraResolutionOption,
                  })
                }
              >
                <option value="720p">720p (1280×720)</option>
                <option value="1080p">1080p (1920×1080)</option>
              </select>
            </label>

            <label className={styles.field}>
              <span className={styles.fieldLabel}>Frame rate</span>
              <select
                className={styles.select}
                value={cameraSettings.frameRate}
                disabled={cameraActive}
                onChange={(e) =>
                  onCameraSettingsChange({
                    ...cameraSettings,
                    frameRate: Number(e.target.value) as CameraFpsOption,
                  })
                }
              >
                <option value={15}>15 fps</option>
                <option value={30}>30 fps</option>
              </select>
            </label>

            <label className={styles.field}>
              <span className={styles.fieldLabel}>Codec</span>
              <select
                className={styles.select}
                value={cameraSettings.codec}
                disabled={cameraActive}
                onChange={(e) =>
                  onCameraSettingsChange({
                    ...cameraSettings,
                    codec: e.target.value as HostVideoCodec,
                  })
                }
              >
                {supportedCodecs.map((c) => (
                  <option key={c} value={c}>
                    {c.toUpperCase()}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className={styles.formRow}>
            <label className={styles.checkLabel}>
              <input
                type="checkbox"
                checked={cameraSettings.simulcast}
                disabled={cameraActive}
                onChange={(e) =>
                  onCameraSettingsChange({ ...cameraSettings, simulcast: e.target.checked })
                }
              />
              Simulcast
            </label>
          </div>

          {grantedCamera && (
            <div className={styles.grantedBox}>
              <div>
                <strong>Granted:</strong> {grantedCamera.label}
              </div>
              <div className={styles.muted}>
                {grantedCamera.width ?? "?"}×{grantedCamera.height ?? "?"} @{" "}
                {grantedCamera.frameRate ? grantedCamera.frameRate.toFixed(1) : "?"} fps
              </div>
            </div>
          )}
        </section>

        {/* Microphone card */}
        <section className={styles.card}>
          <div className={styles.sectionHeader}>
            <h2 className={styles.sectionTitle}>Microphone</h2>
            <div className={styles.actions}>
              {micActive && (
                <button
                  type="button"
                  className={`${styles.btn} ${micMuted ? styles.btnWarn : ""}`}
                  disabled={busy !== null}
                  onClick={() => void run("mic-mute", onToggleMicMute)}
                >
                  {micMuted ? "Unmute" : "Mute"}
                </button>
              )}
              {!micActive ? (
                <button
                  type="button"
                  className={`${styles.btn} ${styles.btnPrimary}`}
                  disabled={!connected || busy !== null}
                  onClick={() => void run("mic", onStartMic)}
                >
                  Start mic
                </button>
              ) : (
                <button
                  type="button"
                  className={`${styles.btn} ${styles.btnDanger}`}
                  disabled={busy !== null}
                  onClick={() => void run("mic", onStopMic)}
                >
                  Stop mic
                </button>
              )}
            </div>
          </div>

          <div className={styles.formRow}>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>Device (switchable while live)</span>
              <select
                className={styles.select}
                value={micSettings.deviceId}
                onChange={(e) => {
                  const deviceId = e.target.value;
                  onMicSettingsChange({ ...micSettings, deviceId });
                  if (micActive) {
                    void run("mic-switch", () => onSwitchMicDevice(deviceId));
                  }
                }}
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

          <div className={styles.formRow}>
            <label className={styles.checkLabel}>
              <input
                type="checkbox"
                checked={micSettings.echoCancellation}
                onChange={(e) => {
                  const next = { ...micSettings, echoCancellation: e.target.checked };
                  onMicSettingsChange(next);
                  if (micActive) void onUpdateMicProcessing(next);
                }}
              />
              Echo cancellation
            </label>
            <label className={styles.checkLabel}>
              <input
                type="checkbox"
                checked={micSettings.noiseSuppression}
                onChange={(e) => {
                  const next = { ...micSettings, noiseSuppression: e.target.checked };
                  onMicSettingsChange(next);
                  if (micActive) void onUpdateMicProcessing(next);
                }}
              />
              Noise suppression
            </label>
            <label className={styles.checkLabel}>
              <input
                type="checkbox"
                checked={micSettings.autoGainControl}
                onChange={(e) => {
                  const next = { ...micSettings, autoGainControl: e.target.checked };
                  onMicSettingsChange(next);
                  if (micActive) void onUpdateMicProcessing(next);
                }}
              />
              Auto gain
            </label>
          </div>

          {grantedMic && (
            <div className={styles.grantedBox}>
              <div>
                <strong>Granted:</strong> {grantedMic.label}{" "}
                {micMuted && <span className={`${styles.badge} ${styles.badgeNo}`}>MUTED</span>}
              </div>
              <div className={styles.muted}>
                EC: {String(grantedMic.echoCancellation ?? "?")} | NS:{" "}
                {String(grantedMic.noiseSuppression ?? "?")} | AGC:{" "}
                {String(grantedMic.autoGainControl ?? "?")}
              </div>
            </div>
          )}
        </section>

        {/* Screen share card */}
        <section className={styles.card}>
          <div className={styles.sectionHeader}>
            <h2 className={styles.sectionTitle}>Screen share</h2>
            <div className={styles.actions}>
              {!screenActive ? (
                <button
                  type="button"
                  className={`${styles.btn} ${styles.btnPrimary}`}
                  disabled={!connected || busy !== null}
                  onClick={() => void run("screen", () => onStartScreen(screenVideoRef.current))}
                >
                  Start screen
                </button>
              ) : (
                <button
                  type="button"
                  className={`${styles.btn} ${styles.btnDanger}`}
                  disabled={busy !== null}
                  onClick={() => void run("screen", onStopScreen)}
                >
                  Stop screen
                </button>
              )}
            </div>
          </div>

          <div className={styles.formRow}>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>Max resolution</span>
              <select
                className={styles.select}
                value={screenSettings.maxResolution}
                disabled={screenActive}
                onChange={(e) =>
                  onScreenSettingsChange({
                    ...screenSettings,
                    maxResolution: e.target.value as ScreenResolutionOption,
                  })
                }
              >
                <option value="1080p">1080p (1920×1080)</option>
                <option value="1440p">1440p (2560×1440)</option>
                <option value="2160p">2160p (3840×2160)</option>
              </select>
            </label>

            <label className={styles.field}>
              <span className={styles.fieldLabel}>Frame rate</span>
              <select
                className={styles.select}
                value={screenSettings.frameRate}
                disabled={screenActive}
                onChange={(e) =>
                  onScreenSettingsChange({
                    ...screenSettings,
                    frameRate: Number(e.target.value) as ScreenFpsOption,
                  })
                }
              >
                <option value={5}>5 fps</option>
                <option value={15}>15 fps</option>
                <option value={30}>30 fps</option>
              </select>
            </label>

            <label className={styles.field}>
              <span className={styles.fieldLabel}>Content hint</span>
              <select
                className={styles.select}
                value={screenSettings.contentHint}
                disabled={screenActive}
                onChange={(e) =>
                  onScreenSettingsChange({
                    ...screenSettings,
                    contentHint: e.target.value as ScreenContentHint,
                  })
                }
              >
                <option value="detail">detail</option>
                <option value="motion">motion</option>
              </select>
            </label>
          </div>

          <div className={styles.formRow}>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>Codec</span>
              <select
                className={styles.select}
                value={screenSettings.codec}
                disabled={screenActive}
                onChange={(e) =>
                  onScreenSettingsChange({
                    ...screenSettings,
                    codec: e.target.value as HostVideoCodec,
                  })
                }
              >
                {supportedCodecs.map((c) => (
                  <option key={c} value={c}>
                    {c.toUpperCase()}
                  </option>
                ))}
              </select>
            </label>

            <label className={styles.field}>
              <span className={styles.fieldLabel}>Max bitrate</span>
              <select
                className={styles.select}
                value={screenSettings.maxBitrateMbps}
                disabled={screenActive}
                onChange={(e) =>
                  onScreenSettingsChange({
                    ...screenSettings,
                    maxBitrateMbps: Number(e.target.value) as ScreenBitrateMbps,
                  })
                }
              >
                <option value={2}>2 Mbps</option>
                <option value={4}>4 Mbps</option>
                <option value={8}>8 Mbps</option>
                <option value={12}>12 Mbps</option>
              </select>
            </label>
          </div>

          <div className={styles.formRow}>
            <label className={styles.checkLabel}>
              <input
                type="checkbox"
                checked={screenSettings.askAudio}
                disabled={screenActive}
                onChange={(e) =>
                  onScreenSettingsChange({ ...screenSettings, askAudio: e.target.checked })
                }
              />
              Ask for audio (systemAudio: include, suppressLocalAudioPlayback: false)
            </label>
          </div>

          {grantedScreen && (
            <div className={styles.grantedBox}>
              <div>
                <strong>Granted surface:</strong> {grantedScreen.displaySurface} |{" "}
                <strong>Real size:</strong> {grantedScreen.width ?? "?"}×{grantedScreen.height ?? "?"} @{" "}
                {grantedScreen.frameRate ? grantedScreen.frameRate.toFixed(1) : "?"} fps
              </div>
              <div>
                <strong>Audio track returned:</strong>{" "}
                <span className={`${styles.badge} ${grantedScreen.hasAudio ? styles.badgeYes : styles.badgeNo}`}>
                  {grantedScreen.hasAudio ? "YES" : "NO"}
                </span>{" "}
                {grantedScreen.audioLabel && <span className={styles.muted}>({grantedScreen.audioLabel})</span>}
                {grantedScreen.fallbackUsed && <span className={styles.muted}> [fallback audio: true]</span>}
              </div>
              <div className={styles.muted}>Video label: {grantedScreen.videoLabel}</div>
            </div>
          )}
        </section>
      </div>

      {/* Delay clock controls */}
      <section className={styles.section}>
        <div className={styles.sectionHeader}>
          <h2 className={styles.sectionTitle}>Delay clocks</h2>
          <div className={styles.actions}>
            {!clockActive ? (
              <button
                type="button"
                className={`${styles.btn} ${styles.btnPrimary}`}
                disabled={!connected || busy !== null}
                onClick={() => void run("clock", onStartClock)}
              >
                Start coded clock track (320×180)
              </button>
            ) : (
              <button
                type="button"
                className={`${styles.btn} ${styles.btnDanger}`}
                disabled={busy !== null}
                onClick={() => void run("clock", onStopClock)}
              >
                Stop coded clock track
              </button>
            )}
            <button
              type="button"
              className={styles.btn}
              onClick={() => setShowBigClock((prev) => !prev)}
            >
              {showBigClock ? "Hide big visible clock" : "Show big visible clock"}
            </button>
          </div>
        </div>
        <div className={styles.muted}>
          Method (a): publishes a 320×180 canvas track named <code>clock</code> carrying 40-bit timestamps and answers
          watch clock pings automatically. Method (b): toggles a large HH:MM:SS.mmm clock above for side-by-side photos.
        </div>
      </section>

      {/* Local muted previews */}
      <section className={styles.section}>
        <div className={styles.sectionHeader}>
          <h2 className={styles.sectionTitle}>Local preview (muted)</h2>
        </div>
        <div className={styles.grid2}>
          <div className={styles.videoBox}>
            <div className={styles.videoHeader}>
              <span>Camera preview</span>
              <span>{cameraActive ? "LIVE" : "stopped"}</span>
            </div>
            <video ref={cameraVideoRef} className={styles.videoEl} muted autoPlay playsInline />
          </div>
          <div className={styles.videoBox}>
            <div className={styles.videoHeader}>
              <span>Screen preview</span>
              <span>{screenActive ? "LIVE" : "stopped"}</span>
            </div>
            <video ref={screenVideoRef} className={styles.videoEl} muted autoPlay playsInline />
          </div>
        </div>
      </section>

      {/* Outbound WebRTC stats */}
      <section className={styles.section}>
        <div className={styles.sectionHeader}>
          <h2 className={styles.sectionTitle}>Outbound stats (1 s)</h2>
        </div>

        <div className={styles.kpiStrip}>
          <div className={styles.kpi}>
            <span className={styles.kpiLabel}>Total upload</span>
            <span className={styles.kpiValue}>
              {outboundStats ? `${outboundStats.totalUploadMbps.toFixed(2)} Mbps` : "—"}
            </span>
          </div>
          <div className={styles.kpi}>
            <span className={styles.kpiLabel}>Available outgoing bitrate</span>
            <span className={styles.kpiValue}>
              {outboundStats ? fmtBps(outboundStats.availableOutgoingBitrateBps) : "—"}
            </span>
          </div>
          <div className={styles.kpi}>
            <span className={styles.kpiLabel}>Connection RTT</span>
            <span className={styles.kpiValue}>
              {outboundStats?.connectionRttMs != null ? `${outboundStats.connectionRttMs.toFixed(1)} ms` : "—"}
            </span>
          </div>
        </div>

        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Track</th>
                <th>Codec</th>
                <th>Encoder</th>
                <th>Sent res / fps</th>
                <th>Bitrate</th>
                <th>Quality limit</th>
                <th>Encode ms/f</th>
                <th>NACK / PLI</th>
                <th>Retrans</th>
                <th>RTT</th>
              </tr>
            </thead>
            <tbody>
              {!outboundStats?.tracks.length ? (
                <tr>
                  <td colSpan={10} className={styles.muted}>
                    No published tracks yet.
                  </td>
                </tr>
              ) : (
                outboundStats.tracks.map((t) => (
                  <tr key={t.key}>
                    <td>
                      {t.source}/{t.trackName}
                      {t.rid ? ` [${t.rid}]` : ""}
                    </td>
                    <td>{t.codec ?? "—"}</td>
                    <td>{t.encoderImplementation ?? "—"}</td>
                    <td>
                      {t.kind === "video"
                        ? `${t.width ?? "?"}×${t.height ?? "?"} @ ${t.fps != null ? t.fps.toFixed(1) : "?"}`
                        : "audio"}
                    </td>
                    <td>{fmtBps(t.bitrateBps)}</td>
                    <td>{t.qualityLimitationReason ?? "—"}</td>
                    <td>{t.avgEncodeMs != null ? `${t.avgEncodeMs.toFixed(2)} ms` : "—"}</td>
                    <td>
                      {t.nackCount ?? "—"} / {t.pliCount ?? "—"}
                    </td>
                    <td>{t.retransmittedPacketsSent ?? "—"}</td>
                    <td>{t.rttMs != null ? `${t.rttMs.toFixed(1)} ms` : "—"}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
