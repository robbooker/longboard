// #613/#615 Shared server-side TradeZero order placement flow (used by POST /order and POST /order/[id]/replace).
// Enforces unconfirmed-order blocking, fail-closed route capability checks, DB idempotency
// reservation before sending, compare-and-set sealed token updates, and uncertain -> unresolved lookup.
import type { TradeZeroRelayConfig } from "@/lib/tradeZeroConnect";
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
  type TradeZeroReplaceHashContext,
} from "@/lib/tradeZeroOrderLog";
import {
  formatOrderOutcomeMessage,
  formatUnresolvedOrderBannerMessage,
  parseTradeZeroOrderResult,
  parseTradeZeroRoutes,
  validateTradeZeroOrder,
  type TradeZeroOrderResult,
  type ValidatedTradeZeroOrder,
} from "@/lib/tradeZeroOrders";
import { tradeTradeZeroRelay } from "@/lib/tradeZeroRelay";
import type { TradeZeroConnection } from "@/lib/tradeZeroStore";
import { lookupUncertainTradeZeroOrder, type SealTracker } from "@/lib/tradeZeroTradeServer";

export const ROUTES_UNAVAILABLE_MESSAGE = "Can't check the route right now — try again.";
export const DUPLICATE_ORDER_ID_MESSAGE = "This order id was already used.";
export const ORDER_LOG_UNAVAILABLE_MESSAGE = "Can't record this order right now — try again.";

export function extractRawLogFields(rawOrder: unknown) {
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

export function readClaimedBindingField(
  bodyObj: Record<string, unknown>,
  queryVal: string | null,
  field: "accountId" | "generation",
): string | null {
  const bodyVal = typeof bodyObj[field] === "string" ? bodyObj[field].trim() : null;
  const qVal = typeof queryVal === "string" && queryVal.trim().length > 0 ? queryVal.trim() : null;
  if (bodyVal && qVal && bodyVal !== qVal) return null;
  return bodyVal ?? qVal;
}

export type PreparePlacementResult =
  | { ok: true; requestHash: string }
  | { ok: false; httpStatus: number; body: Record<string, unknown> };

/**
 * Runs the pre-send checks for a validated TradeZero order:
 * 1. Unconfirmed-order gate (blocks if another placement is sending/uncertain/unresolved).
 * 2. Fail-closed route capability check (using cached routes or fetching via relay).
 */
export async function prepareTradeZeroOrderPlacement(params: {
  userId: string;
  connection: TradeZeroConnection & { accountId: string };
  order: ValidatedTradeZeroOrder;
  sealTracker: SealTracker;
  config: TradeZeroRelayConfig;
  replaceContext?: TradeZeroReplaceHashContext;
}): Promise<PreparePlacementResult> {
  const { userId, connection, order, sealTracker, config, replaceContext } = params;

  const refusalLogBase = {
    userId,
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
    ...(replaceContext ? { replaceContext } : {}),
  });

  // Server-side unconfirmed-order gate BEFORE any relay call or reservation.
  // Any action='place' row in sending/uncertain/unresolved (including stale sending > 2 min)
  // blocks new placements with 409 and 0 relay calls.
  const unconfirmed = await findUnconfirmedTradeZeroOrder(userId);
  if (unconfirmed.status === "unavailable") {
    return {
      ok: false,
      httpStatus: 503,
      body: { error: "order_log_unavailable", message: ORDER_LOG_UNAVAILABLE_MESSAGE },
    };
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
      return {
        ok: false,
        httpStatus: 409,
        body: {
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
      };
    }
  }

  // Fail-closed route capability check (fetch via relay on cache miss).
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
        return { ok: false, httpStatus: 401, body: { error: "reconnect_required", message: msg } };
      }
      await writeTradeZeroOrderLog({
        ...refusalLogBase,
        resultStatus: "refused",
        resultText: ROUTES_UNAVAILABLE_MESSAGE,
        httpStatus: 503,
      });
      return {
        ok: false,
        httpStatus: 503,
        body: { error: "routes_unavailable", message: ROUTES_UNAVAILABLE_MESSAGE },
      };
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
    return { ok: false, httpStatus: 400, body: { error: "route_not_allowed", message: msg } };
  }

  const routeValidated = validateTradeZeroOrder(order, { routeInfo: matchedRoute });
  if (!routeValidated.ok) {
    await writeTradeZeroOrderLog({
      ...refusalLogBase,
      resultStatus: "refused",
      resultText: routeValidated.message,
      httpStatus: 400,
    });
    return {
      ok: false,
      httpStatus: 400,
      body: { error: routeValidated.code, message: routeValidated.message },
    };
  }

  return { ok: true, requestHash };
}

