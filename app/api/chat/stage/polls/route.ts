// #573: admin-only read of a stage room's currently open top-level polls (made during the live
// broadcast, or recent open polls when not live) with live aggregate tallies.
// Reuses read_chat_polls + shapePoll(raw, { includeResults: true }). Anonymous polls never include
// voter identities, even for admins. Browser sign-in chat admins only; everyone else gets 403.
import { NextRequest, NextResponse } from "next/server";
import { canAccessChatRoom } from "@/lib/chatAccess";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { shapeHostPoll, type RawPoll } from "@/lib/chatPollsHost";
import { isChatAdmin } from "@/lib/chatRole";
import { isStageRoom } from "@/lib/chatStageLive";
import { parseStageRoom } from "@/lib/chatStageVideo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/** Lookback when no broadcast is live, so an admin preparing or testing polls still sees them. */
const IDLE_LOOKBACK_MS = 12 * 60 * 60_000;

export async function GET(req: NextRequest) {
  const auth = await requireChatUser(req);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  if (auth.apiToken || auth.agent || auth.access.botRooms || !isChatAdmin(auth))
    return json({ error: "admin_only" }, 403);

  const room = parseStageRoom(req.nextUrl.searchParams.get("room"));
  if (!room) return json({ error: "invalid_room" }, 400);
  if (!isStageRoom(room)) return json({ error: "stage_not_offered" }, 404);
  if (!canAccessChatRoom(auth.access, room)) return json({ error: "room_forbidden" }, 403);

  const db = createChatAdminClient();
  if (!db) return json({ error: "unavailable" }, 503);

  try {
    // Check whether a broadcast is currently live for this room.
    const { data: openBroadcasts } = await db
      .from("chat_stage_broadcasts")
      .select("started_at")
      .eq("room_slug", room)
      .is("ended_at", null)
      .order("created_at", { ascending: false })
      .limit(1);

    const broadcastStartedAt =
      Array.isArray(openBroadcasts) && typeof openBroadcasts[0]?.started_at === "string"
        ? openBroadcasts[0].started_at
        : null;
    const sinceIso = broadcastStartedAt ?? new Date(Date.now() - IDLE_LOOKBACK_MS).toISOString();

    // Find open polls in this room created since broadcast start (or recent lookback when not live).
    const { data: openPolls, error: pollErr } = await db
      .from("chat_polls")
      .select("message_id,created_at")
      .is("closed_at", null)
      .gte("created_at", sinceIso)
      .order("created_at", { ascending: false })
      .limit(40);
    if (pollErr || !Array.isArray(openPolls)) return json({ error: "polls_unavailable" }, 503);
    if (openPolls.length === 0) return json({ polls: [], broadcastStartedAt });

    const candidateIds = openPolls.map((row) => String(row.message_id));
    // Keep only top-level, non-deleted messages belonging to this room.
    const { data: roomMsgs, error: msgErr } = await db
      .from("longboard_chat_messages")
      .select("id")
      .eq("room_slug", room)
      .is("reply_to_id", null)
      .is("deleted_at", null)
      .eq("removed", false)
      .in("id", candidateIds);
    if (msgErr || !Array.isArray(roomMsgs)) return json({ error: "polls_unavailable" }, 503);
    const allowed = new Set(roomMsgs.map((m) => String(m.id)));
    const orderedIds = candidateIds.filter((id) => allowed.has(id));
    if (orderedIds.length === 0) return json({ polls: [], broadcastStartedAt });

    const { data: rawPolls, error: readErr } = await db.rpc("read_chat_polls", {
      p_user: auth.user.id,
      p_room: room,
      p_messages: orderedIds,
    });
    if (readErr || !Array.isArray(rawPolls)) return json({ error: "polls_unavailable" }, 503);

    const byId = new Map(
      (rawPolls as RawPoll[]).map((raw) => [raw.message_id, shapeHostPoll(raw)]),
    );
    const polls = orderedIds
      .map((id) => byId.get(id))
      .filter((poll): poll is NonNullable<typeof poll> => !!poll && !poll.closed);

    return json({ polls, broadcastStartedAt });
  } catch {
    return json({ error: "polls_unavailable" }, 503);
  }
}
