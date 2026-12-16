import type { NextRequest } from "next/server";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { shapeTvStats } from "@/lib/tv/engagement";
import { TV_EPISODE_SLUGS } from "@/lib/tv/episodes";
import { tvAccess, tvJson, tvViewerFromRequest } from "@/lib/tv/server";

export const dynamic = "force-dynamic";

/**
 * Rob Booker TV: views and likes per episode, and this viewer's own reactions.
 * Answers { episodes: { slug: { views, likes } }, mine: { slug: 1 | -1 } }. Never a dislike total.
 */
export async function GET(req: NextRequest) {
  const access = await tvAccess(req);
  if (!access.ok) return access.response;
  const db = createChatAdminClient();
  if (!db) return tvJson({ error: "tv_unavailable" }, 503);
  const { data, error } = await db.rpc("tv_stats", { p_viewer: tvViewerFromRequest(req) });
  if (error || !data) return tvJson({ error: "tv_unavailable" }, 503);
  return tvJson(shapeTvStats(data, TV_EPISODE_SLUGS));
}
