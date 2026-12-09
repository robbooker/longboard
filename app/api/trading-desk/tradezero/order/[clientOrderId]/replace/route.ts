// #615 Replaces an open TradeZero stock order: reserves the new clientOrderId in the order log
// BEFORE cancelling (so concurrent edits cannot both place), cancels the old order through the
// relay, confirms it reached a final Canceled status (polling getOrder up to 4 times if needed),
// reduces the replacement quantity by any shares that filled during the edit, and only then places
// the new order on that same reserved row (lib/tradeZeroPlaceOrder.ts).
import { NextRequest, NextResponse } from "next/server";
import { requestOriginAllowed } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { canTradeTradeZero, readTradeZeroRelayConfig } from "@/lib/tradeZeroConnect";
import { invalidateTradeZeroOrdersCache } from "@/lib/tradeZeroDesk";
import { updateTradeZeroPlaceOrderLog, writeTradeZeroOrderLog } from "@/lib/tradeZeroOrderLog";
import {
  TRADEZERO_ORDER_PATH_ID_RE,
  formatReplaceUnresolvedBannerMessage,
  generateClientOrderId,
  parseTradeZeroOrderResult,
  validateTradeZeroOrder,
  type TradeZeroOrderResult,
} from "@/lib/tradeZeroOrders";
import {
  executeTradeZeroOrderPlacement,
  extractRawLogFields,
  prepareTradeZeroOrderPlacement,
  readClaimedBindingField,
  reserveTradeZeroOrderPlacement,
} from "@/lib/tradeZeroPlaceOrder";
import { tradeTradeZeroRelay } from "@/lib/tradeZeroRelay";
import { readTradeZeroConnection } from "@/lib/tradeZeroStore";
import {
  confirmTradeZeroOrderCancelled,
  createTradeZeroSealTracker,
  verifyConnectionBinding,
} from "@/lib/tradeZeroTradeServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CANCEL_404_MESSAGE = "That order is already filled or finished.";
const CANCEL_UNCONFIRMED_MESSAGE =
  "The cancel was sent, but TradeZero hasn't confirmed it yet. No new order was placed. Check the order list and try again.";
const CANCEL_EXECUTED_UNREADABLE_MESSAGE =
  "The old order was cancelled, but we couldn't read how much of it filled. No new order was placed. Check your positions.";
const CANCEL_UNKNOWN_MESSAGE =
  "We couldn't confirm whether the old order was cancelled. No new order was placed. Check the order list.";
const FILLED_BEFORE_CHANGED_MESSAGE =
  "That order filled before it could be changed. No new order was placed.";

function oldOrderFinishedMessage(verb: "filled" | "finished"): string {
  return `That order already ${verb} before it could be changed. No new order was placed.`;
}

function readFinalExecutedQuantity(order: TradeZeroOrderResult): number | null {
  const executed = order.executed;
  if (typeof executed !== "number" || !Number.isSafeInteger(executed) || executed < 0) {
    return null;
  }
  return executed;
}

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

function trimTrailingPeriod(text: string): string {
  return text.trim().replace(/\.+$/, "");
}

function cancelFailedMessage(reason: string): string {
  const cleaned = trimTrailingPeriod(reason) || "TradeZero rejected the cancel request";
  return `That order couldn't be changed: ${cleaned}. It was left as it was.`;
}

function cancelledNotReplacedMessage(reason: string): string {
  const cleaned = trimTrailingPeriod(reason) || "Order rejected";
  return `The old order was cancelled, but TradeZero rejected the new one: ${cleaned}. No order is working now.`;
}

