import type { NextRequest } from "next/server";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { clientIpFromHeaders } from "@/lib/members/join";
import { parseTvViewBody, readTvViewResult } from "@/lib/tv/engagement";
import { tvAccess, tvIpHash, tvJson, tvViewerFromRequest, tvWriteLimiter } from "@/lib/tv/server";

export const dynamic = "force-dynamic";

/**
 * Rob Booker TV: one view of an episode (the page sends it once playback passes 5 seconds). Needs
 * the viewer cookie that GET /api/tv/stats gives out (none, or an unknown one: 401, nothing
 * written). The database counts at most one per viewer, and one per address, per episode per
 * 6 hours. Answers { counted, views }.
 */
export async function POST(req: NextRequest) {
  if (!requestOriginAllowed(req)) return tvJson({ error: "origin_not_allowed" }, 403);
  const access = await tvAccess(req);
  if (!access.ok) return access.response;
  const body = parseTvViewBody(await req.json().catch(() => null));
  if (!body) return tvJson({ error: "bad_episode" }, 400);
  const viewer = tvViewerFromRequest(req);
  if (!viewer) return tvJson({ error: "unknown_viewer" }, 401);
  if (!tvWriteLimiter.checkAndConsume(clientIpFromHeaders(req.headers), viewer).ok)
    return tvJson({ error: "too_many_requests" }, 429);
  const ipHash = tvIpHash(req.headers);
  const db = createChatAdminClient();
  if (!db || !ipHash) return tvJson({ error: "tv_unavailable" }, 503);
  const { data, error } = await db.rpc("tv_record_view", {
    p_viewer: viewer,
    p_member: access.memberId,
    p_ip_hash: ipHash,
    p_slug: body.slug,
  });
  if (error) return tvJson({ error: "tv_unavailable" }, 503);
  const result = readTvViewResult(data);
  if (result === "unknown_viewer") return tvJson({ error: "unknown_viewer" }, 401);
  if (!result) return tvJson({ error: "tv_unavailable" }, 503);
  return tvJson(result);
}
