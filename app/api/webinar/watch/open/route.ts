import { NextRequest, NextResponse } from "next/server";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { clientIpFromHeaders } from "@/lib/members/join";
import { SECOND_PAYCHECK_WEBINAR } from "@/lib/webinar/secondPaycheck";
import {
  defaultWatchIpRateLimiter,
  isValidWatchToken,
  postWatchOpenReply,
  supabaseWebinarWatchStore,
  WATCH_COOKIE_NAME,
  WATCH_EMAIL_COOKIE_NAME,
} from "@/lib/webinar/watch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Sent once by the watch page after it loads with a valid personal link: records the page opening
 * (and visit) and, when the person came from an email's link, a click on that email. Statistics
 * only. The email cookie is cleared so a reload does not count as another click.
 */
export async function POST(request: NextRequest) {
  const reply = await handle(request);
  if (request.cookies.get(WATCH_EMAIL_COOKIE_NAME)) reply.cookies.delete(WATCH_EMAIL_COOKIE_NAME);
  return reply;
}

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function handle(request: NextRequest): Promise<NextResponse> {
  if (!requestOriginAllowed(request)) return json({ ok: false }, 403);

  const ip = clientIpFromHeaders(request.headers);
  if (!defaultWatchIpRateLimiter.checkAndConsume(ip).ok) {
    return json({ ok: false, error: "rate_limited" }, 429);
  }

  const token = request.cookies.get(WATCH_COOKIE_NAME)?.value;
  if (!isValidWatchToken(token)) return json({ ok: false }, 401);

  const db = createChatAdminClient();
  if (!db) return json({ ok: false }, 503);

  const reply = await postWatchOpenReply(token, request.cookies.get(WATCH_EMAIL_COOKIE_NAME)?.value, {
    config: SECOND_PAYCHECK_WEBINAR,
    store: supabaseWebinarWatchStore(db),
  });
  return json(reply.body, reply.status);
}
