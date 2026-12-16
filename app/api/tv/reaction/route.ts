import type { NextRequest } from "next/server";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { clientIpFromHeaders } from "@/lib/members/join";
import { parseTvReactionBody } from "@/lib/tv/engagement";
import { setTvViewerCookie, tvAccess, tvJson, tvViewerForWrite, tvWriteLimiter } from "@/lib/tv/server";

export const dynamic = "force-dynamic";

/**
 * Rob Booker TV: set this viewer's like (1) or dislike (-1) of an episode, or clear it (0).
 * Answers { reaction, likes }; dislike totals are never sent.
 */
export async function POST(req: NextRequest) {
  if (!requestOriginAllowed(req)) return tvJson({ error: "origin_not_allowed" }, 403);
  const access = await tvAccess(req);
  if (!access.ok) return access.response;
  const body = parseTvReactionBody(await req.json().catch(() => null));
  if (!body) return tvJson({ error: "bad_request" }, 400);
  const viewer = tvViewerForWrite(req);
  if (!tvWriteLimiter.checkAndConsume(clientIpFromHeaders(req.headers), viewer.id).ok)
    return tvJson({ error: "too_many_requests" }, 429);
  const db = createChatAdminClient();
  if (!db) return tvJson({ error: "tv_unavailable" }, 503);
  const { data, error } = await db.rpc("tv_set_reaction", {
    p_viewer: viewer.id,
    p_member: access.memberId,
    p_slug: body.slug,
    p_reaction: body.reaction,
  });
  if (error || !data || typeof data !== "object") return tvJson({ error: "tv_unavailable" }, 503);
  const likes = Number((data as { likes?: unknown }).likes) || 0;
  const res = tvJson({ reaction: body.reaction, likes });
  return viewer.isNew ? setTvViewerCookie(res, viewer.id) : res;
}
