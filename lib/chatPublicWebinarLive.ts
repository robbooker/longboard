// #568 Public Webinar: non-admins chat there while a webinar is live in the room, and only then.
// "Live" is the database's answer (public.chat_public_webinar_live,
// 20261204120000_chat_public_webinar_live_chat.sql): public-webinar has an open broadcast that was
// seen live in the last 15 minutes. The room's database guard asks the same function, so a post
// this lets through agrees with the database.
import type { SupabaseClient } from "@supabase/supabase-js";
import { canChatInLivePublicWebinar, type ChatEntitlements, type ChatWriteSource } from "./chatAccess";

/** What a non-admin is told when Public Webinar chat is closed. */
export const PUBLIC_WEBINAR_CLOSED = "Public Webinar chat opens while a webinar is live.";

/** Whether a webinar is live in Public Webinar right now. A failed read is "no" (fails closed). */
export async function publicWebinarLive(db: SupabaseClient): Promise<boolean> {
  try {
    const { data, error } = await db.rpc("chat_public_webinar_live");
    return !error && data === true;
  } catch {
    return false;
  }
}

/**
 * Whether this sign-in may chat in Public Webinar now: the right kind of sign-in
 * (canChatInLivePublicWebinar, which needs no database), and then a live webinar. Nothing is read
 * for anyone who could not chat anyway.
 */
export async function mayChatInLivePublicWebinar(
  db: SupabaseClient,
  access: ChatEntitlements,
  source?: ChatWriteSource,
) {
  return canChatInLivePublicWebinar(access, source) && (await publicWebinarLive(db));
}
