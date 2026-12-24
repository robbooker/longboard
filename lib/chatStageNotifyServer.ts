// #503 Stage mode: the database and after-the-response side of lib/chatStageNotify.ts.
// #524: the message is a Longboard Bot post and each broadcast has a row in chat_stage_broadcasts;
// both are written by the database functions of 20261126120000_chat_stage_broadcasts.sql, so a
// notice and its record can never part. A bell entry is a chat_room_mentions row (whose insert
// queues the phone notification, with the room's mute checked by the database then and again at
// delivery). Phones are sent by the push queue's own cron (every minute), not from here.
import type { SupabaseClient } from "@supabase/supabase-js";
import { after } from "next/server";
import { createChatAdminClient } from "./chatAdmin";
import { aiInsightsOrigin } from "./chatAiInsightsServer";
import { clearDueClubWebinarChats } from "./chatClubWebinarClear";
import { forgetLiveBroadcasts } from "./chatGoLiveAlertsServer";
import { publishRoomEvent } from "./chatRealtimePublish";
import { isStageRoom } from "./chatStageLive";
import {
  STAGE_BELL_PAGE,
  STAGE_DROP_GRACE_MS,
  stageCopyId,
  stageCopyRooms,
  syncStageNotice,
  type StageBroadcast,
  type StageNoticeStore,
  type StageSyncResult,
} from "./chatStageNotify";
import {
  forgetStageState,
  stageNoticeLookDone,
  stageNoticeLookStarted,
  stageStoppedFor,
  stageVideoRoom,
  type StageIngress,
  type StageVideoApi,
} from "./chatStageVideo";
import type { ChatRoom } from "./publicChat";
import {
  forgetStudioLive,
  readStudioLiveStrict,
  studioMembersEnabled,
  type StudioLiveState,
} from "./studioServer";

const failed = (what: string): never => {
  throw new Error(`stage_notice_${what}`);
};
const time = (value: unknown) => (typeof value === "string" ? Date.parse(value) : NaN);
const BROADCAST_COLUMNS = "notice_id,started_at,last_live_at,ended_at,recording_url,recording_source,notified_at,created_at";
type BroadcastRow = Record<string, unknown>;
const broadcastOf = (row: BroadcastRow): StageBroadcast => ({
  id: String(row.notice_id),
  startedAt: time(row.started_at) || 0,
  lastLiveAt: time(row.last_live_at) || 0,
  endedAt: time(row.ended_at) || null,
  recordingUrl: typeof row.recording_url === "string" ? row.recording_url : null,
  recordingSource: row.recording_source === "post" || row.recording_source === "admin" ? row.recording_source : null,
  notifiedAt: time(row.notified_at) || null,
  createdAt: time(row.created_at) || 0,
});

/** #524: the room's most recently announced broadcast (one indexed read), or null. */
export async function latestStageBroadcast(db: SupabaseClient, room: ChatRoom): Promise<StageBroadcast | null> {
  const { data, error } = await db
    .from("chat_stage_broadcasts")
    .select(BROADCAST_COLUMNS)
    .eq("room_slug", room)
    .order("created_at", { ascending: false })
    .limit(1);
  if (error || !data) return failed("read");
  return data[0] ? broadcastOf(data[0] as BroadcastRow) : null;
}

/**
 * A notice's words changed (posted, ended, back, a recording): everyone showing its room reloads
 * it, and (#537) so does everyone showing a room that holds one of its copies. Never throws.
 */
export async function stageNoticeChanged(room: ChatRoom): Promise<void> {
  await Promise.all([room, ...stageCopyRooms(room)].map((slug) => publishRoomEvent(slug, { kind: "changed", topics: ["history"] })));
}

/**
 * The Go Live alert's host: the account that started this broadcast in the Studio, written once (a
 * host already on record is never replaced) and only while the broadcast is open. `host` is always
 * the account of a verified sign-in (the Studio's own live call), never a value from a request.
 * true when this call recorded it. Never throws: without it the alert names the room alone, and a
 * database without the column yet (the app shipped before its migration) only answers false.
 */
export async function recordStageBroadcastHost(db: SupabaseClient, id: string, host: string): Promise<boolean> {
  try {
    const { data, error } = await db
      .from("chat_stage_broadcasts")
      .update({ host_user_id: host })
      .eq("notice_id", id)
      .is("ended_at", null)
      .is("host_user_id", null)
      .select("notice_id");
    if (error || !Array.isArray(data) || data.length === 0) return false;
    forgetLiveBroadcasts();
    return true;
  } catch {
    return false;
  }
}

