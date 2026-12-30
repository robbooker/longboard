import { NextResponse, type NextRequest } from "next/server";
import { requireChatUser } from "@/lib/chatAuth";
import { canUseLiveChart } from "@/lib/liveChart/access";
import { SYMBOL, symbolOf } from "@/lib/liveChart/bars";
import { loadHistory, loadToday } from "@/lib/liveChart/history.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/** A stock's bars and monthly pivots (?symbol=), or with ?part=today only today's minutes. Anyone who may not open the live chart: 404. */
export async function GET(req: NextRequest) {
  const auth = await requireChatUser();
  if (!auth.ok || !canUseLiveChart(auth)) return json({ error: "not_found" }, 404);
  const symbol = symbolOf(req.nextUrl.searchParams.get("symbol") ?? SYMBOL);
  if (!symbol) return json({ error: "bad_symbol" }, 400);
  try {
    return json(await (req.nextUrl.searchParams.get("part") === "today" ? loadToday(symbol) : loadHistory(symbol)));
  } catch (error) {
    console.error("live_chart_history", error instanceof Error ? error.message : "failed");
    return json({ error: "unavailable" }, 503);
  }
}
