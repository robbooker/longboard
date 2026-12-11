// #570 Webinar attendees: server-only database and LiveKit reconciliation helpers.
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createChatAdminClient } from "./chatAdmin";
import { publishRoomEventAfterResponse } from "./chatRealtimePublish";
import { isStageViewerIdentity, type StageHandApi } from "./chatStageHand";
import { stageHandApi } from "./chatStageLiveKit";
import {
  effectiveWatchedSeconds,
  sortStageAttendees,
  type StageAttendanceWebhook,
  type StageAttendee,
  type StageAttendeesLiveResponse,
  type StageBroadcastAttendeesResponse,
  type StageBroadcastSummary,
} from "./chatStageAttendees";
import { STAGE_BROADCAST_IDENTITY, stageVideoConfig, stageVideoRoom } from "./chatStageVideo";
import type { ChatRoom } from "./publicChat";
import { studioAttendanceIdentityOf, studioVideoRoom } from "./studio";
import { studioMembersEnabled } from "./studioServer";

export const STAGE_ATTENDEES_HISTORY_LIMIT = 20;

type AttendeeRow = {
  notice_id: string;
  account_id: string;
  display_name: string;
  is_admin: boolean;
  first_joined_at: string;
  last_seen_at: string;
  total_seconds: number;
  active_joined_at: string | null;
};

type BroadcastRow = {
  notice_id: string;
  started_at: string;
  ended_at: string | null;
};

/** Opaque stable React key scoped to (broadcast, account) so raw account UUIDs are not exposed. */
export function attendeeKey(noticeId: string, accountId: string): string {
  return createHash("sha256").update(`${noticeId}:${accountId}`).digest("hex").slice(0, 16);
}

function toAttendee(row: AttendeeRow, nowMs: number): StageAttendee {
  return {
    key: attendeeKey(row.notice_id, row.account_id),
    name: row.display_name || "A member",
    isAdmin: row.is_admin === true,
    watching: row.active_joined_at !== null,
    firstJoinedAt: row.first_joined_at,
    secondsWatched: effectiveWatchedSeconds(row.total_seconds, row.active_joined_at, nowMs),
  };
}

/**
 * Reconciles an open broadcast against LiveKit's current participant list when available.
 * Never throws: if LiveKit is unreachable or unconfigured, falls back to the stored rows.
 */
export async function syncLiveBroadcastAttendees(
  db: SupabaseClient,
  room: ChatRoom,
  noticeId: string,
  handsApi?: Pick<StageHandApi, "participants"> | null,
  nowMs = Date.now(),
): Promise<void> {
  const api = handsApi !== undefined ? handsApi : (() => {
    const config = stageVideoConfig();
    return config ? stageHandApi(config) : null;
  })();
  if (!api) return;
  try {
    const [stageParticipants, studioParticipants] = await Promise.all([
      api.participants(stageVideoRoom(room)),
      studioMembersEnabled(room) ? api.participants(studioVideoRoom(room)) : Promise.resolve([]),
    ]);
    const stageIdentities = stageParticipants
      .map((p) => p.identity)
      .filter((id) => id !== STAGE_BROADCAST_IDENTITY && isStageViewerIdentity(id));
    const studioIdentities = studioParticipants
      .map((p) => studioAttendanceIdentityOf(p.identity))
      .filter((id): id is string => id !== null);
    const identities = [...new Set([...stageIdentities, ...studioIdentities])];
    await db.rpc("chat_stage_attendee_sync", {
      p_notice_id: noticeId,
      p_identities: identities,
      p_at: new Date(nowMs).toISOString(),
    });
  } catch {
    // LiveKit hiccup: keep serving the stored attendance rows.
  }
}

/**
 * Records a verified LiveKit participant_joined / participant_left webhook in chat_stage_attendees
 * and sends a lightweight admin-only attendees refresh nudge when a row changed.
 */
