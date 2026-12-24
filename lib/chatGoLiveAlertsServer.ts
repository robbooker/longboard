// #668 Go Live alerts, the server's side: which broadcasts are open right now in the rooms one
// account may open. Read with the bell (lib/chatReads/activity.ts); see lib/chatGoLiveAlerts.ts.
import type { SupabaseClient } from "@supabase/supabase-js";
import { GO_LIVE_SEEN_WITHIN_MS, type LiveBroadcast } from "./chatGoLiveAlerts";
import { isStageRoom } from "./chatStageLive";
import type { ChatRoom } from "./publicChat";

/** A routine re-check (the bell's timer) may take this instance's answer of the last few seconds. */
export const LIVE_TIMER_SHARE_MS = 10_000;
/**
 * A read prompted by a change shares an answer this old at most. A webinar starting makes every
 * open window re-read its bell within a few seconds (and so does any message in any room): with
 * this, and concurrent reads joined into one, that is about one query a second per instance
 * however many windows are open. A window that shares an answer from just before the change
 * hears of it on its next read (the notice's bell entries prompt one, and the timer after that).
 */
export const LIVE_SIGNAL_SHARE_MS = 1_500;
/** The read never holds the bell's answer up longer than this; then the answer says nothing about live rooms. */
export const LIVE_READ_TIMEOUT_MS = 2_000;
let recent: { at: number; rows: LiveBroadcast[] } | null = null;
let inFlight: Promise<LiveBroadcast[] | null> | null = null;
export function forgetLiveBroadcastsForTests() {
  recent = null;
  inFlight = null;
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
    .limit(50)
    .abortSignal(AbortSignal.timeout(LIVE_READ_TIMEOUT_MS));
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
 * Reads wanted at the same moment are one query, and an answer is shared for a moment: ten
 * seconds for a routine timer read (`mayUseRecent`), a second or two for a read prompted by a change.
 * undefined when the read failed or took too long: the caller then says nothing about live rooms,
 * and the page keeps the alerts it has (never an empty list, which would clear them). Never throws.
 */
export async function readLiveBroadcasts(
  db: SupabaseClient,
  rooms: readonly string[],
  mayUseRecent: boolean,
  now = Date.now(),
): Promise<LiveBroadcast[] | undefined> {
  try {
    const share = mayUseRecent ? LIVE_TIMER_SHARE_MS : LIVE_SIGNAL_SHARE_MS;
    let rows = recent && now - recent.at < share ? recent.rows : null;
    if (!rows) {
      if (!inFlight) {
        const read: Promise<LiveBroadcast[] | null> = readOpenBroadcasts(db, now)
          .catch(() => null)
          .then((value) => {
            if (value) recent = { at: now, rows: value };
            if (inFlight === read) inFlight = null;
            return value;
          });
        inFlight = read;
      }
      rows = await inFlight;
      if (!rows) return undefined;
    }
    return rows.filter((row) => rooms.includes(row.room));
  } catch {
    return undefined;
  }
}
