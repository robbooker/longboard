// Service-role data layer for TradeZero short locate quote/accept logs, atomic DB-clock
// cooldown/quote reservation, quote ownership lookups, and single-accept reservation.
// Never stores tokens or sealed blobs. Fails closed when the table or RPC is unavailable.
import type { SupabaseClient } from "@supabase/supabase-js";
import { createChatAdminClient } from "@/lib/chatAdmin";

const TABLE = "chat_tradezero_locate_log";
const RESERVE_QUOTE_RPC = "chat_tradezero_locate_reserve_quote";

export type TradeZeroLocateLogAction = "quote" | "accept" | "cancel";

export type TradeZeroLocateLogRow = {
  id: number;
  userId: string;
  accountId: string;
  generation: string;
  action: TradeZeroLocateLogAction;
  quoteReqId: string;
  acceptReqId: string | null;
  symbol: string | null;
  quantity: number | null;
  shownPrice: number | null;
  locateType: number | null;
  resultStatus: string | null;
  resultText: string | null;
  httpStatus: number | null;
  createdAt: string | null;
  updatedAt: string | null;
};

export type ReserveLocateQuoteEntry = {
  userId: string;
  accountId: string;
  generation: string;
  quoteReqId: string;
  symbol: string;
  quantity: number;
};

export type ReserveLocateQuoteResult =
  | { status: "reserved"; id: number }
  | { status: "cooldown"; reason: "too_fast" | "symbol_cooldown"; waitSeconds: number }
  | { status: "unavailable" };

export type FindLocateQuoteResult =
  | { status: "found"; row: TradeZeroLocateLogRow }
  | { status: "none" }
  | { status: "unavailable" };

export type ReserveLocateCancelEntry = {
  userId: string;
  accountId: string;
  generation: string;
  quoteReqId: string;
  symbol: string | null;
  quantity: number | null;
  resultText?: string | null;
};

/**
 * `reserved`: this decline holds (or already held, `repeat: true`) the quote's single decision slot.
 * `accept_attempted`: an accept attempt holds the slot, so the decline must NOT be sent.
 * `in_progress`: an earlier decline for this quote is still being sent.
 */
export type ReserveLocateCancelResult =
  | { status: "reserved"; id: number; repeat: boolean }
  | { status: "accept_attempted"; acceptStatus: string | null }
  | { status: "in_progress" }
  | { status: "unavailable" };

export type ReserveLocateAcceptEntry = {
  userId: string;
  accountId: string;
  generation: string;
  quoteReqId: string;
  acceptReqId: string;
  symbol: string | null;
  quantity: number | null;
  shownPrice: number;
  locateType?: number | null;
  resultText?: string | null;
};

export type ReserveLocateAcceptResult =
  | { status: "reserved"; id: number }
  | { status: "already_attempted" }
  | { status: "already_declined" }
  | { status: "unavailable" };

export type UpdateLocateLogPatch = {
  resultStatus: string;
  resultText?: string | null;
  httpStatus?: number | null;
  locateType?: number | null;
};

export type ReleaseLocateAcceptPatch = {
  resultText?: string | null;
  httpStatus?: number | null;
};

export type TradeZeroLocateLogStore = {
  reserveQuote: (entry: ReserveLocateQuoteEntry) => Promise<ReserveLocateQuoteResult>;
  findQuote: (params: { userId: string; accountId: string; quoteReqId: string }) => Promise<FindLocateQuoteResult>;
  reserveAccept: (entry: ReserveLocateAcceptEntry) => Promise<ReserveLocateAcceptResult>;
  releaseAccept: (id: number, patch?: ReleaseLocateAcceptPatch) => Promise<"saved" | "unavailable">;
  reserveCancel: (entry: ReserveLocateCancelEntry) => Promise<ReserveLocateCancelResult>;
  updateLog: (id: number, patch: UpdateLocateLogPatch) => Promise<"saved" | "unavailable">;
};

const SELECT_COLUMNS =
  "id, user_id, account_id, generation, action, quote_req_id, accept_req_id, symbol, quantity, shown_price, locate_type, result_status, result_text, http_status, created_at, updated_at";