export async function POST(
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
  const boundConnection = { ...connection, accountId: connection.accountId };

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

  const { clientOrderId: oldClientOrderId } = await params;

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
  const binding = verifyConnectionBinding(boundConnection, {
    accountId: claimedAccountId,
    generation: claimedGeneration,
  });
  if (!binding.ok) {
    await writeTradeZeroOrderLog({
      userId: auth.user.id,
      env: boundConnection.env,
      accountId: boundConnection.accountId,
      action: "cancel",
      clientOrderId: oldClientOrderId.slice(0, 64),
      ...extractRawLogFields(bodyObj.order),
      resultStatus: "refused",
      resultText: binding.message,
      httpStatus: 409,
    });
    return json({ ok: false, error: binding.code, message: binding.message }, 409);
  }

  if (!TRADEZERO_ORDER_PATH_ID_RE.test(oldClientOrderId)) {
    const msg = "Invalid order ID.";
    await writeTradeZeroOrderLog({
      userId: auth.user.id,
      env: boundConnection.env,
      accountId: boundConnection.accountId,
      action: "cancel",
      clientOrderId: oldClientOrderId.slice(0, 64),
      resultStatus: "refused",
      resultText: msg,
      httpStatus: 400,
    });
    return json({ ok: false, error: "invalid_client_order_id", message: msg }, 400);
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

  // Validate the new order before touching the existing open order.
  const basicValidated = validateTradeZeroOrder(candidateOrder);
  if (!basicValidated.ok) {
    await writeTradeZeroOrderLog({
      userId: auth.user.id,
      env: boundConnection.env,
      accountId: boundConnection.accountId,
      action: "place",
      clientOrderId: null,
      ...extractRawLogFields(candidateOrder),
      resultStatus: "refused",
      resultText: basicValidated.message,
      httpStatus: 400,
    });
    return json({ ok: false, error: basicValidated.code, message: basicValidated.message }, 400);
  }

  const order = basicValidated.order;
  if (order.clientOrderId === oldClientOrderId) {
    const msg = "Replacement order must use a new clientOrderId.";
    await writeTradeZeroOrderLog({
      userId: auth.user.id,
      env: boundConnection.env,
      accountId: boundConnection.accountId,
      action: "place",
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
      resultStatus: "refused",
      resultText: msg,
      httpStatus: 400,
    });
    return json({ ok: false, error: "invalid_client_order_id", message: msg }, 400);
  }

  let seenExecuted = 0;
  if (bodyObj.seenExecuted !== undefined) {
    if (
      typeof bodyObj.seenExecuted !== "number" ||
      !Number.isSafeInteger(bodyObj.seenExecuted) ||
      bodyObj.seenExecuted < 0
    ) {
      const msg = "seenExecuted must be a whole number 0 or greater.";
      await writeTradeZeroOrderLog({
        userId: auth.user.id,
        env: boundConnection.env,
        accountId: boundConnection.accountId,
        action: "place",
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
        resultStatus: "refused",
        resultText: msg,
        httpStatus: 400,
      });
      return json({ ok: false, error: "invalid_seen_executed", message: msg }, 400);
    }
    seenExecuted = bodyObj.seenExecuted;
  }

  const sealTracker = createTradeZeroSealTracker(boundConnection);

  // Check unconfirmed-order gate and route capabilities BEFORE reserving or cancelling the old order.
  const prep = await prepareTradeZeroOrderPlacement({
    userId: auth.user.id,
    connection: boundConnection,
    order,
    sealTracker,
    config,
  });
  if (!prep.ok) {
    return json(prep.body, prep.httpStatus);
  }

  // Reserve the new clientOrderId (status 'sending') BEFORE cancelling the old order.
  // The DB enforces at most one unconfirmed placement per user, so a concurrent replace gets
  // 'blocked' (or 'duplicate') here with zero cancel and zero place relay calls.
  const reservation = await reserveTradeZeroOrderPlacement({
    userId: auth.user.id,
    connection: boundConnection,
    order,
    requestHash: prep.requestHash,
    sealTracker,
    config,
    initialResultText: `Replacing ${oldClientOrderId}`,
    formatUnresolvedMessage: (cid) => formatReplaceUnresolvedBannerMessage(oldClientOrderId, cid),
  });
  if (reservation.kind === "already_handled") {
    const handled = reservation.result;
    if (handled.kind === "pre_send_error") {
      return json(handled.body, handled.httpStatus);
    }
    if (handled.kind === "confirmed") {
      if (handled.outcome.kind === "rejected") {
        const reason =
          handled.order.text ||
          handled.outcome.headline.replace(/^Rejected:\s*/i, "") ||
          "Order rejected";
        return json(
          {
            ok: false,
            outcome: "cancelled_not_replaced",
            cancelledOrderId: oldClientOrderId,
            clientOrderId: handled.clientOrderId,
            order: handled.order,
            orderOutcome: handled.outcome,
            ...(handled.deduplicated ? { deduplicated: true } : {}),
            message: cancelledNotReplacedMessage(reason),
          },
          200,
        );
      }
      return json(
        {
          ok: true,
          outcome: "replaced",
          message: "Order updated.",
          cancelledOrderId: oldClientOrderId,
          clientOrderId: handled.clientOrderId,
          order: handled.order,
          orderOutcome: handled.outcome,
          ...(handled.deduplicated ? { deduplicated: true } : {}),
        },
        200,
      );
    }
    if (handled.kind === "unresolved") {
      return json(
        {
          ok: false,
          ...(handled.reconnect ? { error: "reconnect_required" } : {}),
          ...(handled.deduplicated ? { deduplicated: true } : {}),
          outcome: "cancelled_unconfirmed",
          cancelledOrderId: oldClientOrderId,
          clientOrderId: handled.clientOrderId,
          message: handled.message,
        },
        handled.httpStatus,
      );
    }
    return json(
      {
        ok: false,
        ...(handled.deduplicated ? { deduplicated: true } : {}),
        error: handled.error,
        clientOrderId: handled.clientOrderId ?? order.clientOrderId,
        message: handled.message,
      },
      handled.httpStatus,
    );
  }

  const reservedId = reservation.reservedId;
  let placementStarted = false;
  const markReservedNotSent = async (resultText: string, httpStatus: number) => {
    await updateTradeZeroPlaceOrderLog(reservedId, {
      resultStatus: "not_sent",
      resultText,
      httpStatus,
    });
  };

  try {
    // Step (a): Cancel the old order through the relay.
    const cancelRes = await tradeTradeZeroRelay(
      {
        action: "cancel",
        sealed: sealTracker.currentSealed(),
        accountId: boundConnection.accountId,
        clientOrderId: oldClientOrderId,
      },
      { config },
    );

    await sealTracker.persistFromResult(cancelRes, "replace_cancel_seal_save");

    const cancelLogBase = {
      userId: auth.user.id,
      env: boundConnection.env,
      accountId: boundConnection.accountId,
      action: "cancel" as const,
      clientOrderId: oldClientOrderId,
    };

    if (!cancelRes.ok) {
      if (cancelRes.notFound) {
        invalidateTradeZeroOrdersCache(auth.user.id);
        await writeTradeZeroOrderLog({
          ...cancelLogBase,
          resultStatus: "not_found",
          resultText: CANCEL_404_MESSAGE,
          httpStatus: 404,
        });
        await markReservedNotSent(CANCEL_404_MESSAGE, 404);
        return json(
          {
            ok: false,
            outcome: "cancel_failed",
            error: "order_not_found",
            cancelledOrderId: oldClientOrderId,
            message: CANCEL_404_MESSAGE,
          },
          404,
        );
      }

      if (cancelRes.liveTradingOff) {
        const msg = cancelFailedMessage("Live trading is switched off on the order server");
        await writeTradeZeroOrderLog({
          ...cancelLogBase,
          resultStatus: "live_trading_off",
          resultText: msg,
          httpStatus: 403,
        });
        await markReservedNotSent(msg, 403);
        return json(
          {
            ok: false,
            outcome: "cancel_failed",
            error: "live_trading_off",
            cancelledOrderId: oldClientOrderId,
            message: msg,
          },
          403,
        );
      }

      if (cancelRes.reconnect) {
        await sealTracker.markReconnect(cancelRes, "replace_cancel_reconnect");
        const msg = cancelFailedMessage("TradeZero session expired. Reconnect your account and try again");
        await writeTradeZeroOrderLog({
          ...cancelLogBase,
          resultStatus: "reconnect",
          resultText: msg,
          httpStatus: 401,
        });
        await markReservedNotSent(msg, 401);
        return json(
          {
            ok: false,
            outcome: "cancel_failed",
            error: "reconnect_required",
            cancelledOrderId: oldClientOrderId,
            message: msg,
          },
          401,
        );
      }

      const isDefinite4xxRefusal =
        !cancelRes.uncertain &&
        typeof cancelRes.status === "number" &&
        cancelRes.status >= 400 &&
        cancelRes.status < 500 &&
        cancelRes.status !== 404;

      if (isDefinite4xxRefusal) {
        const httpStatus = cancelRes.status as number;
        const rawReason =
          cancelRes.text ||
          (httpStatus === 429
            ? "Rate limit reached while cancelling"
            : "TradeZero rejected the cancel request");
        const msg = cancelFailedMessage(rawReason);
        const errorCode = cancelRes.error ?? "cancel_failed";
        await writeTradeZeroOrderLog({
          ...cancelLogBase,
          resultStatus: errorCode,
          resultText: msg,
          httpStatus,
        });
        await markReservedNotSent(msg, httpStatus);
        return json(
          {
            ok: false,
            outcome: "cancel_failed",
            error: errorCode,
            cancelledOrderId: oldClientOrderId,
            message: msg,
          },
          httpStatus,
        );
      }

      // Network/upstream error, timeout, or 5xx: we don't know whether the cancel reached TradeZero.
      invalidateTradeZeroOrdersCache(auth.user.id);
      const httpStatus =
        typeof cancelRes.status === "number" && cancelRes.status >= 500 && cancelRes.status < 600
          ? cancelRes.status
          : cancelRes.retry
            ? 503
            : 502;
      const errorCode = cancelRes.error ?? "cancel_unknown";
      await writeTradeZeroOrderLog({
        ...cancelLogBase,
        resultStatus: errorCode,
        resultText: CANCEL_UNKNOWN_MESSAGE,
        httpStatus,
      });
      await markReservedNotSent(CANCEL_UNKNOWN_MESSAGE, httpStatus);
      return json(
        {
          ok: false,
          outcome: "cancel_unknown",
          error: errorCode,
          cancelledOrderId: oldClientOrderId,
          message: CANCEL_UNKNOWN_MESSAGE,
        },
        httpStatus,
      );
    }

    // Cancel answered 2xx: invalidate orders cache, then confirm the old order is actually Canceled
    // (not PendingCancel, empty body, or already Filled/finished) before placing the replacement.
    invalidateTradeZeroOrdersCache(auth.user.id);
    const parsedCancel = parseTradeZeroOrderResult(cancelRes.data);
    const lookupId = parsedCancel?.clientOrderId || oldClientOrderId;

    const confirm = await confirmTradeZeroOrderCancelled({
      accountId: boundConnection.accountId,
      clientOrderId: lookupId,
      initialOrder: parsedCancel,
      sealTracker,
      relayOptions: { config },
    });

    if (confirm.kind === "finished") {
      const finishedOrder = confirm.order;
      const finishedId = finishedOrder.clientOrderId || lookupId;
      const msg = oldOrderFinishedMessage(confirm.verb);
      await writeTradeZeroOrderLog({
        ...cancelLogBase,
        clientOrderId: finishedId,
        symbol: finishedOrder.symbol ?? null,
        side: finishedOrder.side ?? null,
        openClose: finishedOrder.openClose ?? null,
        orderType: finishedOrder.orderType ?? null,
        quantity: finishedOrder.orderQuantity ?? null,
        limitPrice: finishedOrder.limitPrice ?? null,
        stopPrice: finishedOrder.priceStop ?? null,
        timeInForce: finishedOrder.timeInForce ?? null,
        route: finishedOrder.route ?? null,
        resultStatus: finishedOrder.orderStatus,
        resultText: msg,
        httpStatus: 409,
      });
      await markReservedNotSent(msg, 409);
      return json(
        {
          ok: false,
          outcome: "old_order_finished",
          error: "old_order_finished",
          cancelledOrderId: finishedId,
          order: finishedOrder,
          message: msg,
        },
        409,
      );
    }

    if (confirm.kind === "unconfirmed") {
      const lastOrder = confirm.order;
      const unconfirmedId = lastOrder?.clientOrderId || lookupId;
      const httpStatus = confirm.reconnect ? 401 : 504;
      const errorCode = confirm.reconnect ? "reconnect_required" : "cancel_unconfirmed";
      await writeTradeZeroOrderLog({
        ...cancelLogBase,
        clientOrderId: unconfirmedId,
        symbol: lastOrder?.symbol ?? null,
        side: lastOrder?.side ?? null,
        openClose: lastOrder?.openClose ?? null,
        orderType: lastOrder?.orderType ?? null,
        quantity: lastOrder?.orderQuantity ?? null,
        limitPrice: lastOrder?.limitPrice ?? null,
        stopPrice: lastOrder?.priceStop ?? null,
        timeInForce: lastOrder?.timeInForce ?? null,
        route: lastOrder?.route ?? null,
        resultStatus: lastOrder?.orderStatus ?? errorCode,
        resultText: CANCEL_UNCONFIRMED_MESSAGE,
        httpStatus,
      });
      await markReservedNotSent(CANCEL_UNCONFIRMED_MESSAGE, httpStatus);
      return json(
        {
          ok: false,
          outcome: "cancel_unconfirmed",
          error: errorCode,
          cancelledOrderId: unconfirmedId,
          message: CANCEL_UNCONFIRMED_MESSAGE,
        },
        httpStatus,
      );
    }

    const confirmedCancel = confirm.order;
    const cancelledId = confirmedCancel.clientOrderId || lookupId;
    await writeTradeZeroOrderLog({
      ...cancelLogBase,
      clientOrderId: cancelledId,
      symbol: confirmedCancel.symbol ?? null,
      side: confirmedCancel.side ?? null,
      openClose: confirmedCancel.openClose ?? null,
      orderType: confirmedCancel.orderType ?? null,
      quantity: confirmedCancel.orderQuantity ?? null,
      limitPrice: confirmedCancel.limitPrice ?? null,
      stopPrice: confirmedCancel.priceStop ?? null,
      timeInForce: confirmedCancel.timeInForce ?? null,
      route: confirmedCancel.route ?? null,
      resultStatus: confirmedCancel.orderStatus,
      resultText: confirmedCancel.text ?? null,
      httpStatus: cancelRes.status,
    });

    // Check how many shares filled before the cancel landed; reduce the new order accordingly.
    const finalExecuted = readFinalExecutedQuantity(confirmedCancel);
    if (finalExecuted === null) {
      await markReservedNotSent(CANCEL_EXECUTED_UNREADABLE_MESSAGE, 502);
      return json(
        {
          ok: false,
          outcome: "cancel_unconfirmed",
          error: "cancel_unconfirmed",
          cancelledOrderId: cancelledId,
          message: CANCEL_EXECUTED_UNREADABLE_MESSAGE,
        },
        502,
      );
    }

    const extraFilled = Math.max(0, finalExecuted - seenExecuted);
    const newQty = order.orderQuantity - extraFilled;
    if (newQty <= 0) {
      await markReservedNotSent(FILLED_BEFORE_CHANGED_MESSAGE, 409);
      return json(
        {
          ok: false,
          outcome: "old_order_finished",
          error: "old_order_finished",
          cancelledOrderId: cancelledId,
          order: confirmedCancel,
          message: FILLED_BEFORE_CHANGED_MESSAGE,
        },
        409,
      );
    }

    const actualOrder = extraFilled > 0 ? { ...order, orderQuantity: newQty } : order;
    if (extraFilled > 0) {
      await updateTradeZeroPlaceOrderLog(reservedId, {
        resultStatus: "sending",
        resultText: `Replacing ${oldClientOrderId}`,
        httpStatus: null,
        quantity: actualOrder.orderQuantity,
      });
    }

    // Step (b): Place the new order on the already-reserved row using the shared placement flow.
    placementStarted = true;
    const exec = await executeTradeZeroOrderPlacement({
      userId: auth.user.id,
      connection: boundConnection,
      order: actualOrder,
      requestHash: prep.requestHash,
      sealTracker,
      config,
      reservedRowId: reservedId,
      formatUnresolvedMessage: (cid) => formatReplaceUnresolvedBannerMessage(cancelledId, cid),
      formatReconnectLookupMessage: (cid) =>
        `The old order (${cancelledId}) was cancelled. TradeZero session expired while checking the new order (id ${cid}). Reconnect and check Open orders before placing again.`,
    });

    if (exec.kind === "confirmed") {
      if (exec.outcome.kind === "rejected") {
        const reason =
          exec.order.text ||
          exec.outcome.headline.replace(/^Rejected:\s*/i, "") ||
          "Order rejected";
        return json(
          {
            ok: false,
            outcome: "cancelled_not_replaced",
            cancelledOrderId: cancelledId,
            clientOrderId: exec.clientOrderId,
            order: exec.order,
            orderOutcome: exec.outcome,
            message: cancelledNotReplacedMessage(reason),
          },
          200,
        );
      }

      const successMessage =
        extraFilled > 0
          ? `Order updated. ${extraFilled} shares filled first, so the new order is for ${newQty}.`
          : "Order updated.";

      return json(
        {
          ok: true,
          outcome: "replaced",
          message: successMessage,
          cancelledOrderId: cancelledId,
          clientOrderId: exec.clientOrderId,
          order: exec.order,
          orderOutcome: exec.outcome,
          ...(exec.deduplicated ? { deduplicated: true } : {}),
          ...(exec.resolvedFromUncertain ? { resolvedFromUncertain: true } : {}),
        },
        200,
      );
    }

    if (exec.kind === "unresolved") {
      return json(
        {
          ok: false,
          ...(exec.reconnect ? { error: "reconnect_required" } : {}),
          ...(exec.deduplicated ? { deduplicated: true } : {}),
          outcome: "cancelled_unconfirmed",
          cancelledOrderId: cancelledId,
          clientOrderId: exec.clientOrderId,
          message: exec.message,
        },
        exec.httpStatus,
      );
    }

    if (exec.kind === "rejected") {
      return json(
        {
          ok: false,
          outcome: "cancelled_not_replaced",
          error: exec.error,
          cancelledOrderId: cancelledId,
          clientOrderId: exec.clientOrderId ?? actualOrder.clientOrderId,
          message: cancelledNotReplacedMessage(exec.message),
        },
        exec.httpStatus,
      );
    }

    // pre_send_error fallback
    const fallbackReason =
      typeof exec.body.message === "string" && exec.body.message.trim().length > 0
        ? exec.body.message
        : "Could not place the new order";
    return json(
      {
        ok: false,
        outcome: "cancelled_not_replaced",
        error: typeof exec.body.error === "string" ? exec.body.error : "place_failed",
        cancelledOrderId: cancelledId,
        clientOrderId: actualOrder.clientOrderId,
        message: cancelledNotReplacedMessage(fallbackReason),
      },
      exec.httpStatus,
    );
  } catch (err) {
    if (!placementStarted) {
      await markReservedNotSent("Replace failed before placing new order.", 500);
    }
    throw err;
  }
}
