import { NextResponse } from "next/server";
import { requireChatUser } from "@/lib/chatAuth";
import { isChatOwner } from "@/lib/chatOwner";
import { deskFromTradeZero } from "@/lib/tradingDesk";
import { sampleTradeZeroFeed } from "@/lib/tradingDeskSample";
import { readDeskSnapshot } from "@/lib/tradingDeskStore";
import { canConnectTradeZero, isTradeZeroConnectConfigured } from "@/lib/tradeZeroConnect";
import { loadTradeZeroDesk, type DeskTradeZeroMeta } from "@/lib/tradeZeroDesk";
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
  if (!auth.ok || (!isChatOwner(auth) && !canConnectTradeZero(auth))) {
    return json({ error: "not_found" }, 404);
  }

  const now = new Date();
  const configured = isTradeZeroConnectConfigured() && canConnectTradeZero(auth);

  if (configured) {
    const connection = await readTradeZeroConnection(auth.user.id);
    if (connection && connection.status === "connected") {
      const loaded = await loadTradeZeroDesk(connection);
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
        };
        return json({
          desk: loaded.desk,
          serverNow: now.toISOString(),
          tradezero,
        });
      }
      // Refresh failed -> connection was marked reconnect; fall back to snapshot/sample while showing Reconnect.
      const stored = await readDeskSnapshot();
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
      };
      return json({
        desk: deskFromTradeZero(stored?.feed ?? sampleTradeZeroFeed(now)),
        serverNow: now.toISOString(),
        tradezero,
      });
    }

    if (connection && connection.status === "reconnect") {
      const stored = await readDeskSnapshot();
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
      };
      return json({
        desk: deskFromTradeZero(stored?.feed ?? sampleTradeZeroFeed(now)),
        serverNow: now.toISOString(),
        tradezero,
      });
    }
  }

  const stored = await readDeskSnapshot();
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
  };
  return json({
    desk: deskFromTradeZero(stored?.feed ?? sampleTradeZeroFeed(now)),
    serverNow: now.toISOString(),
    tradezero,
  });
}
