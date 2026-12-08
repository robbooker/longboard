// #613 Audit log and idempotency reservation for TradeZero place / cancel / cancel-all attempts
// (service role only). Never stores tokens or sealed blobs.
// Place reservations fail closed if the table cannot be written; cancel / cancel-all log a warning
// and continue if the table is unavailable.
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createChatAdminClient } from "@/lib/chatAdmin";
import type { TradeZeroEnv } from "@/lib/tradeZeroConnect";
import type { ValidatedTradeZeroOrder } from "@/lib/tradeZeroOrders";

const TABLE = "chat_tradezero_order_log";

export type TradeZeroOrderLogAction = "place" | "cancel" | "cancel_all";

export type TradeZeroOrderLogEntry = {
  userId: string;
  env: TradeZeroEnv;
  accountId?: string | null;
  action: TradeZeroOrderLogAction;
  clientOrderId?: string | null;
  tzClientOrderId?: string | null;
  requestHash?: string | null;
  symbol?: string | null;
  side?: string | null;
  openClose?: string | null;
  orderType?: string | null;
  quantity?: number | null;
  limitPrice?: number | null;
  stopPrice?: number | null;
  timeInForce?: string | null;
  route?: string | null;
  resultStatus: string;
  resultText?: string | null;
  httpStatus?: number | null;
};

export type TradeZeroOrderLogRow = {
  id: number;
  userId: string;
  env: TradeZeroEnv;
  accountId: string | null;
  action: TradeZeroOrderLogAction;
  clientOrderId: string | null;
  tzClientOrderId: string | null;
  requestHash: string | null;
  symbol: string | null;
  side: string | null;
  openClose: string | null;
  orderType: string | null;
  quantity: number | null;
  limitPrice: number | null;
  stopPrice: number | null;
  timeInForce: string | null;
  route: string | null;
  resultStatus: string | null;
  resultText: string | null;
  httpStatus: number | null;
};

export type ReserveTradeZeroPlaceOrderEntry = {
  userId: string;
  env: TradeZeroEnv;
  accountId: string;
  clientOrderId: string;
  requestHash: string;
  symbol: string;
  side: string;
  openClose: string;
  orderType: string;
  quantity: number;
  limitPrice?: number | null;
  stopPrice?: number | null;
  timeInForce: string;
  route: string;
};

export type ReserveTradeZeroPlaceOrderResult =
  | { status: "reserved"; id: number }
  | { status: "duplicate"; existing: TradeZeroOrderLogRow }
  | { status: "unavailable" };

export type UpdateTradeZeroPlaceOrderPatch = {
  resultStatus: string;
  resultText?: string | null;
  httpStatus?: number | null;
  tzClientOrderId?: string | null;
};

function cleanText(value: string | null | undefined, max = 500): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max);
  return cleaned.length > 0 ? cleaned : null;
}

function optionalNum(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
}

function isUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { code?: unknown; message?: unknown; details?: unknown };
  if (err.code === "23505") return true;
  const msg = typeof err.message === "string" ? err.message.toLowerCase() : "";
  const details = typeof err.details === "string" ? err.details.toLowerCase() : "";
  return (
    msg.includes("duplicate key") ||
    msg.includes("unique constraint") ||
    details.includes("already exists")
  );
}

function parseLogRow(raw: unknown): TradeZeroOrderLogRow | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = optionalNum(r.id);
  const userId = typeof r.user_id === "string" ? r.user_id : "";
  const env = r.env === "paper" || r.env === "live" ? r.env : null;
  const action =
    r.action === "place" || r.action === "cancel" || r.action === "cancel_all" ? r.action : null;
  if (id === null || !userId || !env || !action) return null;
  return {
    id,
    userId,
    env,
    accountId: typeof r.account_id === "string" ? r.account_id : null,
    action,
    clientOrderId: typeof r.client_order_id === "string" ? r.client_order_id : null,
    tzClientOrderId: typeof r.tz_client_order_id === "string" ? r.tz_client_order_id : null,
    requestHash: typeof r.request_hash === "string" ? r.request_hash : null,
    symbol: typeof r.symbol === "string" ? r.symbol : null,
    side: typeof r.side === "string" ? r.side : null,
    openClose: typeof r.open_close === "string" ? r.open_close : null,
    orderType: typeof r.order_type === "string" ? r.order_type : null,
    quantity: optionalNum(r.quantity),
    limitPrice: optionalNum(r.limit_price),
    stopPrice: optionalNum(r.stop_price),
    timeInForce: typeof r.time_in_force === "string" ? r.time_in_force : null,
    route: typeof r.route === "string" ? r.route : null,
    resultStatus: typeof r.result_status === "string" ? r.result_status : null,
    resultText: typeof r.result_text === "string" ? r.result_text : null,
    httpStatus: optionalNum(r.http_status),
  };
}

