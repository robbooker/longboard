"use client";

import { useEffect, useRef, useState } from "react";
import {
  HOST_TEST_CLOCK_TRACK_NAME,
  HOST_TEST_FRAME_GAP_MS,
  formatWallClockMs,
  type WindowStats,
} from "@/lib/hostTest";
import { decodeClockFromVideo } from "./clockCanvas";
import type { HostTestSession } from "./hostTestLiveKit";
import styles from "./HostTest.module.css";
import type {
  ClockSyncStatus,
  ConnectionUiState,
  InboundStatsSnapshot,
  RemoteTrackEntry,
} from "./types";

type VideoWithRvfc = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number, meta: unknown) => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

type RemoteVideoTileProps = {
  track: RemoteTrackEntry;
  session: HostTestSession;
  onDecodedClockFrame?: (senderFrameMs: number, watchNowMs: number) => void;
  onFrameGap: (event: "video_gap_start" | "video_gap_end", detail: string) => void;
};

function RemoteVideoTile({ track, session, onDecodedClockFrame, onFrameGap }: RemoteVideoTileProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [stalledMs, setStalledMs] = useState<number | null>(null);
  const isClock = track.name === HOST_TEST_CLOCK_TRACK_NAME;

  const clockCbRef = useRef(onDecodedClockFrame);
  clockCbRef.current = onDecodedClockFrame;
  const gapCbRef = useRef(onFrameGap);
  gapCbRef.current = onFrameGap;

  useEffect(() => {
    const el = videoRef.current as VideoWithRvfc | null;
    if (!el) return;
    session.attachRemoteTrack(track.sid, el);

    const scratchCanvas = isClock ? document.createElement("canvas") : null;
    const scratchCtx = scratchCanvas ? scratchCanvas.getContext("2d", { willReadFrequently: true }) : null;
    const label = `${track.source}/${track.name} [${track.sid}]`;

    let lastFramePerf: number | null = null;
    let gapStartPerf: number | null = null;
    let rvfcHandle: number | null = null;
    let cancelled = false;

    const recordFrame = () => {
      const nowPerf = performance.now();
      if (gapStartPerf !== null) {
        const len = Math.round(nowPerf - gapStartPerf);
        gapStartPerf = null;
        setStalledMs(null);
        gapCbRef.current("video_gap_end", `${label} resumed after ${len} ms`);
      }
      lastFramePerf = nowPerf;

      if (isClock && scratchCanvas && scratchCtx && clockCbRef.current) {
        const decoded = decodeClockFromVideo(el, scratchCanvas, scratchCtx);
        if (decoded !== null) {
          clockCbRef.current(decoded, Date.now());
        }
      }
    };

    const scheduleRvfc = () => {
      if (cancelled || typeof el.requestVideoFrameCallback !== "function") return;
      rvfcHandle = el.requestVideoFrameCallback(() => {
        if (cancelled) return;
        recordFrame();
        scheduleRvfc();
      });
    };

    if (typeof el.requestVideoFrameCallback === "function") {
      scheduleRvfc();
    }

    // Watchdog checks every 100ms for >500ms frame gaps (also fallback clock decode if no rVFC).
    const intervalId = setInterval(() => {
      if (cancelled) return;
      if (typeof el.requestVideoFrameCallback !== "function" && el.readyState >= 2 && !el.paused) {
        recordFrame();
      }
      if (lastFramePerf !== null) {
        const since = performance.now() - lastFramePerf;
        if (since > HOST_TEST_FRAME_GAP_MS) {
          if (gapStartPerf === null) {
            gapStartPerf = lastFramePerf;
            gapCbRef.current(
              "video_gap_start",
              `${label} no new frame for ${Math.round(since)} ms`,
            );
          }
          setStalledMs(Math.round(since));
        }
      }
    }, 100);

    return () => {
      cancelled = true;
      clearInterval(intervalId);
      if (rvfcHandle !== null && typeof el.cancelVideoFrameCallback === "function") {
        el.cancelVideoFrameCallback(rvfcHandle);
      }
      if (gapStartPerf !== null) {
        const len = Math.round(performance.now() - gapStartPerf);
        gapCbRef.current("video_gap_end", `${label} ended after ${len} ms gap (track removed)`);
      }
      session.detachRemoteTrack(track.sid, el);
    };
  }, [session, track.sid, track.name, track.source, isClock]);

  return (
    <div className={styles.videoBox}>
      <div className={styles.videoHeader}>
        <span>
          {track.source} / {track.name}
          {track.isMuted ? " (muted)" : ""}
        </span>
        {stalledMs !== null ? (
          <span className={styles.stallBanner}>STALLED {stalledMs} ms</span>
        ) : (
          <span className={styles.muted}>{track.participantIdentity}</span>
        )}
      </div>
      <video ref={videoRef} className={styles.videoEl} muted autoPlay playsInline />
    </div>
  );
}

