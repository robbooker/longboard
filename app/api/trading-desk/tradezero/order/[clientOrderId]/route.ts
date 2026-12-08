// #613 Look up (GET) or cancel (DELETE) a single TradeZero order by clientOrderId.
import { NextRequest, NextResponse } from "next/server";
import { requestOriginAllowed } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { canTradeTradeZero, readTradeZeroRelayConfig } from "@/lib/tradeZeroConnect";
import { invalidateTradeZeroOrdersCache, recordTradeZeroSymbolPrice } from "@/lib/tradeZeroDesk";
import { writeTradeZeroOrderLog } from "@/lib/tradeZeroOrderLog";
import {
  TRADEZERO_ORDER_PATH_ID_RE,
  formatOrderOutcomeMessage,
  parseTradeZeroOrderResult,
} from "@/lib/tradeZeroOrders";
import { tradeTradeZeroRelay } from "@/lib/tradeZeroRelay";
import { readTradeZeroConnection } from "@/lib/tradeZeroStore";
import { createTradeZeroSealTracker } from "@/lib/tradeZeroTradeServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ clientOrderId: string }> },
) {
  const config = readTradeZeroRelayConfig();
  if (!config) return json({ error: "not_found" }, 404);

  const auth = await requireChatUser(request);
  if (!auth.ok || !canTradeTradeZero(auth)) return json({ error: "not_found" }, 404);

  const { clientOrderId } = await params;
  if (!TRADEZERO_ORDER_PATH_ID_RE.test(clientOrderId)) {
    return json({ error: "invalid_client_order_id", message: "Invalid order ID." }, 400);
  }

  const connection = await readTradeZeroConnection(auth.user.id);
  if (!connection || connection.status !== "connected") {
    return json({ error: "not_connected", message: "Connect a TradeZero account first." }, 409);
  }
  if (!connection.accountId) {
    return json({ error: "no_account_selected", message: "Pick a TradeZero account first." }, 409);
  }

  const sealTracker = createTradeZeroSealTracker(connection);
  const res = await tradeTradeZeroRelay(
    {
      action: "getOrder",
      sealed: sealTracker.currentSealed(),
      accountId: connection.accountId,
      clientOrderId,
    },
    { config },
  );

  await sealTracker.persistFromResult(res, "get_order_seal_save");

  if (!res.ok) {
    if (res.reconnect) {
      await sealTracker.markReconnect(res, "get_order_reconnect");
      return json({ error: "reconnect_required", message: "TradeZero session expired." }, 401);
    }
    if (res.status === 429) {
      return json({ error: "rate_limited", message: "Rate limit reached. Try again in a moment." }, 429);
    }
    return json(
      { error: res.error, message: res.text || "Couldn't look up that order right now." },
      res.retry ? 503 : 502,
    );
  }

  if (res.status === 404) {
    return json({ ok: false, found: false, clientOrderId, message: "Order wasn't found." }, 404);
  }

  const parsed = parseTradeZeroOrderResult(res.data);
  if (!parsed) {
    return json({ error: "invalid_order_response", message: "Unexpected reply from TradeZero." }, 502);
  }
  if (parsed.symbol && parsed.priceAvg !== null && parsed.priceAvg > 0) {
    recordTradeZeroSymbolPrice(connection, parsed.symbol, parsed.priceAvg);
  }
  const finalId = parsed.clientOrderId || clientOrderId;
  return json(
    {
      ok: true,
      found: true,
      clientOrderId: finalId,
      order: parsed,
      outcome: formatOrderOutcomeMessage(parsed),
    },
    200,
  );
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ clientOrderId: string }> },
) {
  if (!requestOriginAllowed(request)) return json({ error: "forbidden_origin" }, 403);

  const config = readTradeZeroRelayConfig();
  if (!config) return json({ error: "not_found" }, 404);

  const auth = await requireChatUser(request);
  if (!auth.ok || !canTradeTradeZero(auth)) return json({ error: "not_found" }, 404);

  const connection = await readTradeZeroConnection(auth.user.id);
  if (!connection || connection.status !== "connected") {
    return json({ error: "not_connected", message: "Connect a TradeZero account first." }, 409);
  }
  if (!connection.accountId) {
    return json({ error: "no_account_selected", message: "Pick a TradeZero account first." }, 409);
  }

  const { clientOrderId } = await params;
  if (!TRADEZERO_ORDER_PATH_ID_RE.test(clientOrderId)) {
    const msg = "Invalid order ID.";
    await writeTradeZeroOrderLog({
      userId: auth.user.id,
      env: connection.env,
      accountId: connection.accountId,
      action: "cancel",
      clientOrderId: clientOrderId.slice(0, 64),
      resultStatus: "refused",
      resultText: msg,
      httpStatus: 400,
    });
    return json({ error: "invalid_client_order_id", message: msg }, 400);
  }

  const sealTracker = createTradeZeroSealTracker(connection);
  const res = await tradeTradeZeroRelay(
    {
      action: "cancel",
      sealed: sealTracker.currentSealed(),
      accountId: connection.accountId,
      clientOrderId,
    },
    { config },
  );

  await sealTracker.persistFromResult(res, "cancel_order_seal_save");

  const baseLog = {
    userId: auth.user.id,
    env: connection.env,
    accountId: connection.accountId,
    action: "cancel" as const,
    clientOrderId,
  };

  if (!res.ok) {
    if (res.liveTradingOff) {
      const msg = "Live trading is switched off on the relay.";
      await writeTradeZeroOrderLog({ ...baseLog, resultStatus: "live_trading_off", resultText: msg, httpStatus: 403 });
      return json({ error: "live_trading_off", message: msg }, 403);
    }
    if (res.reconnect) {
      await sealTracker.markReconnect(res, "cancel_order_reconnect");
      const msg = "TradeZero session expired. Reconnect your account and try again.";
      await writeTradeZeroOrderLog({ ...baseLog, resultStatus: "reconnect", resultText: msg, httpStatus: 401 });
      return json({ error: "reconnect_required", message: msg }, 401);
    }
    const httpStatus = res.status === 400 ? 400 : res.status === 429 ? 429 : res.retry ? 503 : 502;
    const msg =
      res.text ||
      (res.status === 429
        ? "Rate limit reached while canceling. Try again in a moment."
        : "Couldn't cancel that order right now.");
    const errorCode = res.error ?? "cancel_failed";
    await writeTradeZeroOrderLog({ ...baseLog, resultStatus: errorCode, resultText: msg, httpStatus });
    return json({ error: errorCode, message: msg }, httpStatus);
  }

  invalidateTradeZeroOrdersCache(auth.user.id);

  if (res.status === 404) {
    const msg = "Order is already filled, canceled, or unknown.";
    await writeTradeZeroOrderLog({ ...baseLog, resultStatus: "not_found", resultText: msg, httpStatus: 404 });
    return json({ error: "order_not_found", message: msg }, 404);
  }

  const parsed = parseTradeZeroOrderResult(res.data);
  const finalId = parsed?.clientOrderId || clientOrderId;
  await writeTradeZeroOrderLog({
    ...baseLog,
    clientOrderId: finalId,
    symbol: parsed?.symbol ?? null,
    side: parsed?.side ?? null,
    openClose: parsed?.openClose ?? null,
    orderType: parsed?.orderType ?? null,
    quantity: parsed?.orderQuantity ?? null,
    limitPrice: parsed?.limitPrice ?? null,
    stopPrice: parsed?.priceStop ?? null,
    timeInForce: parsed?.timeInForce ?? null,
    route: parsed?.route ?? null,
    resultStatus: parsed?.orderStatus ?? "Canceled",
    resultText: parsed?.text ?? null,
    httpStatus: res.status,
  });

  return json(
    {
      ok: true,
      clientOrderId: finalId,
      order: parsed,
    },
    200,
  );
}
