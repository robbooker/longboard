import type { NextRequest } from "next/server";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { clientIpFromHeaders } from "@/lib/members/join";
import { parseTvViewBody } from "@/lib/tv/engagement";
import { setTvViewerCookie, tvAccess, tvJson, tvViewerForWrite, tvWriteLimiter } from "@/lib/tv/server";

export const dynamic = "force-dynamic";

/**
 * Rob Booker TV: one view of an episode (the page sends it once playback passes 5 seconds). The
 * database counts at most one per viewer per episode per 6 hours. Answers { counted, views }.
 */
export async function POST(req: NextRequest) {
  if (!requestOriginAllowed(req)) return tvJson({ error: "origin_not_allowed" }, 403);
  const access = await tvAccess(req);
  if (!access.ok) return access.response;
  const body = parseTvViewBody(await req.json().catch(() => null));
  if (!body) return tvJson({ error: "bad_episode" }, 400);
  const viewer = tvViewerForWrite(req);
  if (!tvWriteLimiter.checkAndConsume(clientIpFromHeaders(req.headers), viewer.id).ok)
    return tvJson({ error: "too_many_requests" }, 429);
  const db = createChatAdminClient();
  if (!db) return tvJson({ error: "tv_unavailable" }, 503);
  const { data, error } = await db.rpc("tv_record_view", {
    p_viewer: viewer.id,
    p_member: access.memberId,
    p_slug: body.slug,
  });
  if (error || !data || typeof data !== "object") return tvJson({ error: "tv_unavailable" }, 503);
  const result = data as { counted?: unknown; views?: unknown };
  const res = tvJson({ counted: result.counted === true, views: Number(result.views) || 0 });
  return viewer.isNew ? setTvViewerCookie(res, viewer.id) : res;
}
