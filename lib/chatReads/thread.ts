import { readRoomWindow, roomWindowQuery, ChatWindowError } from "./window";
import { mergeConfirmedMessages } from "@/lib/chatPendingMessages";
import { withMessageMemberships } from "@/lib/chatMembershipProjection";
import { applyAttachmentMedia, messageAttachmentMedia } from "@/lib/chatAttachmentMedia";
import { withAnsweredMessages } from "./answered";
import { THREAD_WINDOW_MAX } from "@/lib/chatThreadWindow";
import { NextRequest, NextResponse } from "next/server";

import { canAccessChatRoom } from "@/lib/chatAccess";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { CHAT_UUID } from "@/lib/chatMembers";
import { parseChatRoom, isRecordingRoom, isWhatsNewRoom } from "@/lib/publicChat";

const fields =
  "id,room_slug,guest_id,member_id,agent_id,author_label,body,bot_slug,reply_to_id,created_at,edited_at,deleted_at,removed,revision,attachment_ids,client_id,buddy_status,unread_seq";

import type { ChatAuthResult } from "@/lib/chatAuth";
export async function readThread(req: NextRequest, auth: ChatAuthResult) {
  const json = (body: unknown, status = 200) =>
    NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  const room = parseChatRoom(req.nextUrl.searchParams.get("room")),
    id = req.nextUrl.searchParams.get("messageId") || "";
  if (!room || !CHAT_UUID.test(id)) return json({ error: "Invalid conversation." }, 400);
  if (!canAccessChatRoom(auth.access, room)) return json({ error: "Room not available." }, 403);
  if (isRecordingRoom(room)) return json({ error: "Replies are disabled in recording channels." }, 403);
  if (isWhatsNewRoom(room)) return json({ error: "Replies are off in What's New?" }, 403);
  if (room === "short-selling-news") return json({ error: "Replies are off in Short Selling News." }, 403);
  if (room === "sol-alerts") return json({ error: "Replies are off in SOL Alerts." }, 403);
  if (room === "options-alerts") return json({ error: "Replies are off in The Options Guy Alerts." }, 403);
  const idsParam = req.nextUrl.searchParams.get("ids");
  const knownIds = idsParam ? idsParam.split(",") : [];
  if (knownIds.length > 200 || knownIds.some((id) => !CHAT_UUID.test(id)))
    return json({ error: "invalid_message_ids" }, 400);
  const db = createChatAdminClient();
  if (!db) return json({ error: "Conversation unavailable." }, 503);
  const parent = await db
    .from("longboard_chat_messages")
    .select(fields)
    .eq("room_slug", room)
    .eq("removed", false)
    .eq("id", id)
    .maybeSingle();
  if (parent.error) return json({ error: "Conversation unavailable." }, 503);
  if (!parent.data) return json({ error: "This comment was deleted or is unavailable." }, 404);
  // path=1: the conversation's chain above this message, outermost first, for a jump to a reply.
  // A chain broken by a removed message lists only the conversation this reply belongs to.
  let path: { path: string[]; pathComplete: boolean } | undefined;
  if (req.nextUrl.searchParams.get("path") === "1") {
    const ids: string[] = [];
    let up = (parent.data as { reply_to_id: string | null }).reply_to_id;
    while (up && ids.length < 50) {
      ids.unshift(up);
      const row = await db
        .from("longboard_chat_messages")
        .select("id,reply_to_id")
        .eq("room_slug", room)
        .eq("removed", false)
        .eq("id", up)
        .maybeSingle();
      if (row.error) return json({ error: "Conversation unavailable." }, 503);
      if (!row.data) break;
      up = row.data.reply_to_id;
    }
    const parentId = ids.at(-1);
    path = up ? { path: parentId ? [parentId] : [], pathComplete: false } : { path: ids, pathComplete: true };
  }
  let window;
  try {
    window = roomWindowQuery(req.nextUrl.searchParams);
  } catch (e) {
    return json({ error: e instanceof ChatWindowError ? e.message : "invalid_window" }, 400);
  }
  if (window.enabled) {
    try {
      // #363: a range is the window the open thread already holds (open-ended when it reaches the
      // newest reply), so it reads up to the thread window's size; other pages read 100.
      const limit = window.range ? THREAD_WINDOW_MAX : 100;
      const page = await readRoomWindow(db, room, id, req.nextUrl.searchParams, fields, limit);
      const deleted = knownIds.length
        ? await db
            .from("longboard_chat_messages")
            .select(fields)
            .eq("room_slug", room)
            .eq("reply_to_id", id)
            .eq("removed", true)
            .in("id", knownIds)
            .limit(200)
        : { data: [], error: null };
      if (deleted.error) return json({ error: "Replies unavailable." }, 503);
      const canonical = mergeConfirmedMessages(page.messages, deleted.data ?? []),
        rows = [parent.data as unknown as (typeof canonical)[number], ...canonical],
        [members, media, replies] = await Promise.all([
          withMessageMemberships(db, rows, auth),
          messageAttachmentMedia(db, { room }, rows),
          withAnsweredMessages(db, room, canonical),
        ]),
        projected = withAnswered(applyAttachmentMedia(members, media), replies);
      return json({ ...page, ...path, parent: projected[0], replies: projected.slice(1), messages: undefined });
    } catch (e) {
      return json(
        { error: e instanceof ChatWindowError ? e.message : "Replies unavailable." },
        e instanceof ChatWindowError ? e.status : 503,
      );
    }
  }
  const replies = await db
    .from("longboard_chat_messages")
    .select(fields)
    .eq("room_slug", room)
    .eq("removed", false)
    .eq("reply_to_id", id)
    .order("unread_seq", { ascending: false })
    .limit(101);
  if (replies.error) return json({ error: "Replies unavailable." }, 503);
  const deleted = knownIds.length
    ? await db
        .from("longboard_chat_messages")
        .select(fields)
        .eq("room_slug", room)
        .eq("reply_to_id", id)
        .eq("removed", true)
        .in("id", knownIds)
        .limit(200)
    : { data: [], error: null };
  if (deleted.error) return json({ error: "Replies unavailable." }, 503);
  const canonical = mergeConfirmedMessages((replies.data ?? []).slice(0, 100).reverse(), deleted.data ?? []);
  const rows = [parent.data, ...canonical];
  const [members, media, answered] = await Promise.all([
    withMessageMemberships(db, rows, auth),
    messageAttachmentMedia(db, { room }, rows),
    withAnsweredMessages(db, room, canonical),
  ]);
  const projected = withAnswered(applyAttachmentMedia(members, media), answered);
  return json({
    ...path,
    parent: projected[0],
    replies: projected.slice(1),
    hasMore: (replies.data?.length ?? 0) > 100,
  });
}

/** #301: carry each reply's "replying to" target onto its projected row. */
function withAnswered<T extends { id: string }>(rows: T[], replies: Array<{ id: string; answered_id?: string | null; answered?: unknown }>): T[] {
  const byId = new Map(replies.filter((reply) => reply.answered).map((reply) => [reply.id, reply]));
  return rows.map((row) => {
    const reply = byId.get(row.id);
    return reply ? { ...row, answered_id: reply.answered_id, answered: reply.answered } : row;
  });
}
