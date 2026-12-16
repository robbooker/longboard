import type { NextRequest } from "next/server";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { clientIpFromHeaders } from "@/lib/members/join";
import { parseTvReactionBody, readTvReactionResult } from "@/lib/tv/engagement";
import { tvAccess, tvIpHash, tvJson, tvViewerFromRequest, tvWriteLimiter } from "@/lib/tv/server";

export const dynamic = "force-dynamic";

/**
 * Rob Booker TV: set this viewer's like (1) or dislike (-1) of an episode, or clear it (0). Needs
 * the viewer cookie that GET /api/tv/stats gives out (none, or an unknown one: 401, nothing
 * written). At most 3 likes and 3 dislikes per address per episode count toward the totals.
 * Answers { reaction, likes }; dislike totals are never sent.
 */
export async function POST(req: NextRequest) {
  if (!requestOriginAllowed(req)) return tvJson({ error: "origin_not_allowed" }, 403);
  const access = await tvAccess(req);
  if (!access.ok) return access.response;
  const body = parseTvReactionBody(await req.json().catch(() => null));
  if (!body) return tvJson({ error: "bad_request" }, 400);
  const viewer = tvViewerFromRequest(req);
  if (!viewer) return tvJson({ error: "unknown_viewer" }, 401);
  if (!tvWriteLimiter.checkAndConsume(clientIpFromHeaders(req.headers), viewer).ok)
    return tvJson({ error: "too_many_requests" }, 429);
  const ipHash = tvIpHash(req.headers);
  const db = createChatAdminClient();
  if (!db || !ipHash) return tvJson({ error: "tv_unavailable" }, 503);
  const { data, error } = await db.rpc("tv_set_reaction", {
    p_viewer: viewer,
    p_member: access.memberId,
    p_ip_hash: ipHash,
    p_slug: body.slug,
    p_reaction: body.reaction,
  });
  if (error) return tvJson({ error: "tv_unavailable" }, 503);
  const result = readTvReactionResult(data);
  if (result === "unknown_viewer") return tvJson({ error: "unknown_viewer" }, 401);
  if (!result) return tvJson({ error: "tv_unavailable" }, 503);
  return tvJson({ reaction: body.reaction, likes: result.likes });
}
