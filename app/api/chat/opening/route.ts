import { NextRequest, NextResponse } from "next/server";
import { requireChatUser } from "@/lib/chatAuth";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { canAccessChatRoom, canUseDirectMessages } from "@/lib/chatAccess";
import { CHAT_UUID, findChatMember } from "@/lib/chatMembers";
import { parseChatRoom } from "@/lib/publicChat";
import { readRoomOpening, readRoomReadMarker } from "@/lib/chatRoomOpening";
import { openingWithPage, roomSwitchOneRequest } from "@/lib/chatRoomSwitch";
export const dynamic = "force-dynamic";
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
/** A fresh read-marker snapshot. Never use the client coordinator's cached activity here. */
export async function GET(req: NextRequest) {
  const auth = await requireChatUser(req);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  const conversation = req.nextUrl.searchParams.get("conversation");
  const thread = req.nextUrl.searchParams.get("thread");
  const room = parseChatRoom(req.nextUrl.searchParams.get("room"));
  if (
    (thread && !CHAT_UUID.test(thread)) ||
    (thread && conversation) ||
    (conversation ? !CHAT_UUID.test(conversation) : !room)
  )
    return json({ error: "invalid_target" }, 400);
  if (conversation && !canUseDirectMessages(auth.access))
    return json({ error: "direct_messages_unavailable" }, 403);
  if (!conversation && !canAccessChatRoom(auth.access, room!)) return json({ error: "room_forbidden" }, 403);
  const db = createChatAdminClient();
  if (!db) return json({ error: "unavailable" }, 503);
  try {
    // The room's read marker needs only the account, so it is read while the member is looked up
    // (with the one-request switch off it is read after, as it was).
    const marker = conversation || !roomSwitchOneRequest() ? undefined : readRoomReadMarker(db, auth.user.id, room!);
    // Nobody waits for it when there is no member (or the lookup fails); its failure is then not an error here.
    marker?.catch(() => undefined);
    const member = await findChatMember(db, auth.user.id);
    if (!member) return json({ error: "member_required" }, 403);
    if (conversation) {
      const c = await db
        .from("longboard_chat_conversations")
        .select("id,requester_id,recipient_id,requester_read_seq,recipient_read_seq,status")
        .eq("id", conversation)
        .or(`requester_id.eq.${member.id},recipient_id.eq.${member.id}`)
        .maybeSingle();
      if (c.error) throw c.error;
      if (!c.data || c.data.status === "declined") return json({ error: "conversation_not_found" }, 404);
      const other = c.data.requester_id === member.id ? c.data.recipient_id : c.data.requester_id;
      const blocks = await db
        .from("longboard_chat_blocks")
        .select("blocker_id")
        .or(
          `and(blocker_id.eq.${member.id},blocked_id.eq.${other}),and(blocker_id.eq.${other},blocked_id.eq.${member.id})`,
        )
        .limit(1);
      if (blocks.error) throw blocks.error;
      if (blocks.data?.length) return json({ error: "conversation_not_found" }, 404);
      const through =
        c.data.requester_id === member.id ? c.data.requester_read_seq : c.data.recipient_read_seq;
      const result = await db
        .from("longboard_chat_direct_messages")
        .select("id")
        .eq("conversation_id", conversation)
        .neq("sender_id", member.id)
        .is("deleted_at", null)
        .gt("seq", through)
        .order("seq", { ascending: true })
        .limit(1);
      if (result.error) throw result.error;
      return json({ messageId: result.data?.[0]?.id ?? null });
    }
    if (thread) {
      const opening = await readRoomOpening(db, auth.user.id, member.id, room!, thread, marker);
      return opening.ok ? json(opening.body) : json({ error: opening.error }, opening.status);
    }
    const opening = await readRoomOpening(db, auth.user.id, member.id, room!, undefined, marker);
    if (!opening.ok) return json({ error: opening.error }, opening.status);
    // A room switch: the page of messages around the landing spot rides along (lib/chatRoomSwitch.ts).
    if (req.nextUrl.searchParams.get("page") === "1" && roomSwitchOneRequest())
      return json(await openingWithPage(opening.body, room!, req.nextUrl.searchParams, auth));
    return json(opening.body);
  } catch {
    return json({ error: "opening_unavailable" }, 503);
  }
}
