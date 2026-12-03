// Lazily imported only when the owner clicks Connect on /chat/host-test.
// Keeping livekit-client isolated here ensures it is never bundled into any other page.
import {
  DisconnectReason,
  LocalAudioTrack,
  LocalVideoTrack,
  Room,
  RoomEvent,
  Track,
  createLocalAudioTrack,
  createLocalVideoTrack,
  type LocalTrackPublication,
  type Participant,
  type RemoteParticipant,
  type RemoteTrack,
  type RemoteTrackPublication,
  type TrackPublication,
} from "livekit-client";
import {
  HOST_TEST_CLOCK_CANVAS_HEIGHT,
  HOST_TEST_CLOCK_CANVAS_WIDTH,
  HOST_TEST_CLOCK_TOPIC,
  HOST_TEST_CLOCK_TRACK_NAME,
  HOST_TEST_SEND_IDENTITY,
  computeClockSample,
  parseClockMessage,
  pickBestClockSync,
  type ClockSyncSample,
  type HostTestRole,
} from "@/lib/hostTest";
import { drawClockFrame } from "./clockCanvas";
import {
  parseConnectionStats,
  parseInboundTrackStats,
  parseOutboundTrackStats,
  type PrevInboundSample,
  type PrevOutboundSample,
} from "./webrtcStats";
import type {
  CameraResolutionOption,
  CameraSettings,
  ClockSyncStatus,
  ConnectionUiState,
  GrantedScreenInfo,
  GrantedTrackInfo,
  InboundStatsSnapshot,
  MicSettings,
  OutboundStatsSnapshot,
  RemoteTrackEntry,
  ScreenResolutionOption,
  ScreenSettings,
} from "./types";

const CAMERA_DIMENSIONS: Record<CameraResolutionOption, { width: number; height: number; maxBitrate: number }> = {
  "720p": { width: 1280, height: 720, maxBitrate: 1_700_000 },
  "1080p": { width: 1920, height: 1080, maxBitrate: 3_000_000 },
};

