import { NextRequest, NextResponse } from "next/server";
import { canAccessChatRoom } from "@/lib/chatAccess";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { isChatAdmin } from "@/lib/chatRole";
import { readStageBroadcastAttendees, readStageLiveAndHistory } from "@/lib/chatStageAttendeesServer";
import { isStageRoom } from "@/lib/chatStageLive";
import { parseStageRoom } from "@/lib/chatStageVideo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * #570: webinar attendance (admins only, browser sign-in only).
 *  - GET /api/chat/stage/attendees?room=<room>
 *      Returns currently watching names (alphabetical, admins marked) when a broadcast is live,
 *      plus the last 20 broadcasts of the room with attendee counts.
 *  - GET /api/chat/stage/attendees?room=<room>&broadcast=<notice_id>
 *      Returns the full "Who watched" list for one broadcast of that room (names, first joined,
 *      seconds watched, admin flag, total count).
 * Never exposes emails or raw account IDs. Refuses non-admins, API tokens, agents, and bots with 403.
 */
export async function GET(req: NextRequest) {
  const auth = await requireChatUser(req);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  if (!isChatAdmin(auth) || auth.apiToken || auth.agent || auth.access.botRooms) {
    return json({ error: "admin_only" }, 403);
  }
  const room = parseStageRoom(req.nextUrl.searchParams.get("room"));
  if (!room) return json({ error: "invalid_room" }, 400);
  if (!isStageRoom(room)) return json({ error: "stage_not_offered" }, 404);
  if (!canAccessChatRoom(auth.access, room)) return json({ error: "room_forbidden" }, 403);

  const broadcastParam = req.nextUrl.searchParams.get("broadcast");
  if (broadcastParam !== null && !UUID.test(broadcastParam)) {
    return json({ error: "invalid_broadcast" }, 400);
  }

  const db = createChatAdminClient();
  if (!db) return json({ error: "unavailable" }, 503);

  try {
    if (broadcastParam) {
      const report = await readStageBroadcastAttendees(db, room, broadcastParam);
      if (!report) return json({ error: "not_found" }, 404);
      return json(report);
    }
    return json(await readStageLiveAndHistory(db, room));
  } catch {
    return json({ error: "unavailable" }, 503);
  }
}
