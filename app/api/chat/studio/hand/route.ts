import { NextRequest, NextResponse } from "next/server";
import { canAccessChatRoom } from "@/lib/chatAccess";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { findChatMember } from "@/lib/chatMembers";
import { isChatOwner } from "@/lib/chatOwner";
import { lowerStageHands } from "@/lib/chatStageHand";
import { stageHandApi } from "@/lib/chatStageLiveKit";
import { stageBody, stageOriginAllowed } from "@/lib/chatStageRequest";
import { parseStageRoom, stageVideoConfig } from "@/lib/chatStageVideo";
import { ChatTimingRateLimit } from "@/lib/chatTimings";
import {
  isStudioRoom,
  parseStudioWatchMemberId,
  studioHands,
  studioVideoRoom,
  studioWatchIsOwn,
} from "@/lib/studio";
import { studioWatchAllowed } from "@/lib/studioServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

// Raising/lowering own hand: 20 per minute per account (matches /api/chat/stage/hand).
const limiter = new ChatTimingRateLimit(20, 60_000);
// Owner lowering one or all hands in a busy room.
const hostLimiter = new ChatTimingRateLimit(120, 60_000);

/**
 * Studio (round 2) Raise-a-hand endpoint for `studio-<slug>` LiveKit rooms:
 * - `{ room, raised: boolean }`: raise or lower the caller's own hand across all of their
 *   `studio-watch-<member id>-<4 hex>` connections in `studio-<slug>`.
 * - `{ room, identity, raised: false }`: owner lowers one watcher's hand (all tabs for that member).
 * - `{ room, all: true, raised: false }`: owner lowers every raised hand in `studio-<slug>`.
 *
 * Guarded by `studioWatchAllowed(auth, room)` (owner-only for now), browser sign-in only,
 * same-origin, rate-limited, fails closed, and never logs tokens or secrets.
 */
export async function POST(req: NextRequest) {
  const auth = await requireChatUser(req, undefined, { fresh: true });
  if (!auth.ok) return json({ error: "not_found" }, 404);
  if (auth.apiToken || auth.agent || auth.access.botRooms) return json({ error: "not_found" }, 404);
  if (!isChatOwner(auth) && !studioWatchAllowed(auth)) return json({ error: "not_found" }, 404);
  if (!stageOriginAllowed(req)) return json({ error: "origin_not_allowed" }, 403);

  const body = await stageBody(req);
  if (!body) return json({ error: "invalid_body" }, 400);

  const room = parseStageRoom(body.room);
  if (!room) return json({ error: "invalid_room" }, 400);
  if (!isStudioRoom(room)) return json({ error: "stage_not_offered" }, 404);

  const owner = isChatOwner(auth) && canAccessChatRoom(auth.access, room);
  const watchAllowed = studioWatchAllowed(auth, room);
  if (!watchAllowed && !owner) return json({ error: "not_found" }, 404);

  if (typeof body.raised !== "boolean") return json({ error: "invalid_request" }, 400);

  const hasAll = body.all !== undefined;
  if (hasAll && typeof body.all !== "boolean") return json({ error: "invalid_request" }, 400);
  const all = body.all === true;

  const hasIdentity = body.identity !== undefined;
  if (all && hasIdentity) return json({ error: "invalid_request" }, 400);

  // Lowering someone else's hand, or everyone's, is the host's act: it is allowed by being the owner
  // (checked above and below), so it does not look up the caller's own chat member. Only the
  // caller's own hand, further down, needs to know which member they are.
  let targetMemberId: string | null = null;
  if (all) {
    if (body.raised) return json({ error: "invalid_request" }, 400);
    if (!owner) return json({ error: "owner_only" }, 403);
  } else if (hasIdentity) {
    if (body.raised) return json({ error: "invalid_request" }, 400);
    targetMemberId = parseStudioWatchMemberId(body.identity);
    if (!targetMemberId) return json({ error: "invalid_identity" }, 400);
    if (!owner) return json({ error: "owner_only" }, 403);
  } else if (!watchAllowed) {
    return json({ error: "not_found" }, 404);
  }

  const config = stageVideoConfig();
  if (!config) return json({ error: "video_off" }, 404);

  const isHostAction = all || hasIdentity;
  if (!(isHostAction ? hostLimiter : limiter).allow(auth.user.id)) {
    return json({ error: "rate_limited" }, 429);
  }

  const videoRoom = studioVideoRoom(room);

  if (all) {
    try {
      const hands = stageHandApi(config);
      const participants = await hands.participants(videoRoom);
      const raisedIdentities = studioHands(participants).flatMap((hand) => hand.identities);
      const lowered = raisedIdentities.length ? await lowerStageHands(hands, videoRoom, raisedIdentities) : 0;
      return json({ lowered }, 200);
    } catch {
      return json({ error: "livekit_unavailable" }, 502);
    }
  }

  if (hasIdentity && targetMemberId) {
    try {
      const hands = stageHandApi(config);
      const participants = await hands.participants(videoRoom);
      const matching = participants
        .filter((participant) => parseStudioWatchMemberId(participant.identity) === targetMemberId)
        .map((participant) => participant.identity);
      const targets = [...new Set([body.identity as string, ...matching])];
      const lowered = await lowerStageHands(hands, videoRoom, targets);
      return json({ raised: false, lowered }, 200);
    } catch {
      return json({ error: "livekit_unavailable" }, 502);
    }
  }

  // Own hand: resolve caller's chat member id from DB (fail closed) and only touch their own identities.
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
    const hands = stageHandApi(config);
    const participants = await hands.participants(videoRoom);
    const ownIdentities = [
      ...new Set(
        participants
          .filter((participant) => studioWatchIsOwn(member.id, participant.identity))
          .map((participant) => participant.identity),
      ),
    ];

    if (!body.raised) {
      const lowered = ownIdentities.length ? await lowerStageHands(hands, videoRoom, ownIdentities) : 0;
      return json({ raised: false, lowered }, 200);
    }

    if (ownIdentities.length === 0) {
      return json({ error: "not_watching" }, 409);
    }
    const at = Date.now();
    const results = await Promise.all(
      ownIdentities.map((identity) => hands.setHand(videoRoom, identity, at)),
    );
    if (!results.some(Boolean)) {
      return json({ error: "not_watching" }, 409);
    }
    return json({ raised: true, at }, 200);
  } catch {
    return json({ error: "livekit_unavailable" }, 502);
  }
}
