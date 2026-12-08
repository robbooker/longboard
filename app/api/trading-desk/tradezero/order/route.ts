// #613 Places a validated TradeZero stock order through the fixed-IP relay.
// Enforces owner gate, account/generation binding, fail-closed route checks, Polygon reference
// price checks for Market/Stop dollar limits, DB idempotency reservation before sending,
// compare-and-set sealed token updates, and uncertain -> unresolved lookup (never auto-resends).
import { NextRequest, NextResponse } from "next/server";
import { requestOriginAllowed } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { canTradeTradeZero, readTradeZeroRelayConfig } from "@/lib/tradeZeroConnect";
import {
  getCachedTradeZeroRoutes,
  invalidateTradeZeroOrdersCache,
  setCachedTradeZeroRoutes,
} from "@/lib/tradeZeroDesk";
import {
  computeTradeZeroPlaceRequestHash,
  findUnconfirmedTradeZeroOrder,
  reconcileTradeZeroOrderStatus,
  reserveTradeZeroPlaceOrder,
  updateTradeZeroPlaceOrderLog,
  writeTradeZeroOrderLog,
} from "@/lib/tradeZeroOrderLog";
import {
  checkTradeZeroOrderLimits,
  formatOrderOutcomeMessage,
  formatUnresolvedOrderBannerMessage,
  generateClientOrderId,
  parseTradeZeroOrderResult,
  parseTradeZeroRoutes,
  readTradeZeroOrderLimits,
  validateTradeZeroOrder,
  type TradeZeroOrderResult,
} from "@/lib/tradeZeroOrders";
import { tradeTradeZeroRelay } from "@/lib/tradeZeroRelay";
import { readTradeZeroConnection } from "@/lib/tradeZeroStore";
import {
  createTradeZeroSealTracker,
  fetchPolygonReferencePrice,
  lookupUncertainTradeZeroOrder,
  verifyConnectionBinding,
} from "@/lib/tradeZeroTradeServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ROUTES_UNAVAILABLE_MESSAGE = "Can't check the route right now — try again.";
const DUPLICATE_ORDER_ID_MESSAGE = "This order id was already used.";
const ORDER_LOG_UNAVAILABLE_MESSAGE = "Can't record this order right now — try again.";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

