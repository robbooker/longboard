import { isRecordingRoom, isWhatsNewRoom } from "@/lib/publicChat";
import { processChatPushJobs } from "@/lib/chatPush";
import { stageRecordingAfterPost } from "@/lib/chatStageRecordingServer";
import {
  canAccessChatRoom,
  canChatInLiveClub,
  canChatInLivePublicWebinar,
  canStartChatPost,
  canUploadChatAttachments,
  canWriteChatRoom,
} from "@/lib/chatAccess";
import { CLUB_CHAT_CLOSED, CLUB_CHAT_NO_FILES, clubWebinarLive } from "@/lib/chatClubLive";
import { PUBLIC_WEBINAR_CLOSED, publicWebinarLive } from "@/lib/chatPublicWebinarLive";
import { AI_INSIGHTS_REPLIES_ONLY } from "@/lib/chatAiInsightsText";
import { answerAiInsightsReply } from "@/lib/chatAiInsightsAnswers";
import { readPublicRoomState, requestOriginAllowed } from "@/lib/chatAdmin";
import { attachmentIds } from "@/lib/chatAttachments";
import { withAttachmentMedia } from "@/lib/chatAttachmentMedia";
import { sentRoomMessage } from "@/lib/chatMembershipProjection";
import { requireChatUser, type ChatAuthResult } from "@/lib/chatAuth";
import { processBuddyJobs } from "@/lib/chatBuddyJobs";
import { findChatMember } from "@/lib/chatMembers";
import { readRoom } from "@/lib/chatReads/room";
import { parseSummaryCommand } from "@/lib/chatSummaryCommand";
import { parseChatRoom, type ChatRoom } from "@/lib/publicChat";
import { createClient } from "@supabase/supabase-js";
import { after, NextRequest, NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { publishRoomEventAfterResponse } from "@/lib/chatRealtimePublish";
import { ChatServerTiming } from "@/lib/chatServerTiming";
import type { SupabaseClient } from "@supabase/supabase-js";
import { CHAT_MESSAGE_MAX_LENGTH } from "@/lib/chatMessageLimit";
import { agentSendError } from "@/lib/chatAgents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type ChatPayload = {
  room?: unknown;
  action?: unknown;
  token?: unknown;
  displayName?: unknown;
  body?: unknown;
  messageId?: unknown;
  replyTo?: unknown;
  active?: unknown;
  attachmentIds?: unknown;
  clientId?: unknown;
};

function json(body: Record<string, unknown>, status = 200, timing?: ChatServerTiming) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store", ...(timing ? { "Server-Timing": timing.header() } : {}) },
  });
}

function normalizedBody(value: unknown) {
  if (typeof value !== "string") return null;
  const body = value.trim();
  return body.length >= 1 && body.length <= CHAT_MESSAGE_MAX_LENGTH ? body : null;
}

type SendResult =
  | { status: "sent" | "duplicate"; message: Record<string, unknown> & { id: string; buddy_status?: string } }
  | { status: "paused"; room: Record<string, unknown> }
  | { status: "room_unavailable" | "member_required" | "send_conflict" | "reply_not_found" }
  | { status: "rate_limited"; reason: "window" | "burst" };

