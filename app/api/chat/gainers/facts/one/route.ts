import { canAccessChatRoom } from "@/lib/chatAccess";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { chartFacts, easternDay, gainersRowLeftOff } from "@/lib/chatGainersFacts";
import { savedGainersRow } from "@/lib/chatGainersTableShared";
import { cachedGainersSnapshot } from "@/lib/marketQuotes";
import { cachedGainersShares } from "@/lib/marketShares";
import { NextResponse, type NextRequest } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export async function GET(request: NextRequest) {
  const auth = await requireChatUser(request);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  if (!canAccessChatRoom(auth.access, "gainers")) return json({ error: "room_access_required" }, 403);
  const query = request.nextUrl.searchParams;
  const raw = query.get("symbol") ?? "";
  if (raw.length > 6 || !/^[a-z]+(?:\.[a-z]+)?$/i.test(raw)) return json({ error: "invalid_symbol" }, 400);
  const ticker = raw.toUpperCase();
  const db = createChatAdminClient();
  if (!db) return json(null, 503);
  try {
    const today = easternDay();
    const row = await savedGainersRow(db, today, ticker);
    const snapshot = row && cachedGainersSnapshot(ticker);
    if (row && !gainersRowLeftOff(row, snapshot?.prevClose)) {
      return json(chartFacts(row, snapshot?.quote?.price ?? null, cachedGainersShares(ticker), today));
    }
    const { data, error } = await db.from("chat_gainers_facts")
      .select("ticker,country,country_checked_at,cash_usd,cash_months_left,cash_flow_positive,cash_checked_at,inst_own_pct,inst_own_checked_at,not_found,checked_at,float_shares,float_checked_at")
      .eq("ticker", ticker).maybeSingle();
    if (error) return json(null, 503);
    if (!data) return json(null);
    const price = Number(query.get("price"));
    return json(chartFacts(data, price, cachedGainersShares(ticker), today));
  } catch {
    return json(null, 503);
  }
}
