// #562 Booker Stock Club: members chat there while a webinar is live in the room, and only then.
// "Live" is the database's answer (public.chat_club_live, 20261202120000_chat_club_live_chat.sql):
// the club has an open broadcast that was seen live recently. The club's database guard asks the
// same function, so a post this lets through is never refused there for being early or late.
import type { SupabaseClient } from "@supabase/supabase-js";
import { canChatInLiveClub, type ChatEntitlements, type ChatWriteSource } from "./chatAccess";

/** What a member is told when the club's chat is closed. */
export const CLUB_CHAT_CLOSED = "Booker Stock Club chat opens while a webinar is live.";
/** Members chat in words: files stay with admins there. */
export const CLUB_CHAT_NO_FILES = "Files are off in Booker Stock Club chat.";

/** Whether a webinar is live in the club right now. A failed read is "no" (fails closed). */
export async function clubWebinarLive(db: SupabaseClient): Promise<boolean> {
  try {
    const { data, error } = await db.rpc("chat_club_live");
    return !error && data === true;
  } catch {
    return false;
  }
}

/**
 * Whether this sign-in may chat in the club now: the right kind of sign-in (canChatInLiveClub, which
 * needs no database), and then a live webinar. Nothing is read for anyone who could not chat anyway.
 */
export async function mayChatInLiveClub(db: SupabaseClient, access: ChatEntitlements, source?: ChatWriteSource) {
  return canChatInLiveClub(access, source) && (await clubWebinarLive(db));
}
