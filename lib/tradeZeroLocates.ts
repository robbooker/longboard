// Short-locate domain logic, validation, offer mapping, atomic DB-backed cooldowns,
// coalesced history polling with eviction, and quote/accept/inventory orchestration.
// All TradeZero calls go through the typed helpers in lib/tradeZeroRelay.ts.
import { randomBytes } from "node:crypto";
import type { LocateType } from "@/lib/chatGainersBorrow";
import type { TradeZeroRelayConfig } from "@/lib/tradeZeroConnect";
import {
  defaultTradeZeroLocateLogStore,
  type TradeZeroLocateLogStore,
  type UpdateLocateLogPatch,
} from "@/lib/tradeZeroLocateLog";
import { mapTradeZeroAccount } from "@/lib/tradeZeroMapper";
import { TRADEZERO_SYMBOL_RE } from "@/lib/tradeZeroOrders";
import {
  acceptTradeZeroLocateOffer,
  cancelTradeZeroLocateOffer,
  readTradeZeroAccountDetail,
  readTradeZeroEasyToBorrow,
  readTradeZeroLocateHistory,
  readTradeZeroLocateInventory,
  requestTradeZeroLocateQuote,
  type RelayCallOptions,
  type RelayLocateReadResult,
  type RelayLocateTradeResult,
} from "@/lib/tradeZeroRelay";
import type { TradeZeroConnection } from "@/lib/tradeZeroStore";
import {
  ACCOUNT_MISMATCH_MESSAGE,
  verifyConnectionBinding,
  type SealTracker,
} from "@/lib/tradeZeroTradeServer";

export const LOCATE_MIN_QUANTITY = 100;
export const LOCATE_QUANTITY_STEP = 100;
export const LOCATE_QUOTE_REQ_ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
export const LOCATE_ACCEPT_REQ_ID_RE = /^[A-Za-z0-9_-]{1,40}(?:\.SU)?$/;
export const STRICT_DECIMAL_PRICE_RE = /^\d+(?:\.\d+)?$/;

export const LOCATE_HISTORY_COALESCE_MS = 750;
export const LOCATE_HISTORY_EVICT_MS = 10_000;
export const LOCATE_SIBLING_GRACE_MS = 6_000;

export const LOCATE_CONFIRM_INTERVAL_MS = 1_000;
export const LOCATE_CONFIRM_BUDGET_MS = 8_000;

export const LIVE_ACCOUNT_REQUIRED_MESSAGE = "Locates work only on a live TradeZero account.";
export const LOCATE_LOG_UNAVAILABLE_MESSAGE = "Can't record locate requests right now — try again.";
export const LOCATE_NOT_SENT_MESSAGE = "Not sent. Try again.";
export const LOCATE_NOT_CONFIRMED_MESSAGE =
  "We could not confirm this locate. Check your TradeZero account before you quote again.";
export const LOCATE_ALREADY_ATTEMPTED_MESSAGE = "This locate offer has already been attempted.";
export const LOCATE_CANCEL_ALREADY_ACCEPTED_MESSAGE =
  "This locate was already accepted. Declining did not undo it.";
export const LOCATE_CANCEL_FAILED_MESSAGE =
  "Could not decline. The offer expires by itself in 30 seconds.";
export const LOCATE_ALREADY_DECLINED_MESSAGE =
  "You declined this offer, so it was not accepted. Request a new quote if you still want it.";
export const LOCATE_CANCEL_ACCEPT_ATTEMPTED_MESSAGE =
  "Not declined. Accept was already pressed for this offer.";
export const LOCATE_CANCEL_IN_PROGRESS_MESSAGE = "This offer is already being declined.";
export const LOCATE_CANCEL_REFUSED_MESSAGE =
  "Could not decline. You can still accept, or the offer expires by itself in 30 seconds.";
export const LOCATE_CANCEL_UNCONFIRMED_MESSAGE =
  "Could not confirm the decline. The offer expires by itself in 30 seconds.";
export const LOCATE_CANCEL_LOG_UNAVAILABLE_MESSAGE = "Can't record locate cancel right now. Try again.";

export type LocateRowStatus =
  | "pending"
  | "offered"
  | "rejected"
  | "expired"
  | "filled"
  | "canceled"
  | "unknown";

export type LocateKind = LocateType | "unknown";

export type LocateOfferRow = {
  id: string;
  kind: LocateKind;
  rawLocateType: number | string | null;
  status: LocateRowStatus;
  rawStatus: number | string | null;
  pricePerShare: number | null;
  totalCost: number | null;
  quantity: number | null;
  text: string | null;
};

export type LocateQuoteOverallState =
  | "pending"
  | "offered"
  | "filled"
  | "rejected"
  | "expired"
  | "canceled"
  | "unknown";

export type MappedLocateOffers = {
  state: LocateQuoteOverallState;
  keepPolling: boolean;
  hasPendingSibling: boolean;
  offers: LocateOfferRow[];
};

export type LocateInventoryRow = {
  symbol: string;
  available: number;
  sold: number;
  toBeSold: number;
  unavailable: number;
  locateType: LocateKind;
  rawLocateType: number | string | null;
};

export type LocateOrchestrationDeps = {
  config?: TradeZeroRelayConfig;
  relayOptions?: RelayCallOptions;
  logStore?: TradeZeroLocateLogStore;
  readAccountDetail?: typeof readTradeZeroAccountDetail;
  readEasyToBorrow?: typeof readTradeZeroEasyToBorrow;
  readHistory?: typeof readTradeZeroLocateHistory;
  readInventory?: typeof readTradeZeroLocateInventory;
  requestQuote?: typeof requestTradeZeroLocateQuote;
  acceptOffer?: typeof acceptTradeZeroLocateOffer;
  cancelOffer?: typeof cancelTradeZeroLocateOffer;
  generateId?: () => string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  confirmIntervalMs?: number;
  confirmBudgetMs?: number;
  confirmMaxAttempts?: number;
  historyCoalesceMs?: number;
  historyEvictMs?: number;
  siblingGraceMs?: number;
};

type BoundConnection = TradeZeroConnection & { accountId: string };

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// Pure helpers: ID generation, validation, decimal math, history/inventory mapping
// ---------------------------------------------------------------------------

/** Generates a random server-side base quoteReqID matching `^[A-Za-z0-9_-]{1,40}$` (no dot). */
export function generateQuoteReqId(): string {
  return `rbl-${randomBytes(18).toString("base64url")}`;
}

export function validateLocateSymbol(
  raw: unknown,
): { ok: true; symbol: string } | { ok: false; code: "invalid_symbol"; message: string } {
  if (typeof raw !== "string") {
    return { ok: false, code: "invalid_symbol", message: "Symbol is required." };
  }
  const symbol = raw.trim().toUpperCase();
  if (!TRADEZERO_SYMBOL_RE.test(symbol) || symbol === "." || symbol === "..") {
    return {
      ok: false,
      code: "invalid_symbol",
      message: "Symbol must be 1–12 characters (letters, numbers, ., _, -).",
    };
  }
  return { ok: true, symbol };
}

export function validateLocateQuantity(
  raw: unknown,
): { ok: true; quantity: number } | { ok: false; code: "invalid_quantity"; message: string } {
  if (
    typeof raw !== "number" ||
    !Number.isSafeInteger(raw) ||
    raw < LOCATE_MIN_QUANTITY ||
    raw % LOCATE_QUANTITY_STEP !== 0
  ) {
    return {
      ok: false,
      code: "invalid_quantity",
      message: "Locate quantity must be a whole number of at least 100 in multiples of 100.",
    };
  }
  return { ok: true, quantity: raw };
}

export function validateLocateQuoteInput(raw: {
  symbol: unknown;
  quantity: unknown;
}):
  | { ok: true; symbol: string; quantity: number }
  | { ok: false; code: "invalid_symbol" | "invalid_quantity"; message: string } {
  const sym = validateLocateSymbol(raw.symbol);
  if (!sym.ok) return sym;
  const qty = validateLocateQuantity(raw.quantity);
  if (!qty.ok) return qty;
  return { ok: true, symbol: sym.symbol, quantity: qty.quantity };
}

/**
 * Validates `accept()` inputs. `shownPrice` must match a strict decimal pattern (`^\d+(?:\.\d+)?$`)
 * — rejecting hex (`0x10`), exponent notation (`1e-2`), signs, NaN/Infinity, and non-positive values.
 */
export function validateLocateAcceptInput(raw: {
  quoteReqId: unknown;
  acceptId: unknown;
  shownPrice: unknown;
}):
  | { ok: true; quoteReqId: string; acceptId: string; shownPrice: number; shownPriceDecimal: string }
  | { ok: false; code: string; message: string } {
  if (typeof raw.quoteReqId !== "string" || !LOCATE_QUOTE_REQ_ID_RE.test(raw.quoteReqId)) {
    return {
      ok: false,
      code: "invalid_quote_req_id",
      message: "Invalid quoteReqId.",
    };
  }
  if (
    typeof raw.acceptId !== "string" ||
    !LOCATE_ACCEPT_REQ_ID_RE.test(raw.acceptId) ||
    (raw.acceptId !== raw.quoteReqId && raw.acceptId !== `${raw.quoteReqId}.SU`)
  ) {
    return {
      ok: false,
      code: "invalid_accept_id",
      message: "acceptId must match quoteReqId or quoteReqId.SU.",
    };
  }

  let decimalStr: string | null = null;
  if (typeof raw.shownPrice === "string") {
    const trimmed = raw.shownPrice.trim();
    if (STRICT_DECIMAL_PRICE_RE.test(trimmed)) {
      decimalStr = trimmed;
    }
  } else if (typeof raw.shownPrice === "number" && Number.isFinite(raw.shownPrice)) {
    const asStr = Object.is(raw.shownPrice, -0) ? "0" : String(raw.shownPrice);
    if (STRICT_DECIMAL_PRICE_RE.test(asStr)) {
      decimalStr = asStr;
    }
  }

  if (decimalStr === null) {
    return {
      ok: false,
      code: "invalid_shown_price",
      message: "shownPrice must be a positive decimal number.",
    };
  }
  const price = Number(decimalStr);
  if (!Number.isFinite(price) || price <= 0) {
    return {
      ok: false,
      code: "invalid_shown_price",
      message: "shownPrice must be a positive decimal number.",
    };
  }
  return {
    ok: true,
    quoteReqId: raw.quoteReqId,
    acceptId: raw.acceptId,
    shownPrice: price,
    shownPriceDecimal: decimalStr,
  };
}