/**
 * `actor`: the admin whose own player or action reported the broadcast; they get no bell entry from this call.
 * `host`: the account that is live in the Studio and made this call (lib/studioChange.ts), recorded
 * on a broadcast this call announces before anyone is told of it. Not the same as `actor`: an admin
 * whose player reported a StreamYard broadcast is not its host.
 */
export function stageNoticeStore(db: SupabaseClient, actor?: string | null, host?: string | null): StageNoticeStore {
  // Everyone showing the room reloads it (and their bell); never throws.
  // #537: and everyone showing a room that holds a copy of this room's notice (Webinars only).
  const changed = (room: ChatRoom) => stageNoticeChanged(room);
  const call = async (name: string, args: Record<string, unknown>, what: string) => {
    const { data, error } = await db.rpc(name, args);
    if (error) return failed(what);
    return data as unknown;
  };
  return {
    latest: (room) => latestStageBroadcast(db, room),
    broadcast: async (id) => {
      const { data, error } = await db.from("chat_stage_broadcasts").select(BROADCAST_COLUMNS).eq("notice_id", id).limit(1);
      if (error || !data) return failed("read");
      return data[0] ? broadcastOf(data[0] as BroadcastRow) : null;
    },
    open: async (id, room, body, startedAt, staleBody) => {
      const { data, error } = await db.rpc("chat_stage_broadcast_open", {
        p_id: id,
        p_room: room,
        p_body: body,
        p_started_at: new Date(startedAt).toISOString(),
        p_stale_body: staleBody,
      });
      // 23505: the room already has an open broadcast, written by another server this very moment.
      if (error) return error.code === "23505" ? false : failed("post");
      const result = data as { posted?: boolean; closed?: number } | null;
      if (result?.posted === true && host) await recordStageBroadcastHost(db, id, host);
      if (result?.posted === true || result?.closed) await changed(room);
      return result?.posted === true;
    },
    seen: async (id, at, gap) => {
      const { error } = await db
        .from("chat_stage_broadcasts")
        .update({ last_live_at: new Date(at).toISOString() })
        .eq("notice_id", id)
        .is("ended_at", null)
        .lt("last_live_at", new Date(at - gap).toISOString());
      if (error) return failed("seen");
    },
    close: async (room, id, body, endedAt) => {
      const closed = (await call("chat_stage_broadcast_close", { p_id: id, p_body: body, p_ended_at: new Date(endedAt).toISOString() }, "close")) === true;
      if (closed) await changed(room);
      return closed;
    },
    reopen: async (room, id, body) => {
      const { data, error } = await db.rpc("chat_stage_broadcast_reopen", { p_id: id, p_body: body });
      if (error) return error.code === "23505" ? false : failed("reopen");
      if (data === true) await changed(room);
      return data === true;
    },
    notifyPage: async (id, room) => {
      const result = (await call("chat_stage_broadcast_notify", { p_id: id, p_skip: actor ?? null, p_limit: STAGE_BELL_PAGE }, "notify")) as { done?: boolean; added?: number } | null;
      // The bells only: the rows arrived after the message's own signal.
      if (result?.added) await publishRoomEvent(room, { kind: "changed", topics: [] });
      return { done: result?.done === true };
    },
    copy: async (id, rooms, body) => {
      const result = (await call(
        "chat_stage_broadcast_copy_post",
        { p_id: id, p_rooms: rooms, p_ids: rooms.map((room) => stageCopyId(id, room)), p_body: body },
        "copy",
      )) as { rooms?: unknown } | null;
      const posted = Array.isArray(result?.rooms) ? result.rooms : [];
      await Promise.all(
        rooms.filter((room) => posted.includes(room)).map((room) => publishRoomEvent(room, { kind: "changed", topics: ["history"] })),
      );
    },
  };
}

/** #521: a look is owed again when it has not reported back this long after the grace it may have to wait out. */
const STAGE_NOTICE_LOOK_SLACK_MS = 2_000;

/**
 * After the response is sent: bring the room's "live now" message in line with LiveKit and, when
 * this call is the one that announced a new broadcast, write its bell entries (#524: the push
 * queue's cron sends the phones; nothing is drained here). Never throws and never delays the caller. `actor` is the admin whose action this is (they are not notified).
 * #512 `tellRoom`: for a caller that has not told the room anything itself (the status noticing
 * what a missed webhook would have said). When the message really changed here (a broadcast
 * announced, back, or over), everyone showing the room is told to ask its status again. The message
 * changes once however many servers look, so the room is told once.
 */
