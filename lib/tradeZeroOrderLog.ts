// #613 Audit log and idempotency reservation for TradeZero place / cancel / cancel-all attempts
// (service role only). Never stores tokens or sealed blobs.
// Place reservations fail closed if the table cannot be written; cancel / cancel-all log a warning
// and continue if the table is unavailable.
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createChatAdminClient } from "@/lib/chatAdmin";
import type { TradeZeroEnv } from "@/lib/tradeZeroConnect";
import {
  formatUnresolvedOrderBannerMessage,
  type TradeZeroUnconfirmedOrder,
  type ValidatedTradeZeroOrder,
} from "@/lib/tradeZeroOrders";

const TABLE = "chat_tradezero_order_log";

export const UNCONFIRMED_ORDER_STATUSES = ["sending", "uncertain", "unresolved"] as const;
export type UnconfirmedOrderStatus = (typeof UNCONFIRMED_ORDER_STATUSES)[number];
export const STALE_SENDING_THRESHOLD_MS = 2 * 60_000;

export type TradeZeroOrderLogAction = "place" | "cancel" | "cancel_all" | "clear";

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
  createdAt: string | null;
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
  resultText?: string | null;
};

export type ReserveTradeZeroPlaceOrderResult =
  | { status: "reserved"; id: number }
  | { status: "duplicate"; existing: TradeZeroOrderLogRow }
  /** Another placement is still unconfirmed (the one-unconfirmed-per-user unique index). */
  | { status: "blocked" }
  | { status: "unavailable" };

export type UpdateTradeZeroPlaceOrderPatch = {
  resultStatus: string;
  resultText?: string | null;
  httpStatus?: number | null;
  tzClientOrderId?: string | null;
  quantity?: number | null;
};

export type TradeZeroReplaceHashContext = {
  oldClientOrderId: string;
  seenExecuted: number;
};

export type ClaimTradeZeroReplaceOrderEntry = {
  userId: string;
  env: TradeZeroEnv;
  accountId: string;
  clientOrderId: string;
  resultText?: string | null;
};

export type ClaimTradeZeroReplaceOrderResult =
  | { status: "claimed"; id: number }
  /** `staleClaimId`: the existing claim is still `replacing` and older than any request can run. */
  | { status: "already_replacing"; staleClaimId?: number }
  | { status: "unavailable" };

export type UpdateTradeZeroReplaceClaimPatch = {
  resultStatus: "replaced" | "replace_abandoned";
  resultText?: string | null;
  httpStatus?: number | null;
  tzClientOrderId?: string | null;
  symbol?: string | null;
  side?: string | null;
  openClose?: string | null;
  orderType?: string | null;
  quantity?: number | null;
  limitPrice?: number | null;
  stopPrice?: number | null;
  timeInForce?: string | null;
  route?: string | null;
};

export const REPLACE_CLEANUP_MAX_ATTEMPTS = 3;
export const REPLACE_CLEANUP_DELAY_MS = 100;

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
    r.action === "place" || r.action === "cancel" || r.action === "cancel_all" || r.action === "clear"
      ? r.action
      : null;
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
    createdAt: typeof r.created_at === "string" ? r.created_at : null,
  };
}

/**
 * Deterministic SHA-256 fingerprint of a validated order + accountId + connection generation
 * (plus the target old order id and `seenExecuted` when replacing an open order).
 */
