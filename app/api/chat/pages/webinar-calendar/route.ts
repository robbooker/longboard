import { requireChatUser } from "@/lib/chatAuth";
import { buildMemberWebinarCalendar } from "@/lib/webinarCalendar/memberCalendar";
import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

/**
 * #584 Signed-in webinar calendar data for the in-chat "Calendar of Events" page.
 * Shares `buildMemberWebinarCalendar` with `/chat/calendar` so both views stay identical.
 * Rooms the signed-in member cannot open are never queried or returned.
 */
export async function GET(request: NextRequest) {
  const auth = await requireChatUser(request);
  if (!auth.ok) return json({ error: auth.error }, auth.status);

  const calendar = await buildMemberWebinarCalendar(auth.access);
  if (!calendar.ok) return json({ error: "unavailable" }, 503);

  return json({
    rooms: calendar.rooms,
    occurrences: calendar.occurrences,
    todayCentral: calendar.todayCentral,
    nowMinutesCentral: calendar.nowMinutesCentral,
  });
}
