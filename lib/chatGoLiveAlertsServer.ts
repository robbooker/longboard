// #668 Go Live alerts, the server's side: which broadcasts are open right now in the rooms one
// account may open. Read with the bell (lib/chatReads/activity.ts); see lib/chatGoLiveAlerts.ts.
import type { SupabaseClient } from "@supabase/supabase-js";
import { GO_LIVE_SEEN_WITHIN_MS, type LiveBroadcast } from "./chatGoLiveAlerts";
import { isStageRoom } from "./chatStageLive";
import type { ChatRoom } from "./publicChat";

/** A routine re-check (the bell's timer) may take this instance's answer of the last few seconds. */
const RECENT_MS = 10_000;
let recent: { at: number; rows: LiveBroadcast[] } | null = null;
export function forgetLiveBroadcastsForTests() {
  recent = null;
}

/**
 * Every open broadcast: ended_at null and seen live in the last 15 minutes (a broadcast that never
 * closed must not read as live; the same rule as the Helper's live list), the one that started
 * first on top. One small indexed read of chat_stage_broadcasts (at most one open row per room).
 */
async function readOpenBroadcasts(db: SupabaseClient, now: number): Promise<LiveBroadcast[] | null> {
  if (typeof db.from !== "function") return null;
  const { data, error } = await db
    .from("chat_stage_broadcasts")
    .select("notice_id,room_slug,started_at")
    .is("ended_at", null)
    .gt("last_live_at", new Date(now - GO_LIVE_SEEN_WITHIN_MS).toISOString())
    .order("started_at", { ascending: true })
    .limit(50);
  if (error || !Array.isArray(data)) return null;
  const rows: LiveBroadcast[] = [];
  for (const row of data as Array<{ notice_id?: unknown; room_slug?: unknown }>) {
    if (typeof row.notice_id === "string" && typeof row.room_slug === "string" && isStageRoom(row.room_slug))
      rows.push({ id: row.notice_id, room: row.room_slug as ChatRoom });
  }
  return rows;
}

/**
 * The open broadcasts in `rooms`, the rooms this account may open (allowedChatRooms): a broadcast
 * in any other room is dropped here, on the server, so it is never sent to that account. Carries a
 * broadcast's id and room and nothing else.
 * `mayUseRecent`: a routine timer read shares one answer per instance for a few seconds; a read
 * prompted by a change (a notice posted or ended) always asks the database.
 * undefined when the read failed: the caller then says nothing about live rooms, and the page
 * keeps what it has. Never throws.
 */
export async function readLiveBroadcasts(
  db: SupabaseClient,
  rooms: readonly string[],
  mayUseRecent: boolean,
  now = Date.now(),
): Promise<LiveBroadcast[] | undefined> {
  try {
    let rows = mayUseRecent && recent && now - recent.at < RECENT_MS ? recent.rows : null;
    if (!rows) {
      rows = await readOpenBroadcasts(db, now);
      if (!rows) return undefined;
      recent = { at: now, rows };
    }
    return rows.filter((row) => rooms.includes(row.room));
  } catch {
    return undefined;
  }
}
