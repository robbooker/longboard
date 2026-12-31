import { NextResponse, type NextRequest } from "next/server";
import { ISSUE_STATUS, listIssues } from "@/lib/bigTrades/issues";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The Big Trades newsletter's issues, for whoever has the newsletter (canUseInnerCircleApps). */
export async function GET(request: NextRequest) {
  const headers = { "Cache-Control": "private, no-store" };
  const list = await listIssues(request);
  if (list.status !== "ok") return NextResponse.json({ error: list.status }, { status: ISSUE_STATUS[list.status], headers });
  return NextResponse.json({ issues: list.issues }, { headers });
}
