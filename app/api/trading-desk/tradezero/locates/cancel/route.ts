// Cancels (declines) a live TradeZero short locate offer and confirms the outcome from locate history.
// Refuses when an accept was already attempted for the quote. Whoever canUseTradeZeroLocates allows, each on their own browser and connection.
import { NextRequest, NextResponse } from "next/server";
import { requestOriginAllowed } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { tradingDeskSlowDown } from "@/lib/tradeZeroRateGuard";
import { canUseTradeZeroLocates, readTradeZeroRelayConfig } from "@/lib/tradeZeroConnect";
import { cancelTradeZeroLocate } from "@/lib/tradeZeroLocates";
import { readTradeZeroConnection } from "@/lib/tradeZeroStore";
import { createTradeZeroSealTracker } from "@/lib/tradeZeroTradeServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export async function POST(request: NextRequest) {
  if (!requestOriginAllowed(request)) return json({ error: "forbidden_origin" }, 403);

  const config = readTradeZeroRelayConfig();
  if (!config) return json({ error: "not_found" }, 404);

  const auth = await requireChatUser(request);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  if (!canUseTradeZeroLocates(auth)) return json({ error: "forbidden" }, 403);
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

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid_json", message: "Invalid JSON request body." }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json({ error: "invalid_body", message: "Request body must be a JSON object." }, 400);
  }
  const bodyObj = body as Record<string, unknown>;

  const boundConnection = { ...connection, accountId: connection.accountId };
  const sealTracker = createTradeZeroSealTracker(boundConnection);

  const result = await cancelTradeZeroLocate({
    connection: boundConnection,
    claimedAccountId: typeof bodyObj.accountId === "string" ? bodyObj.accountId : null,
    claimedGeneration: typeof bodyObj.generation === "string" ? bodyObj.generation : null,
    quoteReqId: bodyObj.quoteReqId,
    sealTracker,
    deps: { config },
  });

  if (result.ok) {
    return json(
      {
        ok: true,
        status: result.status,
        quoteReqId: result.quoteReqId,
        offers: result.offers,
      },
      200,
    );
  }

  return json(
    {
      ok: false,
      outcome: result.outcome,
      error: result.error,
      message: result.message,
      ...(result.canAccept !== undefined ? { canAccept: result.canAccept } : {}),
      ...(result.offerStatus ? { offerStatus: result.offerStatus } : {}),
      ...(result.offers ? { offers: result.offers } : {}),
      ...(result.reconnect ? { reconnect: true } : {}),
      ...(result.liveTradingOff ? { liveTradingOff: true } : {}),
      ...(result.rateLimited ? { rateLimited: true } : {}),
    },
    result.httpStatus,
  );
}
