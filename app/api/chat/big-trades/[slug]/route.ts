import { NextResponse, type NextRequest } from "next/server";
import { ISSUE_STATUS, loadIssue } from "@/lib/bigTrades/issues";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** One issue's text and chart numbers, for whoever has the newsletter (canUseInnerCircleApps). */
export async function GET(request: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const headers = { "Cache-Control": "private, no-store" };
  const issue = await loadIssue((await params).slug, request);
  if (issue.status !== "ok") return NextResponse.json({ error: issue.status }, { status: ISSUE_STATUS[issue.status], headers });
  return NextResponse.json({ markdown: issue.markdown, charts: issue.charts }, { headers });
}
