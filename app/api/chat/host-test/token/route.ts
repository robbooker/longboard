import { NextRequest, NextResponse } from "next/server";
import { requireChatUser } from "@/lib/chatAuth";
import { isChatOwner } from "@/lib/chatOwner";
import { stageBody, stageOriginAllowed } from "@/lib/chatStageRequest";
import { stageVideoConfig, stageVideoSocketUrl } from "@/lib/chatStageVideo";
import { ChatTimingRateLimit } from "@/lib/chatTimings";
import { parseHostTestRole } from "@/lib/hostTest";
import { mintHostTestToken } from "@/lib/hostTestLiveKit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

// Same per-instance ceiling as /api/chat/stage/token (20 tokens in 5 minutes per account).
const limiter = new ChatTimingRateLimit(20, 5 * 60_000);

/**
 * Owner-only LiveKit token endpoint for the private Host Test room ("hosttest").
 * Signed-out callers, members, other admins, bots, personal API tokens, and agent tokens
 * all receive the same 404 { error: "not_found" }. Never logs tokens or secrets.
 */
export async function POST(req: NextRequest) {
  const auth = await requireChatUser(req, undefined, { fresh: true });
  if (!auth.ok || !isChatOwner(auth)) return json({ error: "not_found" }, 404);
  if (!stageOriginAllowed(req)) return json({ error: "origin_not_allowed" }, 403);

  const body = await stageBody(req);
  const role = parseHostTestRole(body?.role);
  if (!role) return json({ error: "invalid_role" }, 400);

  const config = stageVideoConfig();
  if (!config) return json({ error: "video_off" }, 404);

  if (!limiter.allow(auth.user.id)) return json({ error: "rate_limited" }, 429);

  try {
    const { token } = await mintHostTestToken(config, role);
    return json({ url: stageVideoSocketUrl(config), token }, 200);
  } catch {
    return json({ error: "unavailable" }, 503);
  }
}
