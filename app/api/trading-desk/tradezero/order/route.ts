// #613 Places a validated TradeZero stock order through the fixed-IP relay.
// Enforces desk gate (canTradeTradeZero), account/generation binding, fail-closed route checks, DB idempotency
// reservation before sending, compare-and-set sealed token updates, and uncertain -> unresolved
// lookup (never auto-resends). Shared placement logic lives in lib/tradeZeroPlaceOrder.ts.
import { NextRequest, NextResponse } from "next/server";
import { requestOriginAllowed } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { canTradeTradeZero, readTradeZeroRelayConfig } from "@/lib/tradeZeroConnect";
import { writeTradeZeroOrderLog } from "@/lib/tradeZeroOrderLog";
import { generateClientOrderId, validateTradeZeroOrder } from "@/lib/tradeZeroOrders";
import {
  executeTradeZeroOrderPlacement,
  extractRawLogFields,
  prepareTradeZeroOrderPlacement,
  readClaimedBindingField,
} from "@/lib/tradeZeroPlaceOrder";
import { readTradeZeroConnection } from "@/lib/tradeZeroStore";
import { createTradeZeroSealTracker, verifyConnectionBinding } from "@/lib/tradeZeroTradeServer";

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
      env: boundConnection.env,
      accountId: boundConnection.accountId,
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
  const sealTracker = createTradeZeroSealTracker(boundConnection);

  // Step 2: Unconfirmed-order gate + fail-closed route capability check.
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

  // No share or dollar limits here (Rob 12-08): the trader sizes the order and TradeZero accepts or
  // rejects it, exactly as on TradeZero's own platform.

  // Step 3: Reserve in DB, send to relay, and resolve uncertain replies via getOrder.
  const exec = await executeTradeZeroOrderPlacement({
    userId: auth.user.id,
    connection: boundConnection,
    order,
    requestHash: prep.requestHash,
    sealTracker,
    config,
  });

  if (exec.kind === "pre_send_error") {
    return json(exec.body, exec.httpStatus);
  }

  if (exec.kind === "confirmed") {
    return json(
      {
        ok: true,
        ...(exec.deduplicated ? { deduplicated: true } : {}),
        ...(exec.resolvedFromUncertain ? { resolvedFromUncertain: true } : {}),
        clientOrderId: exec.clientOrderId,
        order: exec.order,
        outcome: exec.outcome,
      },
      200,
    );
  }

  if (exec.kind === "unresolved") {
    if (exec.reconnect) {
      return json(
        {
          error: "reconnect_required",
          outcome: "unresolved",
          clientOrderId: exec.clientOrderId,
          message: exec.message,
        },
        401,
      );
    }
    return json(
      {
        ok: false,
        ...(exec.deduplicated ? { deduplicated: true } : {}),
        outcome: "unresolved",
        clientOrderId: exec.clientOrderId,
        message: exec.message,
      },
      504,
    );
  }

  if (exec.liveTradingOff) {
    return json({ error: "live_trading_off", message: exec.message }, 403);
  }
  if (exec.reconnect) {
    return json({ error: "reconnect_required", message: exec.message }, 401);
  }
  if (exec.deduplicated) {
    return json(
      {
        ok: false,
        deduplicated: true,
        clientOrderId: exec.clientOrderId,
        error: exec.error,
        message: exec.message,
      },
      exec.httpStatus,
    );
  }
  return json({ ok: false, error: exec.error, message: exec.message }, exec.httpStatus);
}
