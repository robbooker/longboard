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

// #573: Collapsible, virtualized Watching list helpers (stays fast at 700+ attendees).
export const WATCHING_FILTER_THRESHOLD = 12;
export const WATCHING_ROW_HEIGHT = 34;
export const WATCHING_MAX_VISIBLE_ROWS = 12;
export const WATCHING_LIST_MAX_HEIGHT = WATCHING_ROW_HEIGHT * WATCHING_MAX_VISIBLE_ROWS;
export const WATCHING_OVERSCAN = 6;

const WATCHING_STORAGE_PREFIX = "longboard-stage-watching-open-v1";

/** Per-admin localStorage key for Remembering Watching open/closed state. */
export function watchingStorageKey(accountId?: string | null): string {
  const clean = typeof accountId === "string" ? accountId.trim() : "";
  return clean ? `${WATCHING_STORAGE_PREFIX}:${clean}` : WATCHING_STORAGE_PREFIX;
}

/** Reads remembered Watching open/closed state. Closed (false) by default; safe when storage is unavailable. */
export function readWatchingOpen(accountId?: string | null): boolean {
  try {
    if (typeof window === "undefined" || !window.localStorage) return false;
    return window.localStorage.getItem(watchingStorageKey(accountId)) === "1";
  } catch {
    return false;
  }
}

/** Persists Watching open/closed state per admin; silently ignores storage failures. */
export function writeWatchingOpen(open: boolean, accountId?: string | null): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(watchingStorageKey(accountId), open ? "1" : "0");
  } catch {
    // Storage disabled or full.
  }
}

/** Case-insensitive substring filter for attendee names. */
export function filterStageAttendees<T extends Pick<StageAttendee, "name">>(attendees: readonly T[], query: string): readonly T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return attendees;
  return attendees.filter((person) => person.name.toLowerCase().includes(needle));
}

export type AttendeeWindow = {
  start: number;
  end: number;
  topPad: number;
  bottomPad: number;
  totalHeight: number;
};

/**
 * Computes the virtualized slice [start, end) to mount for a fixed-height scrolling attendee list.
 * At 700 names with 12 visible rows and 6 rows of overscan, mounts at most ~24 DOM nodes.
 */
export function stageAttendeeWindow(
  total: number,
  scrollTop: number,
  viewportHeight = WATCHING_LIST_MAX_HEIGHT,
  rowHeight = WATCHING_ROW_HEIGHT,
  overscan = WATCHING_OVERSCAN,
): AttendeeWindow {
  const count = Math.max(0, Math.floor(total));
  if (count === 0) return { start: 0, end: 0, topPad: 0, bottomPad: 0, totalHeight: 0 };
  const safeRow = Math.max(1, rowHeight);
  const safeScroll = Math.max(0, Number.isFinite(scrollTop) ? scrollTop : 0);
  const safeViewport = Math.max(safeRow, Number.isFinite(viewportHeight) ? viewportHeight : WATCHING_LIST_MAX_HEIGHT);
  const visibleRows = Math.ceil(safeViewport / safeRow);
  const firstVisible = Math.floor(safeScroll / safeRow);
  const start = Math.max(0, firstVisible - overscan);
  const end = Math.min(count, firstVisible + visibleRows + overscan);
  const totalHeight = count * safeRow;
  return {
    start,
    end,
    topPad: start * safeRow,
    bottomPad: Math.max(0, (count - end) * safeRow),
    totalHeight,
  };
}