export type PlaceOrderExecutionResult =
  | {
      kind: "confirmed";
      httpStatus: 200;
      clientOrderId: string;
      order: TradeZeroOrderResult;
      outcome: { kind: "ok" | "rejected" | "pending"; headline: string };
      deduplicated?: boolean;
      resolvedFromUncertain?: boolean;
      finalStatusSaved?: boolean;
    }
  | {
      kind: "rejected";
      httpStatus: number;
      error: string;
      message: string;
      clientOrderId?: string;
      deduplicated?: boolean;
      reconnect?: boolean;
      liveTradingOff?: boolean;
      finalStatusSaved?: boolean;
    }
  | {
      kind: "unresolved";
      httpStatus: 504 | 401;
      clientOrderId: string;
      message: string;
      deduplicated?: boolean;
      reconnect?: boolean;
      finalStatusSaved?: boolean;
    }
  | {
      kind: "pre_send_error";
      httpStatus: number;
      body: Record<string, unknown>;
    };

export type ReservePlacementResult =
  | { kind: "reserved"; reservedId: number }
  | { kind: "already_handled"; result: PlaceOrderExecutionResult };

/**
 * Reserves `(user_id, client_order_id)` in `chat_tradezero_order_log` (status `sending`) BEFORE
 * calling the relay. Fails closed if the log table is unavailable; handles one-unconfirmed-per-user
 * blocks (`blocked`) and duplicate `clientOrderId` retries (`duplicate`).
 */
export async function reserveTradeZeroOrderPlacement(params: {
  userId: string;
  connection: TradeZeroConnection & { accountId: string };
  order: ValidatedTradeZeroOrder;
  requestHash: string;
  sealTracker: SealTracker;
  config: TradeZeroRelayConfig;
  initialResultText?: string | null;
  formatUnresolvedMessage?: (clientOrderId: string) => string;
}): Promise<ReservePlacementResult> {
  const { userId, connection, order, requestHash, sealTracker, config } = params;
  const unresolvedMessageFor = params.formatUnresolvedMessage ?? formatUnresolvedOrderBannerMessage;

  const reservation = await reserveTradeZeroPlaceOrder({
    userId,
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
    ...(params.initialResultText !== undefined ? { resultText: params.initialResultText } : {}),
  });

  if (reservation.status === "unavailable") {
    return {
      kind: "already_handled",
      result: {
        kind: "pre_send_error",
        httpStatus: 503,
        body: { error: "order_log_unavailable", message: ORDER_LOG_UNAVAILABLE_MESSAGE },
      },
    };
  }

  if (reservation.status === "blocked") {
    // Another request reserved an unconfirmed placement between our check and this insert.
    const blocking = await findUnconfirmedTradeZeroOrder(userId);
    const row = blocking.status === "found" ? blocking.row : null;
    const blockingId = row ? (row.clientOrderId ?? row.tzClientOrderId ?? "") : "";
    return {
      kind: "already_handled",
      result: {
        kind: "pre_send_error",
        httpStatus: 409,
        body: {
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
      },
    };
  }

  if (reservation.status === "duplicate") {
    const existing = reservation.existing;
    if (!existing.requestHash || existing.requestHash !== requestHash) {
      return {
        kind: "already_handled",
        result: {
          kind: "pre_send_error",
          httpStatus: 409,
          body: { error: "duplicate_client_order_id", message: DUPLICATE_ORDER_ID_MESSAGE },
        },
      };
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
        return {
          kind: "already_handled",
          result: {
            kind: "rejected",
            httpStatus: 401,
            reconnect: true,
            error: "reconnect_required",
            message: "TradeZero session expired. Reconnect your account and try again.",
          },
        };
      }
      if (lookupRes.ok) {
        const parsed = parseTradeZeroOrderResult(lookupRes.data);
        if (parsed) {
          const finalId = parsed.clientOrderId || effectiveId;
          const outcome = formatOrderOutcomeMessage(parsed);
          const headline = outcome.headline === "Working" ? "Order is working" : outcome.headline;
          await reconcileTradeZeroOrderStatus({
            userId,
            accountId: connection.accountId,
            env: connection.env,
            clientOrderId: order.clientOrderId,
            orderStatus: parsed.orderStatus,
            tzClientOrderId: finalId !== order.clientOrderId ? finalId : null,
            resultText: parsed.text ?? headline,
            httpStatus: 200,
          });
          invalidateTradeZeroOrdersCache(userId);
          return {
            kind: "already_handled",
            result: {
              kind: "confirmed",
              httpStatus: 200,
              deduplicated: true,
              clientOrderId: finalId,
              order: parsed,
              outcome: { ...outcome, headline },
            },
          };
        }
      }
      const unresolvedMsg = unresolvedMessageFor(effectiveId);
      if (existing.resultStatus !== "unresolved") {
        await updateTradeZeroPlaceOrderLog(existing.id, {
          resultStatus: "unresolved",
          resultText: unresolvedMsg,
          httpStatus: 0,
        });
      }
      return {
        kind: "already_handled",
        result: {
          kind: "unresolved",
          httpStatus: 504,
          deduplicated: true,
          clientOrderId: effectiveId,
          message: unresolvedMsg,
        },
      };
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
      return {
        kind: "already_handled",
        result: {
          kind: "confirmed",
          httpStatus: 200,
          deduplicated: true,
          clientOrderId: effectiveId,
          order: syntheticOrder,
          outcome: formatOrderOutcomeMessage(syntheticOrder),
        },
      };
    }

    const existingHttpStatus =
      existing.httpStatus && existing.httpStatus >= 400 && existing.httpStatus < 600 ? existing.httpStatus : 502;
    return {
      kind: "already_handled",
      result: {
        kind: "rejected",
        httpStatus: existingHttpStatus,
        deduplicated: true,
        clientOrderId: effectiveId,
        error: existing.resultStatus || "order_failed",
        message: existing.resultText || "TradeZero rejected the order request.",
      },
    };
  }

  return { kind: "reserved", reservedId: reservation.id };
}

