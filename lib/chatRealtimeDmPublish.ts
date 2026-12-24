// Server only: tells the members of a DM conversation that it changed (lib/chatRealtimeDm.ts).
import type { SupabaseClient } from "@supabase/supabase-js";
import { after } from "next/server";
import { CHAT_UUID } from "./chatMembers";
import {
  CHAT_DM_SIGNAL_EVENT,
  chatDmAudience,
  chatDmLiveEnabled,
  chatDmSignal,
  chatDmSignalChannel,
  type ChatDmChange,
} from "./chatRealtimeDm";
import { chatRealtimePublisher } from "./chatRealtimePublish";

/**
 * Best-effort: one signal to each of these members' own channels. Never throws: the database is
 * the source of truth, and every window still re-reads on a slow timer if a signal is lost.
 * The payload is built here from the conversation id and the kind of change alone, so no caller
 * can put message text, a name or anything else into it.
 */
export async function publishDmSignal(memberIds: readonly string[], conversationId: string, change: ChatDmChange): Promise<void> {
  try {
    if (!chatDmLiveEnabled(process.env.CHAT_DM_LIVE)) return;
    const signal = chatDmSignal(conversationId, change);
    const members = [...new Set(memberIds.filter((id) => typeof id === "string" && CHAT_UUID.test(id)).map((id) => id.toLowerCase()))];
    if (!signal || !members.length) return;
    const client = chatRealtimePublisher();
    if (!client) return;
    await Promise.all(members.map((id) => client.channels.get(chatDmSignalChannel(id)).publish(CHAT_DM_SIGNAL_EVENT, signal)));
  } catch {
    console.info("[chat-realtime] dm-publish-failed");
  }
}

/**
 * Who is told of this change, read from the database at the moment it is published (never from
 * the request): both members of the conversation, or only the member who acted. The acting
 * account must itself be one of the two; anything else (or any read error) tells nobody.
 */
export async function dmSignalRecipients(
  admin: SupabaseClient,
  actorUserId: string,
  conversationId: string,
  audience: "both" | "actor",
): Promise<string[]> {
  try {
    const [actor, conversation] = await Promise.all([
      admin.from("longboard_chat_members").select("id").eq("user_id", actorUserId).maybeSingle(),
      admin.from("longboard_chat_conversations").select("requester_id,recipient_id").eq("id", conversationId).maybeSingle(),
    ]);
    const actorId = (actor.data as { id?: string } | null)?.id;
    const row = conversation.data as { requester_id?: string; recipient_id?: string } | null;
    if (actor.error || conversation.error || !actorId || !row?.requester_id || !row.recipient_id) return [];
    const pair = [row.requester_id, row.recipient_id];
    if (!pair.includes(actorId)) return [];
    return audience === "actor" ? [actorId] : pair;
  } catch {
    return [];
  }
}

/**
 * After the response: signal a DM change that `actorUserId` just made through `action` (a DM
 * route action name, or "reaction"). Call it only once the database accepted the change. Never
 * fails the caller.
 */
export function publishDmChangeAfterResponse(admin: SupabaseClient, actorUserId: string, conversationId: unknown, action: string): void {
  const plan = chatDmAudience(action);
  if (!plan || typeof conversationId !== "string" || !CHAT_UUID.test(conversationId)) return;
  try {
    if (!chatDmLiveEnabled(process.env.CHAT_DM_LIVE) || !chatRealtimePublisher()) return;
  } catch {
    return;
  }
  const publish = async () => {
    const members = await dmSignalRecipients(admin, actorUserId, conversationId, plan.audience);
    await publishDmSignal(members, conversationId, plan.change);
  };
  try {
    after(publish);
  } catch {
    // Outside a request scope (scripts, tests): publish directly; it never throws.
    void publish();
  }
}
