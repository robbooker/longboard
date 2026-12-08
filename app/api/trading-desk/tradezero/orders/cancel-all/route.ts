// #613 Cancels all open TradeZero orders (optionally for a single symbol) via the fixed-IP relay.
// Enforces owner gate, accountId + generation binding, and strict 2xx + documented-message success.
import { NextRequest, NextResponse } from "next/server";
import { requestOriginAllowed } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { canTradeTradeZero, readTradeZeroRelayConfig } from "@/lib/tradeZeroConnect";
import { invalidateTradeZeroOrdersCache } from "@/lib/tradeZeroDesk";
import { writeTradeZeroOrderLog } from "@/lib/tradeZeroOrderLog";
import { TRADEZERO_SYMBOL_RE } from "@/lib/tradeZeroOrders";
import { tradeTradeZeroRelay } from "@/lib/tradeZeroRelay";
import { readTradeZeroConnection } from "@/lib/tradeZeroStore";
import { createTradeZeroSealTracker, verifyConnectionBinding } from "@/lib/tradeZeroTradeServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DOCUMENTED_CANCEL_ALL_MESSAGE = "Cancel Request Submitted Successfully";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

function mergeBindingField(bodyVal: unknown, queryVal: string | null): string | null {
  const fromBody = typeof bodyVal === "string" && bodyVal.trim().length > 0 ? bodyVal.trim() : null;
  const fromQuery = typeof queryVal === "string" && queryVal.trim().length > 0 ? queryVal.trim() : null;
  if (fromBody && fromQuery && fromBody !== fromQuery) return null;
  return fromBody ?? fromQuery;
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

  let symbol: string | undefined;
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

  const binding = verifyConnectionBinding(connection, {
    accountId: mergeBindingField(bodyObj.accountId, request.nextUrl.searchParams.get("accountId")),
    generation: mergeBindingField(bodyObj.generation, request.nextUrl.searchParams.get("generation")),
  });
  if (!binding.ok) {
    await writeTradeZeroOrderLog({
      userId: auth.user.id,
      env: connection.env,
      accountId: connection.accountId,
      action: "cancel_all",
      symbol: typeof bodyObj.symbol === "string" ? bodyObj.symbol.trim().toUpperCase().slice(0, 16) : null,
      resultStatus: "refused",
      resultText: binding.message,
      httpStatus: 409,
    });
    return json({ ok: false, error: binding.code, message: binding.message }, 409);
  }

  let confirmedCount: number | null = null;
  if (bodyObj.count !== undefined && bodyObj.count !== null) {
    if (typeof bodyObj.count !== "number" || !Number.isSafeInteger(bodyObj.count) || bodyObj.count < 1) {
      const msg = "Invalid order count.";
      await writeTradeZeroOrderLog({
        userId: auth.user.id,
        env: connection.env,
        accountId: connection.accountId,
        action: "cancel_all",
        resultStatus: "refused",
        resultText: msg,
        httpStatus: 400,
      });
      return json({ ok: false, error: "invalid_count", message: msg }, 400);
    }
    confirmedCount = bodyObj.count;
  }

  if (bodyObj.symbol !== undefined && bodyObj.symbol !== null && bodyObj.symbol !== "") {
    if (typeof bodyObj.symbol !== "string") {
      const msg = "Symbol must be a valid ticker.";
      await writeTradeZeroOrderLog({
        userId: auth.user.id,
        env: connection.env,
        accountId: connection.accountId,
        action: "cancel_all",
        resultStatus: "refused",
        resultText: msg,
        httpStatus: 400,
      });
      return json({ ok: false, error: "invalid_symbol", message: msg }, 400);
    }
    const upper = bodyObj.symbol.trim().toUpperCase();
    if (!TRADEZERO_SYMBOL_RE.test(upper)) {
      const msg = "Symbol must be 1–12 characters (letters, numbers, ., _, -).";
      await writeTradeZeroOrderLog({
        userId: auth.user.id,
        env: connection.env,
        accountId: connection.accountId,
        action: "cancel_all",
        symbol: upper.slice(0, 16),
        resultStatus: "refused",
        resultText: msg,
        httpStatus: 400,
      });
      return json({ ok: false, error: "invalid_symbol", message: msg }, 400);
    }
    symbol = upper;
  }

  const sealTracker = createTradeZeroSealTracker(connection);
  const res = await tradeTradeZeroRelay(
    {
      action: "cancelAll",
      sealed: sealTracker.currentSealed(),
      accountId: connection.accountId,
      ...(symbol ? { symbol } : {}),
    },
    { config },
  );

  await sealTracker.persistFromResult(res, "cancel_all_seal_save");

  const baseLog = {
    userId: auth.user.id,
    env: connection.env,
    accountId: connection.accountId,
    action: "cancel_all" as const,
    symbol: symbol ?? null,
    quantity: confirmedCount,
  };

  if (!res.ok) {
    if (res.liveTradingOff) {
      const msg = "Orders only go to an account TradeZero confirms is a paper account. Live trading is switched off.";
      await writeTradeZeroOrderLog({ ...baseLog, resultStatus: "live_trading_off", resultText: msg, httpStatus: 403 });
      return json({ ok: false, error: "live_trading_off", message: msg }, 403);
    }
    if (res.reconnect) {
      await sealTracker.markReconnect(res, "cancel_all_reconnect");
      const msg = "TradeZero session expired. Reconnect your account and try again.";
      await writeTradeZeroOrderLog({ ...baseLog, resultStatus: "reconnect", resultText: msg, httpStatus: 401 });
      return json({ ok: false, error: "reconnect_required", message: msg }, 401);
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
        ? "Rate limit reached while canceling orders. Wait a moment and try again."
        : "Couldn't cancel open orders right now.");
    const errorCode = res.error ?? "cancel_all_failed";
    await writeTradeZeroOrderLog({ ...baseLog, resultStatus: errorCode, resultText: msg, httpStatus });
    return json({ ok: false, error: errorCode, message: msg }, httpStatus);
  }

  const rawMsg =
    res.data && typeof res.data === "object" && typeof (res.data as Record<string, unknown>).message === "string"
      ? String((res.data as Record<string, unknown>).message).trim()
      : "";

  if (rawMsg.toLowerCase() !== DOCUMENTED_CANCEL_ALL_MESSAGE.toLowerCase()) {
    const msg = rawMsg || "Couldn't confirm cancel-all with TradeZero.";
    await writeTradeZeroOrderLog({
      ...baseLog,
      resultStatus: "unexpected_cancel_all_response",
      resultText: msg,
      httpStatus: 502,
    });
    return json({ ok: false, error: "unexpected_cancel_all_response", message: msg }, 502);
  }

  invalidateTradeZeroOrdersCache(auth.user.id);

  await writeTradeZeroOrderLog({
    ...baseLog,
    resultStatus: "submitted",
    resultText: rawMsg,
    httpStatus: res.status,
  });

  return json({ ok: true, message: rawMsg }, 200);
}
