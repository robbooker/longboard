import { chatDmSignalsPublishing } from "@/lib/chatRealtimeGrant";
import { validChatMember } from "@/lib/chatMemberName";
import { findChatMemberForSession, findChatMemberLocationForSession } from "@/lib/chatMembers";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { requestOriginAllowed } from "@/lib/chatAdmin";
import { allowedChatRooms } from "@/lib/chatAccess";
import { canLinkShortScout, hasShortScoutSignIn, requireChatUser } from "@/lib/chatAuth";
import { chatApiRouteAllowed } from "@/lib/chatApiToken";
import { chatAgentRouteAllowed } from "@/lib/chatAgents";
import { featureAccess } from "@/lib/chatFeatures";
import { readActivity } from "@/lib/chatReads/activity";
import { readCounts } from "@/lib/chatReads/counts";
import { readEvents } from "@/lib/chatReads/events";
import { readFeatures } from "@/lib/chatReads/features";
import { readHistory } from "@/lib/chatReads/history";
import { readInbox } from "@/lib/chatReads/inbox";
import { readRoom } from "@/lib/chatReads/room";
import { readThread } from "@/lib/chatReads/thread";
import { readMessagePins } from "@/lib/chatReads/messagePins";
import { NextRequest, NextResponse } from "next/server";
import { ChatServerTiming } from "@/lib/chatServerTiming";
export const dynamic = "force-dynamic";
const json = (body: unknown, status = 200, serverTiming?: string) =>
  NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      ...(serverTiming ? { "Server-Timing": serverTiming } : {}),
    },
  });
const readers = {
  "/api/chat": readRoom,
  "/api/chat/activity": readActivity,
  "/api/chat/inbox": readInbox,
  "/api/chat/thread-counts": readCounts,
  "/api/chat/history": readHistory,
  "/api/chat/thread": readThread,
  "/api/chat/message-pins": readMessagePins,
  "/api/chat/events": readEvents,
};

// A bounded read-only batch. Identity is resolved once; every reader retains its
// room/participant checks. Never dispatch arbitrary URLs or accept an actor ID.
export async function POST(req: NextRequest) {
  if (!requestOriginAllowed(req)) return json({ error: "origin_not_allowed" }, 403);
  const raw = await req.text();
  if (raw.length > 32768) return json({ error: "batch_too_large" }, 413);
  let paths: unknown;
  try {
    paths = JSON.parse(raw).paths;
  } catch {
    return json({ error: "invalid_batch" }, 400);
  }
  if (!Array.isArray(paths) || !paths.length || paths.length > 8 || new Set(paths).size !== paths.length)
    return json({ error: "invalid_batch" }, 400);
  const urls: URL[] = [];
  for (const path of paths) {
    if (
      typeof path !== "string" ||
      path.length > 8192 ||
      !path.startsWith("/api/chat") ||
      path.startsWith("//")
    )
      return json({ error: "invalid_resource" }, 400);
    const url = new URL(path, req.url);
    if (
      url.origin !== req.nextUrl.origin ||
      url.hash ||
      !(Object.hasOwn(readers, url.pathname) || url.pathname === "/api/chat/features/notifications")
    )
      return json({ error: "invalid_resource" }, 400);
    urls.push(url);
  }
  // Server-Timing shows where each batch spends its time in browser DevTools.
  const timing = new ChatServerTiming();
  const started = performance.now();
  const auth = await requireChatUser(req, timing);
  if (!auth.ok) return json({ error: auth.error }, auth.status, timing.header());
  const db = createChatAdminClient();
  // #489/#557: kept for 5 minutes per sign-in (lib/chatSessionCache.ts); cached says it may be that old.
  const member = db
    ? timing
        .time("member", () => findChatMemberForSession(db, auth.user.id, auth.sessionKey))
        .catch(() => undefined)
    : Promise.resolve(undefined);
  // #619: private location & time zone are loaded only for signed-in browser sessions (never tokens/bots).
  const isBrowserSession = !auth.apiToken && !auth.agent && !auth.access?.botRooms;
  const location =
    db && isBrowserSession && typeof findChatMemberLocationForSession === "function"
      ? timing
          .time("location", () => findChatMemberLocationForSession(db, auth.user.id, auth.sessionKey))
          .catch(() => undefined)
      : Promise.resolve(undefined);
  const read = async (url: URL, index: number) => {
    // CHAT-API: a token reads in a batch only what it could read directly.
    if (auth.apiToken && !chatApiRouteAllowed(url.pathname))
      return { path: paths[index], status: 403, data: { error: "not_available_with_api_token" } };
    // #450: an agent token, only what an agent could read directly.
    if (auth.agent && !chatAgentRouteAllowed(url.pathname))
      return { path: paths[index], status: 403, data: { error: "not_available_with_agent_token" } };
    try {
      const name = `read_${url.pathname.replace(/^\/api\/chat\/?/, "") || "room"}`;
      const response = await timing.time(name, async () =>
        url.pathname === "/api/chat/features/notifications"
          ? await readFeatures(await featureAccess(auth))
          : await readers[url.pathname as keyof typeof readers](new NextRequest(url), auth),
      );
      return { path: paths[index], status: response.status, data: await response.json() };
    } catch {
      return { path: paths[index], status: 503, data: { error: "Updates temporarily unavailable." } };
    }
  };
  // #351 (docs/chat-event-stream.md section 12): a room's fresh head is read before the batch's
  // other reads, so each of them sees every change numbered up to it and the window need not read
  // them again to trust its cursor. Other reads run side by side as before.
  const heads = new Map(
    urls.flatMap((url, index) =>
      url.pathname === "/api/chat/events" && !url.searchParams.has("after")
        ? [[index, read(url, index)] as const]
        : [],
    ),
  );
  await Promise.all(heads.values());
  const results = await Promise.all(urls.map((url, index) => heads.get(index) ?? read(url, index)));
  const [found, foundLocation] = await Promise.all([member, location]);
  const baseMember = found?.member;
  const current =
    baseMember && foundLocation?.location ? { ...baseMember, ...foundLocation.location } : baseMember;
  const memberCached = Boolean(found?.cached || foundLocation?.cached);
  timing.record("total", performance.now() - started);
  return json(
    {
      results,
      headsFirst: true,
      // Live DMs: whether this server publishes DM signals. A window whose DM channel is still
      // attached stops trusting it (and polls again) as soon as this says false.
      dmLive: chatDmSignalsPublishing(),
      access: {
        accountId: auth.user.id,
        rooms: allowedChatRooms(auth.access),
        canLinkShortScout: canLinkShortScout(auth),
        hasShortScoutSignIn: hasShortScoutSignIn(auth),
        ...(current === null || validChatMember(current)
          ? { member: current, ...(memberCached ? { memberCached: true } : {}) }
          : {}),
      },
    },
    200,
    timing.header(),
  );
}
