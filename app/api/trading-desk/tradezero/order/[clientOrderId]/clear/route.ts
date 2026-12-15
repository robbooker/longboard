// #613 Clears an unconfirmed (`sending` / `uncertain` / `unresolved`) TradeZero place row
// after the owner confirms they checked TradeZero directly.
// Enforces origin check, desk gate (canTradeTradeZero), accountId + generation binding, and conditional status update.
import { NextRequest, NextResponse } from "next/server";
import { requestOriginAllowed } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { canTradeTradeZero, readTradeZeroRelayConfig } from "@/lib/tradeZeroConnect";
import { invalidateTradeZeroOrdersCache } from "@/lib/tradeZeroDesk";
import { clearUnconfirmedTradeZeroOrder, findTradeZeroPlaceLogRow, writeTradeZeroOrderLog } from "@/lib/tradeZeroOrderLog";
import { TRADEZERO_ORDER_PATH_ID_RE } from "@/lib/tradeZeroOrders";
import { readTradeZeroConnection } from "@/lib/tradeZeroStore";
import { verifyConnectionBinding } from "@/lib/tradeZeroTradeServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

function mergeBindingField(bodyVal: unknown, queryVal: string | null): string | null {
  const fromBody = typeof bodyVal === "string" && bodyVal.trim().length > 0 ? bodyVal.trim() : null;
  const fromQuery = typeof queryVal === "string" && queryVal.trim().length > 0 ? queryVal.trim() : null;
  if (fromBody && fromQuery && fromBody !== fromQuery) return null;
  return fromBody ?? fromQuery;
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
    return json({ ok: false, error: "not_connected", message: "Connect a TradeZero account first." }, 409);
  }
  if (!connection.accountId) {
    return json({ ok: false, error: "no_account_selected", message: "Pick a TradeZero account first." }, 409);
  }

  let bodyObj: Record<string, unknown> = {};
  const rawBody = await request.text().catch(() => "");
  if (rawBody.trim().length > 0) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      return json({ ok: false, error: "invalid_json", message: "Invalid JSON request body." }, 400);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return json({ ok: false, error: "invalid_body", message: "Request body must be a JSON object." }, 400);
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
      action: "clear",
      clientOrderId: clientOrderId.slice(0, 64),
      resultStatus: "refused",
      resultText: binding.message,
      httpStatus: 409,
    });
    return json({ ok: false, error: binding.code, message: binding.message }, 409);
  }

  if (!TRADEZERO_ORDER_PATH_ID_RE.test(clientOrderId)) {
    return json({ ok: false, error: "invalid_client_order_id", message: "Invalid order ID." }, 400);
  }

  // Clear only the order logged for the account it was sent for (the client names it; the log
  // filter refuses any other account's order).
  const logged = await findTradeZeroPlaceLogRow(auth.user.id, clientOrderId);
  if (logged.status === "unavailable") {
    return json(
      { ok: false, error: "order_log_unavailable", message: "Can't update the order log right now — try again." },
      503,
    );
  }
  const orderAccountId =
    // The owner's explicit "I've checked TradeZero" clears the logged order on its own account, even if
    // it was sent on the other (paper/live) connection, so a switch never leaves them stuck.
    logged.status === "found" && logged.row.accountId
      ? logged.row.accountId
      : connection.accountId;
  const cleared = await clearUnconfirmedTradeZeroOrder({
    userId: auth.user.id,
    clientOrderId,
    accountId: orderAccountId,
  });

  if (cleared.status === "unavailable") {
    return json(
      { ok: false, error: "order_log_unavailable", message: "Can't update the order log right now — try again." },
      503,
    );
  }

  if (cleared.status === "not_unconfirmed") {
    return json(
      { ok: false, error: "not_unconfirmed", message: "That order is no longer pending confirmation." },
      409,
    );
  }

  await writeTradeZeroOrderLog({
    userId: auth.user.id,
    env: cleared.row.env,
    accountId: cleared.row.accountId ?? connection.accountId,
    action: "clear",
    clientOrderId: cleared.row.clientOrderId ?? clientOrderId,
    symbol: cleared.row.symbol,
    side: cleared.row.side,
    openClose: cleared.row.openClose,
    orderType: cleared.row.orderType,
    quantity: cleared.row.quantity,
    limitPrice: cleared.row.limitPrice,
    stopPrice: cleared.row.stopPrice,
    timeInForce: cleared.row.timeInForce,
    route: cleared.row.route,
    resultStatus: "cleared_by_user",
    resultText: "Cleared by user after checking TradeZero",
    httpStatus: 200,
  });

  invalidateTradeZeroOrdersCache(auth.user.id);

  return json(
    {
      ok: true,
      clientOrderId: cleared.row.clientOrderId ?? clientOrderId,
      resultStatus: "cleared_by_user",
    },
    200,
  );
}
