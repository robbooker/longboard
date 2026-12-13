import { NextRequest, NextResponse } from "next/server";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { clientIpFromHeaders } from "@/lib/members/join";
import { SECOND_PAYCHECK_WEBINAR } from "@/lib/webinar/secondPaycheck";
import {
  defaultWatchIpRateLimiter,
  isValidWatchToken,
  postWatchProgressReply,
  supabaseWebinarWatchStore,
  WATCH_COOKIE_NAME,
} from "@/lib/webinar/watch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: NextRequest) {
  if (!requestOriginAllowed(request)) return json({ ok: false }, 403);

  const ip = clientIpFromHeaders(request.headers);
  if (!defaultWatchIpRateLimiter.checkAndConsume(ip).ok) {
    return json({ ok: false, error: "rate_limited" }, 429);
  }

  const token = request.cookies.get(WATCH_COOKIE_NAME)?.value;
  if (!isValidWatchToken(token)) return json({ ok: false }, 401);

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ ok: false, error: "invalid_position" }, 400);
  }

  const db = createChatAdminClient();
  if (!db) return json({ ok: false }, 503);

  const reply = await postWatchProgressReply(token, payload, {
    config: SECOND_PAYCHECK_WEBINAR,
    store: supabaseWebinarWatchStore(db),
  });
  return json(reply.body, reply.status);
}
