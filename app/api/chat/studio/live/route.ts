import { NextRequest, NextResponse } from "next/server";
import { canAccessChatRoom } from "@/lib/chatAccess";
import { requireChatUser } from "@/lib/chatAuth";
import { isChatOwner } from "@/lib/chatOwner";
import { stageBody, stageOriginAllowed } from "@/lib/chatStageRequest";
import { parseStageRoom, stageVideoConfig } from "@/lib/chatStageVideo";
import { ChatTimingRateLimit } from "@/lib/chatTimings";
import { isStudioRoom } from "@/lib/studio";
import { studioMayHaveChanged } from "@/lib/studioChange";
import { studioMembersEnabled } from "@/lib/studioServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

// ~10 calls per minute per account (go live, end, and 60 s heartbeats).
const limiter = new ChatTimingRateLimit(10, 60_000);

/**
 * Host live notification & heartbeat endpoint: POST /api/chat/studio/live { room }.
 * Owner only (same 404 for everyone else), origin-checked, rate-limited.
 * Never trusts the request body for liveness: forgets memory, reads LiveKit truth, publishes
 * ["stage"] when state is new to this server, and runs notice sync + attendee reconciliation
 * after the response. With the switch off for the room, returns `{ enabled: false }` and does nothing.
 */
export async function POST(req: NextRequest) {
  const auth = await requireChatUser(req, undefined, { fresh: true });
  if (!auth.ok || !isChatOwner(auth)) return json({ error: "not_found" }, 404);
  if (!stageOriginAllowed(req)) return json({ error: "origin_not_allowed" }, 403);

  const body = await stageBody(req);
  if (!body) return json({ error: "invalid_body" }, 400);

  const room = parseStageRoom(body.room);
  if (!room) return json({ error: "invalid_room" }, 400);
  if (!isStudioRoom(room)) return json({ error: "stage_not_offered" }, 404);
  if (!canAccessChatRoom(auth.access, room)) return json({ error: "not_found" }, 404);

  if (!limiter.allow(auth.user.id)) return json({ error: "rate_limited" }, 429);

  if (!studioMembersEnabled(room)) {
    return json({ enabled: false }, 200);
  }

  const config = stageVideoConfig();
  if (!config) return json({ error: "video_off" }, 404);

  const expect = body.expect === "live" || body.expect === "stopped" ? body.expect : undefined;
  const result = await studioMayHaveChanged(room, { actor: auth.user.id, expect, config });
  return json({ enabled: true, live: result.live }, 200);
}