function RemoteAudioElement({ track, session }: { track: RemoteTrackEntry; session: HostTestSession }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    session.attachRemoteTrack(track.sid, el);
    return () => {
      session.detachRemoteTrack(track.sid, el);
    };
  }, [session, track.sid]);
  return <audio ref={audioRef} autoPlay />;
}

function fmtBps(bps: number | null): string {
  if (bps === null) return "—";
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(2)} Mbps`;
  return `${Math.round(bps / 1_000)} kbps`;
}

type Props = {
  connectionState: ConnectionUiState;
  session: HostTestSession | null;
  audioPlaybackBlocked: boolean;
  onStartAudio: () => Promise<void>;
  remoteTracks: RemoteTrackEntry[];
  inboundStats: InboundStatsSnapshot | null;
  clockSync: ClockSyncStatus;
  delaySummary: WindowStats | null;
  lastDecodedSenderMs: number | null;
  onDecodedClockFrame: (senderFrameMs: number, watchNowMs: number) => void;
  onSyncClockNow: () => Promise<void>;
  onFrameGap: (event: "video_gap_start" | "video_gap_end", detail: string) => void;
};

export default function WatchView({
  connectionState,
  session,
  audioPlaybackBlocked,
  onStartAudio,
  remoteTracks,
  inboundStats,
  clockSync,
  delaySummary,
  lastDecodedSenderMs,
  onDecodedClockFrame,
  onSyncClockNow,
  onFrameGap,
}: Props) {
  const videoTracks = remoteTracks.filter((t) => t.kind === "video");
  const audioTracks = remoteTracks.filter((t) => t.kind === "audio");

  const hasCamera = remoteTracks.some((t) => t.source === "camera" && t.kind === "video");
  const hasMic = remoteTracks.some((t) => t.source === "microphone" && t.kind === "audio");
  const hasScreenVideo = remoteTracks.some((t) => t.source === "screen_share" && t.kind === "video");
  const hasScreenAudio = remoteTracks.some((t) => t.source === "screen_share_audio" && t.kind === "audio");
  const hasClock = remoteTracks.some((t) => t.name === HOST_TEST_CLOCK_TRACK_NAME && t.kind === "video");

  return (
    <>
      {audioPlaybackBlocked && connectionState === "connected" && (
        <div className={styles.errorBanner}>
          <span>Browser blocked audio autoplay.</span>
          <button
            type="button"
            className={`${styles.btn} ${styles.btnWarn}`}
            onClick={() => void onStartAudio()}
          >
            Turn sound on
          </button>
        </div>
      )}

      {/* Hidden audio elements for every incoming audio track */}
      {session &&
        audioTracks.map((t) => <RemoteAudioElement key={t.sid} track={t} session={session} />)}

      {/* Delay clock (Method A) */}
      <section className={styles.section}>
        <div className={styles.sectionHeader}>
          <h2 className={styles.sectionTitle}>Delay clock (method a — last 30 s)</h2>
          <button
            type="button"
            className={styles.btn}
            disabled={connectionState !== "connected"}
            onClick={() => void onSyncClockNow()}
          >
            Sync clock now
          </button>
        </div>

        <div className={styles.kpiStrip}>
          <div className={styles.kpi}>
            <span className={styles.kpiLabel}>Delay now</span>
            <span className={styles.kpiValue}>
              {delaySummary ? `${Math.round(delaySummary.current)} ms` : "—"}
            </span>
          </div>
          <div className={styles.kpi}>
            <span className={styles.kpiLabel}>Median (30 s)</span>
            <span className={styles.kpiValue}>
              {delaySummary ? `${Math.round(delaySummary.median)} ms` : "—"}
            </span>
          </div>
          <div className={styles.kpi}>
            <span className={styles.kpiLabel}>Min / Max (30 s)</span>
            <span className={styles.kpiValue}>
              {delaySummary
                ? `${Math.round(delaySummary.min)} / ${Math.round(delaySummary.max)} ms`
                : "—"}
            </span>
          </div>
          <div className={styles.kpi}>
            <span className={styles.kpiLabel}>Clock sync RTT (margin)</span>
            <span className={styles.kpiValue}>
              {clockSync.best
                ? `${clockSync.best.rttMs.toFixed(1)} ms (±${(clockSync.best.rttMs / 2).toFixed(1)})`
                : "—"}
            </span>
          </div>
          <div className={styles.kpi}>
            <span className={styles.kpiLabel}>Clock offset (send−watch)</span>
            <span className={styles.kpiValue}>
              {clockSync.best ? `${clockSync.best.offsetMs.toFixed(1)} ms` : "—"}
            </span>
          </div>
        </div>
        <div className={styles.muted}>
          Replies in last burst: {clockSync.repliesInLastBurst}/{clockSync.burstAttempts}
          {lastDecodedSenderMs != null && (
            <> | Last decoded sender clock: {formatWallClockMs(lastDecodedSenderMs)}</>
          )}
          {delaySummary && <> | Samples in window: {delaySummary.count}</>}
        </div>
      </section>

      {/* Incoming tracks inventory */}
      <section className={styles.section}>
        <div className={styles.sectionHeader}>
          <h2 className={styles.sectionTitle}>Received tracks</h2>
        </div>

        <div className={styles.trackPills}>
          <span className={styles.trackPill}>
            Camera:{" "}
            <span className={`${styles.badge} ${hasCamera ? styles.badgeYes : styles.badgeNo}`}>
              {hasCamera ? "YES" : "NO"}
            </span>
          </span>
          <span className={styles.trackPill}>
            Mic:{" "}
            <span className={`${styles.badge} ${hasMic ? styles.badgeYes : styles.badgeNo}`}>
              {hasMic ? "YES" : "NO"}
            </span>
          </span>
          <span className={styles.trackPill}>
            Screen video:{" "}
            <span className={`${styles.badge} ${hasScreenVideo ? styles.badgeYes : styles.badgeNo}`}>
              {hasScreenVideo ? "YES" : "NO"}
            </span>
          </span>
          <span className={styles.trackPill}>
            Screen sound arriving:{" "}
            <span className={`${styles.badge} ${hasScreenAudio ? styles.badgeYes : styles.badgeNo}`}>
              {hasScreenAudio ? "YES" : "NO"}
            </span>
          </span>
          <span className={styles.trackPill}>
            Clock track:{" "}
            <span className={`${styles.badge} ${hasClock ? styles.badgeYes : styles.badgeNo}`}>
              {hasClock ? "YES" : "NO"}
            </span>
          </span>
        </div>

        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Source</th>
                <th>Kind</th>
                <th>Name</th>
                <th>Participant</th>
                <th>Muted</th>
                <th>SID</th>
              </tr>
            </thead>
            <tbody>
              {!remoteTracks.length ? (
                <tr>
                  <td colSpan={6} className={styles.muted}>
                    No incoming tracks subscribed yet.
                  </td>
                </tr>
              ) : (
                remoteTracks.map((t) => (
                  <tr key={t.sid}>
                    <td>{t.source}</td>
                    <td>{t.kind}</td>
                    <td>{t.name}</td>
                    <td>{t.participantIdentity}</td>
                    <td>{t.isMuted ? "yes" : "no"}</td>
                    <td className={styles.muted}>{t.sid}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Incoming videos */}
      <section className={styles.section}>
        <div className={styles.sectionHeader}>
          <h2 className={styles.sectionTitle}>Incoming video</h2>
        </div>
        {!session || !videoTracks.length ? (
          <div className={styles.muted}>Waiting for incoming video tracks…</div>
        ) : (
          <div className={styles.grid2}>
            {videoTracks.map((t) => (
              <RemoteVideoTile
                key={t.sid}
                track={t}
                session={session}
                onDecodedClockFrame={
                  t.name === HOST_TEST_CLOCK_TRACK_NAME ? onDecodedClockFrame : undefined
                }
                onFrameGap={onFrameGap}
              />
            ))}
          </div>
        )}
      </section>

      {/* Inbound stats */}
      <section className={styles.section}>
        <div className={styles.sectionHeader}>
          <h2 className={styles.sectionTitle}>Inbound stats (1 s)</h2>
        </div>
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Track</th>
                <th>Codec</th>
                <th>Decoder</th>
                <th>Res / fps</th>
                <th>Bitrate</th>
                <th>Pkts lost</th>
                <th>Jitter buf</th>
                <th>Dropped</th>
                <th>Freezes (s)</th>
              </tr>
            </thead>
            <tbody>
              {!inboundStats?.tracks.length ? (
                <tr>
                  <td colSpan={9} className={styles.muted}>
                    No inbound stats yet.
                  </td>
                </tr>
              ) : (
                inboundStats.tracks.map((t) => (
                  <tr key={t.key}>
                    <td>
                      {t.source}/{t.trackName} ({t.kind})
                    </td>
                    <td>{t.codec ?? "—"}</td>
                    <td>{t.decoderImplementation ?? "—"}</td>
                    <td>
                      {t.kind === "video"
                        ? `${t.width ?? "?"}×${t.height ?? "?"} @ ${t.fps != null ? t.fps.toFixed(1) : "?"}`
                        : "audio"}
                    </td>
                    <td>{fmtBps(t.bitrateBps)}</td>
                    <td>{t.packetsLost ?? "—"}</td>
                    <td>
                      {t.jitterBufferDelayMs != null ? `${t.jitterBufferDelayMs.toFixed(1)} ms` : "—"}
                    </td>
                    <td>{t.framesDropped ?? "—"}</td>
                    <td>
                      {t.freezeCount ?? "—"} (
                      {t.totalFreezesDurationSec != null ? t.totalFreezesDurationSec.toFixed(2) : "—"}
                      s)
                    </td>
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
