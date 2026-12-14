import type { SupabaseClient } from "@supabase/supabase-js";
import { publishRoomEvent } from "./chatRealtimePublish";

/**
 * Best-effort deferred sweep of due Booker Stock Club (`club`) webinar chats.
 * Calls `public.clear_due_chat_club_webinar_chats()`, which only clears `club`
 * broadcasts ended more than 10 minutes ago when no `club` broadcast is currently
 * open (and retries any previously failed/unfinished clear automatically).
 *
 * Never throws: failures are logged with `console.error` so stage sync and cron
 * jobs are never disrupted. When one or more messages are permanently deleted,
 * publishes the same realtime signal as an admin hard delete so open windows
 * drop the rows immediately without a page reload.
 */
export async function clearDueClubWebinarChats(db: SupabaseClient): Promise<number> {
  try {
    const { data, error } = await db.rpc("clear_due_chat_club_webinar_chats");
    if (error) {
      console.error("[chat-club-webinar-clear] sweep rpc failed", error.message);
      return 0;
    }
    const deleted = typeof data === "number" && Number.isFinite(data) ? data : 0;
    if (deleted > 0) {
      await publishRoomEvent("club", { kind: "changed", topics: ["history", "room"] });
    }
    return deleted;
  } catch (err) {
    console.error("[chat-club-webinar-clear] sweep unexpected error", err instanceof Error ? err.message : err);
    return 0;
  }
}
