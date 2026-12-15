import { NextResponse } from "next/server";
import { requireChatUser } from "@/lib/chatAuth";
import { isChatOwner } from "@/lib/chatOwner";
import { deskFromTradeZero } from "@/lib/tradingDesk";
import { sampleTradeZeroFeed } from "@/lib/tradingDeskSample";
import { readDeskSnapshot } from "@/lib/tradingDeskStore";
import { canConnectTradeZero, canUseTradeZeroLocates, isTradeZeroConnectConfigured } from "@/lib/tradeZeroConnect";
import { loadTradeZeroDesk, type DeskTradeZeroMeta } from "@/lib/tradeZeroDesk";
import { findUnconfirmedTradeZeroOrder, toUnconfirmedOrderSummary } from "@/lib/tradeZeroOrderLog";
import type { TradeZeroUnconfirmedOrder } from "@/lib/tradeZeroOrders";
import { readTradeZeroConnection } from "@/lib/tradeZeroStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/**
 * #468/#469/#612 Trading Desk: GET only, read-only.
 * If the user has a connected TradeZero OAuth account (and relay settings are configured), reads
 * accounts / account / positions / pnl / orders through the fixed-IP relay with a short per-user
 * cache. Otherwise falls back to the home computer's latest snapshot, then sample data.
 */
export async function GET() {
  const auth = await requireChatUser();
  if (!auth.ok || !canConnectTradeZero(auth)) {
    return json({ error: "not_found" }, 404);
  }

  const now = new Date();
  // #617: the home computer's snapshot is Rob's own account. Only he ever gets it; an admin or a
  // member who has not connected (or needs to reconnect) sees sample data and the Connect button.
  // `owner` goes to the page only so it can leave out what is Rob's alone (the desk strip link, the
  // home computer's bot pill); it opens nothing.
  const owner = isChatOwner(auth);
  const readOwnerSnapshot = async () => (owner ? readDeskSnapshot() : null);
  const configured = isTradeZeroConnectConfigured() && canConnectTradeZero(auth);

  const readUnconfirmed = async (): Promise<TradeZeroUnconfirmedOrder | null> => {
    if (!configured) return null;
    const res = await findUnconfirmedTradeZeroOrder(auth.user.id, { quietWhenUnconfigured: true });
    return res.status === "found" ? toUnconfirmedOrderSummary(res.row) : null;
  };

  if (configured) {
    const connection = await readTradeZeroConnection(auth.user.id);
    if (connection && connection.status === "connected") {
      const loaded = await loadTradeZeroDesk(connection);
      const unconfirmedOrder = await readUnconfirmed();
      if (loaded.kind === "ok") {
        const tradezero: DeskTradeZeroMeta = {
          configured: true,
          connected: true,
          status: "connected",
          env: connection.env,
          accountId: loaded.accountId,
          generation: connection.generation,
          accounts: loaded.accounts,
          source: "tradezero",
          canLocate: canUseTradeZeroLocates(auth),
        };
        return json({
          desk: loaded.desk,
          serverNow: now.toISOString(),
          owner,
          tradezero,
          unconfirmedOrder,
        });
      }
      // Refresh failed -> connection was marked reconnect; fall back to snapshot/sample while showing Reconnect.
      const stored = await readOwnerSnapshot();
      const source: DeskTradeZeroMeta["source"] = stored ? "home-computer" : "sample";
      const tradezero: DeskTradeZeroMeta = {
        configured: true,
        connected: true,
        status: "reconnect",
        env: connection.env,
        accountId: connection.accountId,
        generation: connection.generation,
        accounts: [],
        source,
        canLocate: false,
      };
      return json({
        desk: deskFromTradeZero(stored?.feed ?? sampleTradeZeroFeed(now)),
        serverNow: now.toISOString(),
        owner,
        tradezero,
        unconfirmedOrder,
      });
    }

    if (connection && connection.status === "reconnect") {
      const [stored, unconfirmedOrder] = await Promise.all([readOwnerSnapshot(), readUnconfirmed()]);
      const source: DeskTradeZeroMeta["source"] = stored ? "home-computer" : "sample";
      const tradezero: DeskTradeZeroMeta = {
        configured: true,
        connected: true,
        status: "reconnect",
        env: connection.env,
        accountId: connection.accountId,
        generation: connection.generation,
        accounts: [],
        source,
        canLocate: false,
      };
      return json({
        desk: deskFromTradeZero(stored?.feed ?? sampleTradeZeroFeed(now)),
        serverNow: now.toISOString(),
        owner,
        tradezero,
        unconfirmedOrder,
      });
    }
  }

  const [stored, unconfirmedOrder] = await Promise.all([readOwnerSnapshot(), readUnconfirmed()]);
  const source: DeskTradeZeroMeta["source"] = stored ? "home-computer" : "sample";
  const tradezero: DeskTradeZeroMeta = {
    configured,
    connected: false,
    status: "disconnected",
    env: null,
    accountId: null,
    generation: null,
    accounts: [],
    source,
    canLocate: false,
  };
  return json({
    desk: deskFromTradeZero(stored?.feed ?? sampleTradeZeroFeed(now)),
    serverNow: now.toISOString(),
    owner,
    tradezero,
    unconfirmedOrder,
  });
}
