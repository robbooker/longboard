import { allowedChatRooms } from "@/lib/chatAccess";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { requireChatUser, type ChatAuthResult } from "@/lib/chatAuth";
import { CHAT_UUID } from "@/lib/chatMembers";
import { forgetRecentActivity, readActivity } from "@/lib/chatReads/activity";
import { parseChatRoom } from "@/lib/publicChat";
import { parseRoomNotifyLevel } from "@/lib/chatRoomNotify";
import { validToastPreferencePatch } from "@/lib/chatToasts";
import { canAccessSuperstarShorts } from "@/lib/superstarShortsAccess";
import { NextRequest, NextResponse } from "next/server";
export const dynamic = "force-dynamic";
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const cursor = (v: unknown) => Number.isSafeInteger(v) && Number(v) >= 0;
export async function GET(req: NextRequest) {
  return readActivity(req, await requireChatUser(req));
}
export async function POST(req: NextRequest) {
  if (!requestOriginAllowed(req)) return json({ error: "Invalid origin." }, 403);
  const auth = await requireChatUser(req);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  try {
    return await markRead(req, auth);
  } finally {
    // A mark-read must never be undone by a recent cached bell.
    forgetRecentActivity(auth.user.id);
  }
}
async function markRead(req: NextRequest, auth: Extract<ChatAuthResult, { ok: true }>) {
  const body = await req.json().catch(() => null);
  if (body?.kind === "visible") {
    const scope = body.scope;
    if (
      !scope ||
      !["room", "dm"].includes(scope.kind) ||
      !Array.isArray(body.messageIds) ||
      body.messageIds.length < 1 ||
      body.messageIds.length > 100 ||
      body.messageIds.some((id: unknown) => typeof id !== "string" || !CHAT_UUID.test(id)) ||
      new Set(body.messageIds).size !== body.messageIds.length ||
      !cursor(body.mentionThrough) ||
      !cursor(body.reactionThrough)
    )
      return json({ error: "Invalid visible notification snapshot." }, 400);
    const room = scope.kind === "room" ? parseChatRoom(scope.room) : null;
    if (scope.kind === "room" && (!room || scope.conversationId !== undefined))
      return json({ error: "Invalid room." }, 400);
    if (
      scope.kind === "dm" &&
      (typeof scope.conversationId !== "string" ||
        !CHAT_UUID.test(scope.conversationId) ||
        scope.room !== undefined ||
        body.mentionThrough !== 0)
    )
      return json({ error: "Invalid conversation." }, 400);
    if (room && !allowedChatRooms(auth.access).includes(room))
      return json({ error: "Room not available." }, 403);
    const db = createChatAdminClient();
    if (!db) return json({ error: "Notifications unavailable." }, 503);
    const result = await db.rpc("read_visible_chat_notifications", {
      actor: auth.user.id,
      p_room: room,
      p_conversation: scope.kind === "dm" ? scope.conversationId : null,
      p_message_ids: body.messageIds,
      p_mention_through: body.mentionThrough,
      p_reaction_through: body.reactionThrough,
    });
    if (result.error)
      return json(
        { error: "Could not mark visible notifications read." },
        ["room_forbidden", "conversation_unavailable", "member_required"].includes(result.error.message)
          ? 403
          : 503,
      );
    return json({ ok: true });
  }
  if (
    !body ||
    !["mention", "room", "dm", "reaction", "all", "preferences", "toastPreferences", "roomLevel"].includes(body.kind)
  )
    return json({ error: "Invalid action." }, 400);
  if (body.kind === "roomLevel") {
    // ROOM-NOTIFY: one row per changed room; "all" is the default, so it removes the row.
    const room = typeof body.room === "string" ? parseChatRoom(body.room) : null;
    const level = parseRoomNotifyLevel(body.level);
    if (!room || !level) return json({ error: "Choose a room and a notification level." }, 400);
    if (!allowedChatRooms(auth.access).includes(room)) return json({ error: "Room not available." }, 403);
    const db = createChatAdminClient();
    if (!db) return json({ error: "Notifications unavailable." }, 503);
    const table = db.from("chat_room_notification_levels");
    const saved =
      level === "all"
        ? await table.delete().eq("account_id", auth.user.id).eq("room_slug", room)
        : await table.upsert(
            { account_id: auth.user.id, room_slug: room, level, updated_at: new Date().toISOString() },
            { onConflict: "account_id,room_slug" },
          );
    return saved.error ? json({ error: "Could not save this room’s notifications." }, 503) : json({ ok: true });
  }
  if (body.kind === "preferences") {
    if (typeof body.replies !== "boolean")
      return json({ error: "Choose whether to receive reply alerts." }, 400);
    const db = createChatAdminClient();
    if (!db) return json({ error: "Notifications unavailable." }, 503);
    const saved = await db
      .from("chat_activity_preferences")
      .upsert({ account_id: auth.user.id, replies: body.replies }, { onConflict: "account_id" });
    return saved.error ? json({ error: "Could not save preferences." }, 503) : json({ ok: true });
  }
  if (body.kind === "toastPreferences") {
    const { kind: _kind, ...rawPatch } = body;
    void _kind;
    const patch = validToastPreferencePatch(rawPatch);
    if (!patch) return json({ error: "Choose at least one pop-up alert setting." }, 400);
    if ("superstar" in patch && !canAccessSuperstarShorts(auth)) {
      return json({ error: "Superstar Shorts pop-up alerts are not available for this account." }, 403);
    }
    // The Stock Club pop-up is only for accounts that can open the Stock Club room.
    if ("club" in patch && !allowedChatRooms(auth.access).includes("club")) {
      return json({ error: "Booker Stock Club pop-up alerts are not available for this account." }, 403);
    }
    const db = createChatAdminClient();
    if (!db) return json({ error: "Notifications unavailable." }, 503);
    const saved = await db
      .from("chat_toast_preferences")
      .upsert(
        { account_id: auth.user.id, ...patch, updated_at: new Date().toISOString() },
        { onConflict: "account_id" },
      );
    return saved.error ? json({ error: "Could not save pop-up alert preferences." }, 503) : json({ ok: true });
  }
  let rooms = allowedChatRooms(auth.access);
  if (body.kind === "room") {
    const room = parseChatRoom(body.room);
    if (!room) return json({ error: "Invalid room." }, 400);
    if (!rooms.includes(room)) return json({ error: "Room not available." }, 403);
    rooms = [room];
  }
  const mentionThrough = ["dm", "reaction"].includes(body.kind) ? 0 : body.mentionThrough;
  const dmThrough = ["dm", "all"].includes(body.kind) ? body.dmThrough : 0;
  const reactionThrough = ["reaction", "all"].includes(body.kind) ? (body.reactionThrough ?? 0) : 0;
  if (
    !cursor(mentionThrough) ||
    !cursor(dmThrough) ||
    !cursor(reactionThrough) ||
    (["mention", "dm", "reaction"].includes(body.kind) &&
      (typeof body.id !== "string" || !CHAT_UUID.test(body.id)))
  )
    return json({ error: "Invalid notification cursor." }, 400);
  if (body.kind === "room" && !cursor(body.roomThrough ?? 0))
    return json({ error: "Invalid room cursor." }, 400);
  const db = createChatAdminClient();
  if (!db) return json({ error: "Notifications unavailable." }, 503);
  if (body.kind === "room" && body.roomThrough) {
    const read = await db.rpc("read_chat_room", {
      actor: auth.user.id,
      room: rooms[0],
      through_seq: body.roomThrough,
    });
    if (read.error) return json({ error: "Could not mark room read." }, 503);
  }
  if (body.kind === "room") {
    // A room sequence cannot prove which notification targets were visible.
    return json({ ok: true });
  }
  if (body.kind === "reaction" || reactionThrough > 0) {
    const result = await db.rpc("read_chat_activity_notifications", {
      actor: auth.user.id,
      rooms,
      mention_through: mentionThrough,
      mention_id: null,
      dm_through: dmThrough,
      dm_conversation: null,
      reaction_through: reactionThrough,
      reaction_id: body.kind === "reaction" ? body.id : null,
    });
    return result.error ? json({ error: "Could not mark notifications read." }, 503) : json({ ok: true });
  }
  const result = await db.rpc("read_chat_activity", {
    actor: auth.user.id,
    rooms,
    mention_through: mentionThrough,
    mention_id: body.kind === "mention" ? body.id : null,
    dm_through: dmThrough,
    dm_conversation: body.kind === "dm" ? body.id : null,
  });
  return result.error ? json({ error: "Could not mark notifications read." }, 503) : json({ ok: true });
}
