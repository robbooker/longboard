// Lazily imported ONLY after the user presses a button on /chat/studio or /chat/studio/watch.
// Keeping livekit-client isolated here ensures it is never loaded on initial page paint or other pages.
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
  type RemoteAudioTrack,
  type RemoteParticipant,
  type RemoteTrack,
  type RemoteTrackPublication,
  type TrackPublication,
  type TrackPublishOptions,
} from "livekit-client";
import { STAGE_HAND_ATTRIBUTE, type StageHand } from "@/lib/chatStageHand";
import {
  INITIAL_STUDIO_BROADCAST_STATE,
  STUDIO_CAMERA_PRESET,
  STUDIO_HOST_IDENTITY,
  STUDIO_QUALITY_PRESETS,
  formatViewerMbPerMinute,
  parseStudioAttributes,
  qualityLimitationWarnings,
  studioDisplaySurfaceLabel,
  studioHands,
  studioHostTracks,
  studioStateToAttributes,
  studioUniqueWatchers,
  summarizeSentVideoTracks,
  viewerBitrateBps,
  type StudioBroadcastState,
  type StudioQualityPresetId,
  type StudioWatcher,
} from "@/lib/studio";
import type { StudioWatchDisconnectReason } from "@/lib/studioWatch";
import {
  parseConnectionStats,
  parseOutboundTrackStats,
  type PrevOutboundSample,
} from "../hostTest/webrtcStats";
import type { OutboundTrackStat } from "../hostTest/types";
import type { StudioVideoTrack } from "./StudioStagePicture";

export type StudioConnectionState = "disconnected" | "connecting" | "connected" | "reconnecting";

export type StudioScreenInfo = {
  surface: "screen" | "window" | "tab";
  hasAudio: boolean;
  width: number | null;
  height: number | null;
};

export type StudioHealthSnapshot = {
  atMs: number;
  connectionState: StudioConnectionState;
  totalUploadMbps: number;
  viewerBps: number;
  viewerMbPerMinLabel: string;
  sentVideoSummaries: string[];
  warnings: string[];
};

export type StudioHostTrackState = {
  cameraTrack: StudioVideoTrack | null;
  screenTrack: StudioVideoTrack | null;
  micMediaStreamTrack: MediaStreamTrack | null;
  micMuted: boolean;
  cameraDeviceId: string | null;
  micDeviceId: string | null;
  screenInfo: StudioScreenInfo | null;
};

export type StudioHostCallbacks = {
  onConnectionState: (state: StudioConnectionState, detail?: string) => void;
  onWatchers: (watchers: StudioWatcher[]) => void;
  onHands: (hands: StageHand[]) => void;
  onTracksChanged: (tracks: StudioHostTrackState) => void;
  onDevicesChanged: () => void;
  onCameraEnded: () => void;
  onMicEnded: () => void;
  onScreenEnded: () => void;
};

export type StudioHostSession = {
  startCamera: (deviceId?: string) => Promise<void>;
  stopCamera: () => Promise<void>;
  switchCamera: (deviceId: string) => Promise<void>;
  startMic: (deviceId?: string, muted?: boolean) => Promise<void>;
  stopMic: () => Promise<void>;
  setMicMuted: (muted: boolean) => Promise<boolean>;
  switchMic: (deviceId: string) => Promise<void>;
  startScreen: (presetId: StudioQualityPresetId) => Promise<StudioScreenInfo>;
  stopScreen: () => Promise<void>;
  applyScreenQuality: (presetId: StudioQualityPresetId) => Promise<void>;
  goLive: (state: StudioBroadcastState) => Promise<void>;
  endBroadcast: (state: StudioBroadcastState) => Promise<void>;
  updateAttributes: (state: StudioBroadcastState) => Promise<void>;
  collectHealthStats: () => Promise<StudioHealthSnapshot>;
  disconnect: (stopLocalTracks?: boolean) => Promise<void>;
};

