// Pure helpers for the browser Studio (Stage 2).
// No server, database, or LiveKit SDK imports so this file works on server and client and is unit-tested directly.
import { isStageRoom, type StageState } from "./chatStageLive";
import { parseStageHandAt, type StageHand, type StageHandParticipant } from "./chatStageHand";
import type { StageAttendanceWebhook } from "./chatStageAttendees";
import { STAGE_VIEWER_SEATS, type StageWebhookEvent } from "./chatStageVideo";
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

/** Parses a Studio LiveKit room name ("studio-<slug>") into a valid studio chat room, or null. */
export function chatRoomOfStudioVideoRoom(name: unknown): ChatRoom | null {
  if (typeof name !== "string" || !name.startsWith(STUDIO_ROOM_PREFIX)) return null;
  return parseStudioRoom(name.slice(STUDIO_ROOM_PREFIX.length));
}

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

const STUDIO_WATCH_MEMBER_ID_RE = /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,78}[A-Za-z0-9])?$/;
const STUDIO_WATCH_IDENTITY_RE = /^studio-watch-([A-Za-z0-9](?:[A-Za-z0-9_-]{0,78}[A-Za-z0-9])?)-([0-9a-f]{4})$/;
const STUDIO_WATCH_IDENTITY_MAX_LENGTH = 120;

/** Two seats per member in a Studio LiveKit room, matching StreamYard stage seats. */
export const STUDIO_WATCH_SEATS = STAGE_VIEWER_SEATS;

/**
 * Formats a Studio watcher identity tied to the member:
 * `studio-watch-<member id>-<4 hex>` (seats use `0001`..`0002`).
 */
export function studioWatchIdentity(memberId: string, randomHex: string): string {
  const cleanMember = memberId.trim();
  const cleanHex = randomHex.trim().toLowerCase();
  if (!STUDIO_WATCH_MEMBER_ID_RE.test(cleanMember)) {
    throw new Error("Invalid Studio watcher member id");
  }
  if (!/^[0-9a-f]{4}$/.test(cleanHex)) {
    throw new Error("Invalid Studio watcher random hex");
  }
  return `${STUDIO_WATCH_IDENTITY_PREFIX}${cleanMember}-${cleanHex}`;
}

/** Deterministic Studio seat identity: `studio-watch-<memberId>-000N` (N = 1..STUDIO_WATCH_SEATS). */
export function studioWatchSeatIdentity(memberId: string, seat: number): string {
  if (!Number.isInteger(seat) || seat < 1 || seat > STUDIO_WATCH_SEATS) {
    throw new Error("Invalid Studio watcher seat");
  }
  return studioWatchIdentity(memberId, seat.toString(16).padStart(4, "0"));
}

/** Every seat identity a member can hold in a Studio room. */
export function studioWatchIdentities(memberId: string): string[] {
  return Array.from({ length: STUDIO_WATCH_SEATS }, (_, index) => studioWatchSeatIdentity(memberId, index + 1));
}

/** Parses a seated Studio watch identity (`studio-watch-<memberId>-000N`, N 1..2), or null. */
export function parseStudioWatchSeat(identity: unknown): { memberId: string; seat: number } | null {
  if (typeof identity !== "string" || identity.length > STUDIO_WATCH_IDENTITY_MAX_LENGTH) return null;
  const match = STUDIO_WATCH_IDENTITY_RE.exec(identity);
  if (!match) return null;
  const seat = Number.parseInt(match[2], 16);
  if (!Number.isInteger(seat) || seat < 1 || seat > STUDIO_WATCH_SEATS) return null;
  return { memberId: match[1], seat };
}

/**
 * Maps a Studio watcher (memberId, seat 1..2) to an attendance identity `<memberId>#5300000N`
 * that satisfies the stage attendee RPC regex and cannot collide with StreamYard seats (`#0000000N`).
 */
