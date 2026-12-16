import type { NextRequest } from "next/server";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { shapeTvStats } from "@/lib/tv/engagement";
import { TV_EPISODE_SLUGS } from "@/lib/tv/episodes";
import { newTvViewerId, setTvViewerCookie, tvAccess, tvJson, tvMayCreateViewer, tvViewerFromRequest } from "@/lib/tv/server";

export const dynamic = "force-dynamic";

/**
 * Rob Booker TV: views and likes per episode, and this viewer's own reactions.
 * Answers { episodes: { slug: { views, likes } }, mine: { slug: 1 | -1 } }. Never a dislike total.
 * The only place a viewer is made: without a known viewer cookie, a new viewer is created (at most
 * 20 a minute per address) and its cookie set, so the page's later views and likes can count.
 */
export async function GET(req: NextRequest) {
  const access = await tvAccess(req);
  if (!access.ok) return access.response;
  const db = createChatAdminClient();
  if (!db) return tvJson({ error: "tv_unavailable" }, 503);
  const cookie = tvViewerFromRequest(req);
  const ask = (fresh: string | null) =>
    db.rpc("tv_stats", { p_viewer: cookie, p_new_viewer: fresh, p_member: access.memberId });
  let fresh: string | null = null;
  let answer = await ask(cookie ? null : (fresh = tvMayCreateViewer(req.headers) ? newTvViewerId() : null));
  // A cookie the database does not know (made up, or from before a reset): a new viewer instead.
  if (cookie && !answer.error && viewerOf(answer.data) !== cookie && tvMayCreateViewer(req.headers)) {
    fresh = newTvViewerId();
    answer = await ask(fresh);
  }
  const { data, error } = answer;
  if (error || !data || typeof data !== "object") return tvJson({ error: "tv_unavailable" }, 503);
  const res = tvJson(shapeTvStats(data, TV_EPISODE_SLUGS));
  return fresh && viewerOf(data) === fresh ? setTvViewerCookie(res, fresh) : res;
}

function viewerOf(data: unknown): string | null {
  const viewer = data && typeof data === "object" ? (data as { viewer?: unknown }).viewer : null;
  return typeof viewer === "string" ? viewer.toLowerCase() : null;
}
