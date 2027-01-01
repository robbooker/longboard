import { withMessageMemberships } from "@/lib/chatMembershipProjection";
import { NextRequest, NextResponse } from "next/server";
import { publishRoomEventAfterResponse } from "@/lib/chatRealtimePublish";
import { requireChatUser } from "@/lib/chatAuth";
import { isChatAdmin } from "@/lib/chatRole";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import {
  canAccessChatRoom,
  canChatInLiveClub,
  canChatInLivePublicWebinar,
  canWriteChatRoom,
} from "@/lib/chatAccess";
import { CLUB_CHAT_CLOSED, mayChatInLiveClub } from "@/lib/chatClubLive";
import { mayChatInLivePublicWebinar, PUBLIC_WEBINAR_CLOSED } from "@/lib/chatPublicWebinarLive";
import { CHAT_UUID } from "@/lib/chatMembers";
import { parseChatRoom } from "@/lib/publicChat";
import { CHAT_MESSAGE_MAX_LENGTH, isOverMessageLimit } from "@/lib/chatMessageLimit";
export async function POST(req: NextRequest) {
  const json = (body: unknown, status = 200) =>
    NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
  if (!requestOriginAllowed(req)) return json({ error: "origin_not_allowed" }, 403);
  const auth = await requireChatUser(req);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  const p = await req.json().catch(() => null);
  const room = parseChatRoom(p?.room);
  if (
    !p ||
    !room ||
    typeof p.messageId !== "string" ||
    !CHAT_UUID.test(p.messageId) ||
    !["edit", "delete"].includes(p.action)
  )
    return json({ error: "invalid_action" }, 400);
  if (!canAccessChatRoom(auth.access, room)) return json({ error: "room_forbidden" }, 403);
  const admin = createChatAdminClient();
  // #562: a member edits or deletes their own post in Booker Stock Club while a webinar is live there.
  // #568: in Public Webinar, a non-admin edits their own post only while a webinar is live there,
  // and may always delete their own post (browser sign-in, never an API token, agent or bot).
  const solDelete = room === "sol-alerts" && p.action === "delete" && isChatAdmin(auth) && !auth.apiToken && !auth.agent;
  const canWrite = solDelete || canWriteChatRoom(auth.access, room, auth);
  const clubChat =
    !canWrite && room === "club" && !!admin && (await mayChatInLiveClub(admin, auth.access, auth));
  const publicWebinarDelete =
    !canWrite && room === "public-webinar" && p.action === "delete" && canChatInLivePublicWebinar(auth.access, auth);
  const publicWebinarEdit =
    !canWrite &&
    room === "public-webinar" &&
    p.action === "edit" &&
    !!admin &&
    (await mayChatInLivePublicWebinar(admin, auth.access, auth));
  if (!canWrite && !clubChat && !publicWebinarDelete && !publicWebinarEdit)
    return json(
      {
        error:
          room === "gainers"
            ? "Gainers is a read-only broadcast channel."
            : room === "club"
              ? canChatInLiveClub(auth.access, auth)
                ? CLUB_CHAT_CLOSED
                : "Booker Stock Club is a read-only channel."
              : room === "public-webinar"
                ? PUBLIC_WEBINAR_CLOSED
                : room === "short-selling-news"
                  ? "Short Selling News is a read-only channel."
                  : room === "sol-alerts"
                    ? "SOL Alerts is a read-only channel."
                  : room === "options-alerts"
                    ? "The Options Guy Alerts is a read-only channel."
                    : room === "whats-new"
                      ? "Only admins can change What's New? notes."
                      : "Only admins can change announcements and recordings.",
      },
      403,
    );
  if (
    p.action === "edit" &&
    (typeof p.body !== "string" ||
      !p.body.trim() ||
      isOverMessageLimit(p.body) ||
      typeof p.expectedBody !== "string" ||
      p.expectedBody.length > CHAT_MESSAGE_MAX_LENGTH)
  )
    return json({ error: "invalid_message" }, 400);
  if (
    p.expectedRevision !== undefined &&
    (!Number.isInteger(p.expectedRevision) || p.expectedRevision < 0 || p.expectedRevision > 2147483647)
  )
    return json({ error: "invalid_action" }, 400);
  if (!admin) return json({ error: "unavailable" }, 503);
  // #562: members chat in Booker Stock Club during a webinar, so an admin can remove a person's post
  // there, as in any room. A stock-pick card (any bot post) is still never removed (#457): the
  // database's guard stops a card's words changing but not its removal, so this looks first, and
  // anything it cannot read as a person's post in the club is not moderated (fails closed).
  let moderator = isChatAdmin(auth);
  if (moderator && room === "club") {
    const { data: target, error: targetError } = await admin
      .from("longboard_chat_messages")
      .select("guest_id,bot_slug")
      .eq("id", p.messageId)
      .eq("room_slug", "club")
      .maybeSingle();
    moderator = !targetError && !!target?.guest_id && !target.bot_slug;
  }
  const { data, error } = await admin.rpc("change_chat_message", {
    p_actor: auth.user.id,
    p_message: p.messageId,
    p_room: room,
    p_action: p.action,
    p_body: p.action === "edit" ? p.body : null,
    p_expected_body: p.action === "edit" ? p.expectedBody : null,
    p_admin: moderator,
    p_expected_revision: p.expectedRevision ?? null,
  });
  if (error) {
    if (error.message === "public_webinar_closed") return json({ error: PUBLIC_WEBINAR_CLOSED }, 403);
    const codes: Record<string, number> = {
      room_forbidden: 403,
      message_forbidden: 403,
      club_read_only: 403,
      message_not_found: 404,
      message_changed: 409,
      chat_paused: 423,
      invalid_message: 400,
    };
    return json(
      { error: codes[error.message] ? error.message : "message_update_failed" },
      codes[error.message] ?? 503,
    );
  }
  if (p.action === "delete" && data?.solRemoved) {
    for (const target of ["sol-alerts", "shortscout", "ic-chat"] as const)
      if (data.rooms.includes(target)) publishRoomEventAfterResponse(target, { kind: "changed", topics: ["history"] });
    return json({ deletedId: data.deletedId, message: null });
  }
  // Ship the changed row so other windows update instantly; reload only if no row came back.
  const changed = p.action === "delete" ? data?.message : data;
  publishRoomEventAfterResponse(
    room,
    changed?.id
      ? { kind: "message", eventType: "UPDATE", row: changed }
      : { kind: "changed", topics: ["history", "room"] },
  );
  if (p.action === "delete")
    return json({
      ...data,
      message: data.message ? (await withMessageMemberships(admin, [data.message], auth))[0] : null,
    });
  return json({ message: (await withMessageMemberships(admin, [data], auth))[0] });
}