// P10: every check and the insert run in one database call (send_chat_room_message).
async function send(
  admin: SupabaseClient,
  auth: Extract<ChatAuthResult, { ok: true }>,
  roomSlug: ChatRoom,
  payload: ChatPayload,
  timing: ChatServerTiming,
) {
  const agent = auth.agent;
  let files: string[];
  try {
    files = attachmentIds(payload.attachmentIds);
  } catch {
    return json({ error: "invalid_attachments" }, 400);
  }
  const body = files.length && payload.body === "" ? "" : normalizedBody(payload.body);
  if (body === null) return json({ error: "invalid_message" }, 400);
  if (
    payload.clientId !== undefined &&
    (typeof payload.clientId !== "string" || !UUID_PATTERN.test(payload.clientId))
  )
    return json({ error: "invalid_client_id" }, 400);
  if (
    payload.replyTo !== undefined &&
    payload.replyTo !== null &&
    (typeof payload.replyTo !== "string" || !UUID_PATTERN.test(payload.replyTo))
  )
    return json({ error: "invalid_reply" }, 400);
  if (parseSummaryCommand(body, roomSlug))
    return json({ error: "Use the summary command in the updated chat page. Refresh and try again." }, 400);

  const sendArgs = {
    p_room: roomSlug,
    p_body: body,
    p_reply: typeof payload.replyTo === "string" ? payload.replyTo : null,
    p_files: files,
    p_client: typeof payload.clientId === "string" ? payload.clientId : randomUUID(),
  };
  // #450: an agent's post goes through its own checks (pause, rooms, threads, limits, the
  // back-and-forth limit) and is then sent as its owner, stamped with the agent.
  const { data, error } = await timing.time("send", () =>
    agent
      ? admin.rpc("send_chat_agent_message", { p_agent: agent.id, ...sendArgs })
      : admin.rpc("send_chat_room_message", { p_user: auth.user.id, ...sendArgs }),
  );
  const refused = agent && data && typeof data.status === "string" ? agentSendError(data.status, data) : null;
  if (refused) return json({ error: refused.error, message: refused.message }, refused.status, timing);
  const result = data as SendResult | null;
  // #457: the club's database guard (enforce_chat_club_post) refuses everything but an admin's own
  // post, and replies under the stock-pick cards.
  if (error?.message === "club_read_only")
    return json(
      {
        error: sendArgs.p_reply
          ? "Replies are off under the stock-pick cards."
          : "Booker Stock Club is a read-only channel.",
      },
      403,
      timing,
    );
  // #482: AI Insights' database guard (enforce_chat_ai_insights_post).
  if (error?.message === "ai_insights_read_only")
    return json({ error: "replies_only", message: AI_INSIGHTS_REPLIES_ONLY }, 403, timing);
  // #568: Public Webinar's database guard (enforce_chat_public_webinar_post).
  if (error?.message === "public_webinar_closed")
    return json({ error: PUBLIC_WEBINAR_CLOSED }, 403, timing);
  if (error || !result) {
    const attachment = error?.message?.startsWith("attachment_");
    return json(
      {
        error: attachment
          ? "A file is no longer ready. Remove it and attach it again."
          : "message_send_failed",
      },
      attachment ? 409 : 500,
      timing,
    );
  }
  switch (result.status) {
    case "paused":
      return json({ error: "chat_paused", room: result.room }, 423, timing);
    case "room_unavailable":
      return json({ error: "chat_status_unavailable" }, 503, timing);
    case "member_required":
      return json({ error: "member_required", message: "Choose your member chat name first." }, 409, timing);
    case "send_conflict":
      return json({ error: "send_conflict" }, 409, timing);
    case "reply_not_found":
      return json({ error: "reply_not_found" }, 404, timing);
    case "rate_limited":
      return json(
        {
          error: "rate_limited",
          message:
            result.reason === "window"
              ? "Please pause before sending more messages."
              : "Please wait a moment before sending again.",
        },
        429,
        timing,
      );
    case "duplicate":
      return json({ message: await sentRoomMessage(admin, result.message, auth) }, 200, timing);
  }
  const message = result.message;
  // Fan out the confirmed row so every open window can merge it without polling.
  const { memberships: _badges, ...row } = message;
  // MEDIA-SIZE: messages with files carry their image sizes, read after the response is sent.
  publishRoomEventAfterResponse(
    roomSlug,
    files.length
      ? async () => ({
          kind: "message",
          eventType: "INSERT",
          row: (
            await withAttachmentMedia(admin, { room: roomSlug }, [row as typeof row & { id: string }])
          )[0],
        })
      : { kind: "message", eventType: "INSERT", row },
  );
  after(async () => {
    try {
      await processChatPushJobs();
    } catch {
      /* Cron retries the durable outbox. */
    }
  });
  // #524: a YouTube, Loom or (#540) StreamYard link posted in LB Recordings or SS Recordings becomes the recording on
  // that room's last live-video notice. Nothing happens for any other post; never delays this answer.
  stageRecordingAfterPost(roomSlug, String(message.body ?? ""), typeof message.created_at === "string" ? message.created_at : null);
  // #482: a member's reply in AI Insights may be for the AI (a reply to its post, an @AI, or a
  // question to it). It decides and answers once, in the thread, after the response is sent.
  if (roomSlug === "ai-insights" && message.reply_to_id && !agent)
    after(async () => {
      try {
        await answerAiInsightsReply(message.id);
      } catch (error) {
        console.error("[api/chat] AI Insights answer failed", error instanceof Error ? error.message : error);
      }
    });
  // The insert trigger has durably queued Buddy in the same transaction.
  // after() accelerates work, but cron recovers if the function stops here.
  if (message.buddy_status === "pending")
    after(async () => {
      try {
        await processBuddyJobs({ messageId: message.id, limit: 1 });
      } catch {
        console.error("[api/chat] Deferred Buddy worker unavailable; durable queue retained");
      }
    });
  return json({ message: await sentRoomMessage(admin, message, auth) }, 200, timing);
}