/** Validates `cancel()` inputs: requires a valid base `quoteReqId` matching `LOCATE_QUOTE_REQ_ID_RE`. */
export function validateLocateCancelInput(raw: {
  quoteReqId: unknown;
}): { ok: true; quoteReqId: string } | { ok: false; code: "invalid_quote_req_id"; message: string } {
  if (typeof raw.quoteReqId !== "string" || !LOCATE_QUOTE_REQ_ID_RE.test(raw.quoteReqId)) {
    return {
      ok: false,
      code: "invalid_quote_req_id",
      message: "Invalid quoteReqId.",
    };
  }
  return { ok: true, quoteReqId: raw.quoteReqId };
}

/**
 * Expands a finite number or decimal string into a canonical exact decimal string
 * (e.g. `0.0350` -> `"0.035"`, `1e-5` -> `"0.00001"`, `12.00` -> `"12"`).
 * Returns `null` for non-numeric / non-finite / malformed values.
 */
export function normalizeDecimalString(value: number | string): string | null {
  let raw: string;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    raw = Object.is(value, -0) ? "0" : value.toString();
  } else if (typeof value === "string") {
    raw = value.trim();
    if (!raw) return null;
  } else {
    return null;
  }

  const m = /^([+-])?(\d+(?:\.\d+)?|\.\d+)(?:[eE]([+-]?\d+))?$/.exec(raw);
  if (!m) return null;
  const negative = m[1] === "-";
  const mantissa = m[2];
  const exp = m[3] ? Number.parseInt(m[3], 10) : 0;
  if (!Number.isSafeInteger(exp) || Math.abs(exp) > 100) return null;

  const dotIdx = mantissa.indexOf(".");
  const digits = dotIdx === -1 ? mantissa : mantissa.slice(0, dotIdx) + mantissa.slice(dotIdx + 1);
  const fracLen = dotIdx === -1 ? 0 : mantissa.length - dotIdx - 1;
  const decimalPos = digits.length - fracLen + exp;

  let intPart: string;
  let fracPart: string;
  if (decimalPos <= 0) {
    intPart = "0";
    fracPart = "0".repeat(-decimalPos) + digits;
  } else if (decimalPos >= digits.length) {
    intPart = digits + "0".repeat(decimalPos - digits.length);
    fracPart = "";
  } else {
    intPart = digits.slice(0, decimalPos);
    fracPart = digits.slice(decimalPos);
  }

  intPart = intPart.replace(/^0+(?=\d)/, "") || "0";
  fracPart = fracPart.replace(/0+$/, "");
  if (intPart === "0" && fracPart === "") return "0";
  return `${negative ? "-" : ""}${intPart}${fracPart ? `.${fracPart}` : ""}`;
}

/** Exact decimal equality (avoids binary floating-point rounding drift). */
export function decimalsEqual(a: number | string, b: number | string): boolean {
  const na = normalizeDecimalString(a);
  const nb = normalizeDecimalString(b);
  return na !== null && nb !== null && na === nb;
}

/** Exact decimal multiplication of per-share price by integer share quantity. */
export function computeLocateTotalCost(pricePerShare: number, quantity: number): number | null {
  if (!Number.isFinite(pricePerShare) || pricePerShare <= 0) return null;
  if (!Number.isSafeInteger(quantity) || quantity <= 0) return null;
  const norm = normalizeDecimalString(pricePerShare);
  if (!norm || norm.startsWith("-")) return null;
  const dotIdx = norm.indexOf(".");
  const scale = dotIdx === -1 ? 0 : norm.length - dotIdx - 1;
  const unscaled = BigInt(dotIdx === -1 ? norm : norm.slice(0, dotIdx) + norm.slice(dotIdx + 1));
  const product = unscaled * BigInt(quantity);
  const digits = product.toString();
  let decimalStr: string;
  if (scale === 0) {
    decimalStr = digits;
  } else if (digits.length <= scale) {
    decimalStr = `0.${"0".repeat(scale - digits.length)}${digits}`;
  } else {
    decimalStr = `${digits.slice(0, digits.length - scale)}.${digits.slice(digits.length - scale)}`;
  }
  const num = Number(decimalStr);
  return Number.isFinite(num) ? num : null;
}

function sanitizeRowText(raw: unknown, maxLen = 500): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/[<>]/g, "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned ? cleaned.slice(0, maxLen) : null;
}

function parseIntCode(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value)) return value;
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
    const n = Number(value.trim());
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}

function parseOptionalNumber(value: unknown): number | null {
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value.trim())
        : NaN;
  return Number.isFinite(n) ? n : null;
}

function parseLocateStatus(raw: unknown): { status: LocateRowStatus; rawStatus: number | string | null } {
  const code = parseIntCode(raw);
  if (code !== null) {
    switch (code) {
      case 50:
        return { status: "filled", rawStatus: code };
      case 52:
        return { status: "canceled", rawStatus: code };
      case 54:
        return { status: "pending", rawStatus: code };
      case 56:
        return { status: "rejected", rawStatus: code };
      case 65:
        return { status: "offered", rawStatus: code };
      case 67:
        return { status: "expired", rawStatus: code };
      default:
        return { status: "unknown", rawStatus: code };
    }
  }
  if (typeof raw === "string" && raw.trim()) {
    const trimmed = raw.trim();
    const key = trimmed.toLowerCase().replace(/[^a-z]/g, "");
    if (key === "filled") return { status: "filled", rawStatus: trimmed };
    if (key === "canceled" || key === "cancelled") return { status: "canceled", rawStatus: trimmed };
    if (key === "pending") return { status: "pending", rawStatus: trimmed };
    if (key === "rejected") return { status: "rejected", rawStatus: trimmed };
    if (key === "offered") return { status: "offered", rawStatus: trimmed };
    if (key === "expired") return { status: "expired", rawStatus: trimmed };
    return { status: "unknown", rawStatus: trimmed };
  }
  return { status: "unknown", rawStatus: null };
}

function parseLocateKind(raw: unknown): { kind: LocateKind; rawLocateType: number | string | null } {
  const code = parseIntCode(raw);
  if (code !== null) {
    if (code === 1 || code === 2) return { kind: "Locate", rawLocateType: code };
    if (code === 3) return { kind: "PreBorrow", rawLocateType: code };
    if (code === 4) return { kind: "SingleUse", rawLocateType: code };
    return { kind: "unknown", rawLocateType: code };
  }
  if (typeof raw === "string" && raw.trim()) {
    const trimmed = raw.trim();
    const key = trimmed.toLowerCase().replace(/[^a-z]/g, "");
    if (key === "locate") return { kind: "Locate", rawLocateType: trimmed };
    if (key === "preborrow") return { kind: "PreBorrow", rawLocateType: trimmed };
    if (key === "singleuse") return { kind: "SingleUse", rawLocateType: trimmed };
    return { kind: "unknown", rawLocateType: trimmed };
  }
  return { kind: "unknown", rawLocateType: null };
}

function extractHistoryRows(raw: unknown): Array<Record<string, unknown>> {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object"
      ? Array.isArray((raw as Record<string, unknown>).locateHistory)
        ? ((raw as Record<string, unknown>).locateHistory as unknown[])
        : Array.isArray((raw as Record<string, unknown>).history)
          ? ((raw as Record<string, unknown>).history as unknown[])
          : Array.isArray((raw as Record<string, unknown>).locates)
            ? ((raw as Record<string, unknown>).locates as unknown[])
            : []
      : [];
  return list.filter((row): row is Record<string, unknown> => Boolean(row && typeof row === "object" && !Array.isArray(row)));
}

function extractRowText(row: Record<string, unknown>): string | null {
  for (const key of [
    "text",
    "Text",
    "message",
    "Message",
    "reason",
    "Reason",
    "error",
    "Error",
    "errorMessage",
    "ErrorMessage",
    "statusText",
    "comment",
    "notes",
  ]) {
    const clean = sanitizeRowText(row[key]);
    if (clean) return clean;
  }
  return null;
}

function extractRowTimestampMs(row: Record<string, unknown>): number | null {
  for (const key of [
    "updatedAt",
    "lastUpdated",
    "updatedDate",
    "modifiedAt",
    "timestamp",
    "time",
    "transactTime",
    "offerTime",
    "locateTime",
    "createdAt",
    "createdDate",
    "date",
  ]) {
    const v = row[key];
    if (typeof v === "number" && Number.isFinite(v) && v > 0) {
      return v >= 1e11 ? v : v * 1000;
    }
    if (typeof v === "string" && v.trim()) {
      const ms = Date.parse(v.trim());
      if (Number.isFinite(ms)) return ms;
    }
  }
  return null;
}

export type MapLocateHistoryOptions = {
  fallbackQuantity?: number | null;
  quoteCreatedAtMs?: number | null;
  nowMs?: number;
  siblingGraceMs?: number;
};

/**
 * Filters TradeZero locate history rows to one base `quoteReqId` (matching `baseId` or `${baseId}.SU`),
 * deduplicating multiple rows for the same id by choosing the most recent row (by TradeZero's
 * timestamp field when present, otherwise last in the list). Unknown codes are never guessed.
 *
 * A lone Rejected or Expired row keeps `keepPolling: true` while fewer than `siblingGraceMs` (~6s)
 * have elapsed since `quoteCreatedAtMs`, because a `.SU` sibling can still appear.
 */