function cleanText(value: string | null | undefined, max = 500): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max);
  return cleaned.length > 0 ? cleaned : null;
}

function optionalNum(value: unknown): number | null {
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : NaN;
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

function parseLogRow(raw: unknown): TradeZeroLocateLogRow | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = optionalNum(r.id);
  const userId = typeof r.user_id === "string" ? r.user_id : "";
  const accountId = typeof r.account_id === "string" ? r.account_id : "";
  const generation = typeof r.generation === "string" ? r.generation : "";
  const action = r.action === "quote" || r.action === "accept" || r.action === "cancel" ? r.action : null;
  const quoteReqId = typeof r.quote_req_id === "string" ? r.quote_req_id : "";
  if (id === null || !userId || !accountId || !generation || !action || !quoteReqId) return null;
  return {
    id,
    userId,
    accountId,
    generation,
    action,
    quoteReqId,
    acceptReqId: typeof r.accept_req_id === "string" ? r.accept_req_id : null,
    symbol: typeof r.symbol === "string" ? r.symbol : null,
    quantity: optionalNum(r.quantity),
    shownPrice: optionalNum(r.shown_price),
    locateType: optionalNum(r.locate_type),
    resultStatus: typeof r.result_status === "string" ? r.result_status : null,
    resultText: typeof r.result_text === "string" ? r.result_text : null,
    httpStatus: optionalNum(r.http_status),
    createdAt: typeof r.created_at === "string" ? r.created_at : null,
    updatedAt: typeof r.updated_at === "string" ? r.updated_at : null,
  };
}

/**
 * Atomically enforces DB-clock cooldowns (1s per user, 30s per symbol) under a per-user advisory
 * lock and inserts the `action='quote'` row with `result_status='sending'`. Fails closed if unavailable.
 */
export async function reserveTradeZeroLocateQuote(
  entry: ReserveLocateQuoteEntry,
  db: SupabaseClient | null = createChatAdminClient(),
  log: (line: string) => void = (line) => console.warn(line),
): Promise<ReserveLocateQuoteResult> {
  if (!db) {
    log(
      JSON.stringify({
        time: new Date().toISOString(),
        event: "tradezero_locate_quote_reserve_failed",
        reason: "db_unavailable",
      }),
    );
    return { status: "unavailable" };
  }

  try {
    const { data, error } = await db.rpc(RESERVE_QUOTE_RPC, {
      p_user_id: entry.userId,
      p_account_id: cleanText(entry.accountId, 40),
      p_generation: cleanText(entry.generation, 64),
      p_symbol: cleanText(entry.symbol, 16),
      p_quantity: Number.isSafeInteger(entry.quantity) ? entry.quantity : null,
      p_quote_req_id: cleanText(entry.quoteReqId, 64),
    });

    if (error || !data || typeof data !== "object" || Array.isArray(data)) {
      log(
        JSON.stringify({
          time: new Date().toISOString(),
          event: "tradezero_locate_quote_reserve_failed",
          reason: error ? "rpc_error" : "invalid_rpc_reply",
        }),
      );
      return { status: "unavailable" };
    }

    const obj = data as Record<string, unknown>;
    if (obj.ok === true) {
      const id = optionalNum(obj.id);
      if (id !== null) return { status: "reserved", id };
      // If a DB deployment returned `{ ok: true }` without id, look up the inserted row id.
      const found = await findTradeZeroLocateQuote(
        { userId: entry.userId, accountId: entry.accountId, quoteReqId: entry.quoteReqId },
        db,
        log,
      );
      if (found.status === "found") return { status: "reserved", id: found.row.id };
      return { status: "unavailable" };
    }

    if (obj.ok === false && (obj.reason === "too_fast" || obj.reason === "symbol_cooldown")) {
      const rawWait = optionalNum(obj.wait_seconds);
      const waitSeconds = rawWait !== null && rawWait >= 1 ? Math.ceil(rawWait) : 1;
      return {
        status: "cooldown",
        reason: obj.reason,
        waitSeconds,
      };
    }

    log(
      JSON.stringify({
        time: new Date().toISOString(),
        event: "tradezero_locate_quote_reserve_failed",
        reason: "unexpected_rpc_payload",
      }),
    );
    return { status: "unavailable" };
  } catch {
    log(
      JSON.stringify({
        time: new Date().toISOString(),
        event: "tradezero_locate_quote_reserve_failed",
        reason: "rpc_exception",
      }),
    );
    return { status: "unavailable" };
  }
}

