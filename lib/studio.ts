// Pure helpers for the browser Studio (Stage 2).
// No server, database, or LiveKit SDK imports so this file works on server and client and is unit-tested directly.
import { isStageRoom } from "./chatStageLive";
import { parseChatRoom, type ChatRoom } from "./publicChat";

/**
 * Prefix for Studio LiveKit rooms: always "studio-<room slug>".
 * MUST NOT start with "chat-": existing stage webhooks, notices, LIVE badges and attendance
 * only act on "chat-<slug>" (chatRoomOfStageVideoRoom in lib/chatStageVideo.ts).
 */
export const STUDIO_ROOM_PREFIX = "studio-";
export const STUDIO_HOST_IDENTITY = "studio-host";
export const STUDIO_WATCH_IDENTITY_PREFIX = "studio-watch-";
export const STUDIO_TOKEN_TTL_SECONDS = 10 * 60;

export const studioVideoRoom = (room: ChatRoom): string => `${STUDIO_ROOM_PREFIX}${room}`;

export function isStudioRoom(room: unknown): room is ChatRoom {
  return typeof room === "string" && room.length > 0 && isStageRoom(room) && parseChatRoom(room) === room;
}

/** Strictly parses a stage room slug; returns null for missing, invalid, or non-stage rooms. */
export function parseStudioRoom(value: unknown): ChatRoom | null {
  return isStudioRoom(value) ? value : null;
}

export type StudioRole = "host" | "watch";

export function parseStudioRole(value: unknown): StudioRole | null {
  return value === "host" || value === "watch" ? value : null;
}

export function studioWatchIdentity(randomHex: string): string {
  return `${STUDIO_WATCH_IDENTITY_PREFIX}${randomHex}`;
}

export function isStudioWatcherIdentity(identity: unknown): boolean {
  return typeof identity === "string" && identity.startsWith(STUDIO_WATCH_IDENTITY_PREFIX);
}

/** Broadcast layouts carried on the host participant's LiveKit attributes. */
export type StudioLayout = "screen-corner" | "side" | "camera";
export const STUDIO_LAYOUTS: readonly { id: StudioLayout; label: string }[] = [
  { id: "screen-corner", label: "Screen + corner" },
  { id: "side", label: "Side by side" },
  { id: "camera", label: "Camera only" },
];
export const DEFAULT_STUDIO_LAYOUT: StudioLayout = "screen-corner";

export function parseStudioLayout(value: unknown): StudioLayout {
  return value === "screen-corner" || value === "side" || value === "camera"
    ? value
    : DEFAULT_STUDIO_LAYOUT;
}

export const STUDIO_NAME_MAX_LENGTH = 80;

export function sanitizeStudioName(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, STUDIO_NAME_MAX_LENGTH);
}

/** Shared broadcast state propagated via the host participant's LiveKit attributes. */
export type StudioBroadcastState = {
  live: boolean;
  startedAt: number | null;
  layout: StudioLayout;
  name: string;
};

export const INITIAL_STUDIO_BROADCAST_STATE: StudioBroadcastState = {
  live: false,
  startedAt: null,
  layout: DEFAULT_STUDIO_LAYOUT,
  name: "",
};

export function studioStateToAttributes(state: StudioBroadcastState): Record<string, string> {
  const startedAt =
    state.live && typeof state.startedAt === "number" && Number.isFinite(state.startedAt) && state.startedAt > 0
      ? String(Math.floor(state.startedAt))
      : "";
  return {
    live: state.live ? "1" : "0",
    startedAt,
    layout: parseStudioLayout(state.layout),
    name: sanitizeStudioName(state.name),
  };
}

export function parseStudioAttributes(
  attributes: Record<string, string> | null | undefined,
): StudioBroadcastState {
  if (!attributes) return { ...INITIAL_STUDIO_BROADCAST_STATE };
  const live = attributes.live === "1";
  const rawStarted = attributes.startedAt ? Number(attributes.startedAt) : Number.NaN;
  const startedAt = live && Number.isFinite(rawStarted) && rawStarted > 0 ? Math.floor(rawStarted) : null;
  return {
    live,
    startedAt,
    layout: parseStudioLayout(attributes.layout),
    name: sanitizeStudioName(attributes.name ?? ""),
  };
}