export function studioAttendanceIdentity(memberId: string, seat: number): string {
  const cleanMember = memberId.trim();
  if (!STUDIO_WATCH_MEMBER_ID_RE.test(cleanMember)) {
    throw new Error("Invalid Studio attendance member id");
  }
  if (!Number.isInteger(seat) || seat < 1 || seat > STUDIO_WATCH_SEATS) {
    throw new Error("Invalid Studio attendance seat");
  }
  return `${cleanMember}#53${seat.toString(16).padStart(6, "0")}`;
}

/** Maps a seated Studio LiveKit participant identity to its attendance identity, or null. */
export function studioAttendanceIdentityOf(identity: unknown): string | null {
  const parsed = parseStudioWatchSeat(identity);
  return parsed ? studioAttendanceIdentity(parsed.memberId, parsed.seat) : null;
}

/**
 * What a LiveKit webhook means for a Studio room (`studio-<slug>`): host tracks or host leaving,
 * or the room finishing. Rejects non-studio and hostile room names.
 */
export function studioWebhookChange(event: StageWebhookEvent): { room: ChatRoom; live: boolean } | null {
  const room = chatRoomOfStudioVideoRoom(event.room);
  if (!room) return null;
  const host = event.participant === STUDIO_HOST_IDENTITY;
  switch (event.event) {
    case "track_published":
      return host ? { room, live: true } : null;
    case "track_unpublished":
    case "participant_left":
      return host ? { room, live: false } : null;
    case "room_finished":
      return { room, live: false };
    default:
      return null;
  }
}

/**
 * Extracts a Studio watcher join/leave attendance event from a verified LiveKit webhook,
 * mapped to `<memberId>#5300000N`. The host and non-studio/hostile rooms are always ignored.
 */
export function studioWebhookAttendance(
  event: StageWebhookEvent,
  now = Date.now(),
): StageAttendanceWebhook | null {
  if (event.event !== "participant_joined" && event.event !== "participant_left") return null;
  const room = chatRoomOfStudioVideoRoom(event.room);
  if (!room) return null;
  if (!event.participant || event.participant === STUDIO_HOST_IDENTITY) return null;
  const identity = studioAttendanceIdentityOf(event.participant);
  if (!identity) return null;
  const at =
    typeof event.createdAt === "number" && Number.isFinite(event.createdAt) && event.createdAt > 0
      ? event.createdAt
      : now;
  return {
    room,
    action: event.event === "participant_joined" ? "join" : "leave",
    identity,
    name: typeof event.participantName === "string" ? event.participantName.trim().slice(0, 100) : "",
    at,
  };
}

/**
 * Parses the member id from a Studio watch identity (`studio-watch-<member id>-<4 random hex>`),
 * or returns null for any non-watcher or malformed/hostile string.
 */
export function parseStudioWatchMemberId(identity: unknown): string | null {
  if (typeof identity !== "string" || identity.length > STUDIO_WATCH_IDENTITY_MAX_LENGTH) return null;
  const match = STUDIO_WATCH_IDENTITY_RE.exec(identity);
  return match ? match[1] : null;
}

export function isStudioWatcherIdentity(identity: unknown): identity is string {
  return parseStudioWatchMemberId(identity) !== null;
}

/** Whether a Studio watcher identity belongs to the given member id. */
export function studioWatchIsOwn(memberId: string, identity: unknown): boolean {
  return !!memberId && parseStudioWatchMemberId(identity) === memberId;
}

/** Which broadcast source the viewing page (/chat/studio/watch) shows. */
export type StudioWatchSource = "studio" | "streamyard" | "waiting";

/**
 * Pure decision for what the viewing page shows:
 * - Studio host is present and live in `studio-<slug>` -> "studio" (wins if both are live);
 * - otherwise existing stage state for the room is "live" -> "streamyard";
 * - otherwise -> "waiting".
 */
