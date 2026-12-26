// Post in the private Mgmt chat room as "Booker Bot", with the service role and
// public.send_chat_room_message: the same database call a member's own post makes, so the room's
// guards, mentions and phone pushes all apply. Used by scripts/mgmt-room-post.ts (the ops session)
// and the watchdog cron (lib/opsWatchdogServer.ts). Booker Bot must be listed for the room
// (chat_bot_accounts.allowed_rooms contains 'mgmt'); without that nothing is posted.
// clientId names the post: sending the same clientId again posts nothing new.
import type { SupabaseClient } from "@supabase/supabase-js";
import { findBookerBotMemberId } from "@/lib/chatBotDm";
import { processChatPushJobs } from "@/lib/chatPush";
import { publishRoomEvent } from "@/lib/chatRealtimePublish";

export const MGMT_ROOM = "mgmt";

export type MgmtBotPostResult =
  | { status: "posted"; messageId: string }
  | { status: "duplicate"; messageId: string | null }
  | { status: "failed"; reason: "bot_not_found" | "room_check_failed" | "bot_not_listed" | "send_failed" | "not_posted"; detail?: string };

export async function postMgmtRoomAsBot(db: SupabaseClient, input: { body: string; clientId: string; reply?: string | null }): Promise<MgmtBotPostResult> {
  const botMemberId = await findBookerBotMemberId(db);
  if (!botMemberId) return { status: "failed", reason: "bot_not_found" };
  const member = await db.from("longboard_chat_members").select("user_id").eq("id", botMemberId).maybeSingle();
  const account = (member.data as { user_id?: string } | null)?.user_id;
  if (member.error || !account) return { status: "failed", reason: "bot_not_found" };
  // The send function trusts its caller for the room rule, so ask the database first.
  const allowed = await db.rpc("chat_account_has_room", { p_account: account, p_room: MGMT_ROOM });
  if (allowed.error) return { status: "failed", reason: "room_check_failed" };
  if (allowed.data !== true) return { status: "failed", reason: "bot_not_listed" };

  const { data, error } = await db.rpc("send_chat_room_message", {
    p_user: account,
    p_room: MGMT_ROOM,
    p_body: input.body,
    p_reply: input.reply ?? null,
    p_files: [],
    p_client: input.clientId,
  });
  if (error || !data) return { status: "failed", reason: "send_failed" };
  const result = data as { status?: string; message?: Record<string, unknown> & { id?: string } };
  if (result.status === "duplicate") return { status: "duplicate", messageId: result.message?.id ?? null };
  if (result.status !== "sent" || !result.message?.id) return { status: "failed", reason: "not_posted", detail: result.status ?? "unknown" };
  const { memberships: _badges, ...row } = result.message;
  await publishRoomEvent(MGMT_ROOM, { kind: "message", eventType: "INSERT", row }).catch(() => {});
  await processChatPushJobs().catch(() => {});
  return { status: "posted", messageId: result.message.id };
}