function extractRawLogFields(rawOrder: unknown) {
  if (!rawOrder || typeof rawOrder !== "object" || Array.isArray(rawOrder)) return {};
  const o = rawOrder as Record<string, unknown>;
  return {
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

function readClaimedBindingField(
  bodyObj: Record<string, unknown>,
  queryVal: string | null,
  field: "accountId" | "generation",
): string | null {
  const bodyVal = typeof bodyObj[field] === "string" ? bodyObj[field].trim() : null;
  const qVal = typeof queryVal === "string" && queryVal.trim().length > 0 ? queryVal.trim() : null;
  if (bodyVal && qVal && bodyVal !== qVal) return null;
  return bodyVal ?? qVal;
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

  const claimedAccountId = readClaimedBindingField(
    bodyObj,
    request.nextUrl.searchParams.get("accountId"),
    "accountId",
  );
  const claimedGeneration = readClaimedBindingField(
    bodyObj,
    request.nextUrl.searchParams.get("generation"),
    "generation",
  );
  const binding = verifyConnectionBinding(connection, {
    accountId: claimedAccountId,
    generation: claimedGeneration,
  });
  if (!binding.ok) {
    await writeTradeZeroOrderLog({
      userId: auth.user.id,
      env: connection.env,
      accountId: connection.accountId,
      action: "place",
      clientOrderId: null,
      ...extractRawLogFields(bodyObj.order),
      resultStatus: "refused",
      resultText: binding.message,
      httpStatus: 409,
    });
    return json({ error: binding.code, message: binding.message }, 409);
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

  // Step 1: Basic order schema & rule validation (before any upstream calls).
  const basicValidated = validateTradeZeroOrder(candidateOrder);
  if (!basicValidated.ok) {
    await writeTradeZeroOrderLog({
      userId: auth.user.id,
      env: connection.env,
      accountId: connection.accountId,
      action: "place",
      clientOrderId: null,
      ...extractRawLogFields(candidateOrder),
      resultStatus: "refused",
      resultText: basicValidated.message,
      httpStatus: 400,
    });
    return json({ error: basicValidated.code, message: basicValidated.message }, 400);
  }

  const order = basicValidated.order;
  const refusalLogBase = {
    userId: auth.user.id,
    env: connection.env,
    accountId: connection.accountId,
    action: "place" as const,
    clientOrderId: null,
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

  const requestHash = computeTradeZeroPlaceRequestHash({
    order,
    accountId: connection.accountId,
    generation: connection.generation,
  });

  // Step 1b: Server-side unconfirmed-order gate BEFORE any relay call or reservation.
  // Any action='place' row in sending/uncertain/unresolved (including stale sending > 2 min)
  // blocks new placements with 409 and 0 relay calls.
  const unconfirmed = await findUnconfirmedTradeZeroOrder(auth.user.id);
  if (unconfirmed.status === "unavailable") {
    return json({ error: "order_log_unavailable", message: ORDER_LOG_UNAVAILABLE_MESSAGE }, 503);
  }
  if (unconfirmed.status === "found") {
    const isSameInflightRetry =
      !unconfirmed.staleSending &&
      unconfirmed.row.resultStatus === "sending" &&
      unconfirmed.row.clientOrderId === order.clientOrderId &&
      Boolean(unconfirmed.row.requestHash) &&
      unconfirmed.row.requestHash === requestHash;
    if (!isSameInflightRetry) {
      const blockingId = unconfirmed.row.clientOrderId ?? unconfirmed.row.tzClientOrderId ?? "";
      return json(
        {
          error: "unconfirmed_order",
          clientOrderId: blockingId,
          accountId: unconfirmed.row.accountId,
          env: unconfirmed.row.env,
          symbol: unconfirmed.row.symbol,
          side: unconfirmed.row.side,
          quantity: unconfirmed.row.quantity,
          createdAt: unconfirmed.row.createdAt,
          message: formatUnresolvedOrderBannerMessage(blockingId),
        },
        409,
      );
    }
  }

  const sealTracker = createTradeZeroSealTracker(connection);

  // Step 2: Fail-closed route capability check (fetch via relay on cache miss).
  let routes = getCachedTradeZeroRoutes(connection);
  if (!routes) {
    const routesRes = await tradeTradeZeroRelay(
      {
        action: "routes",
        sealed: sealTracker.currentSealed(),
        accountId: connection.accountId,
      },
      { config },
    );
    await sealTracker.persistFromResult(routesRes, "place_routes_seal_save");
    if (!routesRes.ok) {
      if (routesRes.reconnect) {
        await sealTracker.markReconnect(routesRes, "place_routes_reconnect");
        const msg = "TradeZero session expired. Reconnect your account and try again.";
        await writeTradeZeroOrderLog({ ...refusalLogBase, resultStatus: "reconnect", resultText: msg, httpStatus: 401 });
        return json({ error: "reconnect_required", message: msg }, 401);
      }
      await writeTradeZeroOrderLog({
        ...refusalLogBase,
        resultStatus: "refused",
        resultText: ROUTES_UNAVAILABLE_MESSAGE,
        httpStatus: 503,
      });
      return json({ error: "routes_unavailable", message: ROUTES_UNAVAILABLE_MESSAGE }, 503);
    }
    routes = parseTradeZeroRoutes(routesRes.data);
    if (routes.length > 0) {
      setCachedTradeZeroRoutes(connection, routes);
    }
  }

  const matchedRoute = routes.find((r) => r.routeName === order.route);
  if (!matchedRoute) {
    const msg = `Route ${order.route} is not available for this account.`;
    await writeTradeZeroOrderLog({ ...refusalLogBase, resultStatus: "refused", resultText: msg, httpStatus: 400 });
    return json({ error: "route_not_allowed", message: msg }, 400);
  }

  const routeValidated = validateTradeZeroOrder(order, { routeInfo: matchedRoute });
  if (!routeValidated.ok) {
    await writeTradeZeroOrderLog({
      ...refusalLogBase,
      resultStatus: "refused",
      resultText: routeValidated.message,
      httpStatus: 400,
    });
    return json({ error: routeValidated.code, message: routeValidated.message }, 400);
  }

  // Step 3: Share and dollar limits (fail closed via Polygon reference price for Market & Stop).
  const limits = readTradeZeroOrderLimits();
  let refPrice: number | null = null;
  if (order.orderQuantity <= limits.maxShares && (order.orderType === "Market" || order.orderType === "Stop")) {
    refPrice = await fetchPolygonReferencePrice(order.symbol, order.side);
  }
  const limitCheck = checkTradeZeroOrderLimits(order, limits, refPrice);
  if (!limitCheck.ok) {
    const httpStatus = limitCheck.code === "reference_price_unavailable" ? 503 : 400;
    await writeTradeZeroOrderLog({
      ...refusalLogBase,
      resultStatus: "refused",
      resultText: limitCheck.message,
      httpStatus,
    });
    return json({ error: limitCheck.code, message: limitCheck.message }, httpStatus);
  }

  // Step 4: Reserve (user_id, client_order_id) in the audit log BEFORE calling the relay.
  // Fails closed if the log table is unavailable; prevents duplicate placements for the same ID.
  const reservation = await reserveTradeZeroPlaceOrder({
    userId: auth.user.id,
    env: connection.env,
    accountId: connection.accountId,
    clientOrderId: order.clientOrderId,
    requestHash,
    symbol: order.symbol,
    side: order.side,
    openClose: order.openClose,
    orderType: order.orderType,
    quantity: order.orderQuantity,
    limitPrice: order.limitPrice ?? null,
    stopPrice: order.stopPrice ?? null,
    timeInForce: order.timeInForce,
    route: order.route,
  });

  if (reservation.status === "unavailable") {
    return json({ error: "order_log_unavailable", message: ORDER_LOG_UNAVAILABLE_MESSAGE }, 503);
  }

  if (reservation.status === "blocked") {
    // Another request reserved an unconfirmed placement between our check and this insert.
    const blocking = await findUnconfirmedTradeZeroOrder(auth.user.id);
    const row = blocking.status === "found" ? blocking.row : null;
    const blockingId = row ? (row.clientOrderId ?? row.tzClientOrderId ?? "") : "";
    return json(
      {
        error: "unconfirmed_order",
        clientOrderId: blockingId,
        accountId: row?.accountId ?? null,
        env: row?.env ?? null,
        symbol: row?.symbol ?? null,
        side: row?.side ?? null,
        quantity: row?.quantity ?? null,
        createdAt: row?.createdAt ?? null,
        message: formatUnresolvedOrderBannerMessage(blockingId),
      },
      409,
    );
  }

  if (reservation.status === "duplicate") {
    const existing = reservation.existing;
    if (!existing.requestHash || existing.requestHash !== requestHash) {
      return json({ error: "duplicate_client_order_id", message: DUPLICATE_ORDER_ID_MESSAGE }, 409);
    }

    const effectiveId = existing.tzClientOrderId || order.clientOrderId;
    if (
      existing.resultStatus === "sending" ||
      existing.resultStatus === "uncertain" ||
      existing.resultStatus === "unresolved"
    ) {
      const lookupRes = await tradeTradeZeroRelay(
        {
          action: "getOrder",
          sealed: sealTracker.currentSealed(),
          accountId: connection.accountId,
          clientOrderId: effectiveId,
        },
        { config },
      );
      await sealTracker.persistFromResult(lookupRes, "duplicate_lookup_seal_save");
      if (!lookupRes.ok && lookupRes.reconnect) {
        await sealTracker.markReconnect(lookupRes, "duplicate_lookup_reconnect");
        return json(
          { error: "reconnect_required", message: "TradeZero session expired. Reconnect your account and try again." },
          401,
        );
      }
      if (lookupRes.ok) {
        const parsed = parseTradeZeroOrderResult(lookupRes.data);
        if (parsed) {
          const finalId = parsed.clientOrderId || effectiveId;
          const outcome = formatOrderOutcomeMessage(parsed);
          const headline = outcome.headline === "Working" ? "Order is working" : outcome.headline;
          await reconcileTradeZeroOrderStatus({
            userId: auth.user.id,
            accountId: connection.accountId!,
            env: connection.env,
            clientOrderId: order.clientOrderId,
            orderStatus: parsed.orderStatus,
            tzClientOrderId: finalId !== order.clientOrderId ? finalId : null,
            resultText: parsed.text ?? headline,
            httpStatus: 200,
          });
          invalidateTradeZeroOrdersCache(auth.user.id);
          return json(
            {
              ok: true,
              deduplicated: true,
              clientOrderId: finalId,
              order: parsed,
              outcome: { ...outcome, headline },
            },
            200,
          );
        }
      }
      const unresolvedMsg = formatUnresolvedOrderBannerMessage(effectiveId);
      if (existing.resultStatus !== "unresolved") {
        await updateTradeZeroPlaceOrderLog(existing.id, {
          resultStatus: "unresolved",
          resultText: unresolvedMsg,
          httpStatus: 0,
        });
      }
      return json(
        {
          ok: false,
          deduplicated: true,
          outcome: "unresolved",
          clientOrderId: effectiveId,
          message: unresolvedMsg,
        },
        504,
      );
    }

    if (existing.httpStatus === 200) {
      const syntheticOrder: TradeZeroOrderResult = {
        clientOrderId: effectiveId,
        orderStatus: existing.resultStatus || "Working",
        text: existing.resultText,
        orderQuantity: existing.quantity,
        leavesQuantity: null,
        executed: null,
        canceledQuantity: null,
        limitPrice: existing.limitPrice,
        priceStop: existing.stopPrice,
        priceAvg: null,
        orderType: existing.orderType,
        side: existing.side,
        openClose: existing.openClose,
        route: existing.route,
        symbol: existing.symbol,
        timeInForce: existing.timeInForce,
        startTime: null,
        lastUpdated: null,
      };
      return json(
        {
          ok: true,
          deduplicated: true,
          clientOrderId: effectiveId,
          order: syntheticOrder,
          outcome: formatOrderOutcomeMessage(syntheticOrder),
        },
        200,
      );
    }

    const existingHttpStatus =
      existing.httpStatus && existing.httpStatus >= 400 && existing.httpStatus < 600 ? existing.httpStatus : 502;
    return json(
      {
        ok: false,
        deduplicated: true,
        clientOrderId: effectiveId,
        error: existing.resultStatus || "order_failed",
        message: existing.resultText || "TradeZero rejected the order request.",
      },
      existingHttpStatus,
    );
  }

  // Step 5: Send placement to TradeZero via relay and update the reserved log row.
  const reservedId = reservation.id;

  const resolveUncertainPlacement = async (params: {
    lookupClientOrderId: string;
    reasonText: string;
    initialHttpStatus: number;
  }) => {
    invalidateTradeZeroOrdersCache(auth.user.id);
    await updateTradeZeroPlaceOrderLog(reservedId, {
      resultStatus: "uncertain",
      resultText: params.reasonText,
      httpStatus: params.initialHttpStatus,
    });

    const lookup = await lookupUncertainTradeZeroOrder({
      userId: auth.user.id,
      accountId: connection.accountId!,
      env: connection.env,
      clientOrderId: params.lookupClientOrderId,
      sealTracker,
      relayOptions: { config },
    });

    if (lookup.kind === "found") {
      const finalId = lookup.order.clientOrderId || order.clientOrderId;
      const outcome = formatOrderOutcomeMessage(lookup.order);
      const headline = outcome.headline === "Working" ? "Order is working" : outcome.headline;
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

    if (lookup.kind === "reconnect") {
      const msg =
        "TradeZero session expired while checking order status. Reconnect and check Open orders before placing again.";
      await updateTradeZeroPlaceOrderLog(reservedId, {
        resultStatus: "unresolved",
        resultText: msg,
        httpStatus: 401,
      });
      return json(
        {
          error: "reconnect_required",
          outcome: "unresolved",
          clientOrderId: order.clientOrderId,
          message: msg,
        },
        401,
      );
    }

    const msg = formatUnresolvedOrderBannerMessage(order.clientOrderId);
    await updateTradeZeroPlaceOrderLog(reservedId, {
      resultStatus: "unresolved",
      resultText: msg,
      httpStatus: 0,
    });
    return json(
      {
        ok: false,
        outcome: "unresolved",
        clientOrderId: order.clientOrderId,
        message: msg,
      },
      504,
    );
  };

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

  if (!res.ok) {
    if (res.liveTradingOff) {
      const msg = "Orders only go to an account TradeZero confirms is a paper account. Live trading is switched off.";
      await updateTradeZeroPlaceOrderLog(reservedId, {
        resultStatus: "live_trading_off",
        resultText: msg,
        httpStatus: 403,
      });
      return json({ error: "live_trading_off", message: msg }, 403);
    }

    if (res.reconnect) {
      await sealTracker.markReconnect(res, "place_order_reconnect");
      const msg = "TradeZero session expired. Reconnect your account and try again.";
      await updateTradeZeroPlaceOrderLog(reservedId, {
        resultStatus: "reconnect",
        resultText: msg,
        httpStatus: 401,
      });
      return json({ error: "reconnect_required", message: msg }, 401);
    }

    if (res.uncertain) {
      // Safety #4: NEVER resend. Mark uncertain and look up via getOrder (wait ~2 s, up to 3 tries).
      return resolveUncertainPlacement({
        lookupClientOrderId: res.clientOrderId || order.clientOrderId,
        reasonText: res.text || "Order placement outcome uncertain; checking TradeZero.",
        initialHttpStatus: res.status || 0,
      });
    }

    const httpStatus =
      res.status === 400
        ? 400
        : res.status === 403
          ? 403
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
    await updateTradeZeroPlaceOrderLog(reservedId, {
      resultStatus: res.error,
      resultText: message,
      httpStatus,
    });
    return json({ ok: false, error: res.error, message }, httpStatus);
  }

  const parsedOrder = parseTradeZeroOrderResult(res.data);
  if (!parsedOrder) {
    // 2xx with no parseable order: never assume "Working" — mark uncertain and run look-up flow.
    return resolveUncertainPlacement({
      lookupClientOrderId: order.clientOrderId,
      reasonText: "TradeZero returned 2xx without a parseable order; checking order status.",
      initialHttpStatus: res.status,
    });
  }

  invalidateTradeZeroOrdersCache(auth.user.id);
  const finalClientOrderId = parsedOrder.clientOrderId || order.clientOrderId;
  const outcome = formatOrderOutcomeMessage(parsedOrder);

  await updateTradeZeroPlaceOrderLog(reservedId, {
    resultStatus: parsedOrder.orderStatus,
    resultText: parsedOrder.text ?? outcome.headline,
    httpStatus: res.status,
    tzClientOrderId: finalClientOrderId !== order.clientOrderId ? finalClientOrderId : null,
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
