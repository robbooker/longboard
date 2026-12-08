// #613 Places a validated TradeZero stock order through the fixed-IP relay.
// Enforces owner gate, order rules, route rules (when cached), share/dollar limits, audit logging,
// compare-and-set sealed token updates, and uncertain-outcome lookup (never auto-resends).
import { NextRequest, NextResponse } from "next/server";
import { requestOriginAllowed } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { canTradeTradeZero, readTradeZeroRelayConfig } from "@/lib/tradeZeroConnect";
import {
  getCachedTradeZeroRoutes,
  getKnownTradeZeroSymbolPrice,
  invalidateTradeZeroOrdersCache,
  recordTradeZeroSymbolPrice,
} from "@/lib/tradeZeroDesk";
import { writeTradeZeroOrderLog } from "@/lib/tradeZeroOrderLog";
import {
  checkTradeZeroOrderLimits,
  formatOrderOutcomeMessage,
  generateClientOrderId,
  parseTradeZeroOrderResult,
  readTradeZeroOrderLimits,
  validateTradeZeroOrder,
  type TradeZeroRouteInfo,
} from "@/lib/tradeZeroOrders";
import { tradeTradeZeroRelay } from "@/lib/tradeZeroRelay";
import { readTradeZeroConnection } from "@/lib/tradeZeroStore";
import { createTradeZeroSealTracker, lookupUncertainTradeZeroOrder } from "@/lib/tradeZeroTradeServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

function extractRawLogFields(rawOrder: unknown) {
  if (!rawOrder || typeof rawOrder !== "object" || Array.isArray(rawOrder)) return {};
  const o = rawOrder as Record<string, unknown>;
  return {
    clientOrderId: typeof o.clientOrderId === "string" ? o.clientOrderId : null,
    symbol: typeof o.symbol === "string" ? o.symbol.trim().toUpperCase() : null,
    side: typeof o.side === "string" ? o.side : null,
    openClose: typeof o.openClose === "string" ? o.openClose : null,
    orderType: typeof o.orderType === "string" ? o.orderType : null,
    quantity: typeof o.orderQuantity === "number" && Number.isSafeInteger(o.orderQuantity) ? o.orderQuantity : null,
    limitPrice: typeof o.limitPrice === "number" && Number.isFinite(o.limitPrice) ? o.limitPrice : null,
    stopPrice: typeof o.stopPrice === "number" && Number.isFinite(o.stopPrice) ? o.stopPrice : null,
    timeInForce: typeof o.timeInForce === "string" ? o.timeInForce : null,
    route: typeof o.route === "string" ? o.route.trim() : null,
  };
}

