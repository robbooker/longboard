// #662 Trade from a Booker Stock Club alert: what this member sees under an alert card, and (for the
// open ticket) the two prices it shows. GET only and read-only: it never reaches TradeZero or the
// relay, and it places, changes and cancels nothing. Orders go through the desk's own route
// (app/api/trading-desk/tradezero/order/route.ts), which has its own gate.
//
// Without `message`: { state } for the card (lib/tradingDeskAlertState.ts). The rule that separates
// "trade" from "upgrade" is the desk's own canTradeTradeZero; nothing here decides who may trade.
// With `message` (a club alert's message id): also { price } for that alert's stock, and only for a
// member who may trade. The stock is read from the saved alert, never from the address, so this
// cannot be used to look up one ticker after another.
import { NextRequest, NextResponse } from "next/server";
import { canAccessChatRoom } from "@/lib/chatAccess";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { UPGRADE_PATH, canSeeUpgradeRow } from "@/lib/members/upgradeOffer";
import { polygonFetch } from "@/lib/polygon-api";
import { canTradeTradeZero, isTradeZeroConnectConfigured, isTradingDeskMemberBrowser, tradingDeskAudience } from "@/lib/tradeZeroConnect";
import { TRADEZERO_SYMBOL_RE } from "@/lib/tradeZeroOrders";
import { tradingDeskSlowDown } from "@/lib/tradeZeroRateGuard";
import { readTradeZeroConnection } from "@/lib/tradeZeroStore";
import { extractFreshPolygonReferencePrice } from "@/lib/tradeZeroTradeServer";
import { canSeeAlertTrade } from "@/lib/tradingDeskAlertAccess";
import { alertTradeStatus } from "@/lib/tradingDeskAlertState";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const positive = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null);

export async function GET(request: NextRequest) {
  const auth = await requireChatUser(request);
  // The alert card is in the Booker Stock Club room: anyone who cannot open that room gets nothing.
  if (!auth.ok || !canAccessChatRoom(auth.access, "club")) return json({ error: "not_found" }, 404);
  // The release switch (lib/tradingDeskAlertAccess.ts): while it is on, this route exists for the
  // chat's owner alone. Everyone else gets the same 404 as an address that is not there.
  if (!canSeeAlertTrade(auth)) return json({ error: "not_found" }, 404);
  // Flood protection (lib/tradeZeroRateGuard.ts), as on every desk route: before any database read.
  const slowDown = tradingDeskSlowDown(auth.user.id);
  if (slowDown) return slowDown;
  const canTrade = canTradeTradeZero(auth);
  const configured = isTradeZeroConnectConfigured();
  const deskOpenToMembers = tradingDeskAudience() === "members";
  const rules = { canSeeAlert: true, configured, deskOpenToMembers, upgradePath: UPGRADE_PATH };
  if (!canTrade) {
    // A member with the club but without a Trading Desk membership: the upgrade line. A token or an
    // agent is not a member's browser and gets nothing.
    if (!isTradingDeskMemberBrowser(auth)) return json({ error: "not_found" }, 404);
    const offered = configured && deskOpenToMembers;
    const canUpgrade = offered ? await canSeeUpgradeRow(auth, createChatAdminClient).catch(() => false) : false;
    return json(alertTradeStatus({ ...rules, canTrade: false, connection: null, canUpgrade }));
  }
  const connection = configured ? await readTradeZeroConnection(auth.user.id) : null;
  const status = alertTradeStatus({ ...rules, canTrade: true, connection, canUpgrade: false });

  const message = request.nextUrl.searchParams.get("message");
  // Prices are for an open ticket only: a member who still has to connect gets the link, no prices.
  if (message === null || status.state !== "trade") return json(status);
  if (!UUID.test(message)) return json({ error: "invalid_message" }, 400);

  const db = createChatAdminClient();
  if (!db) return json({ error: "unavailable" }, 503);
  const { data, error } = await db.from("chat_club_picks").select("day,data").eq("message_id", message).maybeSingle();
  if (error) return json({ error: "unavailable" }, 503);
  const pick = data?.data as { ticker?: unknown; price?: unknown; at?: unknown } | null | undefined;
  const ticker = typeof pick?.ticker === "string" ? pick.ticker.trim().toUpperCase() : "";
  if (!TRADEZERO_SYMBOL_RE.test(ticker)) return json({ error: "not_found" }, 404);

  // The price now is the desk's own reference price for an order ticket (Polygon's snapshot, dropped
  // when it is older than a minute in market hours or five minutes outside them): for a buy the
  // newer of the last trade and the ask, for a short the newer of the last trade and the bid. One
  // read serves both. Only for members who already see these prices on the Gainers Table, and only
  // for an alert from today (US Eastern): an older alert shows its price at the alert alone, so this
  // is never a way to look up a current price for a stock that is not today's alert.
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const alertDay = typeof data?.day === "string" ? data.day.slice(0, 10) : "";
  let now: { buy: number | null; short: number | null } | null = null;
  if (alertDay === today && canAccessChatRoom(auth.access, "gainers")) {
    try {
      const snapshot = await polygonFetch<unknown>(`/v2/snapshot/locale/us/markets/stocks/tickers?tickers=${encodeURIComponent(ticker)}`);
      const at = Date.now();
      now = {
        buy: extractFreshPolygonReferencePrice(snapshot, "Buy", at, ticker),
        short: extractFreshPolygonReferencePrice(snapshot, "Sell", at, ticker),
      };
    } catch {
      now = { buy: null, short: null };
    }
  }
  return json({
    ...status,
    price: {
      ticker,
      alertPrice: positive(pick?.price),
      alertAt: typeof pick?.at === "string" ? pick.at : null,
      now,
      readAt: new Date().toISOString(),
    },
  });
}