const SCREEN_DIMENSIONS: Record<ScreenResolutionOption, { width: number; height: number }> = {
  "1080p": { width: 1920, height: 1080 },
  "1440p": { width: 2560, height: 1440 },
  "2160p": { width: 3840, height: 2160 },
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function disconnectReasonName(reason: DisconnectReason | undefined): string {
  if (reason === undefined) return "unknown";
  const name = DisconnectReason[reason];
  return typeof name === "string" ? name : String(reason);
}

function trackLabel(pub: TrackPublication, participant?: Participant): string {
  const who = participant?.identity ? `${participant.identity} ` : "";
  return `${who}${pub.source}/${pub.kind}${pub.trackName ? ` (${pub.trackName})` : ""} [${pub.trackSid}]`;
}

export type HostTestSessionCallbacks = {
  onConnectionState: (state: ConnectionUiState) => void;
  onLog: (event: string, detail: string) => void;
  onRemoteTracksChanged: (tracks: RemoteTrackEntry[]) => void;
  onAudioPlaybackBlocked: (blocked: boolean) => void;
  onClockSync: (status: ClockSyncStatus) => void;
  onCameraEnded: () => void;
  onMicEnded: () => void;
  onScreenEnded: () => void;
  onDevicesChanged: () => void;
};

export type HostTestSession = {
  disconnect: () => Promise<void>;
  // Send controls
  startCamera: (settings: CameraSettings, previewEl: HTMLVideoElement | null) => Promise<GrantedTrackInfo>;
  stopCamera: () => Promise<void>;
  switchCameraDevice: (settings: CameraSettings, previewEl: HTMLVideoElement | null) => Promise<GrantedTrackInfo | null>;
  attachCameraPreview: (el: HTMLVideoElement | null) => void;
  startMic: (settings: MicSettings) => Promise<GrantedTrackInfo>;
  stopMic: () => Promise<void>;
  setMicMuted: (muted: boolean) => Promise<boolean>;
  switchMicDevice: (settings: MicSettings) => Promise<GrantedTrackInfo | null>;
  updateMicProcessing: (settings: MicSettings) => Promise<GrantedTrackInfo | null>;
  startScreen: (settings: ScreenSettings, previewEl: HTMLVideoElement | null) => Promise<GrantedScreenInfo>;
  stopScreen: () => Promise<void>;
  attachScreenPreview: (el: HTMLVideoElement | null) => void;
  startClockTrack: () => Promise<void>;
  stopClockTrack: () => Promise<void>;
  // Watch controls
  startAudio: () => Promise<void>;
  attachRemoteTrack: (sid: string, el: HTMLMediaElement) => boolean;
  detachRemoteTrack: (sid: string, el: HTMLMediaElement) => void;
  runClockSyncBurst: () => Promise<void>;
  // Stats
  collectOutboundStats: () => Promise<OutboundStatsSnapshot>;
  collectInboundStats: () => Promise<InboundStatsSnapshot>;
};

export async function connectHostTestSession(opts: {
  url: string;
  token: string;
  role: HostTestRole;
  callbacks: HostTestSessionCallbacks;
}): Promise<HostTestSession> {
  const { url, token, role, callbacks } = opts;

  // adaptiveStream: false & dynacast: false so measurements reflect actual published/received layers
  // without silent pausing or downscaling of the clock track or test feeds.
  const room = new Room({
    adaptiveStream: false,
    dynacast: false,
    disconnectOnPageLeave: true,
  });

  let cameraTrack: LocalVideoTrack | null = null;
  let cameraPreviewEl: HTMLVideoElement | null = null;
  let micTrack: LocalAudioTrack | null = null;
  let screenVideoTrack: LocalVideoTrack | null = null;
  let screenAudioTrack: LocalAudioTrack | null = null;
  let screenPreviewEl: HTMLVideoElement | null = null;
  let clockTrack: LocalVideoTrack | null = null;
  // The clock is redrawn on ticks from a worker, not requestAnimationFrame: a page stops getting
  // animation frames (and its timers slow to one a second) when its window is covered or on another
  // workspace, which is exactly when the owner is looking at the charts being shared.
  let clockTicker: Worker | null = null;

  const remoteTracks = new Map<string, RemoteTrack>();
  const prevOutbound = new Map<string, PrevOutboundSample>();
  const prevInbound = new Map<string, PrevInboundSample>();

  // Clock sync state (watch mode)
  let pingSeq = 0;
  let activeBurstSamples: ClockSyncSample[] | null = null;
  let syncIntervalId: ReturnType<typeof setInterval> | null = null;
  let syncInitialTimeoutId: ReturnType<typeof setTimeout> | null = null;

  const emitRemoteTracks = () => {
    const entries: RemoteTrackEntry[] = [];
    for (const participant of room.remoteParticipants.values()) {
      for (const pub of participant.trackPublications.values()) {
        if (!pub.track) continue;
        const kind = pub.kind === Track.Kind.Video ? "video" : pub.kind === Track.Kind.Audio ? "audio" : null;
        if (!kind) continue;
        entries.push({
          sid: pub.trackSid,
          name: pub.trackName || pub.source,
          source: pub.source,
          kind,
          participantIdentity: participant.identity,
          isMuted: pub.isMuted,
        });
      }
    }
    callbacks.onRemoteTracksChanged(entries);
  };

  room
    .on(RoomEvent.Connected, () => {
      callbacks.onConnectionState("connected");
      callbacks.onLog("connected", `Joined room as ${room.localParticipant.identity}`);
    })
    .on(RoomEvent.Reconnecting, () => {
      callbacks.onConnectionState("reconnecting");
      callbacks.onLog("reconnecting", "Connection interrupted; attempting reconnect");
    })
    .on(RoomEvent.SignalReconnecting, () => {
      callbacks.onLog("signal_reconnecting", "Signal websocket reconnecting");
    })
    .on(RoomEvent.Reconnected, () => {
      callbacks.onConnectionState("connected");
      callbacks.onLog("reconnected", "Reconnected to room");
      emitRemoteTracks();
    })
    .on(RoomEvent.Disconnected, (reason) => {
      callbacks.onConnectionState("disconnected");
      callbacks.onLog("disconnected", `reason=${disconnectReasonName(reason)}`);
      remoteTracks.clear();
      callbacks.onRemoteTracksChanged([]);
      if (syncIntervalId) {
        clearInterval(syncIntervalId);
        syncIntervalId = null;
      }
      if (syncInitialTimeoutId) {
        clearTimeout(syncInitialTimeoutId);
        syncInitialTimeoutId = null;
      }
    })
    .on(RoomEvent.ParticipantConnected, (p: RemoteParticipant) => {
      callbacks.onLog("participant_connected", p.identity);
      if (role === "watch" && p.identity === HOST_TEST_SEND_IDENTITY) {
        setTimeout(() => void runClockSyncBurst(), 400);
      }
    })
    .on(RoomEvent.ParticipantDisconnected, (p: RemoteParticipant) => {
      callbacks.onLog("participant_disconnected", p.identity);
      emitRemoteTracks();
    })
    .on(RoomEvent.LocalTrackPublished, (pub: LocalTrackPublication) => {
      callbacks.onLog("local_track_published", trackLabel(pub));
    })
    .on(RoomEvent.LocalTrackUnpublished, (pub: LocalTrackPublication) => {
      callbacks.onLog("local_track_unpublished", trackLabel(pub));
    })
    .on(RoomEvent.TrackPublished, (pub: RemoteTrackPublication, p: RemoteParticipant) => {
      callbacks.onLog("track_published", trackLabel(pub, p));
    })
    .on(RoomEvent.TrackUnpublished, (pub: RemoteTrackPublication, p: RemoteParticipant) => {
      callbacks.onLog("track_unpublished", trackLabel(pub, p));
      emitRemoteTracks();
    })
    .on(RoomEvent.TrackSubscribed, (track: RemoteTrack, pub: RemoteTrackPublication, p: RemoteParticipant) => {
      remoteTracks.set(pub.trackSid, track);
      callbacks.onLog("track_subscribed", trackLabel(pub, p));
      emitRemoteTracks();
    })
    .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack, pub: RemoteTrackPublication, p: RemoteParticipant) => {
      remoteTracks.delete(pub.trackSid);
      track.detach();
      callbacks.onLog("track_unsubscribed", trackLabel(pub, p));
      emitRemoteTracks();
    })
    .on(RoomEvent.TrackMuted, (pub: TrackPublication, p: Participant) => {
      callbacks.onLog("track_muted", trackLabel(pub, p));
      emitRemoteTracks();
    })
    .on(RoomEvent.TrackUnmuted, (pub: TrackPublication, p: Participant) => {
      callbacks.onLog("track_unmuted", trackLabel(pub, p));
      emitRemoteTracks();
    })
    .on(RoomEvent.AudioPlaybackStatusChanged, () => {
      const blocked = !room.canPlaybackAudio;
      callbacks.onAudioPlaybackBlocked(blocked);
      callbacks.onLog("audio_playback_changed", blocked ? "autoplay blocked" : "playback allowed");
    })
    .on(RoomEvent.MediaDevicesChanged, () => {
      callbacks.onLog("media_devices_changed", "Browser reported media device list change");
      callbacks.onDevicesChanged();
    })
    .on(RoomEvent.ActiveDeviceChanged, (kind: MediaDeviceKind, deviceId: string) => {
      callbacks.onLog("active_device_changed", `${kind} -> ${deviceId || "default"}`);
    })
    .on(RoomEvent.DataReceived, (payload: Uint8Array, participant?: RemoteParticipant, _kind?: unknown, topic?: string) => {
      if (topic !== HOST_TEST_CLOCK_TOPIC) return;
      const msg = parseClockMessage(decoder.decode(payload));
      if (!msg) return;

      if (msg.type === "ping" && role === "send") {
        const pong = JSON.stringify({ type: "pong", id: msg.id, t0: msg.t0, t1: Date.now() });
        void room.localParticipant
          .publishData(encoder.encode(pong), {
            reliable: false,
            topic: HOST_TEST_CLOCK_TOPIC,
            ...(participant ? { destinationIdentities: [participant.identity] } : {}),
          })
          .catch(() => undefined);
      } else if (msg.type === "pong" && role === "watch") {
        const sample = computeClockSample(msg.t0, msg.t1, Date.now());
        if (sample && activeBurstSamples) {
          activeBurstSamples.push(sample);
        }
      }
    });

  const stopScreenInternal = async (fromEndedEvent: boolean) => {
    const vTrack = screenVideoTrack;
    const aTrack = screenAudioTrack;
    screenVideoTrack = null;
    screenAudioTrack = null;
    if (vTrack) {
      if (screenPreviewEl) vTrack.detach(screenPreviewEl);
      try {
        await room.localParticipant.unpublishTrack(vTrack, true);
      } catch {
        vTrack.stop();
      }
    }
    if (aTrack) {
      try {
        await room.localParticipant.unpublishTrack(aTrack, true);
      } catch {
        aTrack.stop();
      }
    }
    if (fromEndedEvent) callbacks.onScreenEnded();
  };

  const stopCameraInternal = async (fromEndedEvent: boolean) => {
    const track = cameraTrack;
    cameraTrack = null;
    if (track) {
      if (cameraPreviewEl) track.detach(cameraPreviewEl);
      try {
        await room.localParticipant.unpublishTrack(track, true);
      } catch {
        track.stop();
      }
    }
    if (fromEndedEvent) callbacks.onCameraEnded();
  };

  const stopMicInternal = async (fromEndedEvent: boolean) => {
    const track = micTrack;
    micTrack = null;
    if (track) {
      try {
        await room.localParticipant.unpublishTrack(track, true);
      } catch {
        track.stop();
      }
    }
    if (fromEndedEvent) callbacks.onMicEnded();
  };

  const stopClockTrackInternal = async () => {
    if (clockTicker) {
      clockTicker.terminate();
      clockTicker = null;
    }
    const track = clockTrack;
    clockTrack = null;
    if (track) {
      try {
        await room.localParticipant.unpublishTrack(track, true);
      } catch {
        track.stop();
      }
    }
  };

  const runClockSyncBurst = async () => {
    if (role !== "watch" || room.state !== "connected") return;
    const burstCount = 10;
    const samples: ClockSyncSample[] = [];
    activeBurstSamples = samples;

    for (let i = 0; i < burstCount; i++) {
      if (room.state !== "connected") break;
      const msg = JSON.stringify({ type: "ping", id: ++pingSeq, t0: Date.now() });
      try {
        await room.localParticipant.publishData(encoder.encode(msg), {
          reliable: false,
          topic: HOST_TEST_CLOCK_TOPIC,
        });
      } catch {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 90));
    }

    // Wait briefly for trailing pongs.
    await new Promise((resolve) => setTimeout(resolve, 250));
    if (activeBurstSamples === samples) activeBurstSamples = null;

    const best = pickBestClockSync(samples);
    const status: ClockSyncStatus = {
      lastSyncAtMs: Date.now(),
      best,
      repliesInLastBurst: samples.length,
      burstAttempts: burstCount,
    };
    callbacks.onClockSync(status);
    if (best) {
      callbacks.onLog(
        "clock_sync",
        `offset=${best.offsetMs.toFixed(1)}ms rtt=${best.rttMs.toFixed(1)}ms (${samples.length}/${burstCount} replies)`,
      );
    } else {
      callbacks.onLog("clock_sync_miss", `0/${burstCount} pong replies received`);
    }
  };

  callbacks.onConnectionState("connecting");
  callbacks.onLog("connecting", `Connecting to ${url} as ${role}`);
  try {
    await room.connect(url, token, { autoSubscribe: true });
  } catch (err) {
    callbacks.onConnectionState("disconnected");
    void room.disconnect();
    throw err;
  }

  callbacks.onConnectionState("connected");
  callbacks.onAudioPlaybackBlocked(!room.canPlaybackAudio);
  emitRemoteTracks();

  if (role === "watch") {
    syncInitialTimeoutId = setTimeout(() => {
      void runClockSyncBurst();
    }, 600);
    syncIntervalId = setInterval(() => {
      void runClockSyncBurst();
    }, 30_000);
  }

  return {
    disconnect: async () => {
      if (syncIntervalId) {
        clearInterval(syncIntervalId);
        syncIntervalId = null;
      }
      if (syncInitialTimeoutId) {
        clearTimeout(syncInitialTimeoutId);
        syncInitialTimeoutId = null;
      }
      await stopClockTrackInternal();
      await stopCameraInternal(false);
      await stopMicInternal(false);
      await stopScreenInternal(false);
      await room.disconnect(true);
    },

    startCamera: async (settings, previewEl) => {
      await stopCameraInternal(false);
      const dim = CAMERA_DIMENSIONS[settings.resolution];
      const track = await createLocalVideoTrack({
        deviceId: settings.deviceId || undefined,
        resolution: { width: dim.width, height: dim.height, frameRate: settings.frameRate },
        frameRate: settings.frameRate,
      });
      cameraTrack = track;
      cameraPreviewEl = previewEl;
      if (previewEl) track.attach(previewEl);

      track.mediaStreamTrack.addEventListener("ended", () => {
        if (cameraTrack === track) {
          callbacks.onLog("track_ended", `camera (${track.mediaStreamTrack.label || "camera"})`);
          void stopCameraInternal(true);
        }
      });

      await room.localParticipant.publishTrack(track, {
        source: Track.Source.Camera,
        name: "camera",
        simulcast: settings.simulcast,
        videoCodec: settings.codec,
        backupCodec: false,
        videoEncoding: { maxBitrate: dim.maxBitrate, maxFramerate: settings.frameRate },
      });

      const s = track.mediaStreamTrack.getSettings();
      return {
        label: track.mediaStreamTrack.label || "Camera",
        deviceId: s.deviceId ?? null,
        width: s.width ?? null,
        height: s.height ?? null,
        frameRate: s.frameRate ?? null,
      };
    },

    stopCamera: async () => {
      await stopCameraInternal(false);
    },

    switchCameraDevice: async (settings, previewEl) => {
      if (!cameraTrack) return null;
      const dim = CAMERA_DIMENSIONS[settings.resolution];
      await cameraTrack.restartTrack({
        deviceId: settings.deviceId || undefined,
        resolution: { width: dim.width, height: dim.height, frameRate: settings.frameRate },
        frameRate: settings.frameRate,
      });
      cameraPreviewEl = previewEl;
      if (previewEl) cameraTrack.attach(previewEl);
      const s = cameraTrack.mediaStreamTrack.getSettings();
      callbacks.onLog(
        "camera_device_switched",
        `${cameraTrack.mediaStreamTrack.label || settings.deviceId || "default"} (${s.width ?? "?"}x${s.height ?? "?"}@${s.frameRate ?? "?"})`,
      );
      return {
        label: cameraTrack.mediaStreamTrack.label || "Camera",
        deviceId: s.deviceId ?? null,
        width: s.width ?? null,
        height: s.height ?? null,
        frameRate: s.frameRate ?? null,
      };
    },

    attachCameraPreview: (el) => {
      if (cameraTrack && cameraPreviewEl && cameraPreviewEl !== el) {
        cameraTrack.detach(cameraPreviewEl);
      }
      cameraPreviewEl = el;
      if (cameraTrack && el) cameraTrack.attach(el);
    },

    startMic: async (settings) => {
      await stopMicInternal(false);
      const track = await createLocalAudioTrack({
        deviceId: settings.deviceId || undefined,
        echoCancellation: settings.echoCancellation,
        noiseSuppression: settings.noiseSuppression,
        autoGainControl: settings.autoGainControl,
      });
      micTrack = track;
      track.mediaStreamTrack.addEventListener("ended", () => {
        if (micTrack === track) {
          callbacks.onLog("track_ended", `microphone (${track.mediaStreamTrack.label || "mic"})`);
          void stopMicInternal(true);
        }
      });

      await room.localParticipant.publishTrack(track, {
        source: Track.Source.Microphone,
        name: "microphone",
      });

      const s = track.mediaStreamTrack.getSettings();
      return {
        label: track.mediaStreamTrack.label || "Microphone",
        deviceId: s.deviceId ?? null,
        echoCancellation: typeof s.echoCancellation === "boolean" ? s.echoCancellation : null,
        noiseSuppression: typeof s.noiseSuppression === "boolean" ? s.noiseSuppression : null,
        autoGainControl: typeof s.autoGainControl === "boolean" ? s.autoGainControl : null,
      };
    },

    stopMic: async () => {
      await stopMicInternal(false);
    },

    setMicMuted: async (muted) => {
      if (!micTrack) return false;
      if (muted) await micTrack.mute();
      else await micTrack.unmute();
      return micTrack.isMuted;
    },

    switchMicDevice: async (settings) => {
      if (!micTrack) return null;
      await micTrack.restartTrack({
        deviceId: settings.deviceId || undefined,
        echoCancellation: settings.echoCancellation,
        noiseSuppression: settings.noiseSuppression,
        autoGainControl: settings.autoGainControl,
      });
      const s = micTrack.mediaStreamTrack.getSettings();
      callbacks.onLog("mic_device_switched", micTrack.mediaStreamTrack.label || settings.deviceId || "default");
      return {
        label: micTrack.mediaStreamTrack.label || "Microphone",
        deviceId: s.deviceId ?? null,
        echoCancellation: typeof s.echoCancellation === "boolean" ? s.echoCancellation : null,
        noiseSuppression: typeof s.noiseSuppression === "boolean" ? s.noiseSuppression : null,
        autoGainControl: typeof s.autoGainControl === "boolean" ? s.autoGainControl : null,
      };
    },

    updateMicProcessing: async (settings) => {
      if (!micTrack) return null;
      await micTrack.applyConstraints({
        echoCancellation: settings.echoCancellation,
        noiseSuppression: settings.noiseSuppression,
        autoGainControl: settings.autoGainControl,
      });
      const s = micTrack.mediaStreamTrack.getSettings();
      callbacks.onLog(
        "mic_constraints_updated",
        `ec=${String(s.echoCancellation)} ns=${String(s.noiseSuppression)} agc=${String(s.autoGainControl)}`,
      );
      return {
        label: micTrack.mediaStreamTrack.label || "Microphone",
        deviceId: s.deviceId ?? null,
        echoCancellation: typeof s.echoCancellation === "boolean" ? s.echoCancellation : null,
        noiseSuppression: typeof s.noiseSuppression === "boolean" ? s.noiseSuppression : null,
        autoGainControl: typeof s.autoGainControl === "boolean" ? s.autoGainControl : null,
      };
    },

    startScreen: async (settings, previewEl) => {
      await stopScreenInternal(false);
      const dim = SCREEN_DIMENSIONS[settings.maxResolution];
      const videoConstraints: MediaTrackConstraints = {
        width: { max: dim.width },
        height: { max: dim.height },
        frameRate: { ideal: settings.frameRate, max: settings.frameRate },
      };

      const displayOptions: DisplayMediaStreamOptions & {
        systemAudio?: "include" | "exclude";
        suppressLocalAudioPlayback?: boolean;
      } = {
        video: videoConstraints,
        audio: settings.askAudio
          ? {
              echoCancellation: false,
              noiseSuppression: false,
              autoGainControl: false,
            }
          : false,
        ...(settings.askAudio
          ? { systemAudio: "include" as const, suppressLocalAudioPlayback: false }
          : {}),
      };

      let stream: MediaStream;
      let fallbackUsed = false;
      try {
        stream = await navigator.mediaDevices.getDisplayMedia(displayOptions);
      } catch (err) {
        if (err instanceof TypeError && settings.askAudio) {
          fallbackUsed = true;
          callbacks.onLog("screen_audio_options_fallback", "Browser rejected extended getDisplayMedia audio options; retrying with basic audio: true");
          stream = await navigator.mediaDevices.getDisplayMedia({
            video: videoConstraints,
            audio: true,
          });
        } else {
          throw err;
        }
      }

      const rawVideo = stream.getVideoTracks()[0];
      if (!rawVideo) {
        for (const t of stream.getTracks()) t.stop();
        throw new Error("No video track returned from getDisplayMedia");
      }
      const rawAudio = stream.getAudioTracks()[0] ?? null;

      if ("contentHint" in rawVideo) {
        try {
          rawVideo.contentHint = settings.contentHint;
        } catch {
          // Ignore if browser rejects contentHint assignment.
        }
      }

      const vs = rawVideo.getSettings() as MediaTrackSettings & { displaySurface?: string };
      const granted: GrantedScreenInfo = {
        displaySurface: vs.displaySurface ?? "unknown",
        width: vs.width ?? null,
        height: vs.height ?? null,
        frameRate: vs.frameRate ?? null,
        hasAudio: Boolean(rawAudio),
        videoLabel: rawVideo.label || "(unlabeled)",
        audioLabel: rawAudio ? rawAudio.label || "(unlabeled)" : null,
        fallbackUsed,
      };

      const lkVideo = new LocalVideoTrack(rawVideo, undefined, false);
      screenVideoTrack = lkVideo;
      screenPreviewEl = previewEl;
      if (previewEl) lkVideo.attach(previewEl);

      rawVideo.addEventListener("ended", () => {
        if (screenVideoTrack === lkVideo) {
          callbacks.onLog("track_ended", `screen_share (${granted.displaySurface})`);
          void stopScreenInternal(true);
        }
      });

      const maxBitrate = settings.maxBitrateMbps * 1_000_000;
      await room.localParticipant.publishTrack(lkVideo, {
        source: Track.Source.ScreenShare,
        name: "screen",
        simulcast: false,
        videoCodec: settings.codec,
        backupCodec: false,
        screenShareEncoding: { maxBitrate, maxFramerate: settings.frameRate },
        videoEncoding: { maxBitrate, maxFramerate: settings.frameRate },
        degradationPreference:
          settings.contentHint === "detail" ? "maintain-resolution" : "maintain-framerate",
      });

      if (rawAudio) {
        const lkAudio = new LocalAudioTrack(rawAudio, undefined, false);
        screenAudioTrack = lkAudio;
        rawAudio.addEventListener("ended", () => {
          callbacks.onLog("track_ended", `screen_share_audio (${rawAudio.label || "audio"})`);
        });
        await room.localParticipant.publishTrack(lkAudio, {
          source: Track.Source.ScreenShareAudio,
          name: "screen-audio",
          dtx: false,
          red: false,
        });
      }

      callbacks.onLog(
        "screen_granted",
        `surface=${granted.displaySurface} ${granted.width ?? "?"}x${granted.height ?? "?"}@${granted.frameRate ? granted.frameRate.toFixed(1) : "?"} audio=${granted.hasAudio ? "yes" : "no"}`,
      );
      return granted;
    },

    stopScreen: async () => {
      await stopScreenInternal(false);
    },

    attachScreenPreview: (el) => {
      if (screenVideoTrack && screenPreviewEl && screenPreviewEl !== el) {
        screenVideoTrack.detach(screenPreviewEl);
      }
      screenPreviewEl = el;
      if (screenVideoTrack && el) screenVideoTrack.attach(el);
    },

    startClockTrack: async () => {
      await stopClockTrackInternal();
      const canvas = document.createElement("canvas");
      canvas.width = HOST_TEST_CLOCK_CANVAS_WIDTH;
      canvas.height = HOST_TEST_CLOCK_CANVAS_HEIGHT;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("2D canvas context unavailable");

      drawClockFrame(ctx, Date.now());
      const tickerUrl = URL.createObjectURL(
        new Blob(["setInterval(() => postMessage(0), 33);"], { type: "text/javascript" }),
      );
      const ticker = new Worker(tickerUrl);
      URL.revokeObjectURL(tickerUrl);
      ticker.onmessage = () => drawClockFrame(ctx, Date.now());
      clockTicker = ticker;

      const stream = canvas.captureStream(30);
      const rawTrack = stream.getVideoTracks()[0];
      if (!rawTrack) throw new Error("Canvas captureStream returned no video track");
      const lkTrack = new LocalVideoTrack(rawTrack, undefined, false);
      clockTrack = lkTrack;

      await room.localParticipant.publishTrack(lkTrack, {
        name: HOST_TEST_CLOCK_TRACK_NAME,
        source: Track.Source.Unknown,
        simulcast: false,
        backupCodec: false,
        videoCodec: "vp8",
        videoEncoding: { maxBitrate: 500_000, maxFramerate: 30 },
        degradationPreference: "maintain-framerate",
      });
    },

    stopClockTrack: async () => {
      await stopClockTrackInternal();
    },

    startAudio: async () => {
      await room.startAudio();
      callbacks.onAudioPlaybackBlocked(!room.canPlaybackAudio);
    },

    attachRemoteTrack: (sid, el) => {
      const track = remoteTracks.get(sid);
      if (!track) return false;
      track.attach(el);
      return true;
    },

    detachRemoteTrack: (sid, el) => {
      const track = remoteTracks.get(sid);
      if (track) track.detach(el);
    },

    runClockSyncBurst,

    collectOutboundStats: async () => {
      const atMs = Date.now();
      const pcReport = await room.engine.pcManager?.publisher.getStats();
      const conn = parseConnectionStats(pcReport);

      const tracks = [];
      for (const pub of room.localParticipant.trackPublications.values()) {
        const track = pub.track;
        if (!track) continue;
        const kind = pub.kind === Track.Kind.Video ? "video" : pub.kind === Track.Kind.Audio ? "audio" : null;
        if (!kind) continue;
        const report = await track.getRTCStatsReport();
        if (!report) continue;
        const rows = parseOutboundTrackStats(
          report,
          {
            trackSid: pub.trackSid,
            trackName: pub.trackName || pub.source,
            source: pub.source,
            kind,
          },
          prevOutbound,
          conn.connectionRttMs,
        );
        tracks.push(...rows);
      }

      const totalBps = tracks.reduce((sum, row) => sum + (row.bitrateBps ?? 0), 0);
      return {
        atMs,
        tracks,
        availableOutgoingBitrateBps: conn.availableOutgoingBitrateBps,
        connectionRttMs: conn.connectionRttMs,
        totalUploadMbps: totalBps / 1_000_000,
      };
    },

    collectInboundStats: async () => {
      const atMs = Date.now();
      const tracks = [];
      for (const participant of room.remoteParticipants.values()) {
        for (const pub of participant.trackPublications.values()) {
          const track = pub.track;
          if (!track) continue;
          const kind = pub.kind === Track.Kind.Video ? "video" : pub.kind === Track.Kind.Audio ? "audio" : null;
          if (!kind) continue;
          const report = await track.getRTCStatsReport();
          if (!report) continue;
          const row = parseInboundTrackStats(
            report,
            {
              trackSid: pub.trackSid,
              trackName: pub.trackName || pub.source,
              source: pub.source,
              kind,
              participantIdentity: participant.identity,
            },
            prevInbound,
          );
          if (row) tracks.push(row);
        }
      }
      return { atMs, tracks };
    },
  };
}
