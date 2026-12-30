import { NextResponse, type NextRequest } from "next/server";
import { requireChatUser } from "@/lib/chatAuth";
import { canUseLiveChart } from "@/lib/liveChart/access";
import { loadHistory, loadToday } from "@/lib/liveChart/history.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/** The live chart's bars and monthly pivot, or with ?part=today only today's minutes. Anyone else: 404. */
export async function GET(req: NextRequest) {
  const auth = await requireChatUser();
  if (!auth.ok || !canUseLiveChart(auth)) return json({ error: "not_found" }, 404);
  try {
    return json(await (req.nextUrl.searchParams.get("part") === "today" ? loadToday() : loadHistory()));
  } catch (error) {
    console.error("live_chart_history", error instanceof Error ? error.message : "failed");
    return json({ error: "unavailable" }, 503);
  }
}