export function mapLocateHistoryForQuote(
  rawHistory: unknown,
  baseQuoteReqId: string,
  options?: number | null | MapLocateHistoryOptions,
): MappedLocateOffers {
  const opts: MapLocateHistoryOptions =
    typeof options === "number" || options === null || options === undefined
      ? { fallbackQuantity: options ?? null }
      : options;
  const fallbackQuantity = opts.fallbackQuantity ?? null;
  const quoteCreatedAtMs = opts.quoteCreatedAtMs ?? null;
  const nowMs = opts.nowMs ?? Date.now();
  const siblingGraceMs = opts.siblingGraceMs ?? LOCATE_SIBLING_GRACE_MS;

  const suId = `${baseQuoteReqId}.SU`;
  const latestById = new Map<string, { row: Record<string, unknown>; tsMs: number | null; idx: number }>();

  const allRows = extractHistoryRows(rawHistory);
  for (let idx = 0; idx < allRows.length; idx += 1) {
    const row = allRows[idx];
    const id =
      typeof row.quoteReqID === "string"
        ? row.quoteReqID.trim()
        : typeof row.quoteReqId === "string"
          ? row.quoteReqId.trim()
          : "";
    if (id !== baseQuoteReqId && id !== suId) continue;

    const tsMs = extractRowTimestampMs(row);
    const prev = latestById.get(id);
    if (!prev) {
      latestById.set(id, { row, tsMs, idx });
    } else if (tsMs !== null && prev.tsMs !== null) {
      if (tsMs >= prev.tsMs) {
        latestById.set(id, { row, tsMs, idx });
      }
    } else if (tsMs !== null && prev.tsMs === null) {
      latestById.set(id, { row, tsMs, idx });
    } else if (tsMs === null && prev.tsMs === null) {
      // No timestamp fields: last row in the list wins.
      latestById.set(id, { row, tsMs, idx });
    }
  }

  const offers: LocateOfferRow[] = Array.from(latestById.entries()).map(([id, { row }]) => {
    const { status, rawStatus } = parseLocateStatus(row.locateStatus ?? row.status);
    const { kind, rawLocateType } = parseLocateKind(row.locateType ?? row.type);
    const rawPrice = parseOptionalNumber(row.locatePrice ?? row.price);
    const pricePerShare = rawPrice !== null && rawPrice > 0 ? rawPrice : null;
    const rawQty = parseOptionalNumber(row.quantity ?? row.locateQuantity ?? row.shares);
    const quantity =
      rawQty !== null && Number.isSafeInteger(rawQty) && rawQty > 0
        ? rawQty
        : fallbackQuantity !== null && Number.isSafeInteger(fallbackQuantity) && fallbackQuantity > 0
          ? fallbackQuantity
          : null;
    const totalCost =
      pricePerShare !== null && quantity !== null ? computeLocateTotalCost(pricePerShare, quantity) : null;
    const text = extractRowText(row);

    return {
      id,
      kind,
      rawLocateType,
      status,
      rawStatus,
      pricePerShare,
      totalCost,
      quantity,
      text,
    };
  });

  const hasPendingSibling = offers.some((r) => r.status === "pending");

  if (offers.length === 0) {
    return { state: "pending", keepPolling: true, hasPendingSibling: false, offers };
  }
  if (offers.some((r) => r.status === "filled")) {
    return { state: "filled", keepPolling: false, hasPendingSibling, offers };
  }
  if (offers.some((r) => r.status === "offered")) {
    return { state: "offered", keepPolling: true, hasPendingSibling, offers };
  }
  if (hasPendingSibling) {
    return { state: "pending", keepPolling: true, hasPendingSibling: true, offers };
  }
  if (offers.some((r) => r.status === "unknown")) {
    return { state: "unknown", keepPolling: true, hasPendingSibling: false, offers };
  }

  // A lone Rejected or Expired row must keep polling until a sibling appears or ~6s pass since quote.
  const withinSiblingGrace =
    offers.length === 1 &&
    quoteCreatedAtMs !== null &&
    Number.isFinite(quoteCreatedAtMs) &&
    nowMs - quoteCreatedAtMs < siblingGraceMs;

  if (offers.some((r) => r.status === "expired")) {
    return { state: "expired", keepPolling: withinSiblingGrace, hasPendingSibling: false, offers };
  }
  if (offers.some((r) => r.status === "rejected")) {
    return { state: "rejected", keepPolling: withinSiblingGrace, hasPendingSibling: false, offers };
  }
  if (offers.every((r) => r.status === "canceled")) {
    return { state: "canceled", keepPolling: false, hasPendingSibling: false, offers };
  }
  return { state: "unknown", keepPolling: true, hasPendingSibling: false, offers };
}

