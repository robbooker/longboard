import { requireAdmin } from "@/lib/auth";
import { loadAllWebinarSchedule } from "@/lib/webinarCalendar/load";
import { STAGE_ROOM_OPTIONS } from "@/lib/webinarCalendar/validate";
import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** List all webinar series and date exceptions for admins. */
export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.ok) return json({ error: auth.error }, auth.status);

  const loaded = await loadAllWebinarSchedule();
  if (!loaded.ok) return json({ error: "unavailable" }, 503);

  return json({
    series: loaded.data.series,
    dates: loaded.data.dates,
    rooms: STAGE_ROOM_OPTIONS,
  });
}
