import { NextResponse } from "next/server";
import { buildWebinarIcs, icsDownloadFilename } from "@/lib/webinar/ics";
import { buildWebinarWatchUrl } from "@/lib/webinar/register";
import { SECOND_PAYCHECK_WEBINAR } from "@/lib/webinar/secondPaycheck";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The webinar's calendar file. Public and the same for everyone (it holds no personal details or
 * watch tokens), so Apple Calendar, Outlook on a computer and any other calendar app can open it
 * from a plain link.
 */
export async function GET() {
  const config = SECOND_PAYCHECK_WEBINAR;
  const ics = buildWebinarIcs(config, { watchUrl: buildWebinarWatchUrl(config) });
  if (!ics) return NextResponse.json({ error: "not_scheduled" }, { status: 404 });
  return new NextResponse(ics, {
    status: 200,
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `attachment; filename="${icsDownloadFilename(config.slug)}"`,
      "Cache-Control": "public, max-age=300",
    },
  });
}
