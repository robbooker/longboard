// #613 Returns the available TradeZero order routes for the user's selected account.
import { NextRequest, NextResponse } from "next/server";
import { requireChatUser } from "@/lib/chatAuth";
import { tradingDeskSlowDown } from "@/lib/tradeZeroRateGuard";
import { canTradeTradeZero, readTradeZeroRelayConfig } from "@/lib/tradeZeroConnect";
import { getCachedTradeZeroRoutes, setCachedTradeZeroRoutes } from "@/lib/tradeZeroDesk";
import { parseTradeZeroRoutes } from "@/lib/tradeZeroOrders";
import { tradeTradeZeroRelay } from "@/lib/tradeZeroRelay";
import { readTradeZeroConnection } from "@/lib/tradeZeroStore";
import { createTradeZeroSealTracker } from "@/lib/tradeZeroTradeServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export async function GET(request: NextRequest) {
  const config = readTradeZeroRelayConfig();
  if (!config) return json({ error: "not_found" }, 404);

  const auth = await requireChatUser(request);
  if (!auth.ok || !canTradeTradeZero(auth)) return json({ error: "not_found" }, 404);
  // Flood protection (lib/tradeZeroRateGuard.ts): before the connection, the relay or any log write.
  const slowDown = tradingDeskSlowDown(auth.user.id);
  if (slowDown) return slowDown;

  const connection = await readTradeZeroConnection(auth.user.id);
  if (!connection || connection.status !== "connected") {
    return json({ error: "not_connected", message: "Connect a TradeZero account first." }, 409);
  }
  if (!connection.accountId) {
    return json({ error: "no_account_selected", message: "Pick a TradeZero account first." }, 409);
  }

  const cached = getCachedTradeZeroRoutes(connection);
  if (cached) {
    return json({ ok: true, accountId: connection.accountId, env: connection.env, routes: cached }, 200);
  }

  const sealTracker = createTradeZeroSealTracker(connection);
  const res = await tradeTradeZeroRelay(
    {
      action: "routes",
      sealed: sealTracker.currentSealed(),
      accountId: connection.accountId,
    },
    { config },
  );

  await sealTracker.persistFromResult(res, "routes_seal_save");

  if (!res.ok) {
    if (res.reconnect) {
      await sealTracker.markReconnect(res, "routes_reconnect");
      return json({ error: "reconnect_required", message: "TradeZero session expired." }, 401);
    }
    if (res.status === 429) {
      return json({ error: "rate_limited", message: "Too many route requests. Wait a moment and retry." }, 429);
    }
    return json(
      { error: res.error, message: "Couldn't load TradeZero routes right now." },
      res.retry ? 503 : 502,
    );
  }

  if (res.status >= 400) {
    return json(
      { error: `tz_http_${res.status}`, message: "Couldn't load TradeZero routes right now." },
      res.status === 429 || res.status >= 500 ? 503 : 502,
    );
  }

  const routes = parseTradeZeroRoutes(res.data);
  setCachedTradeZeroRoutes(connection, routes);
  return json({ ok: true, accountId: connection.accountId, env: connection.env, routes }, 200);
}