/** Parses TradeZero locate inventory rows faithfully (no invented fields). */
export function parseTradeZeroLocateInventory(raw: unknown): LocateInventoryRow[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object"
      ? Array.isArray((raw as Record<string, unknown>).inventory)
        ? ((raw as Record<string, unknown>).inventory as unknown[])
        : Array.isArray((raw as Record<string, unknown>).locates)
          ? ((raw as Record<string, unknown>).locates as unknown[])
          : []
      : [];

  const out: LocateInventoryRow[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    const sym = typeof row.symbol === "string" ? row.symbol.trim().toUpperCase() : "";
    if (!sym) continue;
    const { kind, rawLocateType } = parseLocateKind(row.locateType);
    out.push({
      symbol: sym,
      available: parseOptionalNumber(row.available) ?? 0,
      sold: parseOptionalNumber(row.sold) ?? 0,
      toBeSold: parseOptionalNumber(row.toBeSold) ?? 0,
      unavailable: parseOptionalNumber(row.unavailable) ?? 0,
      locateType: kind,
      rawLocateType,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Per-(user, generation, account) history read coalescer + active-accept coordination + eviction
// ---------------------------------------------------------------------------

type InflightHistoryEntry = {
  seq: number;
  startedAt: number;
  promise: Promise<RelayLocateReadResult>;
};

type RecentHistoryEntry = {
  seq: number;
  startedAt: number;
  finishedAt: number;
  res: Extract<RelayLocateReadResult, { ok: true }>;
};

const historyInflight = new Map<string, InflightHistoryEntry>();
const historyRecent = new Map<string, RecentHistoryEntry>();
const activeAccepts = new Map<string, number>();
let historySeqCounter = 0;

function nextHistorySeq(): number {
  historySeqCounter += 1;
  return historySeqCounter;
}

function historyKey(userId: string, generation: string, accountId: string): string {
  return `${userId}\0${generation}\0${accountId}`;
}

function evictStaleHistoryEntries(nowMs: number, evictMs = LOCATE_HISTORY_EVICT_MS): void {
  for (const [key, entry] of historyRecent.entries()) {
    if (nowMs - entry.finishedAt >= evictMs || nowMs < entry.finishedAt) {
      historyRecent.delete(key);
    }
  }
}

/** Returns the current number of cached history entries (for housekeeping tests). */
export function locateHistoryCacheSize(): number {
  return historyRecent.size;
}

/** Clears cached / in-flight locate history reads and active accept trackers (for tests / reconnect). */
export function clearLocateHistoryCache(userId?: string): void {
  if (!userId) {
    historyInflight.clear();
    historyRecent.clear();
    activeAccepts.clear();
    return;
  }
  const prefix = `${userId}\0`;
  for (const key of Array.from(historyInflight.keys())) {
    if (key.startsWith(prefix)) historyInflight.delete(key);
  }
  for (const key of Array.from(historyRecent.keys())) {
    if (key.startsWith(prefix)) historyRecent.delete(key);
  }
  for (const key of Array.from(activeAccepts.keys())) {
    if (key.startsWith(prefix)) activeAccepts.delete(key);
  }
}

function beginActiveAccept(key: string): void {
  activeAccepts.set(key, (activeAccepts.get(key) ?? 0) + 1);
}

function endActiveAccept(key: string): void {
  const next = (activeAccepts.get(key) ?? 0) - 1;
  if (next <= 0) activeAccepts.delete(key);
  else activeAccepts.set(key, next);
}

async function readCoalescedLocateHistory(params: {
  connection: BoundConnection;
  sealTracker: SealTracker;
  deps: LocateOrchestrationDeps;
  /** Minimum monotonic sequence number required to reuse a cached or in-flight read (strict `>`). */
  afterSeq?: number;
  /** Minimum `startedAt` timestamp required to reuse a cached or in-flight read. */
  minStartedAtMs?: number;
  /** True for `offers()` polls: while an accept is active/confirming, reuse the shared read. */
  forOffers?: boolean;
  sealOutcome: string;
}): Promise<RelayLocateReadResult> {
  const { connection, sealTracker, deps, afterSeq, minStartedAtMs, forOffers = false, sealOutcome } = params;
  const now = deps.now ?? Date.now;
  const nowMs = now();
  const windowMs = deps.historyCoalesceMs ?? LOCATE_HISTORY_COALESCE_MS;
  const evictMs = deps.historyEvictMs ?? LOCATE_HISTORY_EVICT_MS;
  const readHistory = deps.readHistory ?? readTradeZeroLocateHistory;
  const relayOptions = deps.relayOptions ?? (deps.config ? { config: deps.config } : {});
  const key = historyKey(connection.userId, connection.generation, connection.accountId);

  evictStaleHistoryEntries(nowMs, evictMs);

  const acceptActive = (activeAccepts.get(key) ?? 0) > 0;
  const inflight = historyInflight.get(key);
  const cached = historyRecent.get(key);

  if (forOffers && acceptActive) {
    // While an accept is in flight or confirming for this user/account, offers() MUST reuse the
    // shared read rather than issuing its own TradeZero history call.
    if (inflight) return inflight.promise;
    if (cached) return cached.res;
  }

  const meetsFreshness = (entry: { seq: number; startedAt: number }) => {
    if (afterSeq !== undefined && entry.seq <= afterSeq) return false;
    if (minStartedAtMs !== undefined && entry.startedAt < minStartedAtMs) return false;
    return true;
  };

  if (cached && meetsFreshness(cached) && nowMs >= cached.finishedAt && nowMs - cached.finishedAt < windowMs) {
    return cached.res;
  }
  if (inflight && meetsFreshness(inflight)) {
    return inflight.promise;
  }

  const seq = nextHistorySeq();
  const startedAt = now();
  const promise = (async (): Promise<RelayLocateReadResult> => {
    const res = await readHistory(
      { sealed: sealTracker.currentSealed(), accountId: connection.accountId },
      relayOptions,
    );
    await sealTracker.persistFromResult(res, sealOutcome);
    if (res.ok) {
      const prev = historyRecent.get(key);
      if (!prev || seq >= prev.seq) {
        historyRecent.set(key, { seq, startedAt, finishedAt: now(), res });
      }
    } else if (res.reconnect) {
      historyRecent.delete(key);
    }
    return res;
  })();

  const prevInflight = historyInflight.get(key);
  if (!prevInflight || seq >= prevInflight.seq) {
    historyInflight.set(key, { seq, startedAt, promise });
  }

  try {
    return await promise;
  } finally {
    if (historyInflight.get(key)?.promise === promise) {
      historyInflight.delete(key);
    }
  }
}

// ---------------------------------------------------------------------------
// Outcome classification helpers
// ---------------------------------------------------------------------------

export type LocateFailureOutcome = "not_sent" | "rejected" | "not_confirmed";

function isRelayNotSent(res: Extract<RelayLocateTradeResult, { ok: false }>): boolean {
  if ("uncertain" in res && res.uncertain) return false;
  if ("reconnect" in res && res.reconnect) return true;
  if ("liveTradingOff" in res && res.liveTradingOff) return true;
  // Relay 401 refresh path (refreshed token, did NOT resend POST)
  if (res.status === 401) return true;
  // Relay 503 retry (e.g. token refresh 503) or local relay config/seal errors before TradeZero
  if (res.retry && res.status !== 429) return true;
  if (
    res.error === "relay_not_configured" ||
    res.error === "invalid_sealed_token" ||
    res.error === "tradezero_unavailable"
  ) {
    return true;
  }
  return false;
}

function mapReadFailureStatus(res: Extract<RelayLocateReadResult, { ok: false; reconnect: false }>): number {
  if (res.rateLimited || res.status === 429) return 429;
  if (res.status === 400) return 400;
  if (res.status === 403) return 403;
  if (res.status === 404) return 404;
  if (res.status === 409) return 409;
  if (res.status === 422) return 422;
  return res.retry ? 503 : 502;
}

function mapTradeFailureStatus(res: Extract<RelayLocateTradeResult, { ok: false }>): number {
  if ("reconnect" in res && res.reconnect) return 401;
  if ("liveTradingOff" in res && res.liveTradingOff) return 403;
  if (res.status === 400) return 400;
  if (res.status === 401) return 401;
  if (res.status === 403) return 403;
  if (res.status === 404) return 404;
  if (res.status === 409) return 409;
  if (res.status === 422) return 422;
  if (res.status === 429) return 429;
  if (res.status === 200) return 409;
  return "retry" in res && res.retry ? 503 : 502;
}

// ---------------------------------------------------------------------------
// Orchestration: quote(), offers(), accept(), inventory()
// ---------------------------------------------------------------------------

export type LocateQuoteResult =
  | { ok: true; httpStatus: 200; kind: "etb"; symbol: string }
  | {
      ok: true;
      httpStatus: 200;
      kind: "quoted";
      quoteReqId: string;
      symbol: string;
      quantity: number;
      uncertain?: true;
      outcome?: "uncertain";
    }
  | {
      ok: false;
      httpStatus: number;
      outcome: "not_sent" | "rejected";
      error: string;
      message: string;
      retryAfterSeconds?: number;
      reconnect?: true;
      liveTradingOff?: true;
      rateLimited?: true;
    };

export type LocateOffersResult =
  | {
      ok: true;
      httpStatus: 200;
      quoteReqId: string;
      symbol: string | null;
      quantity: number | null;
      state: LocateQuoteOverallState;
      keepPolling: boolean;
      hasPendingSibling: boolean;
      offers: LocateOfferRow[];
      inventory?: LocateInventoryRow[];
    }
  | {
      ok: false;
      httpStatus: number;
      error: string;
      message: string;
      reconnect?: true;
      rateLimited?: true;
    };

export type LocateAcceptResult =
  | {
      ok: true;
      httpStatus: 200;
      status: "accepted";
      quoteReqId: string;
      acceptId: string;
      offer: LocateOfferRow;
    }
  | {
      ok: false;
      httpStatus: 409;
      outcome: "not_sent";
      error: "price_changed";
      priceChanged: true;
      pricePerShare: number | null;
      message: string;
    }
  | {
      ok: false;
      httpStatus: 409;
      outcome: "not_sent";
      error: "quantity_changed";
      quantityChanged: true;
      quantity: number | null;
      message: string;
    }
  | {
      ok: false;
      httpStatus: number;
      outcome: LocateFailureOutcome;
      error: string;
      message: string;
      offerStatus?: LocateRowStatus | "not_found";
      rawStatus?: number | string | null;
      reconnect?: true;
      liveTradingOff?: true;
      rateLimited?: true;
    };

export type LocateCancelResult =
  | {
      ok: true;
      httpStatus: 200;
      status: "canceled" | "expired" | "rejected";
      quoteReqId: string;
      offers: LocateOfferRow[];
    }
  | {
      ok: false;
      httpStatus: number;
      outcome: LocateFailureOutcome | "already_accepted";
      error: string;
      message: string;
      /**
       * True when no decline of this quote holds the decision slot after this request, so Accept can
       * still be sent. False when a decline may have reached TradeZero (Accept would be refused).
       */
      canAccept?: boolean;
      offerStatus?: LocateRowStatus;
      offers?: LocateOfferRow[];
      reconnect?: true;
      liveTradingOff?: true;
      rateLimited?: true;
    };

export type LocateInventoryResult =
  | {
      ok: true;
      httpStatus: 200;
      inventory: LocateInventoryRow[];
      totalLocateCosts: number | null;
    }
  | {
      ok: false;
      httpStatus: number;
      error: string;
      message: string;
      reconnect?: true;
      rateLimited?: true;
    };

/**
 * Runs the short-locate quote flow:
 * binding check -> validation -> atomic DB-clock reserveQuote (BEFORE any TradeZero call)
 * -> live accountType check -> easy-to-borrow check -> send quote once via relay.
 */
export async function quoteTradeZeroLocate(params: {
  connection: BoundConnection;
  claimedAccountId: string | null | undefined;
  claimedGeneration: string | null | undefined;
  symbol: unknown;
  quantity: unknown;
  sealTracker: SealTracker;
  deps?: LocateOrchestrationDeps;
}): Promise<LocateQuoteResult> {
  const { connection, sealTracker } = params;
  const deps = params.deps ?? {};
  const logStore = deps.logStore ?? defaultTradeZeroLocateLogStore;
  const relayOptions = deps.relayOptions ?? (deps.config ? { config: deps.config } : {});
  const readAccountDetail = deps.readAccountDetail ?? readTradeZeroAccountDetail;
  const readEasyToBorrow = deps.readEasyToBorrow ?? readTradeZeroEasyToBorrow;
  const requestQuote = deps.requestQuote ?? requestTradeZeroLocateQuote;
  const generateId = deps.generateId ?? generateQuoteReqId;

  const binding = verifyConnectionBinding(connection, {
    accountId: params.claimedAccountId,
    generation: params.claimedGeneration,
  });
  if (!binding.ok) {
    return { ok: false, httpStatus: 409, outcome: "not_sent", error: binding.code, message: binding.message };
  }

  const valid = validateLocateQuoteInput({ symbol: params.symbol, quantity: params.quantity });
  if (!valid.ok) {
    return { ok: false, httpStatus: 400, outcome: "not_sent", error: valid.code, message: valid.message };
  }
  const { symbol, quantity } = valid;

  // Atomic DB-clock cooldown check + quote row reservation BEFORE any TradeZero call.
  const quoteReqId = generateId();
  const reserved = await logStore.reserveQuote({
    userId: connection.userId,
    accountId: connection.accountId,
    generation: connection.generation,
    symbol,
    quantity,
    quoteReqId,
  });
  if (reserved.status === "unavailable") {
    return {
      ok: false,
      httpStatus: 503,
      outcome: "not_sent",
      error: "locate_log_unavailable",
      message: LOCATE_LOG_UNAVAILABLE_MESSAGE,
    };
  }
  if (reserved.status === "cooldown") {
    const msg =
      reserved.reason === "symbol_cooldown"
        ? `Wait ${reserved.waitSeconds}s before quoting ${symbol} again.`
        : `Wait ${reserved.waitSeconds}s before requesting another locate quote.`;
    return {
      ok: false,
      httpStatus: 429,
      outcome: "not_sent",
      rateLimited: true,
      error: reserved.reason,
      retryAfterSeconds: reserved.waitSeconds,
      message: msg,
    };
  }
  const logRowId = reserved.id;

  // Live-account check from TradeZero's own accountType (never from sign-in env).
  // If unreadable / transient error, do NOT block: let TradeZero decide.
  const acctRes = await readAccountDetail(
    { sealed: sealTracker.currentSealed(), accountId: connection.accountId },
    relayOptions,
  );
  await sealTracker.persistFromResult(acctRes, "locate_quote_account_seal_save");
  if (!acctRes.ok && acctRes.reconnect) {
    await sealTracker.markReconnect(acctRes, "locate_quote_account_reconnect");
    await logStore.updateLog(logRowId, {
      resultStatus: "not_sent",
      resultText: LOCATE_NOT_SENT_MESSAGE,
      httpStatus: 401,
    });
    return {
      ok: false,
      httpStatus: 401,
      outcome: "not_sent",
      reconnect: true,
      error: "reconnect_required",
      message: LOCATE_NOT_SENT_MESSAGE,
    };
  }
  if (acctRes.ok) {
    const mappedAccount = mapTradeZeroAccount(acctRes.data, null, connection.accountId);
    if (mappedAccount.accountType === "Paper") {
      await logStore.updateLog(logRowId, {
        resultStatus: "live_account_required",
        resultText: LIVE_ACCOUNT_REQUIRED_MESSAGE,
        httpStatus: 400,
      });
      return {
        ok: false,
        httpStatus: 400,
        outcome: "not_sent",
        error: "live_account_required",
        message: LIVE_ACCOUNT_REQUIRED_MESSAGE,
      };
    }
  }

  // Easy-to-borrow check first; if ETB, mark the reserved row 'etb' and do not send a quote.
  const etbRes = await readEasyToBorrow(
    { sealed: sealTracker.currentSealed(), accountId: connection.accountId, symbol },
    relayOptions,
  );
  await sealTracker.persistFromResult(etbRes, "locate_quote_etb_seal_save");
  if (!etbRes.ok) {
    if (etbRes.reconnect) {
      await sealTracker.markReconnect(etbRes, "locate_quote_etb_reconnect");
      await logStore.updateLog(logRowId, {
        resultStatus: "not_sent",
        resultText: LOCATE_NOT_SENT_MESSAGE,
        httpStatus: 401,
      });
      return {
        ok: false,
        httpStatus: 401,
        outcome: "not_sent",
        reconnect: true,
        error: "reconnect_required",
        message: LOCATE_NOT_SENT_MESSAGE,
      };
    }
    const status = mapReadFailureStatus(etbRes);
    const is429 = status === 429;
    await logStore.updateLog(logRowId, {
      resultStatus: "not_sent",
      resultText: LOCATE_NOT_SENT_MESSAGE,
      httpStatus: status,
    });
    return {
      ok: false,
      httpStatus: status,
      outcome: "not_sent",
      ...(is429 ? { rateLimited: true as const } : {}),
      error: etbRes.error,
      message: LOCATE_NOT_SENT_MESSAGE,
    };
  }
  if (
    etbRes.data &&
    typeof etbRes.data === "object" &&
    (etbRes.data as Record<string, unknown>).isEasyToBorrow === true
  ) {
    await logStore.updateLog(logRowId, { resultStatus: "etb", resultText: "Easy to borrow", httpStatus: 200 });
    return { ok: true, httpStatus: 200, kind: "etb", symbol };
  }

  // Send quote ONCE via relay.
  const quoteRes = await requestQuote(
    {
      sealed: sealTracker.currentSealed(),
      accountId: connection.accountId,
      symbol,
      quantity,
      quoteReqID: quoteReqId,
    },
    relayOptions,
  );
  await sealTracker.persistFromResult(quoteRes, "locate_quote_send_seal_save");

  if (quoteRes.ok) {
    await logStore.updateLog(logRowId, {
      resultStatus: "quoted",
      httpStatus: quoteRes.status,
    });
    return { ok: true, httpStatus: 200, kind: "quoted", quoteReqId, symbol, quantity };
  }

  if (quoteRes.uncertain) {
    await logStore.updateLog(logRowId, {
      resultStatus: "uncertain",
      resultText: "Locate quote outcome uncertain; poll history to check.",
      httpStatus: 0,
    });
    return {
      ok: true,
      httpStatus: 200,
      kind: "quoted",
      quoteReqId,
      symbol,
      quantity,
      uncertain: true,
      outcome: "uncertain",
    };
  }

  if (isRelayNotSent(quoteRes)) {
    const httpStatus = mapTradeFailureStatus(quoteRes);
    if ("reconnect" in quoteRes && quoteRes.reconnect) {
      await sealTracker.markReconnect(quoteRes, "locate_quote_send_reconnect");
    }
    await logStore.updateLog(logRowId, {
      resultStatus: "not_sent",
      resultText: LOCATE_NOT_SENT_MESSAGE,
      httpStatus,
    });
    return {
      ok: false,
      httpStatus,
      outcome: "not_sent",
      ...("reconnect" in quoteRes && quoteRes.reconnect ? { reconnect: true as const } : {}),
      ...("liveTradingOff" in quoteRes && quoteRes.liveTradingOff ? { liveTradingOff: true as const } : {}),
      error:
        "reconnect" in quoteRes && quoteRes.reconnect
          ? "reconnect_required"
          : "liveTradingOff" in quoteRes && quoteRes.liveTradingOff
            ? "live_trading_off"
            : quoteRes.error || "not_sent",
      message: LOCATE_NOT_SENT_MESSAGE,
    };
  }

  const httpStatus = mapTradeFailureStatus(quoteRes);
  const is429 = httpStatus === 429;
  const message =
    quoteRes.text ||
    (is429
      ? "Rate limited by TradeZero. Wait a moment and try again."
      : "TradeZero declined the locate quote request.");

  await logStore.updateLog(logRowId, {
    resultStatus: quoteRes.error || "rejected",
    resultText: message,
    httpStatus: quoteRes.status ?? httpStatus,
  });

  return {
    ok: false,
    httpStatus,
    outcome: "rejected",
    ...(is429 ? { rateLimited: true as const } : {}),
    error: is429 ? "rate_limited" : quoteRes.error || "rejected",
    message,
  };
}

/**
 * Reads coalesced locate history (+ optional inventory) for a member's own base `quoteReqId`.
 * While an accept is active/confirming for the same user/account, reuses the shared history read.
 */
export async function pollTradeZeroLocateOffers(params: {
  connection: BoundConnection;
  claimedAccountId: string | null | undefined;
  claimedGeneration: string | null | undefined;
  quoteReqId: unknown;
  includeInventory?: boolean;
  sealTracker: SealTracker;
  deps?: LocateOrchestrationDeps;
}): Promise<LocateOffersResult> {
  const { connection, sealTracker } = params;
  const deps = params.deps ?? {};
  const logStore = deps.logStore ?? defaultTradeZeroLocateLogStore;
  const relayOptions = deps.relayOptions ?? (deps.config ? { config: deps.config } : {});
  const readInventory = deps.readInventory ?? readTradeZeroLocateInventory;
  const now = deps.now ?? Date.now;

  const binding = verifyConnectionBinding(connection, {
    accountId: params.claimedAccountId,
    generation: params.claimedGeneration,
  });
  if (!binding.ok) {
    return { ok: false, httpStatus: 409, error: binding.code, message: binding.message };
  }

  if (typeof params.quoteReqId !== "string" || !LOCATE_QUOTE_REQ_ID_RE.test(params.quoteReqId)) {
    return { ok: false, httpStatus: 400, error: "invalid_quote_req_id", message: "Invalid quoteReqId." };
  }
  const quoteReqId = params.quoteReqId;

  const owned = await logStore.findQuote({
    userId: connection.userId,
    accountId: connection.accountId,
    quoteReqId,
  });
  if (owned.status === "unavailable") {
    return {
      ok: false,
      httpStatus: 503,
      error: "locate_log_unavailable",
      message: LOCATE_LOG_UNAVAILABLE_MESSAGE,
    };
  }
  if (owned.status === "none") {
    return {
      ok: false,
      httpStatus: 404,
      error: "quote_not_found",
      message: "Locate quote not found for this account.",
    };
  }

  const histRes = await readCoalescedLocateHistory({
    connection,
    sealTracker,
    deps,
    forOffers: true,
    sealOutcome: "locate_offers_history_seal_save",
  });
  if (!histRes.ok) {
    if (histRes.reconnect) {
      await sealTracker.markReconnect(histRes, "locate_offers_history_reconnect");
      return {
        ok: false,
        httpStatus: 401,
        reconnect: true,
        error: "reconnect_required",
        message: "TradeZero session expired. Reconnect your account and try again.",
      };
    }
    const status = mapReadFailureStatus(histRes);
    const is429 = status === 429;
    return {
      ok: false,
      httpStatus: status,
      ...(is429 ? { rateLimited: true as const } : {}),
      error: histRes.error,
      message:
        histRes.text ||
        (is429
          ? "Rate limited by TradeZero. Wait a moment and try again."
          : "Couldn't read locate offers from TradeZero."),
    };
  }

  const parsedCreatedAt = owned.row.createdAt ? Date.parse(owned.row.createdAt) : NaN;
  const quoteCreatedAtMs = Number.isFinite(parsedCreatedAt) ? parsedCreatedAt : null;

  const mapped = mapLocateHistoryForQuote(histRes.data, quoteReqId, {
    fallbackQuantity: owned.row.quantity,
    quoteCreatedAtMs,
    nowMs: now(),
    siblingGraceMs: deps.siblingGraceMs ?? LOCATE_SIBLING_GRACE_MS,
  });

  let inventory: LocateInventoryRow[] | undefined;
  if (params.includeInventory) {
    const invRes = await readInventory(
      { sealed: sealTracker.currentSealed(), accountId: connection.accountId },
      relayOptions,
    );
    await sealTracker.persistFromResult(invRes, "locate_offers_inventory_seal_save");
    if (!invRes.ok && invRes.reconnect) {
      await sealTracker.markReconnect(invRes, "locate_offers_inventory_reconnect");
      return {
        ok: false,
        httpStatus: 401,
        reconnect: true,
        error: "reconnect_required",
        message: "TradeZero session expired. Reconnect your account and try again.",
      };
    }
    if (invRes.ok) {
      inventory = parseTradeZeroLocateInventory(invRes.data);
    }
  }

  return {
    ok: true,
    httpStatus: 200,
    quoteReqId,
    symbol: owned.row.symbol,
    quantity: owned.row.quantity,
    state: mapped.state,
    keepPolling: mapped.keepPolling,
    hasPendingSibling: mapped.hasPendingSibling,
    offers: mapped.offers,
    ...(inventory !== undefined ? { inventory } : {}),
  };
}

/**
 * Runs the short-locate accept flow:
 * validate (strict decimal shownPrice) -> binding check -> quote ownership & quote generation check
 * -> reserve single accept per base quoteReqId -> fresh pre-check history read (started after accept arrived)
 * -> verify Offered, quantity match, exact decimal price match -> send accept ONCE -> confirm Filled via
 * coalesced history reads (started after accept sent, >=1s apart, ~8s budget, 429 retried within budget).
 * Releases the accept reservation on `not_sent` (provably before TradeZero); keeps it consumed otherwise.
 */
export async function acceptTradeZeroLocate(params: {
  connection: BoundConnection;
  claimedAccountId: string | null | undefined;
  claimedGeneration: string | null | undefined;
  quoteReqId: unknown;
  acceptId: unknown;
  shownPrice: unknown;
  sealTracker: SealTracker;
  deps?: LocateOrchestrationDeps;
}): Promise<LocateAcceptResult> {
  const { connection, sealTracker } = params;
  const deps = params.deps ?? {};
  const logStore = deps.logStore ?? defaultTradeZeroLocateLogStore;
  const relayOptions = deps.relayOptions ?? (deps.config ? { config: deps.config } : {});
  const acceptOffer = deps.acceptOffer ?? acceptTradeZeroLocateOffer;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? defaultSleep;

  const acceptArrivedAtMs = now();
  const acceptArrivedSeq = nextHistorySeq();

  const valid = validateLocateAcceptInput({
    quoteReqId: params.quoteReqId,
    acceptId: params.acceptId,
    shownPrice: params.shownPrice,
  });
  if (!valid.ok) {
    return { ok: false, httpStatus: 400, outcome: "not_sent", error: valid.code, message: valid.message };
  }
  const { quoteReqId, acceptId, shownPrice, shownPriceDecimal } = valid;

  const binding = verifyConnectionBinding(connection, {
    accountId: params.claimedAccountId,
    generation: params.claimedGeneration,
  });
  if (!binding.ok) {
    return { ok: false, httpStatus: 409, outcome: "not_sent", error: binding.code, message: binding.message };
  }

  const owned = await logStore.findQuote({
    userId: connection.userId,
    accountId: connection.accountId,
    quoteReqId,
  });
  if (owned.status === "unavailable") {
    return {
      ok: false,
      httpStatus: 503,
      outcome: "not_sent",
      error: "locate_log_unavailable",
      message: LOCATE_LOG_UNAVAILABLE_MESSAGE,
    };
  }
  if (owned.status === "none") {
    return {
      ok: false,
      httpStatus: 404,
      outcome: "not_sent",
      error: "quote_not_found",
      message: "Locate quote not found for this account.",
    };
  }

  // Quote must belong to the current connection generation (not a prior disconnected/reconnected session).
  if (owned.row.generation !== connection.generation) {
    return {
      ok: false,
      httpStatus: 409,
      outcome: "not_sent",
      error: "account_mismatch",
      message: ACCOUNT_MISMATCH_MESSAGE,
    };
  }

  // Reserve the single accept attempt on the BASE quoteReqId before any relay call.
  const reservation = await logStore.reserveAccept({
    userId: connection.userId,
    accountId: connection.accountId,
    generation: connection.generation,
    quoteReqId,
    acceptReqId: acceptId,
    symbol: owned.row.symbol,
    quantity: owned.row.quantity,
    shownPrice,
  });
  if (reservation.status === "unavailable") {
    return {
      ok: false,
      httpStatus: 503,
      outcome: "not_sent",
      error: "locate_log_unavailable",
      message: LOCATE_LOG_UNAVAILABLE_MESSAGE,
    };
  }
  if (reservation.status === "already_declined") {
    // A decline row holds this quote's decision slot: the accept is never sent to TradeZero.
    return {
      ok: false,
      httpStatus: 409,
      outcome: "not_sent",
      error: "already_declined",
      message: LOCATE_ALREADY_DECLINED_MESSAGE,
    };
  }
  if (reservation.status === "already_attempted") {
    return {
      ok: false,
      httpStatus: 409,
      outcome: "not_sent",
      error: "already_attempted",
      message: LOCATE_ALREADY_ATTEMPTED_MESSAGE,
    };
  }
  const acceptRowId = reservation.id;
  const key = historyKey(connection.userId, connection.generation, connection.accountId);

  beginActiveAccept(key);
  try {
    // Pre-check history read MUST have started after this accept request arrived (no older in-flight join).
    const preHistRes = await readCoalescedLocateHistory({
      connection,
      sealTracker,
      deps,
      afterSeq: acceptArrivedSeq,
      minStartedAtMs: acceptArrivedAtMs,
      sealOutcome: "locate_accept_precheck_seal_save",
    });
    if (!preHistRes.ok) {
      if (preHistRes.reconnect) {
        await sealTracker.markReconnect(preHistRes, "locate_accept_precheck_reconnect");
        await logStore.releaseAccept(acceptRowId, { resultText: LOCATE_NOT_SENT_MESSAGE, httpStatus: 401 });
        return {
          ok: false,
          httpStatus: 401,
          outcome: "not_sent",
          reconnect: true,
          error: "reconnect_required",
          message: LOCATE_NOT_SENT_MESSAGE,
        };
      }
      const status = mapReadFailureStatus(preHistRes);
      const is429 = status === 429;
      await logStore.releaseAccept(acceptRowId, { resultText: LOCATE_NOT_SENT_MESSAGE, httpStatus: status });
      return {
        ok: false,
        httpStatus: status,
        outcome: "not_sent",
        ...(is429 ? { rateLimited: true as const } : {}),
        error: preHistRes.error,
        message: LOCATE_NOT_SENT_MESSAGE,
      };
    }

    const mappedPre = mapLocateHistoryForQuote(preHistRes.data, quoteReqId, {
      fallbackQuantity: owned.row.quantity,
    });
    const chosenRow = mappedPre.offers.find((r) => r.id === acceptId);
    const locateTypeCode =
      chosenRow && typeof chosenRow.rawLocateType === "number" ? chosenRow.rawLocateType : null;

    if (!chosenRow || chosenRow.status !== "offered") {
      // Keep reservation consumed (non-Offered row).
      const actualStatus = chosenRow ? chosenRow.status : "not_found";
      const msg =
        chosenRow?.text ||
        (actualStatus === "expired"
          ? "This locate offer has expired. Request a new quote."
          : actualStatus === "rejected"
            ? "TradeZero rejected this locate offer."
            : actualStatus === "filled"
              ? "This locate offer is already filled."
              : actualStatus === "canceled"
                ? "This locate offer was canceled."
                : actualStatus === "pending"
                  ? "This locate offer is still pending."
                  : "Locate offer is no longer available.");
      await logStore.updateLog(acceptRowId, {
        resultStatus: actualStatus,
        resultText: msg,
        httpStatus: 409,
        locateType: locateTypeCode,
      });
      return {
        ok: false,
        httpStatus: 409,
        outcome: "not_sent",
        error: "offer_not_available",
        offerStatus: actualStatus,
        rawStatus: chosenRow?.rawStatus ?? null,
        message: msg,
      };
    }

    // Quantity check: if Offered row's quantity differs from quoted quantity, refuse without sending.
    if (
      owned.row.quantity !== null &&
      chosenRow.quantity !== null &&
      chosenRow.quantity !== owned.row.quantity
    ) {
      const msg = `Offer quantity changed (${chosenRow.quantity} instead of ${owned.row.quantity}). Request a new quote.`;
      await logStore.updateLog(acceptRowId, {
        resultStatus: "quantity_changed",
        resultText: msg,
        httpStatus: 409,
        locateType: locateTypeCode,
      });
      return {
        ok: false,
        httpStatus: 409,
        outcome: "not_sent",
        error: "quantity_changed",
        quantityChanged: true,
        quantity: chosenRow.quantity,
        message: msg,
      };
    }

    // Exact decimal price check: keep reservation consumed if price changed.
    if (chosenRow.pricePerShare === null || !decimalsEqual(chosenRow.pricePerShare, shownPriceDecimal)) {
      const msg = "Offer price changed since you reviewed it. Request a new quote.";
      await logStore.updateLog(acceptRowId, {
        resultStatus: "price_changed",
        resultText: msg,
        httpStatus: 409,
        locateType: locateTypeCode,
      });
      return {
        ok: false,
        httpStatus: 409,
        outcome: "not_sent",
        error: "price_changed",
        priceChanged: true,
        pricePerShare: chosenRow.pricePerShare,
        message: msg,
      };
    }

    // Send POST accept ONCE — never retry.
    const acceptSentAtMs = now();
    const acceptSentSeq = nextHistorySeq();
    const acceptRes = await acceptOffer(
      {
        sealed: sealTracker.currentSealed(),
        accountId: connection.accountId,
        quoteReqID: acceptId,
      },
      relayOptions,
    );
    await sealTracker.persistFromResult(acceptRes, "locate_accept_send_seal_save");

    const confirmFillViaHistory = async (label: string): Promise<LocateAcceptResult> => {
      const intervalMs = deps.confirmIntervalMs ?? LOCATE_CONFIRM_INTERVAL_MS;
      const budgetMs = deps.confirmBudgetMs ?? LOCATE_CONFIRM_BUDGET_MS;
      const maxAttempts =
        deps.confirmMaxAttempts ??
        (intervalMs > 0 ? Math.max(1, Math.floor(budgetMs / intervalMs) + 1) : 4);
      const deadline = acceptSentAtMs + budgetMs;

      // Space confirmation reads at least `intervalMs` (>=1s) apart within the ~8s total budget.
      let nextAllowedAt = acceptSentAtMs + intervalMs;
      let attempts = 0;

      while (attempts < maxAttempts) {
        const currentNow = now();
        const waitMs = nextAllowedAt - currentNow;
        if (waitMs > 0) {
          if (currentNow + waitMs > deadline) break;
          await sleep(waitMs);
        } else if (attempts > 0 && currentNow > deadline) {
          break;
        }

        const attemptStart = now();
        attempts += 1;
        nextAllowedAt = attemptStart + intervalMs;

        const histRes = await readCoalescedLocateHistory({
          connection,
          sealTracker,
          deps,
          afterSeq: acceptSentSeq,
          minStartedAtMs: acceptSentAtMs,
          sealOutcome: `${label}_${attempts}`,
        });
        if (!histRes.ok) {
          if (histRes.reconnect) {
            await sealTracker.markReconnect(histRes, `${label}_reconnect`);
            await logStore.updateLog(acceptRowId, {
              resultStatus: "not_confirmed",
              resultText: LOCATE_NOT_CONFIRMED_MESSAGE,
              httpStatus: 401,
              locateType: locateTypeCode,
            });
            return {
              ok: false,
              httpStatus: 401,
              reconnect: true,
              outcome: "not_confirmed",
              error: "reconnect_required",
              message: LOCATE_NOT_CONFIRMED_MESSAGE,
            };
          }
          // 429 or transient error: wait out and retry within budget, never count as "not filled".
          continue;
        }

        const mapped = mapLocateHistoryForQuote(histRes.data, quoteReqId, {
          fallbackQuantity: owned.row.quantity,
        });
        const row = mapped.offers.find((r) => r.id === acceptId);
        if (!row) continue;

        if (row.status === "filled") {
          await logStore.updateLog(acceptRowId, {
            resultStatus: "filled",
            resultText: row.text ?? "Filled",
            httpStatus: 200,
            locateType: typeof row.rawLocateType === "number" ? row.rawLocateType : locateTypeCode,
          });
          return {
            ok: true,
            httpStatus: 200,
            status: "accepted",
            quoteReqId,
            acceptId,
            offer: row,
          };
        }

        if (row.status === "rejected" || row.status === "expired" || row.status === "canceled") {
          const msg =
            row.text ||
            (row.status === "expired"
              ? "Locate offer expired before it could be filled."
              : row.status === "rejected"
                ? "TradeZero rejected the locate accept."
                : "Locate offer was canceled.");
          await logStore.updateLog(acceptRowId, {
            resultStatus: row.status,
            resultText: msg,
            httpStatus: 409,
            locateType: typeof row.rawLocateType === "number" ? row.rawLocateType : locateTypeCode,
          });
          return {
            ok: false,
            httpStatus: 409,
            outcome: "rejected",
            error: `locate_${row.status}`,
            offerStatus: row.status,
            rawStatus: row.rawStatus,
            message: msg,
          };
        }
      }

      await logStore.updateLog(acceptRowId, {
        resultStatus: "not_confirmed",
        resultText: LOCATE_NOT_CONFIRMED_MESSAGE,
        httpStatus: 504,
        locateType: locateTypeCode,
      });
      return {
        ok: false,
        httpStatus: 504,
        outcome: "not_confirmed",
        error: "not_confirmed",
        message: LOCATE_NOT_CONFIRMED_MESSAGE,
      };
    };

    if (acceptRes.ok) {
      return confirmFillViaHistory("locate_accept_confirm");
    }

    if (acceptRes.uncertain) {
      await logStore.updateLog(acceptRowId, {
        resultStatus: "uncertain",
        resultText: "Locate accept outcome uncertain; checking history.",
        httpStatus: 0,
        locateType: locateTypeCode,
      });
      return confirmFillViaHistory("locate_accept_uncertain_confirm");
    }

    if (isRelayNotSent(acceptRes)) {
      const httpStatus = mapTradeFailureStatus(acceptRes);
      if ("reconnect" in acceptRes && acceptRes.reconnect) {
        await sealTracker.markReconnect(acceptRes, "locate_accept_send_reconnect");
      }
      // Provably never reached TradeZero: release the reservation so member can retry while offer is live.
      await logStore.releaseAccept(acceptRowId, {
        resultText: LOCATE_NOT_SENT_MESSAGE,
        httpStatus,
      });
      return {
        ok: false,
        httpStatus,
        outcome: "not_sent",
        ...("reconnect" in acceptRes && acceptRes.reconnect ? { reconnect: true as const } : {}),
        ...("liveTradingOff" in acceptRes && acceptRes.liveTradingOff ? { liveTradingOff: true as const } : {}),
        error:
          "reconnect" in acceptRes && acceptRes.reconnect
            ? "reconnect_required"
            : "liveTradingOff" in acceptRes && acceptRes.liveTradingOff
              ? "live_trading_off"
              : acceptRes.error || "not_sent",
        message: LOCATE_NOT_SENT_MESSAGE,
      };
    }

    // Real TradeZero refusal: keep reservation consumed and carry TradeZero's own text.
    const httpStatus = mapTradeFailureStatus(acceptRes);
    const is429 = httpStatus === 429;
    const message =
      acceptRes.text ||
      (is429
        ? "Rate limited by TradeZero. Wait a moment and try again."
        : "TradeZero declined the locate accept request.");

    await logStore.updateLog(acceptRowId, {
      resultStatus: acceptRes.error || "rejected",
      resultText: message,
      httpStatus: acceptRes.status ?? httpStatus,
      locateType: locateTypeCode,
    });

    return {
      ok: false,
      httpStatus,
      outcome: "rejected",
      ...(is429 ? { rateLimited: true as const } : {}),
      error: is429 ? "rate_limited" : acceptRes.error || "rejected",
      message,
    };
  } finally {
    endActiveAccept(key);
  }
}

/**
 * Runs the short-locate cancel (decline) flow:
 * validate quoteReqId -> binding check -> quote ownership & generation check
 * -> reserve the quote's decision slot with an action='cancel' row (the database refuses it when an
 * accept attempt is reserved, so the cancel is never sent in that case) -> send DELETE cancel via relay -> confirm real outcome via
 * coalesced history polling (never treats TradeZero's 200 acknowledgement as the outcome).
 */
export async function cancelTradeZeroLocate(params: {
  connection: BoundConnection;
  claimedAccountId: string | null | undefined;
  claimedGeneration: string | null | undefined;
  quoteReqId: unknown;
  sealTracker: SealTracker;
  deps?: LocateOrchestrationDeps;
}): Promise<LocateCancelResult> {
  const { connection, sealTracker } = params;
  const deps = params.deps ?? {};
  const logStore = deps.logStore ?? defaultTradeZeroLocateLogStore;
  const relayOptions = deps.relayOptions ?? (deps.config ? { config: deps.config } : {});
  const cancelOffer = deps.cancelOffer ?? cancelTradeZeroLocateOffer;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? defaultSleep;

  const valid = validateLocateCancelInput({ quoteReqId: params.quoteReqId });
  if (!valid.ok) {
    return { ok: false, httpStatus: 400, outcome: "not_sent", error: valid.code, message: valid.message };
  }
  const { quoteReqId } = valid;

  const binding = verifyConnectionBinding(connection, {
    accountId: params.claimedAccountId,
    generation: params.claimedGeneration,
  });
  if (!binding.ok) {
    return { ok: false, httpStatus: 409, outcome: "not_sent", error: binding.code, message: binding.message };
  }

  const owned = await logStore.findQuote({
    userId: connection.userId,
    accountId: connection.accountId,
    quoteReqId,
  });
  if (owned.status === "unavailable") {
    return {
      ok: false,
      httpStatus: 503,
      outcome: "not_sent",
      error: "locate_log_unavailable",
      message: LOCATE_CANCEL_LOG_UNAVAILABLE_MESSAGE,
    };
  }
  if (owned.status === "none") {
    return {
      ok: false,
      httpStatus: 404,
      outcome: "not_sent",
      error: "quote_not_found",
      message: "Locate quote not found for this account.",
    };
  }

  if (owned.row.generation !== connection.generation) {
    return {
      ok: false,
      httpStatus: 409,
      outcome: "not_sent",
      error: "account_mismatch",
      message: ACCOUNT_MISMATCH_MESSAGE,
    };
  }

  // Reserve the quote's single decision slot for this decline BEFORE any relay call. The database
  // (one unique index shared by accept and cancel rows) refuses it when an accept attempt is reserved.
  const reservation = await logStore.reserveCancel({
    userId: connection.userId,
    accountId: connection.accountId,
    generation: connection.generation,
    quoteReqId,
    symbol: owned.row.symbol,
    quantity: owned.row.quantity,
  });
  if (reservation.status === "unavailable") {
    return {
      ok: false,
      httpStatus: 503,
      outcome: "not_sent",
      error: "locate_log_unavailable",
      message: LOCATE_CANCEL_LOG_UNAVAILABLE_MESSAGE,
    };
  }
  if (reservation.status === "accept_attempted") {
    // Never send a decline once an accept attempt exists. Only a confirmed Filled accept may be
    // called "already accepted"; an accept still in flight or unconfirmed gets neutral wording.
    const acceptFilled = reservation.acceptStatus === "filled";
    return {
      ok: false,
      httpStatus: 409,
      outcome: "not_sent",
      error: acceptFilled ? "already_accepted" : "accept_attempted",
      message: acceptFilled ? LOCATE_CANCEL_ALREADY_ACCEPTED_MESSAGE : LOCATE_CANCEL_ACCEPT_ATTEMPTED_MESSAGE,
    };
  }
  if (reservation.status === "in_progress") {
    return {
      ok: false,
      httpStatus: 409,
      outcome: "not_sent",
      error: "decline_in_progress",
      message: LOCATE_CANCEL_IN_PROGRESS_MESSAGE,
      canAccept: false,
    };
  }
  const cancelRowId = reservation.id;
  // The decline row keeps the decision slot unless THIS request created it and it provably never
  // reached TradeZero. A repeat decline reuses an earlier row and must never release it.
  const saveCancelOutcome = (patch: UpdateLocateLogPatch) => {
    const resultStatus = patch.resultStatus === "not_sent" && reservation.repeat ? "repeat_not_sent" : patch.resultStatus;
    return logStore.updateLog(cancelRowId, { ...patch, resultStatus });
  };
  // Accept stays possible only when this request's own row is released as not_sent and the write worked.
  const releaseCancelSlot = async (patch: Omit<UpdateLocateLogPatch, "resultStatus">): Promise<boolean> => {
    const saved = await saveCancelOutcome({ ...patch, resultStatus: "not_sent" });
    return !reservation.repeat && saved === "saved";
  };

  const cancelSentAtMs = now();
  const cancelSentSeq = nextHistorySeq();
  const cancelRes = await cancelOffer(
    {
      sealed: sealTracker.currentSealed(),
      accountId: connection.accountId,
      quoteReqID: quoteReqId,
    },
    relayOptions,
  );
  await sealTracker.persistFromResult(cancelRes, "locate_cancel_send_seal_save");

  const confirmCancelViaHistory = async (label: string): Promise<LocateCancelResult> => {
    const intervalMs = deps.confirmIntervalMs ?? LOCATE_CONFIRM_INTERVAL_MS;
    const budgetMs = deps.confirmBudgetMs ?? LOCATE_CONFIRM_BUDGET_MS;
    const maxAttempts =
      deps.confirmMaxAttempts ??
      (intervalMs > 0 ? Math.max(1, Math.floor(budgetMs / intervalMs) + 1) : 4);
    const deadline = cancelSentAtMs + budgetMs;

    let nextAllowedAt = cancelSentAtMs + intervalMs;
    let attempts = 0;

    while (attempts < maxAttempts) {
      const currentNow = now();
      const waitMs = nextAllowedAt - currentNow;
      if (waitMs > 0) {
        if (currentNow + waitMs > deadline) break;
        await sleep(waitMs);
      } else if (attempts > 0 && currentNow > deadline) {
        break;
      }

      const attemptStart = now();
      attempts += 1;
      nextAllowedAt = attemptStart + intervalMs;

      const histRes = await readCoalescedLocateHistory({
        connection,
        sealTracker,
        deps,
        afterSeq: cancelSentSeq,
        minStartedAtMs: cancelSentAtMs,
        sealOutcome: `${label}_${attempts}`,
      });
      if (!histRes.ok) {
        if (histRes.reconnect) {
          await sealTracker.markReconnect(histRes, `${label}_reconnect`);
          await saveCancelOutcome({
            resultStatus: "not_confirmed",
            resultText: LOCATE_CANCEL_UNCONFIRMED_MESSAGE,
            httpStatus: 401,
          });
          return {
            ok: false,
            httpStatus: 401,
            reconnect: true,
            outcome: "not_confirmed",
            error: "reconnect_required",
            message: LOCATE_CANCEL_UNCONFIRMED_MESSAGE,
            canAccept: false,
          };
        }
        continue;
      }

      const mapped = mapLocateHistoryForQuote(histRes.data, quoteReqId, {
        fallbackQuantity: owned.row.quantity,
      });
      if (mapped.offers.length === 0) continue;

      if (mapped.offers.some((r) => r.status === "filled")) {
        await saveCancelOutcome({
          resultStatus: "filled",
          resultText: LOCATE_CANCEL_ALREADY_ACCEPTED_MESSAGE,
          httpStatus: 409,
        });
        return {
          ok: false,
          httpStatus: 409,
          outcome: "already_accepted",
          error: "already_accepted",
          offerStatus: "filled",
          offers: mapped.offers,
          message: LOCATE_CANCEL_ALREADY_ACCEPTED_MESSAGE,
        };
      }

      if (mapped.offers.some((r) => r.status === "offered" || r.status === "pending")) {
        continue;
      }

      if (mapped.offers.some((r) => r.status === "canceled")) {
        const canceledText = mapped.offers.find((r) => r.status === "canceled")?.text ?? "Quote canceled.";
        await saveCancelOutcome({
          resultStatus: "canceled",
          resultText: canceledText,
          httpStatus: 200,
        });
        return {
          ok: true,
          httpStatus: 200,
          status: "canceled",
          quoteReqId,
          offers: mapped.offers,
        };
      }

      if (mapped.offers.some((r) => r.status === "expired")) {
        await saveCancelOutcome({
          resultStatus: "expired",
          resultText: "Offer expired before cancel.",
          httpStatus: 200,
        });
        return {
          ok: true,
          httpStatus: 200,
          status: "expired",
          quoteReqId,
          offers: mapped.offers,
        };
      }

      if (mapped.offers.some((r) => r.status === "rejected")) {
        const rejText = mapped.offers.find((r) => r.status === "rejected")?.text ?? "Offer rejected.";
        await saveCancelOutcome({
          resultStatus: "rejected",
          resultText: rejText,
          httpStatus: 200,
        });
        return {
          ok: true,
          httpStatus: 200,
          status: "rejected",
          quoteReqId,
          offers: mapped.offers,
        };
      }
    }

    await saveCancelOutcome({
      resultStatus: "not_confirmed",
      resultText: LOCATE_CANCEL_UNCONFIRMED_MESSAGE,
      httpStatus: 504,
    });
    return {
      ok: false,
      httpStatus: 504,
      outcome: "not_confirmed",
      error: "not_confirmed",
      message: LOCATE_CANCEL_UNCONFIRMED_MESSAGE,
      canAccept: false,
    };
  };

  if (cancelRes.ok) {
    return confirmCancelViaHistory("locate_cancel_confirm");
  }

  if (cancelRes.uncertain) {
    await saveCancelOutcome({
      resultStatus: "uncertain",
      resultText: "Locate cancel outcome uncertain; checking history.",
      httpStatus: 0,
    });
    return confirmCancelViaHistory("locate_cancel_uncertain_confirm");
  }

  if (isRelayNotSent(cancelRes)) {
    const httpStatus = mapTradeFailureStatus(cancelRes);
    if ("reconnect" in cancelRes && cancelRes.reconnect) {
      await sealTracker.markReconnect(cancelRes, "locate_cancel_send_reconnect");
    }
    const canAccept = await releaseCancelSlot({ resultText: LOCATE_CANCEL_FAILED_MESSAGE, httpStatus });
    return {
      ok: false,
      httpStatus,
      outcome: "not_sent",
      canAccept,
      ...("reconnect" in cancelRes && cancelRes.reconnect ? { reconnect: true as const } : {}),
      ...("liveTradingOff" in cancelRes && cancelRes.liveTradingOff ? { liveTradingOff: true as const } : {}),
      error:
        "reconnect" in cancelRes && cancelRes.reconnect
          ? "reconnect_required"
          : "liveTradingOff" in cancelRes && cancelRes.liveTradingOff
            ? "live_trading_off"
            : cancelRes.error || "not_sent",
      message: canAccept ? LOCATE_CANCEL_FAILED_MESSAGE : LOCATE_CANCEL_UNCONFIRMED_MESSAGE,
    };
  }

  const httpStatus = mapTradeFailureStatus(cancelRes);
  const is429 = httpStatus === 429;
  const logText =
    cancelRes.text ||
    (is429
      ? "Rate limited by TradeZero."
      : "TradeZero declined the locate cancel request.");

  // A definite 4xx answer from TradeZero means the decline did not take effect: release the decision
  // slot (not_sent) so Accept works again. Anything else here (for example a 200 whose acknowledgement
  // flag was false) is not definite, so the slot stays held.
  const tzStatus = typeof cancelRes.status === "number" ? cancelRes.status : 0;
  const definiteRefusal = tzStatus >= 400 && tzStatus < 500;
  let canAccept = false;
  if (definiteRefusal) {
    canAccept = await releaseCancelSlot({ resultText: `Refused by TradeZero (${tzStatus}): ${logText}`, httpStatus: tzStatus });
  } else {
    await saveCancelOutcome({
      resultStatus: cancelRes.error && cancelRes.error !== "not_sent" ? cancelRes.error : "rejected",
      resultText: logText,
      httpStatus: cancelRes.status ?? httpStatus,
    });
  }

  return {
    ok: false,
    httpStatus,
    outcome: "rejected",
    ...(is429 ? { rateLimited: true as const } : {}),
    error: is429 ? "rate_limited" : cancelRes.error || "rejected",
    message: canAccept ? LOCATE_CANCEL_REFUSED_MESSAGE : LOCATE_CANCEL_UNCONFIRMED_MESSAGE,
    canAccept,
  };
}

/**
 * Reads today's TradeZero locate inventory for the bound account, plus account `totalLocateCosts`
 * if readable. If inventory was read but account-detail fails or needs reconnect, still returns
 * the inventory rows with `totalLocateCosts: null`.
 */
export async function readTradeZeroLocateInventoryView(params: {
  connection: BoundConnection;
  claimedAccountId: string | null | undefined;
  claimedGeneration: string | null | undefined;
  sealTracker: SealTracker;
  deps?: LocateOrchestrationDeps;
}): Promise<LocateInventoryResult> {
  const { connection, sealTracker } = params;
  const deps = params.deps ?? {};
  const relayOptions = deps.relayOptions ?? (deps.config ? { config: deps.config } : {});
  const readInventory = deps.readInventory ?? readTradeZeroLocateInventory;
  const readAccountDetail = deps.readAccountDetail ?? readTradeZeroAccountDetail;

  const binding = verifyConnectionBinding(connection, {
    accountId: params.claimedAccountId,
    generation: params.claimedGeneration,
  });
  if (!binding.ok) {
    return { ok: false, httpStatus: 409, error: binding.code, message: binding.message };
  }

  const invRes = await readInventory(
    { sealed: sealTracker.currentSealed(), accountId: connection.accountId },
    relayOptions,
  );
  await sealTracker.persistFromResult(invRes, "locate_inventory_seal_save");
  if (!invRes.ok) {
    if (invRes.reconnect) {
      await sealTracker.markReconnect(invRes, "locate_inventory_reconnect");
      return {
        ok: false,
        httpStatus: 401,
        reconnect: true,
        error: "reconnect_required",
        message: "TradeZero session expired. Reconnect your account and try again.",
      };
    }
    const status = mapReadFailureStatus(invRes);
    const is429 = status === 429;
    return {
      ok: false,
      httpStatus: status,
      ...(is429 ? { rateLimited: true as const } : {}),
      error: invRes.error,
      message:
        invRes.text ||
        (is429
          ? "Rate limited by TradeZero. Wait a moment and try again."
          : "Couldn't read locate inventory from TradeZero."),
    };
  }

  const inventory = parseTradeZeroLocateInventory(invRes.data);
  let totalLocateCosts: number | null = null;

  const acctRes = await readAccountDetail(
    { sealed: sealTracker.currentSealed(), accountId: connection.accountId },
    relayOptions,
  );
  await sealTracker.persistFromResult(acctRes, "locate_inventory_account_seal_save");
  if (!acctRes.ok && acctRes.reconnect) {
    await sealTracker.markReconnect(acctRes, "locate_inventory_account_reconnect");
  } else if (acctRes.ok) {
    totalLocateCosts = mapTradeZeroAccount(acctRes.data, null, connection.accountId).totalLocateCosts;
  }

  return {
    ok: true,
    httpStatus: 200,
    inventory,
    totalLocateCosts,
  };
}