export function selectStudioWatchSource(input: {
  studioHostPresent: boolean;
  studioLive: boolean;
  stageState: StageState;
}): StudioWatchSource {
  if (input.studioHostPresent && input.studioLive) return "studio";
  if (input.stageState === "live") return "streamyard";
  return "waiting";
}

export type StudioWatcher = { memberId: string; name: string };

/**
 * Unique Studio watchers from LiveKit participants, counting each member once
 * regardless of how many tabs they have open.
 */
export function studioUniqueWatchers(
  participants: readonly { identity: string; name?: string }[],
): StudioWatcher[] {
  const byMember = new Map<string, string>();
  for (const p of participants) {
    const memberId = parseStudioWatchMemberId(p.identity);
    if (!memberId) continue;
    const name = sanitizeStudioName(p.name ?? "");
    const existing = byMember.get(memberId);
    if (existing === undefined || (!existing && name)) {
      byMember.set(memberId, name);
    }
  }
  return [...byMember.entries()]
    .map(([memberId, name]) => ({ memberId, name: name || "A member" }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || (a.memberId < b.memberId ? -1 : 1));
}

/**
 * Raised hands in a Studio room (`studio-<slug>`), oldest first, deduplicated per member
 * using `parseStageHandAt` from `lib/chatStageHand.ts`.
 */
export function studioHands(participants: readonly StageHandParticipant[]): StageHand[] {
  const byMember = new Map<string, StageHand>();
  for (const participant of participants) {
    const member = parseStudioWatchMemberId(participant.identity);
    if (!member) continue;
    const at = parseStageHandAt(participant.hand);
    if (at === null) continue;
    const known = byMember.get(member);
    if (!known) {
      byMember.set(member, { member, name: participant.name, at, identities: [participant.identity] });
    } else {
      known.identities.push(participant.identity);
      if (at < known.at) {
        known.at = at;
        known.name = participant.name || known.name;
      }
    }
  }
  return [...byMember.values()].sort((a, b) => a.at - b.at || (a.member < b.member ? -1 : 1));
}

/** Last recorded "MB per viewer per minute" readings by quality preset for the host session table. */
export type StudioQualityReadings = Record<StudioQualityPresetId, string | null>;

export const EMPTY_STUDIO_QUALITY_READINGS: StudioQualityReadings = {
  sharp: null,
  standard: null,
  light: null,
};

export function formatStudioQualityReadingsForCopy(readings: StudioQualityReadings): string {
  return STUDIO_QUALITY_ORDER.map((id) => {
    const label = STUDIO_QUALITY_PRESETS[id].label;
    return `${label}: ${readings[id] ?? "—"}`;
  }).join("\n");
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

/** What a viewer needs to know of one of the host's publications (livekit-client's RemoteTrackPublication fits). */
export type StudioHostPublication<T> = { kind: string; source: string; isMuted: boolean; track?: T };

/**
 * The host's tracks a viewer should be showing and playing right now: subscribed, not muted, and
 * not `gone`. `gone` is the track LiveKit has just said is unsubscribed: livekit-client announces
 * that while the publication still holds the track (it clears it only after the event), so on the
 * word of the publication alone a camera the host turned off would stay on the picture as a dead,
 * black box.
 */
export function studioHostTracks<T>(publications: Iterable<StudioHostPublication<T>>, gone?: unknown): { camera: T | null; screen: T | null; mic: T | null; screenAudio: T | null } {
  const found: { camera: T | null; screen: T | null; mic: T | null; screenAudio: T | null } = { camera: null, screen: null, mic: null, screenAudio: null };
  for (const pub of publications) {
    const track = pub.track;
    if (!track || track === gone || pub.isMuted) continue;
    if (pub.kind === "video") {
      if (pub.source === "camera") found.camera = track;
      else if (pub.source === "screen_share") found.screen = track;
    } else if (pub.kind === "audio") {
      if (pub.source === "microphone") found.mic = track;
      else if (pub.source === "screen_share_audio") found.screenAudio = track;
    }
  }
  return found;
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