export async function POST(request: NextRequest) {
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

  if (typeof bodyObj.accountId === "string" && bodyObj.accountId.trim() !== connection.accountId) {
    await writeTradeZeroOrderLog({
      userId: auth.user.id,
      env: connection.env,
      accountId: connection.accountId,
      action: "place",
      ...extractRawLogFields(bodyObj.order),
      resultStatus: "refused",
      resultText: "Active account changed before order submission.",
      httpStatus: 409,
    });
    return json(
      { error: "account_mismatch", message: "Active account changed. Refresh the desk and try again." },
      409,
    );
  }

  const rawOrder = bodyObj.order;
  const candidateOrder =
    rawOrder && typeof rawOrder === "object" && !Array.isArray(rawOrder)
      ? {
          ...(rawOrder as Record<string, unknown>),
          ...((rawOrder as Record<string, unknown>).clientOrderId === undefined
            ? { clientOrderId: generateClientOrderId() }
            : {}),
        }
      : rawOrder;

  // Enforce cached route capabilities when routes have been fetched for this account.
  const cachedRoutes = getCachedTradeZeroRoutes(connection);
  let routeInfo: TradeZeroRouteInfo | null = null;
  if (cachedRoutes && cachedRoutes.length > 0 && candidateOrder && typeof candidateOrder === "object" && !Array.isArray(candidateOrder)) {
    const requestedRoute = typeof (candidateOrder as Record<string, unknown>).route === "string"
      ? String((candidateOrder as Record<string, unknown>).route).trim()
      : "";
    const matched = cachedRoutes.find((r) => r.routeName === requestedRoute);
    if (requestedRoute && !matched) {
      const msg = `Route ${requestedRoute} is not available for this account.`;
      await writeTradeZeroOrderLog({
        userId: auth.user.id,
        env: connection.env,
        accountId: connection.accountId,
        action: "place",
        ...extractRawLogFields(candidateOrder),
        resultStatus: "refused",
        resultText: msg,
        httpStatus: 400,
      });
      return json({ error: "route_not_allowed", message: msg }, 400);
    }
    routeInfo = matched ?? null;
  }

  const validated = validateTradeZeroOrder(candidateOrder, { routeInfo });
  if (!validated.ok) {
    await writeTradeZeroOrderLog({
      userId: auth.user.id,
      env: connection.env,
      accountId: connection.accountId,
      action: "place",
      ...extractRawLogFields(candidateOrder),
      resultStatus: "refused",
      resultText: validated.message,
      httpStatus: 400,
    });
    return json({ error: validated.code, message: validated.message }, 400);
  }

  const order = validated.order;
  const limits = readTradeZeroOrderLimits();
  const refPrice =
    order.orderType === "Market" ? getKnownTradeZeroSymbolPrice(connection, order.symbol) : null;
  const limitCheck = checkTradeZeroOrderLimits(order, limits, refPrice);
  if (!limitCheck.ok) {
    await writeTradeZeroOrderLog({
      userId: auth.user.id,
      env: connection.env,
      accountId: connection.accountId,
      action: "place",
      clientOrderId: order.clientOrderId,
      symbol: order.symbol,
      side: order.side,
      openClose: order.openClose,
      orderType: order.orderType,
      quantity: order.orderQuantity,
      limitPrice: order.limitPrice ?? null,
      stopPrice: order.stopPrice ?? null,
      timeInForce: order.timeInForce,
      route: order.route,
      resultStatus: "refused",
      resultText: limitCheck.message,
      httpStatus: 400,
    });
    return json({ error: limitCheck.code, message: limitCheck.message }, 400);
  }

  const sealTracker = createTradeZeroSealTracker(connection);
  const res = await tradeTradeZeroRelay(
    {
      action: "place",
      sealed: sealTracker.currentSealed(),
      accountId: connection.accountId,
      order,
    },
    { config },
  );

  await sealTracker.persistFromResult(res, "place_order_seal_save");

  const baseLog = {
    userId: auth.user.id,
    env: connection.env,
    accountId: connection.accountId,
    action: "place" as const,
    clientOrderId: order.clientOrderId,
    symbol: order.symbol,
    side: order.side,
    openClose: order.openClose,
    orderType: order.orderType,
    quantity: order.orderQuantity,
    limitPrice: order.limitPrice ?? null,
    stopPrice: order.stopPrice ?? null,
    timeInForce: order.timeInForce,
    route: order.route,
  };

  if (!res.ok) {
    if (res.liveTradingOff) {
      const msg = "Live trading is switched off on the relay.";
      await writeTradeZeroOrderLog({ ...baseLog, resultStatus: "live_trading_off", resultText: msg, httpStatus: 403 });
      return json({ error: "live_trading_off", message: msg }, 403);
    }

    if (res.reconnect) {
      await sealTracker.markReconnect(res, "place_order_reconnect");
      const msg = "TradeZero session expired. Reconnect your account and try again.";
      await writeTradeZeroOrderLog({ ...baseLog, resultStatus: "reconnect", resultText: msg, httpStatus: 401 });
      return json({ error: "reconnect_required", message: msg }, 401);
    }

    if (res.uncertain) {
      // Safety #4: NEVER resend. Look up the order via getOrder (wait ~2 s, up to 3 tries).
      invalidateTradeZeroOrdersCache(auth.user.id);
      const lookup = await lookupUncertainTradeZeroOrder({
        accountId: connection.accountId,
        clientOrderId: res.clientOrderId || order.clientOrderId,
        sealTracker,
        relayOptions: { config },
      });

      if (lookup.kind === "found") {
        const finalId = lookup.order.clientOrderId || order.clientOrderId;
        if (lookup.order.priceAvg !== null && lookup.order.priceAvg > 0) {
          recordTradeZeroSymbolPrice(connection, order.symbol, lookup.order.priceAvg);
        }
        const outcome = formatOrderOutcomeMessage(lookup.order);
        const headline = outcome.headline === "Working" ? "Order is working" : outcome.headline;
        await writeTradeZeroOrderLog({
          ...baseLog,
          clientOrderId: finalId,
          resultStatus: lookup.order.orderStatus,
          resultText: lookup.order.text ?? headline,
          httpStatus: 200,
        });
        return json(
          {
            ok: true,
            resolvedFromUncertain: true,
            clientOrderId: finalId,
            order: lookup.order,
            outcome: { ...outcome, headline },
          },
          200,
        );
      }

      if (lookup.kind === "not_found") {
        const msg = "Order wasn't placed";
        await writeTradeZeroOrderLog({
          ...baseLog,
          resultStatus: "uncertain_not_placed",
          resultText: `${msg} (not found after ${lookup.attempts} lookups)`,
          httpStatus: 0,
        });
        return json(
          {
            ok: false,
            uncertain: true,
            found: false,
            clientOrderId: order.clientOrderId,
            error: "order_not_placed",
            message: msg,
          },
          504,
        );
      }

      if (lookup.kind === "reconnect") {
        const msg = "TradeZero session expired while checking order status. Reconnect and check Open orders before placing again.";
        await writeTradeZeroOrderLog({ ...baseLog, resultStatus: "reconnect", resultText: msg, httpStatus: 401 });
        return json({ error: "reconnect_required", uncertain: true, clientOrderId: order.clientOrderId, message: msg }, 401);
      }

      const msg = "Order status couldn't be confirmed. Check Open orders before placing again.";
      await writeTradeZeroOrderLog({
        ...baseLog,
        resultStatus: "uncertain",
        resultText: msg,
        httpStatus: 0,
      });
      return json(
        {
          ok: false,
          uncertain: true,
          found: null,
          clientOrderId: order.clientOrderId,
          error: "order_status_uncertain",
          message: msg,
        },
        504,
      );
    }

    const httpStatus =
      res.status === 400
        ? 400
        : res.status === 429
          ? 429
          : res.status === 401
            ? 401
            : res.retry
              ? 503
              : 502;
    const message =
      res.text ||
      (res.status === 429
        ? "Rate limit reached. Wait a moment and try again."
        : res.status === 401
          ? "Session token refreshed; review and place the order again."
          : "TradeZero rejected the order request.");
    await writeTradeZeroOrderLog({
      ...baseLog,
      resultStatus: res.error,
      resultText: message,
      httpStatus,
    });
    return json({ error: res.error, message }, httpStatus);
  }

  invalidateTradeZeroOrdersCache(auth.user.id);
  const parsedOrder = parseTradeZeroOrderResult(res.data);
  const finalClientOrderId = parsedOrder?.clientOrderId || order.clientOrderId;
  if (parsedOrder?.priceAvg !== null && parsedOrder?.priceAvg !== undefined && parsedOrder.priceAvg > 0) {
    recordTradeZeroSymbolPrice(connection, order.symbol, parsedOrder.priceAvg);
  }
  const outcome = parsedOrder ? formatOrderOutcomeMessage(parsedOrder) : { kind: "ok" as const, headline: "Working" };

  await writeTradeZeroOrderLog({
    ...baseLog,
    clientOrderId: finalClientOrderId,
    resultStatus: parsedOrder?.orderStatus ?? "ok",
    resultText: parsedOrder?.text ?? outcome.headline,
    httpStatus: res.status,
  });

  return json(
    {
      ok: true,
      clientOrderId: finalClientOrderId,
      order: parsedOrder,
      outcome,
    },
    200,
  );
}