/**
 * Effective picture composition given the chosen layout and which video tracks exist.
 * - With no screen share running, the camera fills the picture whatever the layout says.
 * - With the camera off and a screen share on, the screen fills the picture whatever the layout says.
 * - With both running, the host's chosen layout applies.
 */
export type StudioComposition = "empty" | "camera-only" | "screen-only" | "screen-corner" | "side";

export function resolveStudioComposition(
  layout: StudioLayout,
  tracks: { hasCamera: boolean; hasScreen: boolean },
): StudioComposition {
  if (!tracks.hasCamera && !tracks.hasScreen) return "empty";
  if (!tracks.hasScreen && tracks.hasCamera) return "camera-only";
  if (tracks.hasScreen && !tracks.hasCamera) return "screen-only";
  return layout === "camera" ? "camera-only" : layout;
}

/** Screen-share encoding presets. */
export type StudioQualityPresetId = "sharp" | "standard" | "light";

export type StudioQualityPreset = {
  id: StudioQualityPresetId;
  label: string;
  summary: string;
  width: number;
  height: number;
  fps: number;
  maxBitrateBps: number;
  contentHint: "detail";
  degradationPreference: "maintain-resolution";
};

export const STUDIO_QUALITY_PRESETS: Record<StudioQualityPresetId, StudioQualityPreset> = {
  sharp: {
    id: "sharp",
    label: "Sharp",
    summary: "Up to 4K · 15 fps · 6 Mbps",
    width: 3840,
    height: 2160,
    fps: 15,
    maxBitrateBps: 6_000_000,
    contentHint: "detail",
    degradationPreference: "maintain-resolution",
  },
  standard: {
    id: "standard",
    label: "Standard",
    summary: "Up to 1440p · 15 fps · 3 Mbps",
    width: 2560,
    height: 1440,
    fps: 15,
    maxBitrateBps: 3_000_000,
    contentHint: "detail",
    degradationPreference: "maintain-resolution",
  },
  light: {
    id: "light",
    label: "Light",
    summary: "Up to 1080p · 15 fps · 1.5 Mbps",
    width: 1920,
    height: 1080,
    fps: 15,
    maxBitrateBps: 1_500_000,
    contentHint: "detail",
    degradationPreference: "maintain-resolution",
  },
};

export const STUDIO_QUALITY_ORDER: readonly StudioQualityPresetId[] = ["sharp", "standard", "light"];
export const DEFAULT_STUDIO_QUALITY: StudioQualityPresetId = "standard";

export function parseStudioQuality(value: unknown): StudioQualityPresetId {
  return value === "sharp" || value === "standard" || value === "light" ? value : DEFAULT_STUDIO_QUALITY;
}

/** Camera capture & publish settings (720p @ 30 fps, simulcast on, ~1.7 Mbps top layer). */
export const STUDIO_CAMERA_PRESET = {
  width: 1280,
  height: 720,
  fps: 30,
  maxBitrateBps: 1_700_000,
  simulcast: true,
} as const;

export function studioDisplaySurfaceLabel(surface: string | undefined | null): "screen" | "window" | "tab" {
  if (surface === "window") return "window";
  if (surface === "browser") return "tab";
  return "screen";
}

/** Minimal outbound track stat shape compatible with components/chat/hostTest/types.ts OutboundTrackStat. */
export type StudioOutboundStatRow = {
  trackSid: string;
  source: string;
  kind: "video" | "audio";
  width: number | null;
  height: number | null;
  fps: number | null;
  bitrateBps: number | null;
  qualityLimitationReason: string | null;
};

/**
 * Estimates the bitrate (bps) that one full-size viewer receives:
 * - For each video track (grouped by trackSid), takes ONLY the top simulcast layer
 *   (highest resolution among active layers, falling back to highest bitrate).
 * - Adds all audio tracks (microphone + shared tab audio).
 */