export function computeTradeZeroPlaceRequestHash(params: {
  order: ValidatedTradeZeroOrder;
  accountId: string;
  generation: string;
  replaceContext?: TradeZeroReplaceHashContext;
}): string {
  const canonical = JSON.stringify({
    accountId: params.accountId,
    generation: params.generation,
    ...(params.replaceContext
      ? {
          replace: {
            oldClientOrderId: params.replaceContext.oldClientOrderId,
            seenExecuted: params.replaceContext.seenExecuted,
          },
        }
      : {}),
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

/** Longer than any request can run (function limit 300 s), so the claiming request is certainly over. */
export const REPLACE_CLAIM_STALE_MS = 6 * 60_000;

const LOG_SELECT_COLUMNS =
  "id, user_id, env, account_id, action, client_order_id, tz_client_order_id, request_hash, symbol, side, open_close, order_type, quantity, limit_price, stop_price, time_in_force, route, result_status, result_text, http_status, created_at";

/** True when a `sending` row is older than 2 minutes (the request died mid-way -> unresolved). */
export function isStaleSendingOrder(
  row: Pick<TradeZeroOrderLogRow, "resultStatus" | "createdAt">,
  nowMs = Date.now(),
): boolean {
  if (row.resultStatus !== "sending") return false;
  if (!row.createdAt) return false;
  const createdMs = Date.parse(row.createdAt);
  if (!Number.isFinite(createdMs)) return false;
  return nowMs - createdMs >= STALE_SENDING_THRESHOLD_MS;
}

/** Projects a blocking log row into the `unconfirmedOrder` shape returned by the desk API. */
export function toUnconfirmedOrderSummary(row: TradeZeroOrderLogRow): TradeZeroUnconfirmedOrder {
  return {
    id: row.clientOrderId ?? row.tzClientOrderId ?? "",
    accountId: row.accountId ?? null,
    env: row.env ?? null,
    symbol: row.symbol,
    side: row.side,
    quantity: row.quantity,
    createdAt: row.createdAt,
  };
}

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
        result_text: cleanText(entry.resultText, 500),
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
      if (!readErr) {
        // Not this order id: the conflict is the one-unconfirmed-placement-per-user index.
        return { status: "blocked" };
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
    if (patch.quantity !== undefined) {
      update.quantity =
        typeof patch.quantity === "number" && Number.isSafeInteger(patch.quantity) ? patch.quantity : null;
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

/**
 * Inserts a durable replace claim (`action='cancel'`, `result_status='replacing'`) for the OLD
 * order id before reserving the replacement id or calling the relay. Unique violation on
 * `(user_id, account_id, client_order_id) where action='cancel' and result_status in ('replacing', 'replaced')`
 * returns `{ status: "already_replacing" }`. Fails closed (`"unavailable"`) if the table cannot be written.
 */
export async function claimTradeZeroReplaceOrder(
  entry: ClaimTradeZeroReplaceOrderEntry,
  db: SupabaseClient | null = createChatAdminClient(),
  log: (line: string) => void = (line) => console.warn(line),
): Promise<ClaimTradeZeroReplaceOrderResult> {
  if (!db) {
    log(
      JSON.stringify({
        time: new Date().toISOString(),
        event: "tradezero_replace_claim_failed",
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
        action: "cancel",
        client_order_id: cleanText(entry.clientOrderId, 64),
        result_status: "replacing",
        result_text: cleanText(entry.resultText, 500),
        http_status: null,
      })
      .select("id")
      .single();

    if (!error && data) {
      const id = optionalNum((data as Record<string, unknown>).id);
      if (id !== null) {
        return { status: "claimed", id };
      }
    }

    if (error && isUniqueViolation(error)) {
      // A claim left `replacing` by a request that died (crash, or its cleanup writes all failed) would
      // block edits of this order forever. Report it when it is older than any request can still be
      // running, so the route can check the old order at TradeZero and release or finish the claim.
      try {
        const { data: rows } = await db
          .from(TABLE)
          .select("id, result_status, created_at")
          .eq("user_id", entry.userId)
          .eq("account_id", cleanText(entry.accountId, 40))
          .eq("action", "cancel")
          .eq("client_order_id", cleanText(entry.clientOrderId, 64))
          .in("result_status", ["replacing", "replaced"])
          .limit(1);
        const row = Array.isArray(rows) && rows.length > 0 ? (rows[0] as Record<string, unknown>) : null;
        const createdMs = row && typeof row.created_at === "string" ? Date.parse(row.created_at) : NaN;
        const id = row ? optionalNum(row.id) : null;
        if (
          row &&
          id !== null &&
          row.result_status === "replacing" &&
          Number.isFinite(createdMs) &&
          Date.now() - createdMs > REPLACE_CLAIM_STALE_MS
        ) {
          return { status: "already_replacing", staleClaimId: id };
        }
      } catch {
        // fall through: treat as an ordinary live claim
      }
      return { status: "already_replacing" };
    }

    log(
      JSON.stringify({
        time: new Date().toISOString(),
        event: "tradezero_replace_claim_failed",
        reason: "insert_error",
      }),
    );
    return { status: "unavailable" };
  } catch {
    log(
      JSON.stringify({
        time: new Date().toISOString(),
        event: "tradezero_replace_claim_failed",
        reason: "insert_exception",
      }),
    );
    return { status: "unavailable" };
  }
}

/**
 * Ends a STALE claim, only if it is still `replacing` (compare-and-set, so two recoveries can't both
 * win): `replaced` when the old order turned out to be gone, `replace_abandoned` when it is still
 * working (which lets a new edit claim it). Returns true when this call changed the row.
 */
export async function resolveStaleTradeZeroReplaceClaim(
  id: number,
  to: "replaced" | "replace_abandoned",
  db: SupabaseClient | null = createChatAdminClient(),
): Promise<boolean> {
  if (!db) return false;
  try {
    const { data, error } = await db
      .from(TABLE)
      .update({ result_status: to, result_text: "Recovered a claim left open by an interrupted change." })
      .eq("id", id)
      .eq("action", "cancel")
      .eq("result_status", "replacing")
      .select("id");
    return !error && Array.isArray(data) && data.length > 0;
  } catch {
    return false;
  }
}

/**
 * Finalizes a replace claim row (`replaced` or `replace_abandoned`) and optionally records the
 * cancel details on that same row. Never overwrites `client_order_id` so the claim index stays
 * bound to the claimed old order id. Never throws.
 */
export async function updateTradeZeroReplaceClaimLog(
  id: number,
  patch: UpdateTradeZeroReplaceClaimPatch,
  db: SupabaseClient | null = createChatAdminClient(),
  log: (line: string) => void = (line) => console.warn(line),
): Promise<"saved" | "unavailable"> {
  if (!db) {
    log(
      JSON.stringify({
        time: new Date().toISOString(),
        event: "tradezero_replace_claim_update_failed",
        reason: "db_unavailable",
      }),
    );
    return "unavailable";
  }

  try {
    const update: Record<string, unknown> = {
      result_status: patch.resultStatus,
      result_text: cleanText(patch.resultText, 500),
      http_status:
        typeof patch.httpStatus === "number" && Number.isSafeInteger(patch.httpStatus)
          ? patch.httpStatus
          : null,
    };
    if (patch.tzClientOrderId !== undefined) {
      update.tz_client_order_id = cleanText(patch.tzClientOrderId, 64);
    }
    if (patch.symbol !== undefined) update.symbol = cleanText(patch.symbol, 16);
    if (patch.side !== undefined) update.side = cleanText(patch.side, 16);
    if (patch.openClose !== undefined) update.open_close = cleanText(patch.openClose, 16);
    if (patch.orderType !== undefined) update.order_type = cleanText(patch.orderType, 32);
    if (patch.quantity !== undefined) {
      update.quantity =
        typeof patch.quantity === "number" && Number.isSafeInteger(patch.quantity) ? patch.quantity : null;
    }
    if (patch.limitPrice !== undefined) {
      update.limit_price =
        typeof patch.limitPrice === "number" && Number.isFinite(patch.limitPrice) ? patch.limitPrice : null;
    }
    if (patch.stopPrice !== undefined) {
      update.stop_price =
        typeof patch.stopPrice === "number" && Number.isFinite(patch.stopPrice) ? patch.stopPrice : null;
    }
    if (patch.timeInForce !== undefined) update.time_in_force = cleanText(patch.timeInForce, 32);
    if (patch.route !== undefined) update.route = cleanText(patch.route, 32);

    const { error } = await db.from(TABLE).update(update).eq("id", id);
    if (error) {
      log(
        JSON.stringify({
          time: new Date().toISOString(),
          event: "tradezero_replace_claim_update_failed",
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
        event: "tradezero_replace_claim_update_failed",
        reason: "update_exception",
      }),
    );
    return "unavailable";
  }
}

const defaultCleanupSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Retries a replace cleanup log update up to `maxAttempts` (default 3) times with a short
 * injectable pause whenever the write returns `"unavailable"` (or throws). If all attempts fail,
 * emits one structured warning line (`tradezero_replace_cleanup_failed`) with the row id.
 *
 * Last line of recovery: if a reserved `place` row still remains `sending` after retries fail,
 * `findUnconfirmedTradeZeroOrder` promotes any `sending` row older than 2 minutes to `unresolved`,
 * surfacing the unconfirmed-order banner so the owner can verify and clear it on the desk.
 */
export async function runTradeZeroReplaceCleanupWrite(params: {
  rowId: number;
  write: () => Promise<"saved" | "unavailable">;
  sleep?: (ms: number) => Promise<void>;
  delayMs?: number;
  maxAttempts?: number;
  log?: (line: string) => void;
}): Promise<"saved" | "unavailable"> {
  const sleep = params.sleep ?? defaultCleanupSleep;
  const delayMs = params.delayMs ?? REPLACE_CLEANUP_DELAY_MS;
  const maxAttempts = params.maxAttempts ?? REPLACE_CLEANUP_MAX_ATTEMPTS;
  const log = params.log ?? ((line) => console.warn(line));

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const result = await params.write();
      if (result === "saved") {
        return "saved";
      }
    } catch {
      // Never let a cleanup exception mask the caller's outcome or original error.
    }
    if (attempt < maxAttempts && delayMs > 0) {
      await sleep(delayMs);
    }
  }

  log(
    JSON.stringify({
      time: new Date().toISOString(),
      event: "tradezero_replace_cleanup_failed",
      rowId: params.rowId,
      attempts: maxAttempts,
    }),
  );
  return "unavailable";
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

export type FindUnconfirmedOrderResult =
  | { status: "found"; row: TradeZeroOrderLogRow; staleSending: boolean }
  | { status: "none" }
  | { status: "unavailable" };

/**
 * Returns the oldest `action='place'` row for `userId` whose `result_status` is
 * `sending`, `uncertain`, or `unresolved`. A `sending` row older than 2 minutes is promoted
 * to `unresolved` (the request died mid-way) and still blocks new placements.
 */
export async function findUnconfirmedTradeZeroOrder(
  userId: string,
  options: {
    db?: SupabaseClient | null;
    nowMs?: number;
    log?: (line: string) => void;
    quietWhenUnconfigured?: boolean;
  } = {},
): Promise<FindUnconfirmedOrderResult> {
  const db = options.db !== undefined ? options.db : createChatAdminClient();
  const log = options.log ?? ((line) => console.warn(line));
  const nowMs = options.nowMs ?? Date.now();

  if (!db) {
    if (!options.quietWhenUnconfigured) {
      log(
        JSON.stringify({
          time: new Date(nowMs).toISOString(),
          event: "tradezero_unconfirmed_lookup_failed",
          reason: "db_unavailable",
        }),
      );
    }
    return { status: "unavailable" };
  }

  try {
    const { data, error } = await db
      .from(TABLE)
      .select(LOG_SELECT_COLUMNS)
      .eq("user_id", userId)
      .eq("action", "place")
      .in("result_status", [...UNCONFIRMED_ORDER_STATUSES])
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(1);

    if (error) {
      log(
        JSON.stringify({
          time: new Date(nowMs).toISOString(),
          event: "tradezero_unconfirmed_lookup_failed",
          reason: "query_error",
        }),
      );
      return { status: "unavailable" };
    }

    const rows = Array.isArray(data) ? data : [];
    if (rows.length === 0) {
      return { status: "none" };
    }

    const row = parseLogRow(rows[0]);
    if (!row) {
      return { status: "unavailable" };
    }

    const staleSending = isStaleSendingOrder(row, nowMs);
    if (staleSending) {
      const unresolvedMsg = formatUnresolvedOrderBannerMessage(row.clientOrderId ?? row.tzClientOrderId ?? "");
      // Best-effort promotion of a stale `sending` row to `unresolved` (only if still `sending`).
      try {
        await db
          .from(TABLE)
          .update({
            result_status: "unresolved",
            result_text: unresolvedMsg,
            http_status: 0,
          })
          .eq("id", row.id)
          .eq("result_status", "sending");
      } catch {
        // Row still blocks regardless of whether the promotion write succeeded.
      }
      return {
        status: "found",
        row: { ...row, resultStatus: "unresolved", resultText: unresolvedMsg, httpStatus: 0 },
        staleSending: true,
      };
    }

    return { status: "found", row, staleSending: false };
  } catch {
    log(
      JSON.stringify({
        time: new Date(nowMs).toISOString(),
        event: "tradezero_unconfirmed_lookup_failed",
        reason: "query_exception",
      }),
    );
    return { status: "unavailable" };
  }
}

export type ReconcileOrderStatusParams = {
  userId: string;
  /** The account and paper/live the evidence came from; only that account's row is touched. */
  accountId: string;
  env: TradeZeroEnv;
  clientOrderId: string;
  orderStatus: string;
  tzClientOrderId?: string | null;
  resultText?: string | null;
  httpStatus?: number | null;
};

/**
 * Reconciles any unconfirmed (`sending` / `uncertain` / `unresolved`) `place` log row matching
 * `clientOrderId` (or `tzClientOrderId`) to TradeZero's confirmed order status. Never throws.
 */
export async function reconcileTradeZeroOrderStatus(
  params: ReconcileOrderStatusParams,
  db: SupabaseClient | null = createChatAdminClient(),
  log: (line: string) => void = (line) => console.warn(line),
): Promise<"updated" | "noop" | "unavailable"> {
  const cleanedId = cleanText(params.clientOrderId, 64);
  const cleanedStatus = cleanText(params.orderStatus, 64);
  const scopeAccount = cleanText(params.accountId, 40);
  if (!cleanedId || !cleanedStatus || !scopeAccount || (params.env !== "paper" && params.env !== "live")) return "noop";
  if ((UNCONFIRMED_ORDER_STATUSES as readonly string[]).includes(cleanedStatus.toLowerCase())) {
    return "noop";
  }

  if (!db) {
    return "unavailable";
  }

  const update: Record<string, unknown> = {
    result_status: cleanedStatus,
    http_status:
      typeof params.httpStatus === "number" && Number.isSafeInteger(params.httpStatus)
        ? params.httpStatus
        : 200,
  };
  if (params.resultText !== undefined) {
    update.result_text = cleanText(params.resultText, 500);
  }
  const cleanedTzId = cleanText(params.tzClientOrderId, 64);
  if (cleanedTzId && cleanedTzId !== cleanedId) {
    update.tz_client_order_id = cleanedTzId;
  }

  try {
    const { data, error } = await db
      .from(TABLE)
      .update(update)
      .eq("user_id", params.userId)
      .eq("action", "place")
      .eq("account_id", scopeAccount)
      .eq("env", params.env)
      .eq("client_order_id", cleanedId)
      .in("result_status", [...UNCONFIRMED_ORDER_STATUSES])
      .select("id");

    if (error) {
      log(
        JSON.stringify({
          time: new Date().toISOString(),
          event: "tradezero_order_reconcile_failed",
          reason: "update_error",
        }),
      );
      return "unavailable";
    }

    if (Array.isArray(data) && data.length > 0) {
      return "updated";
    }

    // Fallback: match by tz_client_order_id if TradeZero rewrote the ID.
    const { data: tzData, error: tzError } = await db
      .from(TABLE)
      .update(update)
      .eq("user_id", params.userId)
      .eq("action", "place")
      .eq("account_id", scopeAccount)
      .eq("env", params.env)
      .eq("tz_client_order_id", cleanedId)
      .in("result_status", [...UNCONFIRMED_ORDER_STATUSES])
      .select("id");

    if (tzError) {
      log(
        JSON.stringify({
          time: new Date().toISOString(),
          event: "tradezero_order_reconcile_failed",
          reason: "tz_update_error",
        }),
      );
      return "unavailable";
    }

    return Array.isArray(tzData) && tzData.length > 0 ? "updated" : "noop";
  } catch {
    log(
      JSON.stringify({
        time: new Date().toISOString(),
        event: "tradezero_order_reconcile_failed",
        reason: "update_exception",
      }),
    );
    return "unavailable";
  }
}

/**
 * Reconciles any unconfirmed `place` rows for `userId` whose id appears in TradeZero's
 * `/orders` response (any status). Returns the number of rows reconciled. Never throws.
 */
export async function reconcileTradeZeroOpenOrders(
  userId: string,
  foundOrders: ReadonlyArray<{ clientOrderId: string; orderStatus: string; text?: string | null }>,
  /** The account and paper/live these orders were read from. */
  scope: { accountId: string; env: TradeZeroEnv },
  db: SupabaseClient | null = createChatAdminClient(),
  log: (line: string) => void = (line) => console.warn(line),
): Promise<number> {
  if (!db || foundOrders.length === 0 || !scope?.accountId) return 0;

  const byId = new Map<string, { orderStatus: string; text?: string | null }>();
  for (const item of foundOrders) {
    const id = cleanText(item.clientOrderId, 64);
    const status = cleanText(item.orderStatus, 64);
    if (id && status) {
      byId.set(id, { orderStatus: status, text: item.text ?? null });
    }
  }
  if (byId.size === 0) return 0;

  try {
    const { data, error } = await db
      .from(TABLE)
      .select(LOG_SELECT_COLUMNS)
      .eq("user_id", userId)
      .eq("action", "place")
      .eq("account_id", scope.accountId)
      .eq("env", scope.env)
      .in("result_status", [...UNCONFIRMED_ORDER_STATUSES]);

    if (error || !Array.isArray(data) || data.length === 0) {
      return 0;
    }

    let reconciled = 0;
    for (const rawRow of data) {
      const row = parseLogRow(rawRow);
      if (!row) continue;
      const match =
        (row.clientOrderId ? byId.get(row.clientOrderId) : undefined) ??
        (row.tzClientOrderId ? byId.get(row.tzClientOrderId) : undefined);
      if (!match) continue;
      const targetId = row.clientOrderId ?? row.tzClientOrderId;
      if (!targetId) continue;
      const res = await reconcileTradeZeroOrderStatus(
        {
          userId,
          accountId: scope.accountId,
          env: scope.env,
          clientOrderId: targetId,
          orderStatus: match.orderStatus,
          resultText: match.text ?? null,
          httpStatus: 200,
        },
        db,
        log,
      );
      if (res === "updated") reconciled += 1;
    }
    return reconciled;
  } catch {
    log(
      JSON.stringify({
        time: new Date().toISOString(),
        event: "tradezero_open_orders_reconcile_failed",
        reason: "exception",
      }),
    );
    return 0;
  }
}

export type ClearUnconfirmedOrderResult =
  | { status: "cleared"; row: TradeZeroOrderLogRow }
  | { status: "not_unconfirmed" }
  | { status: "unavailable" };

/**
 * Sets `result_status = 'cleared_by_user'` on a user's `place` log row ONLY if its current
 * status is still `sending`, `uncertain`, or `unresolved`. Emits a structured log line on clear.
 */
export async function clearUnconfirmedTradeZeroOrder(
  params: {
    userId: string;
    clientOrderId: string;
    accountId?: string | null;
  },
  db: SupabaseClient | null = createChatAdminClient(),
  log: (line: string) => void = (line) => console.warn(line),
): Promise<ClearUnconfirmedOrderResult> {
  const cleanedId = cleanText(params.clientOrderId, 64);
  if (!cleanedId) return { status: "not_unconfirmed" };
  // Only clear an order logged for this exact account (never another account's order).
  const accountFilter = cleanText(params.accountId ?? null, 40);
  if (!accountFilter) return { status: "not_unconfirmed" };

  if (!db) {
    log(
      JSON.stringify({
        time: new Date().toISOString(),
        event: "tradezero_order_clear_failed",
        reason: "db_unavailable",
      }),
    );
    return { status: "unavailable" };
  }

  const patch = {
    result_status: "cleared_by_user",
    result_text: "Cleared by user after checking TradeZero",
  };

  try {
    const { data, error } = await db
      .from(TABLE)
      .update(patch)
      .eq("user_id", params.userId)
      .eq("action", "place")
      .eq("client_order_id", cleanedId)
      .eq("account_id", accountFilter)
      .in("result_status", [...UNCONFIRMED_ORDER_STATUSES])
      .select(LOG_SELECT_COLUMNS);

    if (error) {
      log(
        JSON.stringify({
          time: new Date().toISOString(),
          event: "tradezero_order_clear_failed",
          reason: "update_error",
        }),
      );
      return { status: "unavailable" };
    }

    let clearedRaw: unknown = Array.isArray(data) && data.length > 0 ? data[0] : null;
    if (!clearedRaw) {
      const { data: tzData, error: tzError } = await db
        .from(TABLE)
        .update(patch)
        .eq("user_id", params.userId)
        .eq("action", "place")
        .eq("tz_client_order_id", cleanedId)
        .eq("account_id", accountFilter)
        .in("result_status", [...UNCONFIRMED_ORDER_STATUSES])
        .select(LOG_SELECT_COLUMNS);

      if (tzError) {
        log(
          JSON.stringify({
            time: new Date().toISOString(),
            event: "tradezero_order_clear_failed",
            reason: "tz_update_error",
          }),
        );
        return { status: "unavailable" };
      }
      clearedRaw = Array.isArray(tzData) && tzData.length > 0 ? tzData[0] : null;
    }

    if (!clearedRaw) {
      return { status: "not_unconfirmed" };
    }

    const parsed = parseLogRow(clearedRaw);
    if (!parsed) {
      return { status: "unavailable" };
    }

    log(
      JSON.stringify({
        time: new Date().toISOString(),
        event: "tradezero_unconfirmed_order_cleared",
        accountId: params.accountId ?? parsed.accountId,
        clientOrderId: parsed.clientOrderId ?? cleanedId,
      }),
    );
    return { status: "cleared", row: parsed };
  } catch {
    log(
      JSON.stringify({
        time: new Date().toISOString(),
        event: "tradezero_order_clear_failed",
        reason: "update_exception",
      }),
    );
    return { status: "unavailable" };
  }
}

/**
 * Reads the user's logged `place` row for an order id (or TradeZero's rewritten id). Used to look an
 * order up on the account it was actually sent for, never an account the browser names.
 */
export async function findTradeZeroPlaceLogRow(
  userId: string,
  clientOrderId: string,
  db: SupabaseClient | null = createChatAdminClient(),
): Promise<{ status: "found"; row: TradeZeroOrderLogRow } | { status: "none" } | { status: "unavailable" }> {
  const cleanedId = cleanText(clientOrderId, 64);
  if (!cleanedId) return { status: "none" };
  if (!db) return { status: "unavailable" };
  try {
    for (const col of ["client_order_id", "tz_client_order_id"]) {
      const { data, error } = await db
        .from(TABLE)
        .select(LOG_SELECT_COLUMNS)
        .eq("user_id", userId)
        .eq("action", "place")
        .eq(col, cleanedId)
        .order("created_at", { ascending: false })
        .limit(1);
      if (error) return { status: "unavailable" };
      const row = Array.isArray(data) && data.length > 0 ? parseLogRow(data[0]) : null;
      if (row) return { status: "found", row };
    }
    return { status: "none" };
  } catch {
    return { status: "unavailable" };
  }
}

const APP_PLACED_ID_RE = /^[A-Za-z0-9-]{1,64}$/;
/** At most this many open-order ids are looked up at once (the rest show a dash). */
const APP_PLACED_MAX_IDS = 200;

/**
 * Which of these TradeZero order ids this app placed for this member on this account (a `place`
 * row in their own order log, by our id or by the id TradeZero gave back). The desk uses it to
 * label an order "You"; anything not found here was placed somewhere else and shows a dash.
 * One read, by the member's own user id. Returns an empty set when the log can't be read.
 */
export async function findTradeZeroAppPlacedOrderIds(
  userId: string,
  scope: { accountId: string; env: TradeZeroEnv },
  orderIds: ReadonlyArray<string>,
  db: SupabaseClient | null = createChatAdminClient(),
): Promise<Set<string>> {
  const found = new Set<string>();
  const ids = [...new Set(orderIds.filter((id) => typeof id === "string" && APP_PLACED_ID_RE.test(id)))].slice(0, APP_PLACED_MAX_IDS);
  if (!db || ids.length === 0 || !scope?.accountId) return found;
  try {
    const list = ids.join(",");
    const { data, error } = await db
      .from(TABLE)
      .select("client_order_id, tz_client_order_id")
      .eq("user_id", userId)
      .eq("action", "place")
      .eq("account_id", scope.accountId)
      .eq("env", scope.env)
      .or(`client_order_id.in.(${list}),tz_client_order_id.in.(${list})`)
      .limit(APP_PLACED_MAX_IDS * 2);
    if (error || !Array.isArray(data)) return found;
    const wanted = new Set(ids);
    for (const row of data as Array<Record<string, unknown>>) {
      for (const value of [row.client_order_id, row.tz_client_order_id]) {
        if (typeof value === "string" && wanted.has(value)) found.add(value);
      }
    }
    return found;
  } catch {
    return found;
  }
}
