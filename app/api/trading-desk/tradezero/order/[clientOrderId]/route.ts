// #613 Look up (GET) or cancel (DELETE) a single TradeZero order by clientOrderId.
// Enforces owner gate, accountId + generation binding, and strict 2xx-only cancel success.
import { NextRequest, NextResponse } from "next/server";
import { requestOriginAllowed } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { canTradeTradeZero, readTradeZeroRelayConfig } from "@/lib/tradeZeroConnect";
import { invalidateTradeZeroOrdersCache } from "@/lib/tradeZeroDesk";
import { findTradeZeroPlaceLogRow, reconcileTradeZeroOrderStatus, writeTradeZeroOrderLog } from "@/lib/tradeZeroOrderLog";
import {
  TRADEZERO_ORDER_PATH_ID_RE,
  formatOrderOutcomeMessage,
  parseTradeZeroOrderResult,
} from "@/lib/tradeZeroOrders";
import { tradeTradeZeroRelay } from "@/lib/tradeZeroRelay";
import { readTradeZeroConnection } from "@/lib/tradeZeroStore";
import { createTradeZeroSealTracker, verifyConnectionBinding } from "@/lib/tradeZeroTradeServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CANCEL_NOT_FOUND_MESSAGE = "That order is already finished or wasn't found.";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

function mergeBindingField(bodyVal: unknown, queryVal: string | null): string | null {
  const fromBody = typeof bodyVal === "string" && bodyVal.trim().length > 0 ? bodyVal.trim() : null;
  const fromQuery = typeof queryVal === "string" && queryVal.trim().length > 0 ? queryVal.trim() : null;
  if (fromBody && fromQuery && fromBody !== fromQuery) return null;
  return fromBody ?? fromQuery;
}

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

  const binding = verifyConnectionBinding(connection, {
    accountId: request.nextUrl.searchParams.get("accountId"),
    generation: request.nextUrl.searchParams.get("generation"),
  });
  if (!binding.ok) {
    return json({ error: binding.code, message: binding.message }, 409);
  }

  // Look the order up on the account it was actually sent for, as the server's order log records it
  // (never an account the browser names). Orders not in the log (e.g. placed elsewhere) use the
  // account open now.
  const logged = await findTradeZeroPlaceLogRow(auth.user.id, clientOrderId);
  if (logged.status === "unavailable") {
    return json({ error: "order_log_unavailable", message: "Can't check the order log right now — try again." }, 503);
  }
  if (logged.status === "found" && logged.row.env !== connection.env) {
    return json(
      { error: "account_changed", message: "That order was sent on your other TradeZero connection — reconnect it to check." },
      409,
    );
  }
  const lookupAccountId =
    logged.status === "found" && logged.row.accountId ? logged.row.accountId : connection.accountId;

  const sealTracker = createTradeZeroSealTracker(connection);
  const res = await tradeTradeZeroRelay(
    {
      action: "getOrder",
      sealed: sealTracker.currentSealed(),
      accountId: lookupAccountId,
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
    if (res.notFound) {
      return json(
        { ok: false, found: false, outcome: "unresolved", clientOrderId, message: "Order not found yet." },
        404,
      );
    }
    if (res.status === 429) {
      return json({ error: "rate_limited", message: "Rate limit reached. Try again in a moment." }, 429);
    }
    return json(
      { ok: false, error: res.error, message: res.text || "Couldn't look up that order right now." },
      res.retry ? 503 : 502,
    );
  }

  const parsed = parseTradeZeroOrderResult(res.data);
  if (!parsed) {
    return json({ error: "invalid_order_response", message: "Unexpected reply from TradeZero." }, 502);
  }
  const finalId = parsed.clientOrderId || clientOrderId;
  const outcome = formatOrderOutcomeMessage(parsed);
  const reconciled = await reconcileTradeZeroOrderStatus({
    userId: auth.user.id,
    accountId: lookupAccountId,
    env: connection.env,
    clientOrderId,
    orderStatus: parsed.orderStatus,
    tzClientOrderId: finalId !== clientOrderId ? finalId : null,
    resultText: parsed.text ?? outcome.headline,
    httpStatus: 200,
  });
  if (reconciled === "updated") {
    invalidateTradeZeroOrdersCache(auth.user.id);
  }
  return json(
    {
      ok: true,
      found: true,
      clientOrderId: finalId,
      order: parsed,
      outcome,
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

  let bodyObj: Record<string, unknown> = {};
  const rawBody = await request.text().catch(() => "");
  if (rawBody.trim().length > 0) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      return json({ error: "invalid_json", message: "Invalid JSON request body." }, 400);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return json({ error: "invalid_body", message: "Request body must be a JSON object." }, 400);
    }
    bodyObj = parsed as Record<string, unknown>;
  }

  const { clientOrderId } = await params;

  const binding = verifyConnectionBinding(connection, {
    accountId: mergeBindingField(bodyObj.accountId, request.nextUrl.searchParams.get("accountId")),
    generation: mergeBindingField(bodyObj.generation, request.nextUrl.searchParams.get("generation")),
  });
  if (!binding.ok) {
    await writeTradeZeroOrderLog({
      userId: auth.user.id,
      env: connection.env,
      accountId: connection.accountId,
      action: "cancel",
      clientOrderId: clientOrderId.slice(0, 64),
      resultStatus: "refused",
      resultText: binding.message,
      httpStatus: 409,
    });
    return json({ ok: false, error: binding.code, message: binding.message }, 409);
  }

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
    return json({ ok: false, error: "invalid_client_order_id", message: msg }, 400);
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
      const msg = "Orders only go to an account TradeZero confirms is a paper account. Live trading is switched off.";
      await writeTradeZeroOrderLog({ ...baseLog, resultStatus: "live_trading_off", resultText: msg, httpStatus: 403 });
      return json({ ok: false, error: "live_trading_off", message: msg }, 403);
    }
    if (res.reconnect) {
      await sealTracker.markReconnect(res, "cancel_order_reconnect");
      const msg = "TradeZero session expired. Reconnect your account and try again.";
      await writeTradeZeroOrderLog({ ...baseLog, resultStatus: "reconnect", resultText: msg, httpStatus: 401 });
      return json({ ok: false, error: "reconnect_required", message: msg }, 401);
    }
    if (res.notFound) {
      invalidateTradeZeroOrdersCache(auth.user.id);
      await writeTradeZeroOrderLog({
        ...baseLog,
        resultStatus: "not_found",
        resultText: CANCEL_NOT_FOUND_MESSAGE,
        httpStatus: 404,
      });
      return json({ ok: false, error: "order_not_found", message: CANCEL_NOT_FOUND_MESSAGE }, 404);
    }
    const httpStatus =
      res.status === 400
        ? 400
        : res.status === 403
          ? 403
          : res.status === 429
            ? 429
            : res.retry
              ? 503
              : 502;
    const msg =
      res.text ||
      (res.status === 429
        ? "Rate limit reached while canceling. Try again in a moment."
        : "Couldn't cancel that order right now.");
    const errorCode = res.error ?? "cancel_failed";
    await writeTradeZeroOrderLog({ ...baseLog, resultStatus: errorCode, resultText: msg, httpStatus });
    return json({ ok: false, error: errorCode, message: msg }, httpStatus);
  }

  invalidateTradeZeroOrdersCache(auth.user.id);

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
