import { isWebinarScheduleRoom } from "@/lib/chatStageLive";
import { generateRoomIcs } from "@/lib/webinarCalendar/ics";
import { loadRoomWebinarSchedule } from "@/lib/webinarCalendar/load";
import { roomLabelForSlug } from "@/lib/webinarCalendar/validate";
import type { NextRequest } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function notFound(): Response {
  return new Response("Not found", {
    status: 404,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

/**
 * Public iCalendar (.ics) subscription feed for one stage-enabled room.
 * No sign-in (calendar apps cannot authenticate). Contains only schedule fields and room link.
 */
export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ file: string }> },
) {
  const { file } = await context.params;
  if (!file || !file.endsWith(".ics")) return notFound();
  const slug = file.slice(0, -4);
  // Only rooms that can have a schedule: the private Mgmt chat room has no calendar file.
  if (!slug || !isWebinarScheduleRoom(slug)) return notFound();

  const loaded = await loadRoomWebinarSchedule(slug);
  if (!loaded.ok) {
    return new Response("Calendar temporarily unavailable", {
      status: 503,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }

  const ics = generateRoomIcs({
    roomSlug: slug,
    roomLabel: roomLabelForSlug(slug),
    series: loaded.data.series,
    dates: loaded.data.dates,
  });

  if (!ics) return notFound();

  return new Response(ics, {
    status: 200,
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `inline; filename="${slug}-webinars.ics"`,
      "Cache-Control": "public, max-age=900",
    },
  });
}
