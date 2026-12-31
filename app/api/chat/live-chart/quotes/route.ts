import { NextResponse, type NextRequest } from "next/server";
import { requireChatUser } from "@/lib/chatAuth";
import { ChatTimingRateLimit } from "@/lib/chatTimings";
import { canUseLiveChart } from "@/lib/liveChart/access";
import { symbolOf } from "@/lib/liveChart/bars";
import { MOST_WATCHED } from "@/lib/liveChart/quotes";
import { loadQuotes } from "@/lib/liveChart/quotes.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** An open watchlist asks 20 times a minute: six of them fit. */
const reads = new ChatTimingRateLimit(130, 60_000);
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/** The newest prices of the stocks on a watchlist (?symbols=A,B). Anyone who may not open the live chart: 404. */
export async function GET(req: NextRequest) {
  const auth = await requireChatUser();
  if (!auth.ok || !canUseLiveChart(auth)) return json({ error: "not_found" }, 404);
  const symbols = [...new Set((req.nextUrl.searchParams.get("symbols") ?? "").split(",").map(symbolOf))];
  if (symbols.length > MOST_WATCHED || !symbols.every((symbol): symbol is string => !!symbol)) return json({ error: "bad_symbols" }, 400);
  if (!reads.allow(auth.user.id)) return json({ error: "too_many" }, 429);
  try {
    return json({ quotes: await loadQuotes(symbols) });
  } catch (error) {
    console.error("live_chart_quotes", error instanceof Error && /^\d{3}$/.test(error.message) ? error.message : "failed");
    return json({ error: "unavailable" }, 503);
  }
}
