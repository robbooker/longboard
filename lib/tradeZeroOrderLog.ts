// #613 Audit log for TradeZero place / cancel / cancel-all attempts (service role only).
// Never stores tokens or sealed blobs. If the table is missing or DB write fails, logs one
// secret-free warning line and returns "unavailable" so trading continues unaffected.
import type { SupabaseClient } from "@supabase/supabase-js";
import { createChatAdminClient } from "@/lib/chatAdmin";
import type { TradeZeroEnv } from "@/lib/tradeZeroConnect";

const TABLE = "chat_tradezero_order_log";

export type TradeZeroOrderLogAction = "place" | "cancel" | "cancel_all";

export type TradeZeroOrderLogEntry = {
  userId: string;
  env: TradeZeroEnv;
  accountId?: string | null;
  action: TradeZeroOrderLogAction;
  clientOrderId?: string | null;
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

function cleanText(value: string | null | undefined, max = 500): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max);
  return cleaned.length > 0 ? cleaned : null;
}

/** Writes one audit row for a TradeZero order/cancel attempt. Never throws or blocks trading. */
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
