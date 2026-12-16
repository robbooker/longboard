import { NextRequest, NextResponse } from "next/server";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { clientIpFromHeaders } from "@/lib/members/join";
import {
  BRIEFING_ENDED_REPLY,
  registerForWebinar,
  supabaseWebinarRegistrationStore,
} from "@/lib/webinar/register";
import { SECOND_PAYCHECK_WEBINAR, hasBriefingClosed } from "@/lib/webinar/secondPaycheck";
import { isValidWatchToken, WATCH_COOKIE_NAME, watchCookieOptions } from "@/lib/webinar/watch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: NextRequest) {
  if (!requestOriginAllowed(request)) {
    return json(
      { ok: false, error: "origin_not_allowed", message: "Something went wrong. Please try again." },
      403,
    );
  }

  if (!SECOND_PAYCHECK_WEBINAR.registrationOpen) {
    return json(
      { ok: false, error: "registration_closed", message: "Registration is closed." },
      409,
    );
  }

  // After the briefing closes: refuse before touching the database, so nothing is stored or sent.
  if (hasBriefingClosed(new Date(), SECOND_PAYCHECK_WEBINAR)) {
    return json(BRIEFING_ENDED_REPLY.body, BRIEFING_ENDED_REPLY.status);
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json(
      { ok: false, error: "invalid_json", message: "Something went wrong. Please try again." },
      400,
    );
  }

  const db = createChatAdminClient();
  if (!db) {
    return json(
      { ok: false, error: "unavailable", message: "Something went wrong. Please try again." },
      503,
    );
  }

  const clientIp = clientIpFromHeaders(request.headers);
  const reply = await registerForWebinar(payload, clientIp, {
    config: SECOND_PAYCHECK_WEBINAR,
    store: supabaseWebinarRegistrationStore(db),
  });

  const response = json(reply.body, reply.status);
  if (reply.status === 200 && isValidWatchToken(reply.watchToken)) {
    response.cookies.set(WATCH_COOKIE_NAME, reply.watchToken, watchCookieOptions());
  }
  return response;
}