/**
 * Reserves `(user_id, client_order_id)` in `chat_tradezero_order_log` (unless `reservedRowId`
 * is already provided by the caller), sends `action: "place"` to the relay, updates the reserved
 * log row, and runs the uncertain -> getOrder lookup flow whenever placement confirmation is
 * ambiguous (never auto-resends).
 */
export async function executeTradeZeroOrderPlacement(params: {
  userId: string;
  connection: TradeZeroConnection & { accountId: string };
  order: ValidatedTradeZeroOrder;
  requestHash: string;
  sealTracker: SealTracker;
  config: TradeZeroRelayConfig;
  /** Optional already-reserved place log row id (used by replace after reserving before cancel). */
  reservedRowId?: number;
  formatUnresolvedMessage?: (clientOrderId: string) => string;
  formatReconnectLookupMessage?: (clientOrderId: string) => string;
}): Promise<PlaceOrderExecutionResult> {
  const { userId, connection, order, requestHash, sealTracker, config } = params;
  const unresolvedMessageFor = params.formatUnresolvedMessage ?? formatUnresolvedOrderBannerMessage;
  const reconnectLookupMessageFor =
    params.formatReconnectLookupMessage ??
    (() =>
      "TradeZero session expired while checking order status. Reconnect and check Open orders before placing again.");

  let reservedId: number;
  if (params.reservedRowId !== undefined) {
    reservedId = params.reservedRowId;
  } else {
    const reservation = await reserveTradeZeroOrderPlacement({
      userId,
      connection,
      order,
      requestHash,
      sealTracker,
      config,
      formatUnresolvedMessage: params.formatUnresolvedMessage,
    });
    if (reservation.kind === "already_handled") {
      return reservation.result;
    }
    reservedId = reservation.reservedId;
  }

  const quantityPatch = params.reservedRowId !== undefined ? { quantity: order.orderQuantity } : {};

  const resolveUncertainPlacement = async (uncertainParams: {
    lookupClientOrderId: string;
    reasonText: string;
    initialHttpStatus: number;
  }): Promise<PlaceOrderExecutionResult> => {
    invalidateTradeZeroOrdersCache(userId);
    const uncertainSave = await updateTradeZeroPlaceOrderLog(reservedId, {
      resultStatus: "uncertain",
      resultText: uncertainParams.reasonText,
      httpStatus: uncertainParams.initialHttpStatus,
      ...quantityPatch,
    });

    const lookup = await lookupUncertainTradeZeroOrder({
      userId,
      accountId: connection.accountId,
      env: connection.env,
      clientOrderId: uncertainParams.lookupClientOrderId,
      sealTracker,
      relayOptions: { config },
    });

    if (lookup.kind === "found") {
      const finalId = lookup.order.clientOrderId || order.clientOrderId;
      const outcome = formatOrderOutcomeMessage(lookup.order);
      const headline = outcome.headline === "Working" ? "Order is working" : outcome.headline;
      return {
        kind: "confirmed",
        httpStatus: 200,
        resolvedFromUncertain: true,
        clientOrderId: finalId,
        order: lookup.order,
        outcome: { ...outcome, headline },
        finalStatusSaved: Boolean(lookup.reconciled) || uncertainSave === "saved",
      };
    }

    if (lookup.kind === "reconnect") {
      const msg = reconnectLookupMessageFor(order.clientOrderId);
      const saved = await updateTradeZeroPlaceOrderLog(reservedId, {
        resultStatus: "unresolved",
        resultText: msg,
        httpStatus: 401,
        ...quantityPatch,
      });
      return {
        kind: "unresolved",
        httpStatus: 401,
        reconnect: true,
        clientOrderId: order.clientOrderId,
        message: msg,
        finalStatusSaved: saved === "saved" || uncertainSave === "saved",
      };
    }

    const msg = unresolvedMessageFor(order.clientOrderId);
    const saved = await updateTradeZeroPlaceOrderLog(reservedId, {
      resultStatus: "unresolved",
      resultText: msg,
      httpStatus: 0,
      ...quantityPatch,
    });
    return {
      kind: "unresolved",
      httpStatus: 504,
      clientOrderId: order.clientOrderId,
      message: msg,
      finalStatusSaved: saved === "saved" || uncertainSave === "saved",
    };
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
      const msg = "Live trading is switched off on the order server.";
      const saved = await updateTradeZeroPlaceOrderLog(reservedId, {
        resultStatus: "live_trading_off",
        resultText: msg,
        httpStatus: 403,
        ...quantityPatch,
      });
      return {
        kind: "rejected",
        httpStatus: 403,
        liveTradingOff: true,
        error: "live_trading_off",
        message: msg,
        finalStatusSaved: saved === "saved",
      };
    }

    if (res.reconnect) {
      await sealTracker.markReconnect(res, "place_order_reconnect");
      const msg = "TradeZero session expired. Reconnect your account and try again.";
      const saved = await updateTradeZeroPlaceOrderLog(reservedId, {
        resultStatus: "reconnect",
        resultText: msg,
        httpStatus: 401,
        ...quantityPatch,
      });
      return {
        kind: "rejected",
        httpStatus: 401,
        reconnect: true,
        error: "reconnect_required",
        message: msg,
        finalStatusSaved: saved === "saved",
      };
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
    const saved = await updateTradeZeroPlaceOrderLog(reservedId, {
      resultStatus: res.error,
      resultText: message,
      httpStatus,
      ...quantityPatch,
    });
    return {
      kind: "rejected",
      httpStatus,
      error: res.error,
      message,
      finalStatusSaved: saved === "saved",
    };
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

  invalidateTradeZeroOrdersCache(userId);
  const finalClientOrderId = parsedOrder.clientOrderId || order.clientOrderId;
  const outcome = formatOrderOutcomeMessage(parsedOrder);

  const saved = await updateTradeZeroPlaceOrderLog(reservedId, {
    resultStatus: parsedOrder.orderStatus,
    resultText: parsedOrder.text ?? outcome.headline,
    httpStatus: res.status,
    tzClientOrderId: finalClientOrderId !== order.clientOrderId ? finalClientOrderId : null,
    ...quantityPatch,
  });

  return {
    kind: "confirmed",
    httpStatus: 200,
    clientOrderId: finalClientOrderId,
    order: parsedOrder,
    outcome,
    finalStatusSaved: saved === "saved",
  };
}
