import { NextRequest, NextResponse } from "next/server";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { clientIpFromHeaders } from "@/lib/members/join";
import { SECOND_PAYCHECK_WEBINAR } from "@/lib/webinar/secondPaycheck";
import { SECOND_PAYCHECK_MEDIA } from "@/lib/webinar/secondPaycheckMedia";
import {
  defaultWatchIpRateLimiter,
  getWatchStateReply,
  isValidWatchToken,
  supabaseWebinarWatchStore,
  WATCH_COOKIE_NAME,
} from "@/lib/webinar/watch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(request: NextRequest) {
  const ip = clientIpFromHeaders(request.headers);
  if (!defaultWatchIpRateLimiter.checkAndConsume(ip).ok) {
    return json({ ok: false, error: "rate_limited" }, 429);
  }

  const token = request.cookies.get(WATCH_COOKIE_NAME)?.value;
  if (!isValidWatchToken(token)) return json({ ok: false }, 401);

  const db = createChatAdminClient();
  if (!db) return json({ ok: false }, 503);

  const reply = await getWatchStateReply(token, {
    config: SECOND_PAYCHECK_WEBINAR,
    media: SECOND_PAYCHECK_MEDIA,
    store: supabaseWebinarWatchStore(db),
  });
  return json(reply.body, reply.status);
}