export function viewerBitrateBps(rows: readonly StudioOutboundStatRow[]): number {
  const videoByTrack = new Map<string, StudioOutboundStatRow[]>();
  let audioBps = 0;

  for (const row of rows) {
    if (row.kind === "audio") {
      if (row.bitrateBps !== null && Number.isFinite(row.bitrateBps) && row.bitrateBps > 0) {
        audioBps += row.bitrateBps;
      }
      continue;
    }
    const key = row.trackSid || row.source;
    const list = videoByTrack.get(key);
    if (list) list.push(row);
    else videoByTrack.set(key, [row]);
  }

  let videoBps = 0;
  for (const layers of videoByTrack.values()) {
    const active = layers.filter((r) => r.bitrateBps !== null && Number.isFinite(r.bitrateBps) && r.bitrateBps > 0);
    if (!active.length) continue;
    let top = active[0];
    for (let i = 1; i < active.length; i++) {
      const candidate = active[i];
      const topH = top.height ?? 0;
      const candH = candidate.height ?? 0;
      if (candH > topH || (candH === topH && (candidate.bitrateBps ?? 0) > (top.bitrateBps ?? 0))) {
        top = candidate;
      }
    }
    videoBps += top.bitrateBps ?? 0;
  }

  return videoBps + audioBps;
}

/** Converts a bitrate in bits/second into decimal megabytes (10^6 bytes) per minute. */
export function bpsToMbPerMinute(bps: number): number {
  if (!Number.isFinite(bps) || bps <= 0) return 0;
  return (bps * 60) / 8 / 1_000_000;
}

export function formatViewerMbPerMinute(bps: number): string {
  const mb = bpsToMbPerMinute(bps);
  if (mb <= 0) return "—";
  if (mb < 1) return `about ${mb.toFixed(1)} MB per viewer per minute`;
  return `about ${Math.round(mb)} MB per viewer per minute`;
}

/** Plain-English warnings whenever WebRTC reports a non-"none" qualityLimitationReason. */
export function qualityLimitationWarnings(
  rows: readonly Pick<StudioOutboundStatRow, "source" | "qualityLimitationReason">[],
): string[] {
  const reasons = new Set<string>();
  for (const row of rows) {
    const r = row.qualityLimitationReason?.trim().toLowerCase();
    if (r && r !== "none") reasons.add(r);
  }
  const warnings: string[] = [];
  for (const reason of reasons) {
    if (reason === "bandwidth") warnings.push("Upload bandwidth is limiting video quality");
    else if (reason === "cpu") warnings.push("CPU load is limiting video quality");
    else warnings.push(`Video quality limited (${reason})`);
  }
  return warnings;
}

/** Concise per-track sent size and fps summaries (top layer per video track). */
export function summarizeSentVideoTracks(rows: readonly StudioOutboundStatRow[]): string[] {
  const byTrack = new Map<string, StudioOutboundStatRow[]>();
  for (const row of rows) {
    if (row.kind !== "video") continue;
    const key = row.trackSid || row.source;
    const list = byTrack.get(key);
    if (list) list.push(row);
    else byTrack.set(key, [row]);
  }
  const summaries: string[] = [];
  for (const layers of byTrack.values()) {
    let best = layers[0];
    for (let i = 1; i < layers.length; i++) {
      const c = layers[i];
      if ((c.height ?? 0) > (best.height ?? 0) || ((c.height ?? 0) === (best.height ?? 0) && (c.bitrateBps ?? 0) > (best.bitrateBps ?? 0))) {
        best = c;
      }
    }
    const label = best.source === "screen_share" ? "Screen" : best.source === "camera" ? "Camera" : best.source;
    const dims = best.width && best.height ? `${best.width}×${best.height}` : "—";
    const fps = best.fps !== null ? `${Math.round(best.fps)} fps` : "— fps";
    summaries.push(`${label} ${dims} @ ${fps}`);
  }
  return summaries;
}