/** Deterministic SHA-256 fingerprint of a validated order + accountId + connection generation. */
export function computeTradeZeroPlaceRequestHash(params: {
  order: ValidatedTradeZeroOrder;
  accountId: string;
  generation: string;
}): string {
  const canonical = JSON.stringify({
    accountId: params.accountId,
    generation: params.generation,
    order: {
      securityType: params.order.securityType,
      symbol: params.order.symbol,
      side: params.order.side,
      openClose: params.order.openClose,
      orderType: params.order.orderType,
      orderQuantity: params.order.orderQuantity,
      timeInForce: params.order.timeInForce,
      ...(params.order.limitPrice !== undefined ? { limitPrice: params.order.limitPrice } : {}),
      ...(params.order.stopPrice !== undefined ? { stopPrice: params.order.stopPrice } : {}),
      clientOrderId: params.order.clientOrderId,
      route: params.order.route,
    },
  });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

const LOG_SELECT_COLUMNS =
  "id, user_id, env, account_id, action, client_order_id, tz_client_order_id, request_hash, symbol, side, open_close, order_type, quantity, limit_price, stop_price, time_in_force, route, result_status, result_text, http_status";

/**
 * Reserves `(user_id, client_order_id)` in `chat_tradezero_order_log` before sending a place
 * request to TradeZero. Fails closed ("unavailable") if the table cannot be written or read.
 */
export async function reserveTradeZeroPlaceOrder(
  entry: ReserveTradeZeroPlaceOrderEntry,
  db: SupabaseClient | null = createChatAdminClient(),
  log: (line: string) => void = (line) => console.warn(line),
): Promise<ReserveTradeZeroPlaceOrderResult> {
  if (!db) {
    log(
      JSON.stringify({
        time: new Date().toISOString(),
        event: "tradezero_order_reserve_failed",
        reason: "db_unavailable",
      }),
    );
    return { status: "unavailable" };
  }

  try {
    const { data, error } = await db
      .from(TABLE)
      .insert({
        user_id: entry.userId,
        env: entry.env,
        account_id: cleanText(entry.accountId, 40),
        action: "place",
        client_order_id: cleanText(entry.clientOrderId, 64),
        tz_client_order_id: null,
        request_hash: cleanText(entry.requestHash, 128),
        symbol: cleanText(entry.symbol, 16),
        side: cleanText(entry.side, 16),
        open_close: cleanText(entry.openClose, 16),
        order_type: cleanText(entry.orderType, 32),
        quantity: Number.isSafeInteger(entry.quantity) ? entry.quantity : null,
        limit_price:
          typeof entry.limitPrice === "number" && Number.isFinite(entry.limitPrice) ? entry.limitPrice : null,
        stop_price:
          typeof entry.stopPrice === "number" && Number.isFinite(entry.stopPrice) ? entry.stopPrice : null,
        time_in_force: cleanText(entry.timeInForce, 32),
        route: cleanText(entry.route, 32),
        result_status: "sending",
        result_text: null,
        http_status: null,
      })
      .select("id")
      .single();

    if (!error && data) {
      const id = optionalNum((data as Record<string, unknown>).id);
      if (id !== null) {
        return { status: "reserved", id };
      }
    }

    if (error && isUniqueViolation(error)) {
      const { data: existingRaw, error: readErr } = await db
        .from(TABLE)
        .select(LOG_SELECT_COLUMNS)
        .eq("user_id", entry.userId)
        .eq("client_order_id", entry.clientOrderId)
        .eq("action", "place")
        .maybeSingle();

      const existing = !readErr ? parseLogRow(existingRaw) : null;
      if (existing) {
        return { status: "duplicate", existing };
      }
      log(
        JSON.stringify({
          time: new Date().toISOString(),
          event: "tradezero_order_reserve_failed",
          reason: "duplicate_lookup_failed",
        }),
      );
      return { status: "unavailable" };
    }

    log(
      JSON.stringify({
        time: new Date().toISOString(),
        event: "tradezero_order_reserve_failed",
        reason: "insert_error",
      }),
    );
    return { status: "unavailable" };
  } catch {
    log(
      JSON.stringify({
        time: new Date().toISOString(),
        event: "tradezero_order_reserve_failed",
        reason: "insert_exception",
      }),
    );
    return { status: "unavailable" };
  }
}

/** Updates a previously reserved place log row after TradeZero answers. Never throws. */
export async function updateTradeZeroPlaceOrderLog(
  id: number,
  patch: UpdateTradeZeroPlaceOrderPatch,
  db: SupabaseClient | null = createChatAdminClient(),
  log: (line: string) => void = (line) => console.warn(line),
): Promise<"saved" | "unavailable"> {
  if (!db) {
    log(
      JSON.stringify({
        time: new Date().toISOString(),
        event: "tradezero_order_log_update_failed",
        reason: "db_unavailable",
      }),
    );
    return "unavailable";
  }

  try {
    const update: Record<string, unknown> = {
      result_status: cleanText(patch.resultStatus, 64) ?? "unknown",
      result_text: cleanText(patch.resultText, 500),
      http_status:
        typeof patch.httpStatus === "number" && Number.isSafeInteger(patch.httpStatus)
          ? patch.httpStatus
          : null,
    };
    if (patch.tzClientOrderId !== undefined) {
      update.tz_client_order_id = cleanText(patch.tzClientOrderId, 64);
    }
    const { error } = await db.from(TABLE).update(update).eq("id", id);
    if (error) {
      log(
        JSON.stringify({
          time: new Date().toISOString(),
          event: "tradezero_order_log_update_failed",
          reason: "update_error",
        }),
      );
      return "unavailable";
    }
    return "saved";
  } catch {
    log(
      JSON.stringify({
        time: new Date().toISOString(),
        event: "tradezero_order_log_update_failed",
        reason: "update_exception",
      }),
    );
    return "unavailable";
  }
}

/** Writes one audit row for a cancel / cancel-all / local-refusal attempt. Never throws. */
export async function writeTradeZeroOrderLog(
  entry: TradeZeroOrderLogEntry,
  db: SupabaseClient | null = createChatAdminClient(),
  log: (line: string) => void = (line) => console.warn(line),
): Promise<"saved" | "unavailable"> {
  if (!db) {
    log(
      JSON.stringify({
        time: new Date().toISOString(),
        event: "tradezero_order_log_failed",
        action: entry.action,
        reason: "db_unavailable",
      }),
    );
    return "unavailable";
  }

  try {
    const { error } = await db.from(TABLE).insert({
      user_id: entry.userId,
      env: entry.env,
      account_id: cleanText(entry.accountId, 40),
      action: entry.action,
      client_order_id: cleanText(entry.clientOrderId, 64),
      ...(entry.tzClientOrderId !== undefined
        ? { tz_client_order_id: cleanText(entry.tzClientOrderId, 64) }
        : {}),
      ...(entry.requestHash !== undefined ? { request_hash: cleanText(entry.requestHash, 128) } : {}),
      symbol: cleanText(entry.symbol, 16),
      side: cleanText(entry.side, 16),
      open_close: cleanText(entry.openClose, 16),
      order_type: cleanText(entry.orderType, 32),
      quantity:
        typeof entry.quantity === "number" && Number.isSafeInteger(entry.quantity) ? entry.quantity : null,
      limit_price:
        typeof entry.limitPrice === "number" && Number.isFinite(entry.limitPrice) ? entry.limitPrice : null,
      stop_price:
        typeof entry.stopPrice === "number" && Number.isFinite(entry.stopPrice) ? entry.stopPrice : null,
      time_in_force: cleanText(entry.timeInForce, 32),
      route: cleanText(entry.route, 32),
      result_status: cleanText(entry.resultStatus, 64) ?? "unknown",
      result_text: cleanText(entry.resultText, 500),
      http_status:
        typeof entry.httpStatus === "number" && Number.isSafeInteger(entry.httpStatus)
          ? entry.httpStatus
          : null,
    });
    if (error) {
      log(
        JSON.stringify({
          time: new Date().toISOString(),
          event: "tradezero_order_log_failed",
          action: entry.action,
          reason: "insert_error",
        }),
      );
      return "unavailable";
    }
    return "saved";
  } catch {
    log(
      JSON.stringify({
        time: new Date().toISOString(),
        event: "tradezero_order_log_failed",
        action: entry.action,
        reason: "insert_exception",
      }),
    );
    return "unavailable";
  }
}
