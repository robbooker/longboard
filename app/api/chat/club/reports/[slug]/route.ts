import { NextResponse, type NextRequest } from "next/server";
import { loadReport } from "@/lib/club/clubReport";

export const dynamic = "force-dynamic";

const STATUS = { signed_out: 401, no_access: 403, missing: 404, unavailable: 503 } as const;

/** One report's text and chart numbers, for whoever can open the Booker Stock Club room. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const headers = { "Cache-Control": "private, no-store" };
  const report = await loadReport((await params).slug, request);
  if (report.status !== "ok")
    return NextResponse.json({ error: report.status }, { status: STATUS[report.status], headers });
  return NextResponse.json({ markdown: report.markdown, charts: report.charts }, { headers });
}
