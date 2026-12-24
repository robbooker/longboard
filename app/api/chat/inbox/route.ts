import { withMessageMemberships } from "@/lib/chatMembershipProjection";
import { after } from "next/server";
import { processChatPushJobs } from "@/lib/chatPush";
import { allowedSummaryRooms, canUseDirectMessages } from "@/lib/chatAccess";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { attachmentIds } from "@/lib/chatAttachments";
import { requireChatUser, type ChatAuthResult } from "@/lib/chatAuth";
import { DM_ERRORS, DM_UNRECOGNISED_ERROR } from "@/lib/chatDirectMessages";
import { CHAT_UUID } from "@/lib/chatMembers";
import { forgetRecentActivity } from "@/lib/chatReads/activity";
import { readInbox } from "@/lib/chatReads/inbox";
import { dmSendWroteMessage, publishDmChangeAfterResponse } from "@/lib/chatRealtimeDmPublish";
import { SUMMARY_THREAD } from "@/lib/chatRoomSummary";
import { NextRequest, NextResponse } from "next/server";
import { saveClarityDraft } from "@/lib/clarity/drafts";
import { isOverMessageLimit } from "@/lib/chatMessageLimit";
import { forgetChatUser } from "@/lib/chatSessionCache";
export const dynamic = "force-dynamic";
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
export async function GET(req: NextRequest) {
  return readInbox(req, await requireChatUser(req));
}
export async function POST(req: NextRequest) {
  if (!requestOriginAllowed(req)) return json({ error: "origin_not_allowed" }, 403);
  const auth = await requireChatUser(req);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  if (!canUseDirectMessages(auth.access)) return json({ error: "direct_messages_unavailable" }, 403);
  try {
    return await act(req, auth);
  } finally {
    // #498: reading, accepting, declining, blocking or unblocking a DM changes this person's bell;
    // a recent cached bell must not bring the old numbers back (lib/chatReads/activity.ts).
    forgetRecentActivity(auth.user.id);
  }
}
async function act(req: NextRequest, auth: Extract<ChatAuthResult, { ok: true }>) {
  const payload = await req.json().catch(() => null);
  if (payload?.action === "read" && payload.target === SUMMARY_THREAD) {
    if (typeof payload.clientId !== "string" || !CHAT_UUID.test(payload.clientId))
      return json({ error: "invalid_client_id" }, 400);
    const db = createChatAdminClient();
    if (!db) return json({ error: "inbox_unavailable" }, 503);
    const rooms = allowedSummaryRooms(auth.access);
    const message = await db
      .from("chat_summary_deliveries")
      .select("seq")
      .eq("account_id", auth.user.id)
      .eq("id", payload.clientId)
      .in("room_slug", rooms)
      .maybeSingle();
    if (message.error) return json({ error: "inbox_unavailable" }, 503);
    if (!message.data) return json({ error: "message_not_found" }, 404);
    const result = await db
      .from("chat_summary_deliveries")
      .update({ read_at: new Date().toISOString() })
      .eq("account_id", auth.user.id)
      .in("room_slug", rooms)
      .lte("seq", message.data.seq)
      .is("read_at", null);
    return result.error ? json({ error: "inbox_unavailable" }, 503) : json({ ok: true });
  }
  if (payload?.action === "edit" || payload?.action === "delete") {
    if (typeof payload.target !== "string" || !CHAT_UUID.test(payload.target))
      return json({ error: "invalid_target" }, 400);
    if (typeof payload.messageId !== "string" || !CHAT_UUID.test(payload.messageId))
      return json({ error: "invalid_message_id" }, 400);
    if (
      !Number.isSafeInteger(payload.expectedRevision) ||
      payload.expectedRevision < 0 ||
      payload.expectedRevision > 2147483647
    )
      return json({ error: "invalid_revision" }, 400);
    if (payload.action === "edit" && (typeof payload.body !== "string" || isOverMessageLimit(payload.body)))
      return json({ error: "invalid_message" }, 400);
    const admin = createChatAdminClient();
    if (!admin) return json({ error: "server_not_configured" }, 503);
    const { data, error } = await admin.rpc("longboard_chat_dm_message_action", {
      p_user_id: auth.user.id,
      p_conversation: payload.target,
      p_message: payload.messageId,
      p_action: payload.action,
      p_expected_revision: payload.expectedRevision,
      p_body: payload.action === "edit" ? payload.body : null,
    });
    if (error)
      return json(
        { error: DM_ERRORS[error.message] || "Could not update this message. Please try again." },
        error.message === "message_not_found" || error.message === "conversation_not_found" ? 404 : 409,
      );
    // Live DMs: tell both members' windows this conversation changed (no text; they re-read).
    const dmSignal = publishDmChangeAfterResponse(admin, auth.user.id, payload.target, payload.action);
    const answer = data?.message ? { ...data, message: (await withMessageMemberships(admin, [data.message]))[0] } : data;
    // `dmSignal`: a signal was published; the acting window expects its own copy back.
    return json(dmSignal && answer && typeof answer === "object" ? { ...answer, dmSignal } : answer);
  }
  const actions = ["request", "send", "accept", "decline", "block", "unblock", "report", "read", "settings"];
  if (!payload || !actions.includes(payload.action)) return json({ error: "invalid_action" }, 400);
  if (
    payload.action !== "settings" &&
    (typeof payload.target !== "string" || !CHAT_UUID.test(payload.target))
  )
    return json({ error: "invalid_target" }, 400);
  if (
    ["request", "send", "read"].includes(payload.action) &&
    (typeof payload.clientId !== "string" || !CHAT_UUID.test(payload.clientId))
  )
    return json({ error: "invalid_client_id" }, 400);
  let files: string[];
  try {
    files = attachmentIds(payload.attachmentIds);
  } catch {
    return json({ error: "invalid_files" }, 400);
  }
  if (files.length && payload.action !== "send")
    return json({ error: "Accept the request before sharing files." }, 400);
  if (
    ["request", "send", "report"].includes(payload.action) &&
    (typeof payload.body !== "string" ||
      (!payload.body.trim() && !files.length) ||
      (payload.action === "report" ? payload.body.length > 1000 : isOverMessageLimit(payload.body)))
  )
    return json({ error: "invalid_message" }, 400);
  if (payload.action === "settings" && typeof payload.value !== "boolean")
    return json({ error: "invalid_settings" }, 400);
  const admin = createChatAdminClient();
  if (!admin) return json({ error: "server_not_configured" }, 503);
  const sending = payload.action === "send" || payload.action === "request";
  const { data, error } = await admin.rpc(sending ? "send_chat_dm_ack" : "longboard_chat_dm_action", {
    ...(sending ? { p_files: files } : {}),
    p_user_id: auth.user.id,
    p_action: payload.action,
    p_target: payload.action === "settings" ? null : payload.target,
    p_body: typeof payload.body === "string" ? payload.body : null,
    p_client_id: typeof payload.clientId === "string" ? payload.clientId : null,
    ...(!sending ? { p_value: typeof payload.value === "boolean" ? payload.value : null } : {}),
  });
  if (error) {
    // send_chat_dm_ack: this client id is already stored with other content, so that send arrived.
    // The app needs to tell this from an error that may pass (the catch-all below).
    if (sending && error.message === "invalid_client_id") return json({ error: "invalid_client_id" }, 409);
    const key = Object.keys(DM_ERRORS).find((code) => error.message === code);
    return json(
      { error: key ? DM_ERRORS[key] : DM_UNRECOGNISED_ERROR },
      key?.includes("rate_limited") ? 429 : 409,
    );
  }
  // Live DMs: a signal with no text to the members who should see this change (the other member
  // is not told of a read, a decline or a block; lib/chatRealtimeDm.ts). The conversation is the
  // one the database just acted on: its own answer, or the target it checked the actor is in.
  // A send or request that wrote no message (a repeat request to an existing conversation, a
  // replayed send) publishes nothing.
  const dmSignal =
    sending && !dmSendWroteMessage(data)
      ? null
      : publishDmChangeAfterResponse(
          admin,
          auth.user.id,
          data?.conversationId ?? (payload.action === "request" ? null : payload.target),
          payload.action,
        );
  // #489: "Allow new message requests" lives on the cached member row.
  if (payload.action === "settings") forgetChatUser(auth.user.id);
  if (sending)
    after(async () => {
      try {
        await processChatPushJobs();
      } catch {
        /* Cron retries. */
      }
    });
  // Sender-only review record for "Make clearer" sends. Stored apart from the DM row, which
  // both participants can read; a failure here never fails the send the recipient already has.
  if (payload.action === "send" && data?.message?.id && payload.clarity)
    await saveClarityDraft(admin, auth.user.id, payload.target, data.message, payload.clarity).catch(() =>
      console.error("[clarity] draft-save-failed"),
    );
  const answer = data?.message ? { ...data, message: (await withMessageMemberships(admin, [data.message]))[0] } : data;
  // `dmSignal`: a signal was published; the acting window expects its own copy back.
  return json(dmSignal && answer && typeof answer === "object" ? { ...answer, dmSignal } : answer);
}
