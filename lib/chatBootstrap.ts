import "server-only";
import { NextRequest } from "next/server";
import { canAccessChatRoom } from "@/lib/chatAccess";
import { createChatAdminClient, readPublicRoomState } from "@/lib/chatAdmin";
import type { ChatAuthResult } from "@/lib/chatAuth";
import { featureAccess } from "@/lib/chatFeatures";
import { findChatMemberLocation } from "@/lib/chatMembers";
import { chatMemberForRequest } from "@/lib/chatMemberRequest";
import { readRoomOpening, readRoomReadMarker } from "@/lib/chatRoomOpening";
import { readHistory } from "@/lib/chatReads/history";
import { readCounts } from "@/lib/chatReads/counts";
import type { ChatBootstrap, ChatBootstrapOpening } from "@/lib/chatBootstrapTypes";
import type { ChatRoom } from "@/lib/publicChat";

/** Request-local only. Never cache this result across identities or requests. */
export async function loadChatBootstrap(
  auth: ChatAuthResult,
  room: ChatRoom,
  early = false,
): Promise<ChatBootstrap> {
  if (!auth.ok || !canAccessChatRoom(auth.access, room)) throw new Error("room_forbidden");
  const db = createChatAdminClient();
  if (!db) throw new Error("chat_unavailable");
  const history = async (window = "") => {
    // Shared readers preserve the same room authorization as later reconciliations.
    const response = await readHistory(
      new NextRequest(`https://chat.internal/api/chat/history?room=${room}${window}`),
      auth,
    );
    if (!response.ok) throw new Error("history_unavailable");
    const data = await response.json();
    const ids = data.messages.map((m: { id: string }) => m.id).join(",");
    const counts = await readCounts(
      new NextRequest(`https://chat.internal/api/chat/thread-counts?room=${room}&ids=${ids}`),
      auth,
    );
    const read = counts.ok ? await counts.json() : {};
    return { ...data, counts: read.counts ?? {}, threads: read.threads ?? {} };
  };
  // Shared with the first chat page's sidebar page list (one lookup for the page, not two).
  const memberRequest = chatMemberForRequest(db, auth.user.id);
  // #619: private location & time zone are loaded only for browser sessions (never tokens/bots).
  const isBrowserSession = !auth.apiToken && !auth.agent && !auth.access?.botRooms;
  const locationRequest =
    isBrowserSession && typeof findChatMemberLocation === "function"
      ? findChatMemberLocation(db, auth.user.id).catch(() => null)
      : Promise.resolve(null);
  // The landing spot is optional: on any failure the client falls back to /api/chat/opening.
  const deadline = Date.now() + 750;
  const marker = early ? readRoomReadMarker(db, auth.user.id, room) : undefined;
  marker?.catch(() => undefined);
  const openingRequest = memberRequest
    .then((member) => {
      if (!member) return null;
      if (!early) return readRoomOpening(db, auth.user.id, member.id, room);
      if (Date.now() >= deadline) return null;
      return readRoomOpening(db, auth.user.id, member.id, room, undefined, marker);
    })
    .catch(() => null);
  // Take only an answer already available when the page finishes.
  const page = Promise.all([
    memberRequest,
    locationRequest,
    readPublicRoomState(db, room),
    history(),
    featureAccess(auth),
  ] as const);
  const timely = openingRequest.then((answer) => (Date.now() < deadline ? answer : null));
  const [baseMember, location, roomState, latest, features] = await page;
  const opening = early ? await Promise.race([timely, null]) : await openingRequest;
  const member = baseMember && location ? { ...baseMember, ...location } : baseMember;
  let initial = latest;
  let landing: ChatBootstrapOpening | undefined;
  let firstPaint: ChatBootstrap["firstPaint"];
  if (early && opening?.ok) {
    const { messageId, parentId, readThrough } = opening.body;
    const row = latest.messages.find((m: { id: string }) => m.id === messageId);
    if (!messageId) firstPaint = "newest";
    else if (row && parentId) firstPaint = { threadRoot: messageId };
    else if (row && row.unread_seq === readThrough) firstPaint = { unread: messageId };
  } else if (opening?.ok) {
    const { messageId, unreadMessageId, parentId, readThrough } = opening.body;
    landing = { messageId, unreadMessageId, parentId, readThrough, window: null };
    // Only page around the anchor when it is older than the latest page already loaded.
    if (messageId && !latest.messages.some((m: { id: string }) => m.id === messageId)) {
      try {
        initial = await history(`&around=${messageId}`);
        landing.window = {
          range: initial.range ?? null,
          hasMore: !!initial.hasMore,
          hasNewer: !!initial.hasNewer,
        };
      } catch {
        initial = latest;
        landing = undefined;
      }
    }
  }
  return {
    accountId: auth.user.id,
    room,
    member,
    roomState,
    messages: initial.messages,
    reactions: initial.reactions,
    counts: initial.counts,
    threads: initial.threads,
    featureChannel: !!features,
    ...(firstPaint ? { firstPaint } : {}),
    ...(firstPaint && latest.hasMore ? { hasEarlier: true } : {}),
    ...(landing ? { opening: landing } : {}),
  };
}
