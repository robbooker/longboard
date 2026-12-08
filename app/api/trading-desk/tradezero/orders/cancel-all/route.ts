// #613 Cancels all open TradeZero orders (optionally for a single symbol) via the fixed-IP relay.
import { NextRequest, NextResponse } from "next/server";
import { requestOriginAllowed } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { canTradeTradeZero, readTradeZeroRelayConfig } from "@/lib/tradeZeroConnect";
import { invalidateTradeZeroOrdersCache } from "@/lib/tradeZeroDesk";
import { writeTradeZeroOrderLog } from "@/lib/tradeZeroOrderLog";
import { TRADEZERO_SYMBOL_RE } from "@/lib/tradeZeroOrders";
import { tradeTradeZeroRelay } from "@/lib/tradeZeroRelay";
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
  if (!auth.ok || !canTradeTradeZero(auth)) return json({ error: "not_found" }, 404);

  const connection = await readTradeZeroConnection(auth.user.id);
  if (!connection || connection.status !== "connected") {
    return json({ error: "not_connected", message: "Connect a TradeZero account first." }, 409);
  }
  if (!connection.accountId) {
    return json({ error: "no_account_selected", message: "Pick a TradeZero account first." }, 409);
  }

  let symbol: string | undefined;
  let bodyAccountId: string | undefined;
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
    const obj = parsed as Record<string, unknown>;
    if (typeof obj.accountId === "string") {
      bodyAccountId = obj.accountId.trim();
    }
    if (obj.symbol !== undefined && obj.symbol !== null && obj.symbol !== "") {
      if (typeof obj.symbol !== "string") {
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
        return json({ error: "invalid_symbol", message: msg }, 400);
      }
      const upper = obj.symbol.trim().toUpperCase();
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
        return json({ error: "invalid_symbol", message: msg }, 400);
      }
      symbol = upper;
    }
  }

  if (bodyAccountId && bodyAccountId !== connection.accountId) {
    const msg = "Active account changed. Refresh the desk and try again.";
    await writeTradeZeroOrderLog({
      userId: auth.user.id,
      env: connection.env,
      accountId: connection.accountId,
      action: "cancel_all",
      symbol: symbol ?? null,
      resultStatus: "refused",
      resultText: msg,
      httpStatus: 409,
    });
    return json({ error: "account_mismatch", message: msg }, 409);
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
  };

  if (!res.ok) {
    if (res.liveTradingOff) {
      const msg = "Live trading is switched off on the relay.";
      await writeTradeZeroOrderLog({ ...baseLog, resultStatus: "live_trading_off", resultText: msg, httpStatus: 403 });
      return json({ error: "live_trading_off", message: msg }, 403);
    }
    if (res.reconnect) {
      await sealTracker.markReconnect(res, "cancel_all_reconnect");
      const msg = "TradeZero session expired. Reconnect your account and try again.";
      await writeTradeZeroOrderLog({ ...baseLog, resultStatus: "reconnect", resultText: msg, httpStatus: 401 });
      return json({ error: "reconnect_required", message: msg }, 401);
    }
    const httpStatus = res.status === 400 ? 400 : res.status === 429 ? 429 : res.retry ? 503 : 502;
    const msg =
      res.text ||
      (res.status === 429
        ? "Rate limit reached while canceling orders. Wait a moment and try again."
        : "Couldn't cancel open orders right now.");
    const errorCode = res.error ?? "cancel_all_failed";
    await writeTradeZeroOrderLog({ ...baseLog, resultStatus: errorCode, resultText: msg, httpStatus });
    return json({ error: errorCode, message: msg }, httpStatus);
  }

  invalidateTradeZeroOrdersCache(auth.user.id);

  const tzMessage =
    res.data && typeof res.data === "object" && typeof (res.data as Record<string, unknown>).message === "string"
      ? String((res.data as Record<string, unknown>).message)
      : "Cancel Request Submitted Successfully";

  await writeTradeZeroOrderLog({
    ...baseLog,
    resultStatus: "submitted",
    resultText: tzMessage,
    httpStatus: res.status,
  });

  return json({ ok: true, message: tzMessage }, 200);
}
