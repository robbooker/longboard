// #570 Webinar attendees: pure helpers shared by server routes, UI, and unit tests.
// No database, LiveKit, or React imports here.
import { isStageViewerIdentity } from "./chatStageHand";
import { isStageRoom } from "./chatStageLive";
import { chatRoomOfStageVideoRoom, STAGE_BROADCAST_IDENTITY, type StageWebhookEvent } from "./chatStageVideo";
import type { ChatRoom } from "./publicChat";

export type StageAttendee = {
  /** Opaque stable key for React lists (never an email or raw account UUID). */
  key: string;
  name: string;
  isAdmin: boolean;
  watching: boolean;
  firstJoinedAt: string;
  secondsWatched: number;
};

export type StageBroadcastSummary = {
  id: string;
  startedAt: string;
  endedAt: string | null;
  attendeeCount: number;
};

export type StageAttendeesLiveResponse = {
  live: {
    broadcastId: string;
    startedAt: string;
    watching: StageAttendee[];
  } | null;
  broadcasts: StageBroadcastSummary[];
};

export type StageBroadcastAttendeesResponse = {
  broadcast: {
    id: string;
    startedAt: string;
    endedAt: string | null;
  };
  totalCount: number;
  attendees: StageAttendee[];
};

export type StageAttendanceWebhook = {
  room: ChatRoom;
  action: "join" | "leave";
  identity: string;
  name: string;
  at: number;
};

/**
 * Extracts a viewer join/leave attendance event from a verified LiveKit webhook.
 * Returns null for non-stage rooms, non-viewer identities (such as stage-broadcast), or other events.
 */
export function stageWebhookAttendance(event: StageWebhookEvent, now = Date.now()): StageAttendanceWebhook | null {
  if (event.event !== "participant_joined" && event.event !== "participant_left") return null;
  const room = chatRoomOfStageVideoRoom(event.room);
  if (!room || !isStageRoom(room)) return null;
  if (!event.participant || event.participant === STAGE_BROADCAST_IDENTITY || !isStageViewerIdentity(event.participant))
    return null;
  const at = typeof event.createdAt === "number" && Number.isFinite(event.createdAt) && event.createdAt > 0 ? event.createdAt : now;
  return {
    room,
    action: event.event === "participant_joined" ? "join" : "leave",
    identity: event.participant,
    name: typeof event.participantName === "string" ? event.participantName.trim().slice(0, 100) : "",
    at,
  };
}

/** Alphabetical by display name (case-insensitive), tie-breaking by firstJoinedAt then key. */
export function sortStageAttendees<T extends Pick<StageAttendee, "name" | "firstJoinedAt" | "key">>(attendees: readonly T[]): T[] {
  return [...attendees].sort((a, b) => {
    const byName = a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    if (byName !== 0) return byName;
    if (a.firstJoinedAt !== b.firstJoinedAt) return a.firstJoinedAt < b.firstJoinedAt ? -1 : 1;
    return a.key.localeCompare(b.key);
  });
}

/** Effective watched seconds for a row: stored total plus live stretch if still active. */
export function effectiveWatchedSeconds(
  totalSeconds: number,
  activeJoinedAt: string | null | undefined,
  nowMs = Date.now(),
): number {
  const base = Number.isFinite(totalSeconds) && totalSeconds > 0 ? Math.floor(totalSeconds) : 0;
  if (!activeJoinedAt) return base;
  const started = Date.parse(activeJoinedAt);
  if (Number.isNaN(started) || nowMs <= started) return base;
  return base + Math.floor((nowMs - started) / 1000);
}

/** Human-friendly watched duration: "< 1 min", "1 min", "14 min", "1 hr 5 min". */
export function formatMinutesWatched(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  if (safe < 60) return "< 1 min";
  const mins = Math.round(safe / 60);
  if (mins < 60) return `${mins} min`;
  const hours = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem ? `${hours} hr ${rem} min` : `${hours} hr`;
}

/** Plain-text copy list: attendee display names, one per line, in alphabetical order. */
export function attendeeCopyText(attendees: readonly Pick<StageAttendee, "name" | "firstJoinedAt" | "key">[]): string {
  return sortStageAttendees(attendees)
    .map((a) => a.name.trim() || "A member")
    .join("\n");
}