/** Finds a member's own `action='quote'` row for `(userId, accountId, quoteReqId)`. */
export async function findTradeZeroLocateQuote(
  params: { userId: string; accountId: string; quoteReqId: string },
  db: SupabaseClient | null = createChatAdminClient(),
  log: (line: string) => void = (line) => console.warn(line),
): Promise<FindLocateQuoteResult> {
  const cleanedAccount = cleanText(params.accountId, 40);
  const cleanedQuoteId = cleanText(params.quoteReqId, 64);
  if (!cleanedAccount || !cleanedQuoteId) return { status: "none" };
  if (!db) {
    log(
      JSON.stringify({
        time: new Date().toISOString(),
        event: "tradezero_locate_quote_find_failed",
        reason: "db_unavailable",
      }),
    );
    return { status: "unavailable" };
  }

  try {
    const { data, error } = await db
      .from(TABLE)
      .select(SELECT_COLUMNS)
      .eq("user_id", params.userId)
      .eq("account_id", cleanedAccount)
      .eq("action", "quote")
      .eq("quote_req_id", cleanedQuoteId)
      .maybeSingle();

    if (error) {
      log(
        JSON.stringify({
          time: new Date().toISOString(),
          event: "tradezero_locate_quote_find_failed",
          reason: "query_error",
        }),
      );
      return { status: "unavailable" };
    }
    if (!data) return { status: "none" };
    const parsed = parseLogRow(data);
    return parsed ? { status: "found", row: parsed } : { status: "unavailable" };
  } catch {
    log(
      JSON.stringify({
        time: new Date().toISOString(),
        event: "tradezero_locate_quote_find_failed",
        reason: "query_exception",
      }),
    );
    return { status: "unavailable" };
  }
}

/**
 * Reads the row that currently holds the single "decision" slot for `(userId, quoteReqId)`:
 * an `accept` or `cancel` row whose `result_status` is not `not_sent`. The database allows at most
 * one such row (unique index `chat_tradezero_locate_log_decision_uidx`). Used only AFTER an insert
 * was refused by that index, to say which kind of row refused it; it never decides whether to send.
 */
async function readLocateDecisionHolder(
  db: SupabaseClient,
  params: { userId: string; quoteReqId: string | null },
): Promise<{ status: "found"; row: TradeZeroLocateLogRow } | { status: "none" } | { status: "unavailable" }> {
  if (!params.quoteReqId) return { status: "none" };
  try {
    const { data, error } = await db
      .from(TABLE)
      .select(SELECT_COLUMNS)
      .eq("user_id", params.userId)
      .eq("quote_req_id", params.quoteReqId)
      .in("action", ["accept", "cancel"]);
    if (error) return { status: "unavailable" };
    const rows = Array.isArray(data) ? data : [];
    let cancelHolder: TradeZeroLocateLogRow | null = null;
    for (const raw of rows) {
      const parsed = parseLogRow(raw);
      if (!parsed) continue;
      if ((parsed.resultStatus ?? "") === "not_sent") continue;
      // An accept row always wins the report: a decline must never be sent once one exists.
      if (parsed.action === "accept") return { status: "found", row: parsed };
      if (parsed.action === "cancel" && !cancelHolder) cancelHolder = parsed;
    }
    return cancelHolder ? { status: "found", row: cancelHolder } : { status: "none" };
  } catch {
    return { status: "unavailable" };
  }
}

