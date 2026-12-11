import { NextRequest, NextResponse } from "next/server";
import { canAccessChatRoom } from "@/lib/chatAccess";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { findChatMember } from "@/lib/chatMembers";
import { isChatOwner } from "@/lib/chatOwner";
import { stageVideoApi } from "@/lib/chatStageLiveKit";
import { stageBody, stageOriginAllowed } from "@/lib/chatStageRequest";
import { parseStageRoom, parseStageTab, stageVideoConfig, stageVideoSocketUrl } from "@/lib/chatStageVideo";
import { ChatTimingRateLimit } from "@/lib/chatTimings";
import { isStudioRoom, parseStudioRole, studioVideoRoom } from "@/lib/studio";
import { mintStudioToken, readStudioLive, studioSeatFor, studioWatchAllowed } from "@/lib/studioServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

// Same per-instance ceiling as /api/chat/stage/token (20 tokens in 5 minutes per account).
const limiter = new ChatTimingRateLimit(20, 5 * 60_000);

/**
 * Studio (Stage 2) LiveKit token endpoint: POST { room, role: "host" | "watch", tab?, seat? }.
 * - host: owner only, minted via mintStudioToken.
 * - watch: studioWatchAllowed(auth, room); non-owners also require Studio to be live (else 409 not_live);
 *   assigned one of two seats (`studio-watch-<memberId>-0001..0002`) via pickStageSeat and minted
 *   with stageVideoApi(config).viewerToken (subscribe-only stageViewerGrant, 60 s TTL).
 * Signed-out callers, disallowed members, bots, personal API tokens and agent tokens all receive
 * the same 404 { error: "not_found" }. Never logs tokens or secrets.
 */
export async function POST(req: NextRequest) {
  const auth = await requireChatUser(req, undefined, { fresh: true });
  if (!auth.ok) return json({ error: "not_found" }, 404);
  const owner = isChatOwner(auth);
  if (!owner && !studioWatchAllowed(auth)) return json({ error: "not_found" }, 404);
  if (!stageOriginAllowed(req)) return json({ error: "origin_not_allowed" }, 403);

  const body = await stageBody(req);
  if (!body) return json({ error: "invalid_body" }, 400);

  const role = parseStudioRole(body.role);
  if (!role) return json({ error: "invalid_role" }, 400);

  const room = parseStageRoom(body.room);
  if (!room) return json({ error: "invalid_room" }, 400);
  if (!isStudioRoom(room)) return json({ error: "stage_not_offered" }, 404);

  if (role === "host") {
    if (!owner || !canAccessChatRoom(auth.access, room)) {
      return json({ error: "not_found" }, 404);
    }
  } else if (!studioWatchAllowed(auth, room)) {
    return json({ error: "not_found" }, 404);
  }

  const config = stageVideoConfig();
  if (!config) return json({ error: "video_off" }, 404);

  if (!limiter.allow(auth.user.id)) return json({ error: "rate_limited" }, 429);

  if (role === "host") {
    try {
      const { token } = await mintStudioToken(config, room, "host");
      return json({ url: stageVideoSocketUrl(config), token }, 200);
    } catch {
      return json({ error: "unavailable" }, 503);
    }
  }

  if (!owner) {
    const studio = await readStudioLive(room, { config });
    if (!studio.live) return json({ error: "not_live" }, 409);
  }

  const db = createChatAdminClient();
  if (!db) return json({ error: "unavailable" }, 503);
  let member;
  try {
    member = await findChatMember(db, auth.user.id);
  } catch {
    return json({ error: "unavailable" }, 503);
  }
  if (!member) return json({ error: "member_required" }, 403);

  try {
    const api = stageVideoApi(config);
    const videoRoom = studioVideoRoom(room);
    const tab = parseStageTab(body.tab);
    const preferred = typeof body.seat === "number" ? body.seat : 1;
    const identity = await studioSeatFor(api, videoRoom, member.id, tab, preferred);
    const token = await api.viewerToken(videoRoom, identity, member.display_name, tab ?? undefined);
    return json({ url: stageVideoSocketUrl(config), token }, 200);
  } catch {
    return json({ error: "unavailable" }, 503);
  }
}
