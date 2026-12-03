import type { ClockSyncSample, WindowStats } from "@/lib/hostTest";

export type HostVideoCodec = "vp8" | "h264" | "vp9" | "av1";
export type CameraResolutionOption = "720p" | "1080p";
export type CameraFpsOption = 15 | 30;
export type ScreenResolutionOption = "1080p" | "1440p" | "2160p";
export type ScreenFpsOption = 5 | 15 | 30;
export type ScreenContentHint = "detail" | "motion";
export type ScreenBitrateMbps = 2 | 4 | 8 | 12;

export type CameraSettings = {
  deviceId: string;
  resolution: CameraResolutionOption;
  frameRate: CameraFpsOption;
  simulcast: boolean;
  codec: HostVideoCodec;
};

export type MicSettings = {
  deviceId: string;
  echoCancellation: boolean;
  noiseSuppression: boolean;
  autoGainControl: boolean;
};

export type ScreenSettings = {
  askAudio: boolean;
  maxResolution: ScreenResolutionOption;
  frameRate: ScreenFpsOption;
  contentHint: ScreenContentHint;
  codec: HostVideoCodec;
  maxBitrateMbps: ScreenBitrateMbps;
};

export type GrantedScreenInfo = {
  displaySurface: string;
  width: number | null;
  height: number | null;
  frameRate: number | null;
  hasAudio: boolean;
  videoLabel: string;
  audioLabel: string | null;
  fallbackUsed: boolean;
};

export type GrantedTrackInfo = {
  label: string;
  deviceId: string | null;
  width?: number | null;
  height?: number | null;
  frameRate?: number | null;
  echoCancellation?: boolean | null;
  noiseSuppression?: boolean | null;
  autoGainControl?: boolean | null;
};

export type DeviceOption = {
  deviceId: string;
  label: string;
  kind: MediaDeviceKind;
};

export type ConnectionUiState =
  | "disconnected"
  | "connecting"
  | "connected"
  | "reconnecting";

export type OutboundTrackStat = {
  key: string;
  trackSid: string;
  trackName: string;
  source: string;
  kind: "video" | "audio";
  rid: string | null;
  codec: string | null;
  encoderImplementation: string | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  bitrateBps: number | null;
  qualityLimitationReason: string | null;
  avgEncodeMs: number | null;
  nackCount: number | null;
  pliCount: number | null;
  retransmittedPacketsSent: number | null;
  rttMs: number | null;
};

export type OutboundStatsSnapshot = {
  atMs: number;
  tracks: OutboundTrackStat[];
  availableOutgoingBitrateBps: number | null;
  connectionRttMs: number | null;
  totalUploadMbps: number;
};

export type InboundTrackStat = {
  key: string;
  trackSid: string;
  trackName: string;
  source: string;
  kind: "video" | "audio";
  participantIdentity: string;
  codec: string | null;
  decoderImplementation: string | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  bitrateBps: number | null;
  packetsLost: number | null;
  jitterBufferDelayMs: number | null;
  framesDropped: number | null;
  freezeCount: number | null;
  totalFreezesDurationSec: number | null;
};

export type InboundStatsSnapshot = {
  atMs: number;
  tracks: InboundTrackStat[];
};

export type RemoteTrackEntry = {
  sid: string;
  name: string;
  source: string;
  kind: "video" | "audio";
  participantIdentity: string;
  isMuted: boolean;
};

export type DelayMeasurement = {
  atMs: number;
  senderFrameMs: number;
  delayMs: number;
  offsetMs: number;
  syncRttMs: number;
};

export type ClockSyncStatus = {
  lastSyncAtMs: number | null;
  best: ClockSyncSample | null;
  repliesInLastBurst: number;
  burstAttempts: number;
};

export type HostTestLogEntry = {
  atMs: number;
  wallTime: string;
  isoTime: string;
  event: string;
  detail: string;
};

export type StatsHistoryEntry =
  | { mode: "send"; atMs: number; outbound: OutboundStatsSnapshot }
  | { mode: "watch"; atMs: number; inbound: InboundStatsSnapshot; delaySummary: WindowStats | null; syncRttMs: number | null };

export type HostTestExportPayload = {
  exportedAt: string;
  mode: "send" | "watch";
  room: string;
  userAgent: string;
  settings: {
    camera?: CameraSettings;
    mic?: MicSettings;
    screen?: ScreenSettings;
  };
  granted: {
    camera?: GrantedTrackInfo | null;
    mic?: GrantedTrackInfo | null;
    screen?: GrantedScreenInfo | null;
  };
  clockSync?: ClockSyncStatus;
  delaySeries: DelayMeasurement[];
  statsHistory: StatsHistoryEntry[];
  eventLog: HostTestLogEntry[];
};