export async function recordStageAttendanceWebhook(
  attendance: StageAttendanceWebhook,
  dbClient?: SupabaseClient | null,
): Promise<boolean> {
  const db = dbClient ?? createChatAdminClient();
  if (!db) return false;
  const iso = new Date(attendance.at).toISOString();
  try {
    const { data, error } =
      attendance.action === "join"
        ? await db.rpc("chat_stage_attendee_join", {
            p_room: attendance.room,
            p_identity: attendance.identity,
            p_display_name: attendance.name || null,
            p_at: iso,
          })
        : await db.rpc("chat_stage_attendee_leave", {
            p_room: attendance.room,
            p_identity: attendance.identity,
            p_at: iso,
          });
    if (error || data !== true) return false;
    publishRoomEventAfterResponse(attendance.room, { kind: "changed", topics: ["stage"], attendees: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Admin read: currently watching attendees (if a broadcast is live) plus the last 20 broadcasts of the room.
 */
export async function readStageLiveAndHistory(
  db: SupabaseClient,
  room: ChatRoom,
  options?: { handsApi?: Pick<StageHandApi, "participants"> | null; nowMs?: number },
): Promise<StageAttendeesLiveResponse> {
  const nowMs = options?.nowMs ?? Date.now();
  const { data: broadcastRows, error: broadcastErr } = await db
    .from("chat_stage_broadcasts")
    .select("notice_id,started_at,ended_at")
    .eq("room_slug", room)
    .order("created_at", { ascending: false })
    .limit(STAGE_ATTENDEES_HISTORY_LIMIT);
  if (broadcastErr || !broadcastRows) throw new Error("stage_attendees_read");
  const rows = broadcastRows as BroadcastRow[];
  const open = rows.find((r) => r.ended_at === null) ?? null;

  if (open) {
    await syncLiveBroadcastAttendees(db, room, open.notice_id, options?.handsApi, nowMs);
  }

  const noticeIds = rows.map((r) => r.notice_id);
  const counts = new Map<string, number>();
  let liveWatching: StageAttendee[] = [];

  if (noticeIds.length > 0) {
    const { data: allRows, error: attErr } = await db
      .from("chat_stage_attendees")
      .select("notice_id,account_id,display_name,is_admin,first_joined_at,last_seen_at,total_seconds,active_joined_at")
      .in("notice_id", noticeIds);
    if (attErr || !allRows) throw new Error("stage_attendees_read");
    for (const row of allRows as AttendeeRow[]) {
      counts.set(row.notice_id, (counts.get(row.notice_id) ?? 0) + 1);
      if (open && row.notice_id === open.notice_id && row.active_joined_at !== null) {
        liveWatching.push(toAttendee(row, nowMs));
      }
    }
    liveWatching = sortStageAttendees(liveWatching);
  }

  const broadcasts: StageBroadcastSummary[] = rows.map((r) => ({
    id: r.notice_id,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    attendeeCount: counts.get(r.notice_id) ?? 0,
  }));

  return {
    live: open
      ? {
          broadcastId: open.notice_id,
          startedAt: open.started_at,
          watching: liveWatching,
        }
      : null,
    broadcasts,
  };
}

/**
 * Admin read: full "Who watched" attendee list for one broadcast of a room (null if not found in that room).
 */
export async function readStageBroadcastAttendees(
  db: SupabaseClient,
  room: ChatRoom,
  broadcastId: string,
  options?: { handsApi?: Pick<StageHandApi, "participants"> | null; nowMs?: number },
): Promise<StageBroadcastAttendeesResponse | null> {
  const nowMs = options?.nowMs ?? Date.now();
  const { data: broadcastRows, error: broadcastErr } = await db
    .from("chat_stage_broadcasts")
    .select("notice_id,started_at,ended_at")
    .eq("room_slug", room)
    .eq("notice_id", broadcastId)
    .limit(1);
  if (broadcastErr || !broadcastRows) throw new Error("stage_attendees_read");
  const broadcast = (broadcastRows as BroadcastRow[])[0];
  if (!broadcast) return null;

  if (broadcast.ended_at === null) {
    await syncLiveBroadcastAttendees(db, room, broadcast.notice_id, options?.handsApi, nowMs);
  }

  const { data: attendeeRows, error: attErr } = await db
    .from("chat_stage_attendees")
    .select("notice_id,account_id,display_name,is_admin,first_joined_at,last_seen_at,total_seconds,active_joined_at")
    .eq("notice_id", broadcastId);
  if (attErr || !attendeeRows) throw new Error("stage_attendees_read");

  const attendees = sortStageAttendees((attendeeRows as AttendeeRow[]).map((row) => toAttendee(row, nowMs)));
  return {
    broadcast: {
      id: broadcast.notice_id,
      startedAt: broadcast.started_at,
      endedAt: broadcast.ended_at,
    },
    totalCount: attendees.length,
    attendees,
  };
}