/**
 * Reserves the quote's single decision slot for a decline BEFORE calling TradeZero, by inserting an
 * `action='cancel'` row. The unique index `chat_tradezero_locate_log_decision_uidx` on
 * `(user_id, quote_req_id)` covers accept AND cancel rows (not `not_sent`), so the database itself
 * refuses the insert when an accept attempt is reserved for the quote, and refuses an accept
 * reservation once a decline row exists. No check-then-act in JS.
 *
 * When the insert is refused:
 *  - an accept row holds the slot -> `accept_attempted` (never send the decline);
 *  - an earlier decline still being sent holds it -> `in_progress`;
 *  - an earlier finished decline holds it -> `reserved` with `repeat: true` (declining again is harmless;
 *    the slot stays held by that row, so the caller must never release it as `not_sent`).
 * Fails closed (`"unavailable"`) if the table cannot be written or read.
 */
export async function reserveTradeZeroLocateCancel(
  entry: ReserveLocateCancelEntry,
  db: SupabaseClient | null = createChatAdminClient(),
  log: (line: string) => void = (line) => console.warn(line),
): Promise<ReserveLocateCancelResult> {
  const fail = (reason: string): ReserveLocateCancelResult => {
    log(
      JSON.stringify({
        time: new Date().toISOString(),
        event: "tradezero_locate_cancel_reserve_failed",
        reason,
      }),
    );
    return { status: "unavailable" };
  };
  if (!db) return fail("db_unavailable");

  const quoteReqId = cleanText(entry.quoteReqId, 64);
  try {
    // Two tries: the holder can be released as not_sent between the refused insert and the read.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const nowIso = new Date().toISOString();
      const { data, error } = await db
        .from(TABLE)
        .insert({
          user_id: entry.userId,
          account_id: cleanText(entry.accountId, 40),
          generation: cleanText(entry.generation, 64),
          action: "cancel",
          quote_req_id: quoteReqId,
          accept_req_id: null,
          symbol: cleanText(entry.symbol, 16),
          quantity:
            typeof entry.quantity === "number" && Number.isSafeInteger(entry.quantity) ? entry.quantity : null,
          shown_price: null,
          locate_type: null,
          result_status: "sending",
          result_text: cleanText(entry.resultText, 500),
          http_status: null,
          updated_at: nowIso,
        })
        .select("id")
        .single();

      if (!error && data) {
        const id = optionalNum((data as Record<string, unknown>).id);
        if (id !== null) return { status: "reserved", id, repeat: false };
        return fail("insert_no_id");
      }
      if (!error || !isUniqueViolation(error)) return fail("insert_error");

      const holder = await readLocateDecisionHolder(db, { userId: entry.userId, quoteReqId });
      if (holder.status === "unavailable") return fail("holder_read_error");
      if (holder.status === "none") continue;
      if (holder.row.action === "accept") {
        return { status: "accept_attempted", acceptStatus: holder.row.resultStatus };
      }
      if ((holder.row.resultStatus ?? "") === "sending") return { status: "in_progress" };
      return { status: "reserved", id: holder.row.id, repeat: true };
    }
    return fail("holder_not_found");
  } catch {
    return fail("insert_exception");
  }
}

/**
 * Reserves the single allowed `action='accept'` attempt for `(user_id, quote_req_id)` BEFORE
 * calling TradeZero. Unique violation on the base quote id returns `{ status: "already_attempted" }`,
 * or `{ status: "already_declined" }` when the row that refused it is a decline (`action='cancel'`):
 * either way the accept is never sent.
 * Fails closed (`"unavailable"`) if the table cannot be written.
 */
