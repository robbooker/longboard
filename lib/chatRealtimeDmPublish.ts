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
  type ChatDmExpected,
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
 * The other member is told only while they could read the conversation: not once either has
 * blocked the other, and not once the request was declined (the same rule as the DM read route).
 * So a block takes effect on the very next change, with no token to wait out.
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
      admin.from("longboard_chat_conversations").select("requester_id,recipient_id,status").eq("id", conversationId).maybeSingle(),
    ]);
    const actorId = (actor.data as { id?: string } | null)?.id;
    const row = conversation.data as { requester_id?: string; recipient_id?: string; status?: string } | null;
    if (actor.error || conversation.error || !actorId || !row?.requester_id || !row.recipient_id) return [];
    const pair = [row.requester_id, row.recipient_id];
    if (!pair.includes(actorId) || !pair.every((id) => CHAT_UUID.test(id))) return [];
    if (audience === "actor" || row.status === "declined") return [actorId];
    const [a, b] = pair;
    const blocks = await admin
      .from("longboard_chat_blocks")
      .select("blocker_id")
      .or(`and(blocker_id.eq.${a},blocked_id.eq.${b}),and(blocker_id.eq.${b},blocked_id.eq.${a})`)
      .limit(1);
    // A block either way, or not knowing: only the actor's own windows.
    if (blocks.error || blocks.data?.length) return [actorId];
    return pair;
  } catch {
    return [];
  }
}

/**
 * After the response: signal a DM change that `actorUserId` just made through `action` (a DM
 * route action name, or "reaction"). Call it only once the database accepted the change. Never
 * fails the caller. Returns what was scheduled (the route puts it in its answer as `dmSignal`, so
 * the acting window knows to expect its own copy), or null when nothing is published.
 */
export function publishDmChangeAfterResponse(admin: SupabaseClient, actorUserId: string, conversationId: unknown, action: string): ChatDmExpected | null {
  const plan = chatDmAudience(action);
  if (!plan || typeof conversationId !== "string" || !CHAT_UUID.test(conversationId)) return null;
  try {
    if (!chatDmLiveEnabled(process.env.CHAT_DM_LIVE) || !chatRealtimePublisher()) return null;
  } catch {
    return null;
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
  return { conversationId: conversationId.toLowerCase(), change: plan.change };
}

/**
 * A send or a request wrote a message only if the database's answer carries one, made just now.
 * A repeat request to a conversation that already exists writes nothing (no message comes back),
 * and neither does a replayed send (the stored message comes back, old): neither is signalled, so
 * nobody can make another member's windows read again without writing something.
 */
export function dmSendWroteMessage(data: unknown, now = Date.now()): boolean {
  const message = (data as { message?: { id?: unknown; created_at?: unknown } | null } | null)?.message;
  if (!message || typeof message.id !== "string") return false;
  const created = Date.parse(String(message.created_at));
  return Number.isFinite(created) && Math.abs(now - created) < 60_000;
}
