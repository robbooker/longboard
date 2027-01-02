import { enabled } from "@/lib/gainersDilution/config";
import { canAccessChatRoom } from "@/lib/chatAccess";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { chartFacts, easternDay, gainersRowLeftOff } from "@/lib/chatGainersFacts";
import { savedGainersRow } from "@/lib/chatGainersTableShared";
import { cachedGainersSnapshot } from "@/lib/marketQuotes";
import { cachedGainersShares, gainersShares } from "@/lib/marketShares";
import { NextResponse, type NextRequest } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

const maxSharesAge = 7 * 24 * 60 * 60 * 1000;

async function sharesForFacts(ticker: string, facts: { shares_outstanding: number | string | null; shares_checked_at: string | null }) {
  const count = Number(facts.shares_outstanding);
  const stored = Number.isFinite(count) && count > 0 ? count : null;
  const checked = Date.parse(facts.shares_checked_at ?? "");
  if (stored && Date.now() - checked <= maxSharesAge) return stored;

  // Keep the last known count if the bounded refresh fails or times out.
  const refreshed = await gainersShares([ticker]).catch(() => null);
  return refreshed?.get(ticker) ?? stored;
}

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
  const audience = auth.access.admin || process.env.GAINERS_DILUTION_AUDIENCE === "all";
  async function answer(facts: ReturnType<typeof chartFacts>) {
    if (!enabled() || !audience || !db) return json(facts);
    try {
      const { data, error } = await db.from("chat_gainers_dilution").select("status,view,checked_at").eq("ticker", ticker).maybeSingle();
      // Only a view checked in the last 8 days is shown: after that nobody has looked for a new filing or a split.
      const recent = !!data?.checked_at && Date.now() - Date.parse(data.checked_at) < 8 * 86_400_000;
      const dilution = !error && data?.status === "ok" && recent ? data.view : null;
      return json(facts || dilution ? { ...facts, dilution } : null);
    } catch {
      return json(facts ? { ...facts, dilution: null } : null);
    }
  }
  try {
    const today = easternDay();
    const row = await savedGainersRow(db, today, ticker);
    const snapshot = row && cachedGainersSnapshot(ticker);
    const tableRow = row && !gainersRowLeftOff(row, snapshot?.prevClose) ? row : null;
    const clientPrice = Number(query.get("price"));
    const validPrice = Number.isFinite(clientPrice) && clientPrice > 0 && clientPrice < 1_000_000;
    const price = (tableRow ? snapshot?.quote?.price : null) ?? (validPrice ? clientPrice : null);
    const cached = cachedGainersShares(ticker);
    if (tableRow && cached && !(enabled() && audience)) return answer(chartFacts(tableRow, price, cached, today));

    // Today's alerts can include tickers with no facts record. Only a real record permits a refresh.
    const { data, error } = await db.from("chat_gainers_facts")
      .select("ticker,country,country_checked_at,cash_usd,cash_months_left,cash_flow_positive,cash_checked_at,inst_own_pct,inst_own_checked_at,not_found,checked_at,float_shares,float_checked_at,shares_outstanding,shares_checked_at")
      .eq("ticker", ticker).maybeSingle();
    if (error && !tableRow) return json(null, 503);
    const source = tableRow ?? data;
    if (!source) return json(null);
    const shares = cached ?? (data && !error ? await sharesForFacts(ticker, data) : null);
    const facts = chartFacts(source, price, shares, today);
    return data && !error ? answer(facts) : json(facts);
  } catch {
    return json(null, 503);
  }
}