/**
 * Awaitable notice sync used by both `stageNoticeAfterResponse` and the Studio live route/webhook
 * (which chains `syncLiveBroadcastAttendees` after it).
 * - With the Studio member switch off: reads only `api.ingresses` (unchanged).
 * - With the switch on: reads Studio strictly (LiveKit errors throw and do nothing, never closing a live broadcast).
 *   - When both a real ingress and Studio are publishing: clamps publishing start times to the earliest
 *     so overlap never produces a "new" broadcast verdict.
 *   - When Studio is not live in a room with no StreamYard ingress: keeps a `{ publishing: false }`
 *     placeholder so an open Studio broadcast gets the same 20 s drop grace before closing.
 */
export async function syncStageNoticeNow(
  room: ChatRoom,
  api: StageVideoApi,
  actor?: string | null,
  options?: {
    tellRoom?: boolean;
    store?: StageNoticeStore;
    wait?: (ms: number) => Promise<unknown>;
    now?: () => number;
    origin?: string;
    readStudioLive?: (room: ChatRoom) => Promise<StudioLiveState>;
    /** The account live in the Studio that made this call: see stageNoticeStore. */
    host?: string | null;
  },
): Promise<StageSyncResult | null> {
  // #524: a room that does not offer live video has no notice (and no look is owed for it).
  if (!isStageRoom(room)) return null;
  stageNoticeLookStarted(room, STAGE_DROP_GRACE_MS + STAGE_NOTICE_LOOK_SLACK_MS);
  try {
    let store = options?.store;
    let db: SupabaseClient | null = null;
    if (!store) {
      db = createChatAdminClient();
      if (!db) return null;
      store = stageNoticeStore(db, actor, options?.host);
    }
    const readStudio = options?.readStudioLive ?? ((r: ChatRoom) => readStudioLiveStrict(r));
    const ingresses = async () => {
      const raw = await api.ingresses(stageVideoRoom(room));
      const list: Pick<StageIngress, "publishing" | "startedAt" | "activeAt">[] = raw.map((ingress) => ({ ...ingress }));
      if (studioMembersEnabled(room)) {
        const studio = await readStudio(room);
        if (studio.live) {
          const realPublishing = list.filter((ingress) => ingress.publishing);
          if (realPublishing.length > 0) {
            const starts = [
              ...realPublishing.map((ingress) => ingress.startedAt ?? 0),
              studio.startedAt ?? 0,
            ].filter((t) => t > 0);
            const earliest = starts.length ? Math.min(...starts) : undefined;
            for (const ingress of realPublishing) {
              if (earliest !== undefined && ingress.startedAt) ingress.startedAt = earliest;
            }
            list.push({ publishing: true, ...(earliest !== undefined ? { startedAt: earliest } : {}) });
          } else {
            list.push({ publishing: true, ...(studio.startedAt ? { startedAt: studio.startedAt } : {}) });
          }
        } else if (list.length === 0) {
          list.push({ publishing: false });
        }
      }
      return list;
    };
    const result = await syncStageNotice(
      {
        store,
        ingresses,
        wait: options?.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
        now: options?.now ?? Date.now,
        origin: options?.origin ?? aiInsightsOrigin(),
        stoppedFor: () => stageStoppedFor(room),
        // #524: a webhook or an admin's action says "now"; the status noticing by itself (tellRoom) does not.
        timely: !options?.tellRoom,
      },
      room,
    );
    stageNoticeLookDone(room);
    if (options?.tellRoom && (result === "announced" || result === "resumed" || result === "ended")) {
      forgetStageState(room);
      forgetStudioLive(room);
      await publishRoomEvent(room, { kind: "changed", topics: ["stage"] });
    }
    if (room === "club" && db) {
      // Best-effort deferred sweep inside the existing after() work (never throws).
      await clearDueClubWebinarChats(db);
    }
    return result;
  } catch {
    // No message text, key or address is ever logged from here.
    console.info("[chat-stage] notice-failed");
    return null;
  }
}

export function stageNoticeAfterResponse(room: ChatRoom, api: StageVideoApi, actor?: string | null, options?: { tellRoom?: boolean }): void {
  // #524: a room that does not offer live video has no notice (and no look is owed for it).
  if (!isStageRoom(room)) return;
  // #521: remembered until it reports back. A look that never does (see lib/chatStageVideo.ts) is
  // run again by the room's next status answer once the grace and a little more have passed.
  stageNoticeLookStarted(room, STAGE_DROP_GRACE_MS + STAGE_NOTICE_LOOK_SLACK_MS);
  const run = async () => {
    await syncStageNoticeNow(room, api, actor, options);
  };
  try {
    after(run);
  } catch {
    // Outside a request (tests, scripts).
    void run();
  }
}