export async function reserveTradeZeroLocateAccept(
  entry: ReserveLocateAcceptEntry,
  db: SupabaseClient | null = createChatAdminClient(),
  log: (line: string) => void = (line) => console.warn(line),
): Promise<ReserveLocateAcceptResult> {
  if (!db) {
    log(
      JSON.stringify({
        time: new Date().toISOString(),
        event: "tradezero_locate_accept_reserve_failed",
        reason: "db_unavailable",
      }),
    );
    return { status: "unavailable" };
  }

  try {
    const nowIso = new Date().toISOString();
    const { data, error } = await db
      .from(TABLE)
      .insert({
        user_id: entry.userId,
        account_id: cleanText(entry.accountId, 40),
        generation: cleanText(entry.generation, 64),
        action: "accept",
        quote_req_id: cleanText(entry.quoteReqId, 64),
        accept_req_id: cleanText(entry.acceptReqId, 64),
        symbol: cleanText(entry.symbol, 16),
        quantity:
          typeof entry.quantity === "number" && Number.isSafeInteger(entry.quantity) ? entry.quantity : null,
        shown_price: Number.isFinite(entry.shownPrice) ? entry.shownPrice : null,
        locate_type:
          typeof entry.locateType === "number" && Number.isSafeInteger(entry.locateType)
            ? entry.locateType
            : null,
        result_status: "sending",
        result_text: cleanText(entry.resultText, 500),
        http_status: null,
        updated_at: nowIso,
      })
      .select("id")
      .single();

    if (!error && data) {
      const id = optionalNum((data as Record<string, unknown>).id);
      if (id !== null) return { status: "reserved", id };
    }

    if (error && isUniqueViolation(error)) {
      // The database already refused this accept. This read only picks the wording.
      const holder = await readLocateDecisionHolder(db, {
        userId: entry.userId,
        quoteReqId: cleanText(entry.quoteReqId, 64),
      });
      if (holder.status === "found" && holder.row.action === "cancel") {
        return { status: "already_declined" };
      }
      return { status: "already_attempted" };
    }

    log(
      JSON.stringify({
        time: new Date().toISOString(),
        event: "tradezero_locate_accept_reserve_failed",
        reason: "insert_error",
      }),
    );
    return { status: "unavailable" };
  } catch {
    log(
      JSON.stringify({
        time: new Date().toISOString(),
        event: "tradezero_locate_accept_reserve_failed",
        reason: "insert_exception",
      }),
    );
    return { status: "unavailable" };
  }
}

/**
 * Releases a reserved accept row when the failure happened provably before reaching TradeZero
 * (`result_status = 'not_sent'`), freeing the partial unique indexes so the same quote id can be
 * attempted (or declined) again while the offer is still live.
 */
export async function releaseTradeZeroLocateAccept(
  id: number,
  patch: ReleaseLocateAcceptPatch = {},
  db: SupabaseClient | null = createChatAdminClient(),
  log: (line: string) => void = (line) => console.warn(line),
): Promise<"saved" | "unavailable"> {
  return updateTradeZeroLocateLog(
    id,
    {
      resultStatus: "not_sent",
      resultText: patch.resultText ?? "Not sent. Try again.",
      httpStatus: patch.httpStatus ?? null,
    },
    db,
    log,
  );
}

/** Updates a previously written quote or accept log row. Never throws. */
export async function updateTradeZeroLocateLog(
  id: number,
  patch: UpdateLocateLogPatch,
  db: SupabaseClient | null = createChatAdminClient(),
  log: (line: string) => void = (line) => console.warn(line),
): Promise<"saved" | "unavailable"> {
  if (!db) {
    log(
      JSON.stringify({
        time: new Date().toISOString(),
        event: "tradezero_locate_log_update_failed",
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
      updated_at: new Date().toISOString(),
    };
    if (patch.locateType !== undefined) {
      update.locate_type =
        typeof patch.locateType === "number" && Number.isSafeInteger(patch.locateType)
          ? patch.locateType
          : null;
    }
    const { error } = await db.from(TABLE).update(update).eq("id", id);
    if (error) {
      log(
        JSON.stringify({
          time: new Date().toISOString(),
          event: "tradezero_locate_log_update_failed",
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
        event: "tradezero_locate_log_update_failed",
        reason: "update_exception",
      }),
    );
    return "unavailable";
  }
}

export const defaultTradeZeroLocateLogStore: TradeZeroLocateLogStore = {
  reserveQuote: (entry) => reserveTradeZeroLocateQuote(entry),
  findQuote: (params) => findTradeZeroLocateQuote(params),
  reserveAccept: (entry) => reserveTradeZeroLocateAccept(entry),
  releaseAccept: (id, patch) => releaseTradeZeroLocateAccept(id, patch),
  reserveCancel: (entry) => reserveTradeZeroLocateCancel(entry),
  updateLog: (id, patch) => updateTradeZeroLocateLog(id, patch),
};