function screenPublishOptions(presetId: StudioQualityPresetId): TrackPublishOptions {
  const preset = STUDIO_QUALITY_PRESETS[presetId];
  return {
    source: Track.Source.ScreenShare,
    name: "screen",
    simulcast: false,
    backupCodec: false,
    screenShareEncoding: { maxBitrate: preset.maxBitrateBps, maxFramerate: preset.fps },
    videoEncoding: { maxBitrate: preset.maxBitrateBps, maxFramerate: preset.fps },
    degradationPreference: preset.degradationPreference,
  };
}

function cameraPublishOptions(): TrackPublishOptions {
  return {
    source: Track.Source.Camera,
    name: "camera",
    simulcast: STUDIO_CAMERA_PRESET.simulcast,
    backupCodec: false,
    videoEncoding: {
      maxBitrate: STUDIO_CAMERA_PRESET.maxBitrateBps,
      maxFramerate: STUDIO_CAMERA_PRESET.fps,
    },
  };
}

function disconnectReasonLabel(reason: DisconnectReason | undefined): string {
  if (reason === undefined) return "unknown";
  const name = DisconnectReason[reason];
  return typeof name === "string" ? name : String(reason);
}

export async function connectStudioHostSession(opts: {
  url: string;
  token: string;
  initialAttributes: StudioBroadcastState;
  initialPreset: StudioQualityPresetId;
  callbacks: StudioHostCallbacks;
}): Promise<StudioHostSession> {
  const { url, token, initialAttributes, callbacks } = opts;

  const room = new Room({
    adaptiveStream: false,
    dynacast: false,
    disconnectOnPageLeave: true,
    // Keep local tracks running when End Broadcast unpublishes them so device check stays open.
    stopLocalTrackOnUnpublish: false,
  });

  let connectionState: StudioConnectionState = "connecting";
  let isLive = false;
  let currentPreset: StudioQualityPresetId = opts.initialPreset;
  let latestAttributes: StudioBroadcastState = { ...initialAttributes, live: false, startedAt: null };

  let cameraTrack: LocalVideoTrack | null = null;
  let micTrack: LocalAudioTrack | null = null;
  let screenVideoTrack: LocalVideoTrack | null = null;
  let screenAudioTrack: LocalAudioTrack | null = null;
  let screenInfo: StudioScreenInfo | null = null;

  const prevOutbound = new Map<string, PrevOutboundSample>();

  const emitWatchers = () => {
    const participants = [...room.remoteParticipants.values()].map((p) => ({
      identity: p.identity,
      name: p.name ?? "",
    }));
    callbacks.onWatchers(studioUniqueWatchers(participants));
  };

  const emitHands = () => {
    const participants = [...room.remoteParticipants.values()]
      .filter((p) => p.attributes?.[STAGE_HAND_ATTRIBUTE])
      .map((p) => ({
        identity: p.identity,
        name: p.name ?? "",
        hand: p.attributes[STAGE_HAND_ATTRIBUTE],
      }));
    callbacks.onHands(studioHands(participants));
  };

  const emitTracks = () => {
    callbacks.onTracksChanged({
      cameraTrack,
      screenTrack: screenVideoTrack,
      micMediaStreamTrack: micTrack ? micTrack.mediaStreamTrack : null,
      micMuted: micTrack ? micTrack.isMuted : true,
      cameraDeviceId: cameraTrack?.mediaStreamTrack.getSettings().deviceId ?? null,
      micDeviceId: micTrack?.mediaStreamTrack.getSettings().deviceId ?? null,
      screenInfo,
    });
  };

  const isPublished = (track: LocalVideoTrack | LocalAudioTrack | null): boolean => {
    if (!track) return false;
    for (const pub of room.localParticipant.trackPublications.values()) {
      if (pub.track === track) return true;
    }
    return false;
  };

  const publishIfLive = async (track: LocalVideoTrack | LocalAudioTrack, publishOpts: TrackPublishOptions) => {
    if (!isLive || room.state !== "connected") return;
    if (isPublished(track)) return;
    await room.localParticipant.publishTrack(track, publishOpts);
  };

  const stopCameraInternal = async (fromEnded: boolean) => {
    const track = cameraTrack;
    cameraTrack = null;
    if (track) {
      if (isPublished(track)) {
        try {
          await room.localParticipant.unpublishTrack(track, false);
        } catch {
          // Ignore if already disconnected.
        }
      }
      track.stop();
    }
    emitTracks();
    if (fromEnded) callbacks.onCameraEnded();
  };

  const stopMicInternal = async (fromEnded: boolean) => {
    const track = micTrack;
    micTrack = null;
    if (track) {
      if (isPublished(track)) {
        try {
          await room.localParticipant.unpublishTrack(track, false);
        } catch {
          // Ignore if already disconnected.
        }
      }
      track.stop();
    }
    emitTracks();
    if (fromEnded) callbacks.onMicEnded();
  };

  const stopScreenInternal = async (fromEnded: boolean) => {
    const vTrack = screenVideoTrack;
    const aTrack = screenAudioTrack;
    screenVideoTrack = null;
    screenAudioTrack = null;
    screenInfo = null;
    if (vTrack) {
      if (isPublished(vTrack)) {
        try {
          await room.localParticipant.unpublishTrack(vTrack, false);
        } catch {
          // Ignore if already disconnected.
        }
      }
      vTrack.stop();
    }
    if (aTrack) {
      if (isPublished(aTrack)) {
        try {
          await room.localParticipant.unpublishTrack(aTrack, false);
        } catch {
          // Ignore if already disconnected.
        }
      }
      aTrack.stop();
    }
    emitTracks();
    if (fromEnded) callbacks.onScreenEnded();
  };

  const setConnState = (next: StudioConnectionState, detail?: string) => {
    connectionState = next;
    callbacks.onConnectionState(next, detail);
  };

  room
    .on(RoomEvent.Connected, () => {
      setConnState("connected");
      emitWatchers();
      emitHands();
    })
    .on(RoomEvent.Reconnecting, () => {
      setConnState("reconnecting", "Connection interrupted; reconnecting…");
    })
    .on(RoomEvent.SignalReconnecting, () => {
      setConnState("reconnecting", "Reconnecting…");
    })
    .on(RoomEvent.Reconnected, () => {
      setConnState("connected");
      emitWatchers();
      emitHands();
      void room.localParticipant.setAttributes(studioStateToAttributes(latestAttributes)).catch(() => undefined);
    })
    .on(RoomEvent.Disconnected, (reason) => {
      isLive = false;
      latestAttributes = { ...latestAttributes, live: false, startedAt: null };
      prevOutbound.clear();
      setConnState("disconnected", disconnectReasonLabel(reason));
      callbacks.onWatchers([]);
      callbacks.onHands([]);
    })
    .on(RoomEvent.ParticipantConnected, () => {
      emitWatchers();
      emitHands();
    })
    .on(RoomEvent.ParticipantDisconnected, () => {
      emitWatchers();
      emitHands();
    })
    .on(RoomEvent.ParticipantAttributesChanged, () => {
      emitHands();
    })
    .on(RoomEvent.MediaDevicesChanged, () => {
      callbacks.onDevicesChanged();
    });

  setConnState("connecting");
  try {
    await room.connect(url, token, { autoSubscribe: true });
  } catch (err) {
    setConnState("disconnected");
    void room.disconnect();
    throw err;
  }

  setConnState("connected");
  emitWatchers();
  emitHands();
  try {
    await room.localParticipant.setAttributes(studioStateToAttributes(latestAttributes));
  } catch {
    // Attributes will be set again on Go live.
  }

  return {
    startCamera: async (deviceId) => {
      await stopCameraInternal(false);
      const track = await createLocalVideoTrack({
        deviceId: deviceId || undefined,
        resolution: {
          width: STUDIO_CAMERA_PRESET.width,
          height: STUDIO_CAMERA_PRESET.height,
          frameRate: STUDIO_CAMERA_PRESET.fps,
        },
        frameRate: STUDIO_CAMERA_PRESET.fps,
      });
      cameraTrack = track;
      track.mediaStreamTrack.addEventListener("ended", () => {
        if (cameraTrack === track) void stopCameraInternal(true);
      });
      await publishIfLive(track, cameraPublishOptions());
      emitTracks();
    },

    stopCamera: async () => {
      await stopCameraInternal(false);
    },

    switchCamera: async (deviceId) => {
      if (!cameraTrack) return;
      await cameraTrack.restartTrack({
        deviceId: deviceId || undefined,
        resolution: {
          width: STUDIO_CAMERA_PRESET.width,
          height: STUDIO_CAMERA_PRESET.height,
          frameRate: STUDIO_CAMERA_PRESET.fps,
        },
        frameRate: STUDIO_CAMERA_PRESET.fps,
      });
      emitTracks();
    },

    startMic: async (deviceId, muted = false) => {
      await stopMicInternal(false);
      const track = await createLocalAudioTrack({
        deviceId: deviceId || undefined,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      });
      if (muted) await track.mute();
      micTrack = track;
      track.mediaStreamTrack.addEventListener("ended", () => {
        if (micTrack === track) void stopMicInternal(true);
      });
      await publishIfLive(track, {
        source: Track.Source.Microphone,
        name: "microphone",
      });
      emitTracks();
    },

    stopMic: async () => {
      await stopMicInternal(false);
    },

    setMicMuted: async (muted) => {
      if (!micTrack) return true;
      if (muted) await micTrack.mute();
      else await micTrack.unmute();
      emitTracks();
      return micTrack.isMuted;
    },

    switchMic: async (deviceId) => {
      if (!micTrack) return;
      const wasMuted = micTrack.isMuted;
      await micTrack.restartTrack({
        deviceId: deviceId || undefined,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      });
      if (wasMuted && !micTrack.isMuted) {
        await micTrack.mute();
      }
      emitTracks();
    },

    startScreen: async (presetId) => {
      await stopScreenInternal(false);
      currentPreset = presetId;
      const preset = STUDIO_QUALITY_PRESETS[presetId];
      const videoConstraints: MediaTrackConstraints = {
        width: { max: preset.width },
        height: { max: preset.height },
        frameRate: { ideal: preset.fps, max: preset.fps },
      };

      const displayOptions: DisplayMediaStreamOptions & {
        systemAudio?: "include" | "exclude";
        suppressLocalAudioPlayback?: boolean;
      } = {
        video: videoConstraints,
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
        systemAudio: "include",
        suppressLocalAudioPlayback: false,
      };

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getDisplayMedia(displayOptions);
      } catch (err) {
        if (err instanceof TypeError) {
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
        throw new Error("No video track returned from screen picker");
      }
      const rawAudio = stream.getAudioTracks()[0] ?? null;

      if ("contentHint" in rawVideo) {
        try {
          rawVideo.contentHint = preset.contentHint;
        } catch {
          // Ignore if browser rejects contentHint assignment.
        }
      }

      const vs = rawVideo.getSettings() as MediaTrackSettings & { displaySurface?: string };
      const info: StudioScreenInfo = {
        surface: studioDisplaySurfaceLabel(vs.displaySurface),
        hasAudio: Boolean(rawAudio),
        width: vs.width ?? null,
        height: vs.height ?? null,
      };

      const lkVideo = new LocalVideoTrack(rawVideo, undefined, false);
      screenVideoTrack = lkVideo;
      screenInfo = info;

      rawVideo.addEventListener("ended", () => {
        if (screenVideoTrack === lkVideo) {
          void stopScreenInternal(true);
        }
      });

      if (rawAudio) {
        const lkAudio = new LocalAudioTrack(rawAudio, undefined, false);
        screenAudioTrack = lkAudio;
        rawAudio.addEventListener("ended", () => {
          if (screenAudioTrack === lkAudio) {
            screenAudioTrack = null;
            if (screenInfo) screenInfo = { ...screenInfo, hasAudio: false };
            emitTracks();
          }
        });
      }

      if (isLive && room.state === "connected") {
        await room.localParticipant.publishTrack(lkVideo, screenPublishOptions(presetId));
        if (screenAudioTrack) {
          await room.localParticipant.publishTrack(screenAudioTrack, {
            source: Track.Source.ScreenShareAudio,
            name: "screen-audio",
            dtx: false,
            red: false,
          });
        }
      }

      emitTracks();
      return info;
    },

    stopScreen: async () => {
      await stopScreenInternal(false);
    },

    applyScreenQuality: async (presetId) => {
      currentPreset = presetId;
      const vTrack = screenVideoTrack;
      if (!vTrack) return;
      const preset = STUDIO_QUALITY_PRESETS[presetId];

      try {
        await vTrack.mediaStreamTrack.applyConstraints({
          width: { max: preset.width },
          height: { max: preset.height },
          frameRate: { ideal: preset.fps, max: preset.fps },
        });
      } catch {
        // Some browsers ignore max dimension updates on capture tracks; encoding params still apply below.
      }

      if (!isLive || room.state !== "connected" || !isPublished(vTrack)) return;

      const sender = vTrack.sender;
      let appliedViaSender = false;
      if (sender) {
        try {
          const params = sender.getParameters();
          if (params.encodings && params.encodings.length > 0) {
            for (const enc of params.encodings) {
              enc.maxBitrate = preset.maxBitrateBps;
              enc.maxFramerate = preset.fps;
            }
          } else {
            params.encodings = [{ maxBitrate: preset.maxBitrateBps, maxFramerate: preset.fps }];
          }
          params.degradationPreference = preset.degradationPreference;
          await sender.setParameters(params);
          appliedViaSender = true;
        } catch {
          appliedViaSender = false;
        }
      }

      if (!appliedViaSender) {
        // Re-publish the same MediaStreamTrack with new encoding options without re-prompting the picker.
        await room.localParticipant.unpublishTrack(vTrack, false);
        await room.localParticipant.publishTrack(vTrack, screenPublishOptions(presetId));
      }
    },

    goLive: async (state) => {
      if (room.state !== "connected") {
        throw new Error("Not connected to Studio room");
      }
      isLive = true;
      latestAttributes = { ...state, live: true };
      prevOutbound.clear();

      if (cameraTrack && !isPublished(cameraTrack)) {
        await room.localParticipant.publishTrack(cameraTrack, cameraPublishOptions());
      }
      if (micTrack && !isPublished(micTrack)) {
        await room.localParticipant.publishTrack(micTrack, {
          source: Track.Source.Microphone,
          name: "microphone",
        });
      }
      if (screenVideoTrack && !isPublished(screenVideoTrack)) {
        await room.localParticipant.publishTrack(screenVideoTrack, screenPublishOptions(currentPreset));
      }
      if (screenAudioTrack && !isPublished(screenAudioTrack)) {
        await room.localParticipant.publishTrack(screenAudioTrack, {
          source: Track.Source.ScreenShareAudio,
          name: "screen-audio",
          dtx: false,
          red: false,
        });
      }

      await room.localParticipant.setAttributes(studioStateToAttributes(latestAttributes));
    },

    endBroadcast: async (state) => {
      isLive = false;
      latestAttributes = { ...state, live: false, startedAt: null };
      prevOutbound.clear();

      if (room.state === "connected") {
        try {
          await room.localParticipant.setAttributes(studioStateToAttributes(latestAttributes));
        } catch {
          // Best-effort clear.
        }
        const pubs: LocalTrackPublication[] = [...room.localParticipant.trackPublications.values()];
        for (const pub of pubs) {
          if (!pub.track) continue;
          try {
            await room.localParticipant.unpublishTrack(pub.track, false);
          } catch {
            // Continue unpublishing remaining tracks.
          }
        }
      }
    },

    updateAttributes: async (state) => {
      latestAttributes = { ...state, live: isLive };
      if (room.state !== "connected") return;
      await room.localParticipant.setAttributes(studioStateToAttributes(latestAttributes));
    },

    collectHealthStats: async () => {
      const atMs = Date.now();
      if (room.state !== "connected" || !isLive) {
        return {
          atMs,
          connectionState,
          totalUploadMbps: 0,
          viewerBps: 0,
          viewerMbPerMinLabel: "—",
          sentVideoSummaries: [],
          warnings: [],
        };
      }

      const pcReport = await room.engine.pcManager?.publisher.getStats();
      const conn = parseConnectionStats(pcReport);
      const rows: OutboundTrackStat[] = [];

      for (const pub of room.localParticipant.trackPublications.values()) {
        const track = pub.track;
        if (!track) continue;
        const kind = pub.kind === Track.Kind.Video ? "video" : pub.kind === Track.Kind.Audio ? "audio" : null;
        if (!kind) continue;
        const report = await track.getRTCStatsReport();
        if (!report) continue;
        const parsed = parseOutboundTrackStats(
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
        rows.push(...parsed);
      }

      const totalBps = rows.reduce((sum, r) => sum + (r.bitrateBps ?? 0), 0);
      const vBps = viewerBitrateBps(rows);
      return {
        atMs,
        connectionState,
        totalUploadMbps: totalBps / 1_000_000,
        viewerBps: vBps,
        viewerMbPerMinLabel: formatViewerMbPerMinute(vBps),
        sentVideoSummaries: summarizeSentVideoTracks(rows),
        warnings: qualityLimitationWarnings(rows),
      };
    },

    disconnect: async (stopLocalTracks = true) => {
      if (isLive && room.state === "connected") {
        try {
          await room.localParticipant.setAttributes(
            studioStateToAttributes({ ...latestAttributes, live: false, startedAt: null }),
          );
        } catch {
          // Best-effort on leave.
        }
      }
      isLive = false;
      if (stopLocalTracks) {
        await stopCameraInternal(false);
        await stopMicInternal(false);
        await stopScreenInternal(false);
      }
      await room.disconnect(true);
    },
  };
}

// ---------------------------------------------------------------------------
// Watch session (viewer)
// ---------------------------------------------------------------------------

export type StudioWatchSnapshot = {
  hostPresent: boolean;
  broadcast: StudioBroadcastState;
  cameraTrack: StudioVideoTrack | null;
  screenTrack: StudioVideoTrack | null;
};

export type StudioWatchCallbacks = {
  onConnectionState: (state: StudioConnectionState, detail?: string) => void;
  onDisconnectedUnexpected: (reason: StudioWatchDisconnectReason) => void;
  onWatcherCount: (count: number) => void;
  onHands: (hands: StageHand[]) => void;
  onLocalIdentity: (identity: string | null) => void;
  onAudioPlaybackBlocked: (blocked: boolean) => void;
  onHostSnapshot: (snapshot: StudioWatchSnapshot) => void;
};

export type StudioWatchSession = {
  setVolume: (volume: number) => void;
  startAudio: () => Promise<void>;
  disconnect: () => Promise<void>;
};

export type StudioAdaptiveStreamOption = boolean | { pixelDensity?: "screen" | number; pauseVideoInBackground?: boolean };

export type StudioWatchOptions = {
  url: string;
  token: string;
  micAudioEl: HTMLAudioElement | null;
  screenAudioEl: HTMLAudioElement | null;
  initialVolume: number;
  adaptiveStream?: StudioAdaptiveStreamOption;
  signal?: AbortSignal;
  callbacks: StudioWatchCallbacks;
};

export async function connectStudioWatchSession(opts: StudioWatchOptions): Promise<StudioWatchSession> {
  return studioWatchSessionIn(
    new Room({
      adaptiveStream: opts.adaptiveStream ?? true,
      dynacast: false,
      disconnectOnPageLeave: true,
    }),
    opts,
  );
}

/**
 * The viewer's session on a room that is not yet connected. Apart from making the room, this is all
 * of connectStudioWatchSession; it is its own function so a browser test can run it on a stand-in
 * room that holds livekit-client's real participant and publications (chat-studio-card-browser.mjs).
 */
export async function studioWatchSessionIn(room: Room, opts: StudioWatchOptions): Promise<StudioWatchSession> {
  const { url, token, micAudioEl, screenAudioEl, callbacks, signal } = opts;

  let volume = opts.initialVolume;
  let attachedMic: RemoteAudioTrack | null = null;
  let attachedScreenAudio: RemoteAudioTrack | null = null;

  const emitWatchers = () => {
    const participants = [room.localParticipant, ...room.remoteParticipants.values()].map((p) => ({
      identity: p.identity,
      name: p.name ?? "",
    }));
    callbacks.onWatcherCount(studioUniqueWatchers(participants).length);
  };

  const emitHands = () => {
    const participants = [room.localParticipant, ...room.remoteParticipants.values()]
      .filter((p) => p.attributes?.[STAGE_HAND_ATTRIBUTE])
      .map((p) => ({
        identity: p.identity,
        name: p.name ?? "",
        hand: p.attributes[STAGE_HAND_ATTRIBUTE],
      }));
    callbacks.onHands(studioHands(participants));
  };

  const detachAudio = () => {
    if (attachedMic) {
      if (micAudioEl) attachedMic.detach(micAudioEl);
      else attachedMic.detach();
      attachedMic = null;
    }
    if (attachedScreenAudio) {
      if (screenAudioEl) attachedScreenAudio.detach(screenAudioEl);
      else attachedScreenAudio.detach();
      attachedScreenAudio = null;
    }
  };

  const syncAudioTrack = (
    next: RemoteAudioTrack | null,
    current: RemoteAudioTrack | null,
    el: HTMLAudioElement | null,
  ): RemoteAudioTrack | null => {
    if (current && current !== next) {
      if (el) current.detach(el);
      else current.detach();
    }
    if (next && next !== current && el) {
      next.attach(el);
    }
    if (next) {
      next.setVolume(volume);
    }
    return next;
  };

  const findHost = (): RemoteParticipant | null => {
    return room.remoteParticipants.get(STUDIO_HOST_IDENTITY) ?? null;
  };

  // `gone`: the track LiveKit has just said is unsubscribed. The host turning the camera (or the
  // screen share) off reaches a viewer as exactly that, and the publication still holds the track
  // while the event is told, so it is left out by name (studioHostTracks in lib/studio.ts).
  const syncHost = (gone?: RemoteTrack) => {
    const host = findHost();
    if (!host) {
      detachAudio();
      callbacks.onHostSnapshot({
        hostPresent: false,
        broadcast: { ...INITIAL_STUDIO_BROADCAST_STATE },
        cameraTrack: null,
        screenTrack: null,
      });
      return;
    }

    const broadcast = parseStudioAttributes(host.attributes);
    if (!broadcast.live) {
      detachAudio();
      callbacks.onHostSnapshot({
        hostPresent: true,
        broadcast,
        cameraTrack: null,
        screenTrack: null,
      });
      return;
    }

    const tracks = studioHostTracks(host.trackPublications.values(), gone);

    attachedMic = syncAudioTrack(tracks.mic as RemoteAudioTrack | null, attachedMic, micAudioEl);
    attachedScreenAudio = syncAudioTrack(tracks.screenAudio as RemoteAudioTrack | null, attachedScreenAudio, screenAudioEl);

    callbacks.onHostSnapshot({
      hostPresent: true,
      broadcast,
      cameraTrack: tracks.camera,
      screenTrack: tracks.screen,
    });
  };

  const isHostParticipant = (p: Participant | RemoteParticipant | undefined): boolean =>
    p?.identity === STUDIO_HOST_IDENTITY;

  room
    .on(RoomEvent.Connected, () => {
      callbacks.onConnectionState("connected");
      callbacks.onLocalIdentity(room.localParticipant.identity || null);
      emitWatchers();
      emitHands();
      syncHost();
    })
    .on(RoomEvent.Reconnecting, () => {
      callbacks.onConnectionState("reconnecting", "Reconnecting…");
    })
    .on(RoomEvent.SignalReconnecting, () => {
      callbacks.onConnectionState("reconnecting", "Reconnecting…");
    })
    .on(RoomEvent.Reconnected, () => {
      callbacks.onConnectionState("connected", "Reconnected");
      callbacks.onLocalIdentity(room.localParticipant.identity || null);
      emitWatchers();
      emitHands();
      syncHost();
    })
    .on(RoomEvent.Disconnected, (reason) => {
      detachAudio();
      callbacks.onLocalIdentity(null);
      callbacks.onWatcherCount(0);
      callbacks.onHands([]);
      callbacks.onHostSnapshot({
        hostPresent: false,
        broadcast: { ...INITIAL_STUDIO_BROADCAST_STATE },
        cameraTrack: null,
        screenTrack: null,
      });
      callbacks.onConnectionState("disconnected", disconnectReasonLabel(reason));
      if (reason !== DisconnectReason.CLIENT_INITIATED) {
        const mapped: StudioWatchDisconnectReason =
          reason === DisconnectReason.ROOM_DELETED || reason === DisconnectReason.ROOM_CLOSED
            ? "ended"
            : reason === DisconnectReason.PARTICIPANT_REMOVED
              ? "removed"
              : reason === DisconnectReason.DUPLICATE_IDENTITY
                ? "replaced"
                : "failed";
        callbacks.onDisconnectedUnexpected(mapped);
      }
    })
    .on(RoomEvent.ParticipantConnected, (p: RemoteParticipant) => {
      emitWatchers();
      emitHands();
      if (isHostParticipant(p)) syncHost();
    })
    .on(RoomEvent.ParticipantDisconnected, (p: RemoteParticipant) => {
      emitWatchers();
      emitHands();
      if (isHostParticipant(p)) syncHost();
    })
    .on(RoomEvent.ParticipantAttributesChanged, (_changed: Record<string, string>, p: Participant) => {
      emitHands();
      if (isHostParticipant(p)) syncHost();
    })
    .on(RoomEvent.TrackSubscribed, (_track: RemoteTrack, _pub: RemoteTrackPublication, p: RemoteParticipant) => {
      if (isHostParticipant(p)) syncHost();
    })
    .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack, _pub: RemoteTrackPublication, p: RemoteParticipant) => {
      if (isHostParticipant(p)) syncHost(track);
    })
    // Told after the publication has been taken off the host, so this reading is always the settled one.
    .on(RoomEvent.TrackUnpublished, (_pub: RemoteTrackPublication, p: RemoteParticipant) => {
      if (isHostParticipant(p)) syncHost();
    })
    .on(RoomEvent.TrackMuted, (_pub: TrackPublication, p: Participant) => {
      if (isHostParticipant(p)) syncHost();
    })
    .on(RoomEvent.TrackUnmuted, (_pub: TrackPublication, p: Participant) => {
      if (isHostParticipant(p)) syncHost();
    })
    .on(RoomEvent.AudioPlaybackStatusChanged, () => {
      callbacks.onAudioPlaybackBlocked(!room.canPlaybackAudio);
    });

  const abandon = () => {
    detachAudio();
    void room.disconnect(true);
  };
  if (signal) {
    if (signal.aborted) throw new Error("closed");
    signal.addEventListener("abort", abandon, { once: true });
  }

  callbacks.onConnectionState("connecting");
  try {
    await room.connect(url, token, { autoSubscribe: true });
  } catch (err) {
    signal?.removeEventListener("abort", abandon);
    callbacks.onConnectionState("disconnected");
    void room.disconnect();
    throw err;
  }
  signal?.removeEventListener("abort", abandon);
  if (signal?.aborted) {
    detachAudio();
    void room.disconnect(true);
    throw new Error("closed");
  }

  callbacks.onConnectionState("connected");
  callbacks.onLocalIdentity(room.localParticipant.identity || null);
  callbacks.onAudioPlaybackBlocked(!room.canPlaybackAudio);
  emitWatchers();
  emitHands();
  syncHost();

  return {
    setVolume: (nextVolume) => {
      volume = Math.max(0, Math.min(1, nextVolume));
      attachedMic?.setVolume(volume);
      attachedScreenAudio?.setVolume(volume);
    },
    startAudio: async () => {
      await room.startAudio();
      callbacks.onAudioPlaybackBlocked(!room.canPlaybackAudio);
    },
    disconnect: async () => {
      detachAudio();
      await room.disconnect(true);
    },
  };
}