export async function GET(request: NextRequest) {
  return readRoom(request, await requireChatUser(request));
}

export async function POST(request: NextRequest) {
  if (!requestOriginAllowed(request)) return json({ error: "origin_not_allowed" }, 403);

  const timing = new ChatServerTiming();
  const auth = await requireChatUser(request, timing);
  if (!auth.ok) return json({ error: auth.error }, auth.status);

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) return json({ error: "server_not_configured" }, 500);

  let payload: ChatPayload;
  try {
    payload = (await request.json()) as ChatPayload;
    if (!payload || typeof payload !== "object" || Array.isArray(payload))
      return json({ error: "invalid_json" }, 400);
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  const roomSlug = parseChatRoom(payload.room);
  if (!roomSlug) return json({ error: "invalid_room" }, 400);
  if (!canAccessChatRoom(auth.access, roomSlug)) return json({ error: "room_forbidden" }, 403);
  const action = typeof payload.action === "string" ? payload.action : "";
  if (isRecordingRoom(roomSlug) && payload.replyTo != null)
    return json({ error: "Replies are disabled in recording channels." }, 403);
  if (isWhatsNewRoom(roomSlug) && payload.replyTo != null)
    return json({ error: "Replies are off in What's New?" }, 403);
  if (roomSlug === "short-selling-news" && payload.replyTo != null)
    return json({ error: "Replies are off in Short Selling News." }, 403);
  if (roomSlug === "sol-alerts" && payload.replyTo != null)
    return json({ error: "Replies are off in SOL Alerts." }, 403);
  if (roomSlug === "options-alerts" && payload.replyTo != null)
    return json({ error: "Replies are off in The Options Guy Alerts." }, 403);
  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // #562: a member (not otherwise allowed to post there) chats in Booker Stock Club while a webinar
  // is live in the room: words only, and only posts of their own.
  // #568: in Public Webinar, non-admins post and reply only while a webinar is live in the room
  // (keeping #549's member/guest attachment & poll rules intact while live).
  let clubChat = false;
  let publicWebinarChat = false;
  if (action !== "session" && action !== "react" && !canWriteChatRoom(auth.access, roomSlug, auth)) {
    if (roomSlug === "club" && action === "send" && canChatInLiveClub(auth.access, auth)) {
      clubChat = await clubWebinarLive(admin);
    } else if (
      roomSlug === "public-webinar" &&
      action === "send" &&
      canChatInLivePublicWebinar(auth.access, auth)
    ) {
      publicWebinarChat = await publicWebinarLive(admin);
    }
    if (!clubChat && !publicWebinarChat)
      return json(
        {
          error:
            roomSlug === "gainers"
              ? "Gainers is a read-only broadcast channel."
              : roomSlug === "club"
                ? canChatInLiveClub(auth.access, auth)
                  ? CLUB_CHAT_CLOSED
                  : "Booker Stock Club is a read-only channel."
                : roomSlug === "public-webinar"
                  ? PUBLIC_WEBINAR_CLOSED
                  : roomSlug === "short-selling-news"
                    ? "Short Selling News is a read-only channel."
                    : roomSlug === "sol-alerts"
                      ? "SOL Alerts is a read-only channel."
                    : roomSlug === "options-alerts"
                      ? "The Options Guy Alerts is a read-only channel."
                      : roomSlug === "whats-new"
                        ? "Only admins can post in What's New?"
                        : "Only admins can post in announcement and recording channels.",
        },
        403,
      );
  }
  if (clubChat && Array.isArray(payload.attachmentIds) && payload.attachmentIds.length)
    return json({ error: "files_not_allowed", message: CLUB_CHAT_NO_FILES }, 403);

  // #482: members only reply in AI Insights; new posts are the AI's and admins' (browser only).
  if (
    action === "send" &&
    payload.replyTo == null &&
    !clubChat &&
    !publicWebinarChat &&
    !canStartChatPost(auth.access, roomSlug, auth)
  )
    return json({ error: "replies_only", message: AI_INSIGHTS_REPLIES_ONLY }, 403);

  // #450: an agent posts only in its post rooms, replies only when threads are on, never files.
  const agent = auth.agent;
  if (agent && action === "send") {
    if (!agent.postRooms.includes(roomSlug))
      return json({ error: "room_not_allowed", message: "This agent may not post in this room." }, 403);
    if (payload.replyTo != null && !agent.thread)
      return json({ error: "threads_not_allowed", message: "This agent may not reply in threads." }, 403);
    if (Array.isArray(payload.attachmentIds) && payload.attachmentIds.length)
      return json({ error: "files_not_allowed", message: "Agents can't post files yet." }, 403);
  }
  if (agent && action === "react" && !agent.react)
    return json({ error: "reactions_not_allowed", message: "This agent may not react." }, 403);
  if (action === "send" && Array.isArray(payload.attachmentIds) && payload.attachmentIds.length && !canUploadChatAttachments(auth.access))
    return json({ error: "files_not_allowed", message: "File uploads aren't available on a webinar-only sign-in." }, 403);
  if (action === "send") return send(admin, auth, roomSlug, payload, timing);

  if (action !== "session") {
    try {
      const room = await readPublicRoomState(admin, roomSlug);
      if (!room.isOpen) return json({ error: "chat_paused", room }, 423);
    } catch {
      return json({ error: "chat_status_unavailable" }, 503);
    }
  }

  let guest: { id: string; display_name: string };
  let memberId: string;
  try {
    const member = await findChatMember(admin, auth.user.id);
    if (!member)
      return json({ error: "member_required", message: "Choose your member chat name first." }, 409);
    guest = member;
    memberId = member.id;
  } catch {
    return json({ error: "member_lookup_failed" }, 503);
  }
  if (action === "register") return json({ error: "member_name_linked" }, 409);
  if (action === "session") return json({ guestId: guest.id, displayName: guest.display_name, memberId });

  if (action === "react") {
    const messageId = typeof payload.messageId === "string" ? payload.messageId : "";
    if (!UUID_PATTERN.test(messageId) || typeof payload.active !== "boolean") {
      return json({ error: "invalid_reaction" }, 400);
    }

    const { data: target, error: targetError } = await admin
      .from("longboard_chat_messages")
      .select("id")
      .eq("id", messageId)
      .eq("room_slug", roomSlug)
      .maybeSingle();
    if (targetError) return json({ error: "message_lookup_failed" }, 503);
    if (!target) return json({ error: "message_not_found" }, 404);
    // Reuse the target-before-reaction lock order, including legacy like clients.
    const result = await admin.rpc("set_chat_message_reaction", {
      p_actor: auth.user.id,
      p_room: roomSlug,
      p_conversation: null,
      p_message: messageId,
      p_emoji: "like",
      p_active: payload.active,
    });
    if (result.error)
      return json(
        {
          error: result.error.message === "message_not_found" ? "message_not_found" : "reaction_save_failed",
        },
        result.error.message === "message_not_found" ? 404 : 500,
      );
    publishRoomEventAfterResponse(roomSlug, { kind: "changed", topics: ["reactions"], messageId });
    const { data, error } = await admin
      .from("longboard_chat_reactions")
      .select("message_id, guest_id, active, created_at, updated_at")
      .eq("message_id", messageId)
      .eq("guest_id", guest.id)
      .maybeSingle();
    if (error || !data) return json({ error: "message_not_found" }, 404);
    return json({ reaction: data });
  }

  return json({ error: "unknown_action" }, 400);
}
