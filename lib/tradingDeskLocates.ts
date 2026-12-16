// Pure client-safe helpers for the Trading Desk Locates panel (no React, no Node imports).
// Handles form validation, status/kind labels, money formatting, advisory offer countdowns,
// confirmation reconciliation, attempt-used tracking, and route JSON reply classification.
import { formatMoney, formatShares } from "@/lib/tradingDesk";
import type {
  LocateInventoryRow,
  LocateKind,
  LocateOfferRow,
  LocateQuoteOverallState,
  LocateRowStatus,
} from "@/lib/tradeZeroLocates";
import { TRADEZERO_SYMBOL_RE, TRADING_DESK_SLOW_DOWN_CODE, TRADING_DESK_SLOW_DOWN_MESSAGE } from "@/lib/tradeZeroOrders";

/** Mirrors LOCATE_MIN_QUANTITY in lib/tradeZeroLocates.ts (cross-checked in Vitest). */
export const LOCATE_MIN_QUANTITY = 100;
/** Mirrors LOCATE_QUANTITY_STEP in lib/tradeZeroLocates.ts (cross-checked in Vitest). */
export const LOCATE_QUANTITY_STEP = 100;

export const LOCATE_POLL_INTERVAL_MS = 1_500;
export const LOCATE_POLL_RATE_LIMIT_MS = 3_000;
export const LOCATE_POLL_MAX_DURATION_MS = 45_000;
export const LOCATE_FETCH_TIMEOUT_MS = 10_000;
export const LOCATE_CANCEL_TIMEOUT_MS = 25_000;
export const LOCATE_OFFER_EXPIRY_SECONDS = 30;

export const LOCATE_LIVE_ONLY_MESSAGE = "Locates work only on a live TradeZero account.";
export const LOCATE_SHARES_ERROR_MESSAGE = "Shares must be a multiple of 100.";
export const LOCATE_NO_OFFER_MESSAGE = "No offer came back. Try again.";
export const LOCATE_NETWORK_ERROR_MESSAGE = "Could not reach the server. Try again.";
export const LOCATE_UNREADABLE_REPLY_MESSAGE =
  "Could not read the reply. Check Your locates before trying again.";
export const LOCATE_ACCEPT_UNCONFIRMED_MESSAGE =
  "We could not confirm this locate. Check Your locates and your TradeZero account before you quote again.";
export const LOCATE_UNCERTAIN_QUOTE_MESSAGE =
  "TradeZero did not confirm it received the request. Watching for an offer.";
export const LOCATE_DECLINING_MESSAGE = "Declining...";
export const LOCATE_DECLINED_MESSAGE = "Declined. Nothing was charged.";
export const LOCATE_CANCEL_ALREADY_ACCEPTED_MESSAGE =
  "This locate was already accepted. Declining did not undo it.";
export const LOCATE_CANCEL_FAILED_MESSAGE =
  "Could not decline. The offer expires by itself in 30 seconds.";
export const LOCATE_CANCEL_REFUSED_MESSAGE =
  "Could not decline. You can still accept, or the offer expires by itself in 30 seconds.";
export const LOCATE_CANCEL_UNCONFIRMED_MESSAGE =
  "Could not confirm the decline. The offer expires by itself in 30 seconds.";
export const LOCATE_CANCEL_ACCEPT_ATTEMPTED_MESSAGE =
  "Not declined. Accept was already pressed for this offer.";
export const LOCATE_RECONNECT_HINT = "Reconnect TradeZero above.";

export const LOCATE_ROUTE_401_MESSAGE = "You are signed out. Sign in again.";
export const LOCATE_ROUTE_403_MESSAGE = "Locates are not available on this account.";
export const LOCATE_ROUTE_404_MESSAGE = "Locates are not available right now.";

export const LOCATE_API_ENDPOINTS = {
  quote: "/api/trading-desk/tradezero/locates/quote",
  offers: "/api/trading-desk/tradezero/locates/offers",
  accept: "/api/trading-desk/tradezero/locates/accept",
  cancel: "/api/trading-desk/tradezero/locates/cancel",
  inventory: "/api/trading-desk/tradezero/locates/inventory",
} as const;

const VALID_ROW_STATUSES: ReadonlySet<LocateRowStatus> = new Set([
  "pending",
  "offered",
  "rejected",
  "expired",
  "filled",
  "canceled",
  "unknown",
]);

const VALID_OVERALL_STATES: ReadonlySet<LocateQuoteOverallState> = new Set([
  "pending",
  "offered",
  "filled",
  "rejected",
  "expired",
  "canceled",
  "unknown",
]);

const VALID_LOCATE_KINDS: ReadonlySet<LocateKind> = new Set([
  "Locate",
  "PreBorrow",
  "SingleUse",
  "unknown",
]);

/** Server error codes that keep the single accept reservation consumed on the base quote id. */
const ATTEMPT_CONSUMING_ERRORS: ReadonlySet<string> = new Set([
  "already_attempted",
  "already_declined",
  "offer_not_available",
  "price_changed",
  "quantity_changed",
]);

export type LiftedLocateNotice =
  | {
      kind: "accepted";
      accountId: string;
      message: string;
    }
  | {
      kind: "not_confirmed";
      accountId: string;
      message: string;
      reconnectHint: string | null;
    };

export type LocateFormValidationResult =
  | { ok: true; symbol: string; quantity: number }
  | { ok: false; field: "symbol" | "shares"; message: string };

export function normalizeLocateSymbolInput(raw: string): string {
  return raw.trim().toUpperCase();
}

export function validateLocateFormInput(input: {
  symbol: string;
  shares: string;
}): LocateFormValidationResult {
  const symbol = normalizeLocateSymbolInput(input.symbol);
  if (!symbol) {
    return { ok: false, field: "symbol", message: "Enter a symbol." };
  }
  if (!TRADEZERO_SYMBOL_RE.test(symbol) || symbol === "." || symbol === "..") {
    return {
      ok: false,
      field: "symbol",
      message: "Symbol must be 1–12 characters (letters, numbers, ., _, -).",
    };
  }

  const trimmedShares = input.shares.trim();
  if (!/^\d+$/.test(trimmedShares)) {
    return { ok: false, field: "shares", message: LOCATE_SHARES_ERROR_MESSAGE };
  }
  const quantity = Number(trimmedShares);
  if (
    !Number.isSafeInteger(quantity) ||
    quantity < LOCATE_MIN_QUANTITY ||
    quantity % LOCATE_QUANTITY_STEP !== 0
  ) {
    return { ok: false, field: "shares", message: LOCATE_SHARES_ERROR_MESSAGE };
  }

  return { ok: true, symbol, quantity };
}

/**
 * Rounds an order ticket's share count up to the next multiple of 100 (minimum 100)
 * when prefilling the Locates panel from the order ticket.
 */
export function roundUpToLocateShares(rawShares: string): string {
  const trimmed = rawShares.trim();
  if (!/^\d+$/.test(trimmed)) return String(LOCATE_MIN_QUANTITY);
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return String(LOCATE_MIN_QUANTITY);
  const rounded = Math.max(
    LOCATE_MIN_QUANTITY,
    Math.ceil(parsed / LOCATE_QUANTITY_STEP) * LOCATE_QUANTITY_STEP,
  );
  return Number.isSafeInteger(rounded) ? String(rounded) : String(LOCATE_MIN_QUANTITY);
}

export function formatLocateKindLabel(kind: LocateKind | string | null | undefined): string {
  switch (kind) {
    case "Locate":
      return "Locate";
    case "PreBorrow":
      return "Pre-borrow";
    case "SingleUse":
      return "Single use";
    default:
      return "—";
  }
}

export function formatLocateStatusLabel(status: LocateRowStatus | string | null | undefined): string {
  switch (status) {
    case "pending":
      return "Pending";
    case "offered":
      return "Offered";
    case "rejected":
      return "Rejected";
    case "expired":
      return "Expired";
    case "filled":
      return "Filled";
    case "canceled":
      return "Canceled";
    default:
      return "Unknown";
  }
}

/**
 * Formats a per-share locate price with up to 4 decimal places as TradeZero sent it
 * (at least 2 decimals for dollar legibility), or "—" when null/missing.
 */
export function formatLocatePricePerShare(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  const sign = value < 0 ? "−" : "";
  const formatted = Math.abs(value).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  });
  return `${sign}$${formatted}`;
}

/** Formats a total locate cost as dollars and cents, or "—" when null/missing. */
export function formatLocateTotalCost(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return formatMoney(value);
}

/** Exact decimal multiplication of price per share by integer quantity (avoids FP drift). */
export function computeLocateCost(pricePerShare: number | null, quantity: number | null): number | null {
  if (
    typeof pricePerShare !== "number" ||
    !Number.isFinite(pricePerShare) ||
    pricePerShare <= 0 ||
    typeof quantity !== "number" ||
    !Number.isSafeInteger(quantity) ||
    quantity <= 0
  ) {
    return null;
  }
  const raw = pricePerShare.toString();
  const m = /^(\d+(?:\.\d+)?)(?:[eE]([+-]?\d+))?$/.exec(raw);
  if (!m) return Math.round(pricePerShare * quantity * 100) / 100;
  const mantissa = m[1];
  const exp = m[2] ? Number.parseInt(m[2], 10) : 0;
  if (!Number.isSafeInteger(exp) || Math.abs(exp) > 100) return null;
  const dotIdx = mantissa.indexOf(".");
  const digits = dotIdx === -1 ? mantissa : mantissa.slice(0, dotIdx) + mantissa.slice(dotIdx + 1);
  const fracLen = dotIdx === -1 ? 0 : mantissa.length - dotIdx - 1;
  const scale = fracLen - exp;
  const unscaled = BigInt(digits);
  let product: bigint;
  let finalScale: number;
  if (scale >= 0) {
    product = unscaled * BigInt(quantity);
    finalScale = scale;
  } else {
    product = unscaled * BigInt(quantity) * BigInt(10) ** BigInt(-scale);
    finalScale = 0;
  }
  const prodDigits = product.toString();
  let decimalStr: string;
  if (finalScale === 0) {
    decimalStr = prodDigits;
  } else if (prodDigits.length <= finalScale) {
    decimalStr = `0.${"0".repeat(finalScale - prodDigits.length)}${prodDigits}`;
  } else {
    decimalStr = `${prodDigits.slice(0, prodDigits.length - finalScale)}.${prodDigits.slice(prodDigits.length - finalScale)}`;
  }
  const num = Number(decimalStr);
  return Number.isFinite(num) ? num : null;
}

export function formatLocateAcceptPrompt(params: {
  symbol: string;
  quantity: number | null;
  totalCost: number | null;
}): string {
  const sym = params.symbol.trim().toUpperCase();
  const qtyText =
    typeof params.quantity === "number" && Number.isFinite(params.quantity)
      ? formatShares(params.quantity)
      : null;
  const costText = params.totalCost !== null ? formatLocateTotalCost(params.totalCost) : null;
  if (qtyText && costText && sym) return `Accept ${qtyText} ${sym} for ${costText}?`;
  if (qtyText && sym) return `Accept ${qtyText} ${sym}?`;
  return sym ? `Accept ${sym} locate?` : "Accept this locate?";
}

/**
 * Deterministic ordering of offer rows so the base quote id is always first and the `.SU`
 * sibling is always second, preventing row-order jumps when the sibling arrives.
 */
export function sortLocateOffers(
  offers: readonly LocateOfferRow[],
  baseQuoteReqId: string | null,
): LocateOfferRow[] {
  if (offers.length <= 1 || !baseQuoteReqId) return [...offers];
  const suId = `${baseQuoteReqId}.SU`;
  const rank = (id: string) => (id === baseQuoteReqId ? 0 : id === suId ? 1 : 2);
  return [...offers].sort((a, b) => rank(a.id) - rank(b.id));
}

export type LocateOfferCountdownState = {
  firstSeenMs: number;
  /** True once a later poll still reports the row as Offered after the 30 s countdown hit 0. */
  confirmedStillOffered: boolean;
};

/**
 * Tracks when each Offered row was first seen. The 30 s countdown is advisory: if a poll
 * arrives after 30 s and TradeZero still reports the row as Offered, `confirmedStillOffered`
 * flips to true so Accept re-enables and the countdown text is dropped.
 */
export function updateOfferedCountdowns(
  prev: Readonly<Record<string, LocateOfferCountdownState>>,
  offers: readonly LocateOfferRow[],
  nowMs: number,
  durationSec = LOCATE_OFFER_EXPIRY_SECONDS,
): Record<string, LocateOfferCountdownState> {
  const durationMs = durationSec * 1000;
  const next: Record<string, LocateOfferCountdownState> = {};
  for (const offer of offers) {
    if (offer.status !== "offered") continue;
    const existing = prev[offer.id];
    if (!existing) {
      next[offer.id] = { firstSeenMs: nowMs, confirmedStillOffered: false };
      continue;
    }
    if (existing.confirmedStillOffered) {
      next[offer.id] = existing;
      continue;
    }
    const elapsedMs = Math.max(0, nowMs - existing.firstSeenMs);
    next[offer.id] =
      elapsedMs >= durationMs
        ? { firstSeenMs: existing.firstSeenMs, confirmedStillOffered: true }
        : existing;
  }
  return next;
}

/** Seconds left at which the offer countdown turns the desk's warning colour. */
export const LOCATE_COUNTDOWN_URGENT_SECONDS = 5;

export type LocateOfferCountdownView = {
  secondsLeft: number;
  expired: boolean;
  showCountdown: boolean;
  /** Short visible countdown ("24s"), or "Expired". */
  label: string | null;
  /** Full wording for screen readers ("Offer expires in 24 seconds"). */
  ariaLabel: string | null;
  /** True in the last few seconds before the advisory countdown runs out. */
  urgent: boolean;
};

function formatCountdownAriaLabel(secondsLeft: number): string {
  return `Offer expires in ${secondsLeft} ${secondsLeft === 1 ? "second" : "seconds"}`;
}

export function getLocateOfferCountdownView(
  entry: LocateOfferCountdownState | undefined,
  nowMs: number,
  durationSec = LOCATE_OFFER_EXPIRY_SECONDS,
): LocateOfferCountdownView {
  if (!entry) {
    return {
      secondsLeft: durationSec,
      expired: false,
      showCountdown: true,
      label: `${durationSec}s`,
      ariaLabel: formatCountdownAriaLabel(durationSec),
      urgent: durationSec <= LOCATE_COUNTDOWN_URGENT_SECONDS,
    };
  }
  if (entry.confirmedStillOffered) {
    return {
      secondsLeft: 0,
      expired: false,
      showCountdown: false,
      label: null,
      ariaLabel: null,
      urgent: false,
    };
  }
  const elapsedSec = Math.floor(Math.max(0, nowMs - entry.firstSeenMs) / 1000);
  const secondsLeft = Math.max(0, durationSec - elapsedSec);
  const expired = secondsLeft <= 0;
  return {
    secondsLeft,
    expired,
    showCountdown: !expired,
    label: expired ? "Expired" : `${secondsLeft}s`,
    ariaLabel: expired ? "Offer expired" : formatCountdownAriaLabel(secondsLeft),
    urgent: !expired && secondsLeft <= LOCATE_COUNTDOWN_URGENT_SECONDS,
  };
}

export type LocateAcceptConfirmation = {
  accountId: string;
  generation: string;
  quoteReqId: string;
  acceptId: string;
  symbol: string;
  quantity: number | null;
  pricePerShare: number;
  totalCost: number | null;
};

export type LocateConfirmCloseReason =
  | "account_changed"
  | "quote_changed"
  | "attempt_used"
  | "offer_removed"
  | "status_changed"
  | "expired"
  | "price_changed"
  | "quantity_changed";

export function reconcileLocateAcceptConfirmation(
  confirmation: LocateAcceptConfirmation | null,
  current: {
    accountId: string;
    generation: string;
    quoteReqId: string | null;
    offers: readonly LocateOfferRow[];
    locallyExpiredIds?: ReadonlySet<string>;
    attemptUsed?: boolean;
  },
): { confirmation: LocateAcceptConfirmation | null; closedReason: LocateConfirmCloseReason | null } {
  if (!confirmation) return { confirmation: null, closedReason: null };
  if (
    confirmation.accountId !== current.accountId ||
    confirmation.generation !== current.generation
  ) {
    return { confirmation: null, closedReason: "account_changed" };
  }
  if (!current.quoteReqId || confirmation.quoteReqId !== current.quoteReqId) {
    return { confirmation: null, closedReason: "quote_changed" };
  }
  if (current.attemptUsed) {
    return { confirmation: null, closedReason: "attempt_used" };
  }
  const offer = current.offers.find((row) => row.id === confirmation.acceptId);
  if (!offer) {
    return { confirmation: null, closedReason: "offer_removed" };
  }
  if (offer.status !== "offered") {
    return { confirmation: null, closedReason: "status_changed" };
  }
  if (current.locallyExpiredIds?.has(confirmation.acceptId)) {
    return { confirmation: null, closedReason: "expired" };
  }
  if (offer.pricePerShare === null || offer.pricePerShare !== confirmation.pricePerShare) {
    return { confirmation: null, closedReason: "price_changed" };
  }
  if (offer.quantity !== confirmation.quantity) {
    return { confirmation: null, closedReason: "quantity_changed" };
  }
  return { confirmation, closedReason: null };
}

export function applyLocateOfferPatch(
  offers: readonly LocateOfferRow[],
  acceptId: string,
  patch: {
    pricePerShare?: number | null;
    quantity?: number | null;
    status?: LocateRowStatus;
    text?: string | null;
  },
): LocateOfferRow[] {
  return offers.map((row) => {
    if (row.id !== acceptId) return row;
    const pricePerShare = patch.pricePerShare !== undefined ? patch.pricePerShare : row.pricePerShare;
    const quantity = patch.quantity !== undefined ? patch.quantity : row.quantity;
    const status = patch.status !== undefined ? patch.status : row.status;
    const text = patch.text !== undefined ? patch.text : row.text;
    const totalCost = computeLocateCost(pricePerShare, quantity);
    return {
      ...row,
      pricePerShare,
      quantity,
      status,
      text,
      totalCost,
    };
  });
}

// ---------------------------------------------------------------------------
// Route JSON reply classifiers
// ---------------------------------------------------------------------------

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function finiteNumberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Maps `{ error }` route-level replies without `message` for HTTP 401/403/404. */
export function routeErrorStatusMessage(httpStatus: number, body: Record<string, unknown>): string | null {
  if (nonEmptyString(body.error) === null) return null;
  if (httpStatus === 401) return LOCATE_ROUTE_401_MESSAGE;
  if (httpStatus === 403) return LOCATE_ROUTE_403_MESSAGE;
  if (httpStatus === 404) return LOCATE_ROUTE_404_MESSAGE;
  return null;
}

function parseOfferRow(raw: unknown): LocateOfferRow | null {
  if (!isPlainObject(raw)) return null;
  const id = nonEmptyString(raw.id);
  if (!id) return null;
  const status =
    typeof raw.status === "string" && VALID_ROW_STATUSES.has(raw.status as LocateRowStatus)
      ? (raw.status as LocateRowStatus)
      : "unknown";
  const kind =
    typeof raw.kind === "string" && VALID_LOCATE_KINDS.has(raw.kind as LocateKind)
      ? (raw.kind as LocateKind)
      : "unknown";
  const rawLocateType =
    typeof raw.rawLocateType === "number" || typeof raw.rawLocateType === "string"
      ? raw.rawLocateType
      : null;
  const rawStatus =
    typeof raw.rawStatus === "number" || typeof raw.rawStatus === "string" ? raw.rawStatus : null;
  const pricePerShare = finiteNumberOrNull(raw.pricePerShare);
  const quantity = finiteNumberOrNull(raw.quantity);
  const rawTotal = finiteNumberOrNull(raw.totalCost);
  const totalCost = rawTotal !== null ? rawTotal : computeLocateCost(pricePerShare, quantity);
  const text = nonEmptyString(raw.text);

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
}

function parseInventoryRow(raw: unknown): LocateInventoryRow | null {
  if (!isPlainObject(raw)) return null;
  const symbol = nonEmptyString(raw.symbol)?.trim().toUpperCase();
  if (!symbol) return null;
  const available = finiteNumberOrNull(raw.available);
  const sold = finiteNumberOrNull(raw.sold);
  const toBeSold = finiteNumberOrNull(raw.toBeSold);
  const unavailable = finiteNumberOrNull(raw.unavailable);
  if (available === null || sold === null || toBeSold === null || unavailable === null) {
    return null;
  }
  const locateType =
    typeof raw.locateType === "string" && VALID_LOCATE_KINDS.has(raw.locateType as LocateKind)
      ? (raw.locateType as LocateKind)
      : "unknown";
  const rawLocateType =
    typeof raw.rawLocateType === "number" || typeof raw.rawLocateType === "string"
      ? raw.rawLocateType
      : null;

  return {
    symbol,
    available,
    sold,
    toBeSold,
    unavailable,
    locateType,
    rawLocateType,
  };
}

export type LocateQuoteViewState =
  | { kind: "etb"; symbol: string; message: string }
  | {
      kind: "quoted";
      quoteReqId: string;
      symbol: string;
      quantity: number;
      uncertain: boolean;
      notice: string | null;
    }
  | {
      kind: "error";
      outcome: string;
      error: string | null;
      message: string;
      retryAfterSeconds: number | null;
      retryHint: string | null;
      reconnect: boolean;
      reconnectHint: string | null;
    }
  | { kind: "unreadable"; message: string };

export function classifyLocateQuoteReply(params: {
  httpStatus: number;
  body: unknown;
  requestedSymbol: string;
  requestedQuantity: number;
}): LocateQuoteViewState {
  const { httpStatus, body, requestedSymbol, requestedQuantity } = params;
  if (!isPlainObject(body)) {
    return { kind: "unreadable", message: LOCATE_UNREADABLE_REPLY_MESSAGE };
  }

  if (body.ok === true) {
    if (body.kind === "etb") {
      const sym = (nonEmptyString(body.symbol) ?? requestedSymbol).trim().toUpperCase();
      return {
        kind: "etb",
        symbol: sym,
        message: `${sym} is easy to borrow. No locate needed.`,
      };
    }
    if (body.kind === "quoted") {
      const quoteReqId = nonEmptyString(body.quoteReqId);
      if (!quoteReqId) {
        return { kind: "unreadable", message: LOCATE_UNREADABLE_REPLY_MESSAGE };
      }
      const sym = (nonEmptyString(body.symbol) ?? requestedSymbol).trim().toUpperCase();
      const qty = finiteNumberOrNull(body.quantity) ?? requestedQuantity;
      const uncertain = body.uncertain === true;
      return {
        kind: "quoted",
        quoteReqId,
        symbol: sym,
        quantity: qty,
        uncertain,
        notice: uncertain ? LOCATE_UNCERTAIN_QUOTE_MESSAGE : null,
      };
    }
    return { kind: "unreadable", message: LOCATE_UNREADABLE_REPLY_MESSAGE };
  }

  const message = nonEmptyString(body.message) ?? routeErrorStatusMessage(httpStatus, body);
  if ((body.ok === false || httpStatus >= 400) && message !== null) {
    const rawRetry = finiteNumberOrNull(body.retryAfterSeconds);
    const retryAfterSeconds = rawRetry !== null && rawRetry > 0 ? Math.ceil(rawRetry) : null;
    const reconnect = body.reconnect === true;
    const error = nonEmptyString(body.error);
    const outcome = nonEmptyString(body.outcome) ?? error ?? "error";
    return {
      kind: "error",
      outcome,
      error,
      message,
      retryAfterSeconds,
      retryHint: retryAfterSeconds !== null ? `Try again in ${retryAfterSeconds} s.` : null,
      reconnect,
      reconnectHint: reconnect ? LOCATE_RECONNECT_HINT : null,
    };
  }

  return { kind: "unreadable", message: LOCATE_UNREADABLE_REPLY_MESSAGE };
}

export type LocateOffersViewState =
  | { kind: "rate_limited"; retryDelayMs: number }
  | {
      kind: "ok";
      quoteReqId: string;
      symbol: string | null;
      quantity: number | null;
      state: LocateQuoteOverallState;
      keepPolling: boolean;
      hasPendingSibling: boolean;
      offers: LocateOfferRow[];
    }
  | {
      kind: "error";
      error: string | null;
      message: string;
      reconnect: boolean;
      reconnectHint: string | null;
    }
  | { kind: "unreadable"; message: string };

export function classifyLocateOffersReply(params: {
  httpStatus: number;
  body: unknown;
}): LocateOffersViewState {
  const { httpStatus, body } = params;
  if (httpStatus === 429 || (isPlainObject(body) && body.ok === false && body.rateLimited === true)) {
    return { kind: "rate_limited", retryDelayMs: LOCATE_POLL_RATE_LIMIT_MS };
  }
  if (!isPlainObject(body)) {
    return { kind: "unreadable", message: LOCATE_UNREADABLE_REPLY_MESSAGE };
  }

  if (body.ok === true) {
    if (!Array.isArray(body.offers) || typeof body.keepPolling !== "boolean") {
      return { kind: "unreadable", message: LOCATE_UNREADABLE_REPLY_MESSAGE };
    }
    const quoteReqId = nonEmptyString(body.quoteReqId);
    if (!quoteReqId) {
      return { kind: "unreadable", message: LOCATE_UNREADABLE_REPLY_MESSAGE };
    }
    const parsedOffers: LocateOfferRow[] = [];
    for (const entry of body.offers) {
      const row = parseOfferRow(entry);
      if (!row) {
        return { kind: "unreadable", message: LOCATE_UNREADABLE_REPLY_MESSAGE };
      }
      parsedOffers.push(row);
    }
    const state =
      typeof body.state === "string" &&
      VALID_OVERALL_STATES.has(body.state as LocateQuoteOverallState)
        ? (body.state as LocateQuoteOverallState)
        : "unknown";
    return {
      kind: "ok",
      quoteReqId,
      symbol: nonEmptyString(body.symbol)?.trim().toUpperCase() ?? null,
      quantity: finiteNumberOrNull(body.quantity),
      state,
      keepPolling: body.keepPolling,
      hasPendingSibling: body.hasPendingSibling === true,
      offers: sortLocateOffers(parsedOffers, quoteReqId),
    };
  }

  const message = nonEmptyString(body.message) ?? routeErrorStatusMessage(httpStatus, body);
  if ((body.ok === false || httpStatus >= 400) && message !== null) {
    const reconnect = body.reconnect === true;
    return {
      kind: "error",
      error: nonEmptyString(body.error),
      message,
      reconnect,
      reconnectHint: reconnect ? LOCATE_RECONNECT_HINT : null,
    };
  }

  return { kind: "unreadable", message: LOCATE_UNREADABLE_REPLY_MESSAGE };
}

export type LocateAcceptViewState =
  | {
      kind: "accepted";
      quoteReqId: string | null;
      acceptId: string | null;
      offer: LocateOfferRow | null;
      message: string;
      attemptUsed: true;
    }
  | {
      kind: "price_changed";
      pricePerShare: number | null;
      outcome: string;
      message: string;
      attemptUsed: true;
    }
  | {
      kind: "quantity_changed";
      quantity: number;
      outcome: string;
      message: string;
      attemptUsed: true;
    }
  | {
      kind: "not_confirmed";
      outcome: "not_confirmed";
      message: string;
      reconnect: boolean;
      reconnectHint: string | null;
      attemptUsed: true;
    }
  | {
      kind: "error";
      outcome: string;
      error: string | null;
      message: string;
      offerStatus: string | null;
      reconnect: boolean;
      reconnectHint: string | null;
      attemptUsed: boolean;
    };

/** Whether an accept outcome consumed the single attempt allowed for the base quote id. */
export function isLocateAcceptAttemptUsed(reply: LocateAcceptViewState): boolean {
  return reply.attemptUsed;
}

function unconfirmedAcceptState(): LocateAcceptViewState {
  return {
    kind: "not_confirmed",
    outcome: "not_confirmed",
    message: LOCATE_ACCEPT_UNCONFIRMED_MESSAGE,
    reconnect: false,
    reconnectHint: null,
    attemptUsed: true,
  };
}

export function classifyLocateAcceptReply(params: {
  httpStatus: number;
  body: unknown;
  fallbackSymbol: string;
  fallbackQuantity: number | null;
}): LocateAcceptViewState {
  const { httpStatus, body, fallbackSymbol, fallbackQuantity } = params;
  if (!isPlainObject(body)) {
    return unconfirmedAcceptState();
  }

  if (body.ok === true) {
    if (body.status !== "accepted") {
      return unconfirmedAcceptState();
    }
    const offer = body.offer !== undefined && body.offer !== null ? parseOfferRow(body.offer) : null;
    const qty = offer?.quantity ?? fallbackQuantity;
    const sym = fallbackSymbol.trim().toUpperCase();
    const message =
      qty !== null && sym
        ? `Locate accepted: ${formatShares(qty)} ${sym}.`
        : sym
          ? `Locate accepted: ${sym}.`
          : "Locate accepted.";
    return {
      kind: "accepted",
      quoteReqId: nonEmptyString(body.quoteReqId),
      acceptId: nonEmptyString(body.acceptId),
      offer,
      message,
      attemptUsed: true,
    };
  }

  if (body.ok === false) {
    if (body.priceChanged === true) {
      const rawPrice = body.pricePerShare;
      let pricePerShare: number | null;
      if (rawPrice === null || rawPrice === undefined) {
        pricePerShare = null;
      } else {
        const parsed = finiteNumberOrNull(rawPrice);
        if (parsed === null || parsed <= 0) {
          return unconfirmedAcceptState();
        }
        pricePerShare = parsed;
      }
      const serverMessage = nonEmptyString(body.message);
      const fallbackMessage =
        pricePerShare !== null
          ? `The price changed to ${formatLocatePricePerShare(pricePerShare)} per share. Get a new quote.`
          : "The price changed. Get a new quote.";
      return {
        kind: "price_changed",
        pricePerShare,
        outcome: nonEmptyString(body.outcome) ?? "not_sent",
        message: serverMessage ?? fallbackMessage,
        attemptUsed: true,
      };
    }

    if (body.quantityChanged === true) {
      const quantity = finiteNumberOrNull(body.quantity);
      if (quantity === null || quantity <= 0) {
        return unconfirmedAcceptState();
      }
      const serverMessage = nonEmptyString(body.message);
      return {
        kind: "quantity_changed",
        quantity,
        outcome: nonEmptyString(body.outcome) ?? "not_sent",
        message:
          serverMessage ??
          `The quantity changed to ${formatShares(quantity)} shares. Get a new quote.`,
        attemptUsed: true,
      };
    }

    const message = nonEmptyString(body.message);
    if (message === null) {
      const routeFallback = routeErrorStatusMessage(httpStatus, body);
      if (routeFallback !== null) {
        const error = nonEmptyString(body.error);
        return {
          kind: "error",
          outcome: "not_sent",
          error,
          message: routeFallback,
          offerStatus: null,
          reconnect: false,
          reconnectHint: null,
          attemptUsed: false,
        };
      }
      return unconfirmedAcceptState();
    }

    if (body.outcome === "not_confirmed") {
      const reconnect = body.reconnect === true;
      return {
        kind: "not_confirmed",
        outcome: "not_confirmed",
        message,
        reconnect,
        reconnectHint: reconnect ? LOCATE_RECONNECT_HINT : null,
        attemptUsed: true,
      };
    }

    const reconnect = body.reconnect === true;
    const error = nonEmptyString(body.error);
    const outcome = nonEmptyString(body.outcome) ?? error ?? "error";
    const attemptUsed =
      outcome !== "not_sent" || (error !== null && ATTEMPT_CONSUMING_ERRORS.has(error));
    return {
      kind: "error",
      outcome,
      error,
      message,
      offerStatus: nonEmptyString(body.offerStatus),
      reconnect,
      reconnectHint: reconnect ? LOCATE_RECONNECT_HINT : null,
      attemptUsed,
    };
  }

  // Route-level pre-check error without `ok: false` (e.g. 401/403/404/400/409 before accept logic).
  const routeMessage = nonEmptyString(body.message) ?? routeErrorStatusMessage(httpStatus, body);
  if (httpStatus >= 400 && routeMessage !== null) {
    const error = nonEmptyString(body.error);
    const attemptUsed = error !== null && ATTEMPT_CONSUMING_ERRORS.has(error);
    return {
      kind: "error",
      outcome: "not_sent",
      error,
      message: routeMessage,
      offerStatus: null,
      reconnect: false,
      reconnectHint: null,
      attemptUsed,
    };
  }

  return unconfirmedAcceptState();
}

export type LocateInventoryViewState =
  | {
      kind: "ok";
      inventory: LocateInventoryRow[];
      totalLocateCosts: number | null;
    }
  | {
      kind: "error";
      error: string | null;
      message: string;
      reconnect: boolean;
      reconnectHint: string | null;
    }
  | { kind: "unreadable"; message: string };

export function classifyLocateInventoryReply(params: {
  httpStatus: number;
  body: unknown;
}): LocateInventoryViewState {
  const { httpStatus, body } = params;
  if (!isPlainObject(body)) {
    return { kind: "unreadable", message: LOCATE_UNREADABLE_REPLY_MESSAGE };
  }

  if (body.ok === true) {
    if (!Array.isArray(body.inventory)) {
      return { kind: "unreadable", message: LOCATE_UNREADABLE_REPLY_MESSAGE };
    }
    const inventory: LocateInventoryRow[] = [];
    for (const entry of body.inventory) {
      const row = parseInventoryRow(entry);
      if (!row) {
        return { kind: "unreadable", message: LOCATE_UNREADABLE_REPLY_MESSAGE };
      }
      inventory.push(row);
    }
    const totalLocateCosts =
      body.totalLocateCosts === null || body.totalLocateCosts === undefined
        ? null
        : finiteNumberOrNull(body.totalLocateCosts);
    return {
      kind: "ok",
      inventory,
      totalLocateCosts,
    };
  }

  const message = nonEmptyString(body.message) ?? routeErrorStatusMessage(httpStatus, body);
  if ((body.ok === false || httpStatus >= 400) && message !== null) {
    const reconnect = body.reconnect === true;
    return {
      kind: "error",
      error: nonEmptyString(body.error),
      message,
      reconnect,
      reconnectHint: reconnect ? LOCATE_RECONNECT_HINT : null,
    };
  }

  return { kind: "unreadable", message: LOCATE_UNREADABLE_REPLY_MESSAGE };
}

export type LocateCancelViewState =
  | {
      kind: "canceled";
      quoteReqId: string;
      offers: LocateOfferRow[];
      message: string;
    }
  | {
      kind: "expired";
      quoteReqId: string;
      offers: LocateOfferRow[];
    }
  | {
      kind: "rejected";
      quoteReqId: string;
      offers: LocateOfferRow[];
    }
  | {
      kind: "already_accepted";
      message: string;
      offers: LocateOfferRow[] | null;
    }
  | {
      kind: "error";
      outcome: string;
      error: string | null;
      message: string;
      /** False when the decline may have reached TradeZero: Accept must not be offered again. */
      canAccept: boolean;
      reconnect: boolean;
      reconnectHint: string | null;
    };

/** What to show when the decline request got no readable answer: it may have been sent. */
export const LOCATE_CANCEL_NO_ANSWER_VIEW: Extract<LocateCancelViewState, { kind: "error" }> = {
  kind: "error",
  outcome: "unreadable",
  error: null,
  message: LOCATE_CANCEL_UNCONFIRMED_MESSAGE,
  canAccept: false,
  reconnect: false,
  reconnectHint: null,
};

export function classifyLocateCancelReply(params: {
  httpStatus: number;
  body: unknown;
}): LocateCancelViewState {
  const { httpStatus, body } = params;
  if (!isPlainObject(body)) {
    return LOCATE_CANCEL_NO_ANSWER_VIEW;
  }

  const parseOffersList = (raw: unknown, quoteReqId: string | null): LocateOfferRow[] | null => {
    if (!Array.isArray(raw)) return null;
    const parsed: LocateOfferRow[] = [];
    for (const entry of raw) {
      const row = parseOfferRow(entry);
      if (!row) return null;
      parsed.push(row);
    }
    return sortLocateOffers(parsed, quoteReqId);
  };

  if (body.ok === true) {
    const quoteReqId = nonEmptyString(body.quoteReqId);
    const offers = quoteReqId ? parseOffersList(body.offers, quoteReqId) : null;
    if (!quoteReqId || !offers) {
      return LOCATE_CANCEL_NO_ANSWER_VIEW;
    }
    // Never say "Nothing was charged" when any row of this quote shows Filled.
    if (offers.some((row) => row.status === "filled")) {
      return { kind: "already_accepted", message: LOCATE_CANCEL_ALREADY_ACCEPTED_MESSAGE, offers };
    }
    if (body.status === "canceled") {
      if (!offers.some((row) => row.status === "canceled")) {
        return LOCATE_CANCEL_NO_ANSWER_VIEW;
      }
      return {
        kind: "canceled",
        quoteReqId,
        offers,
        message: LOCATE_DECLINED_MESSAGE,
      };
    }
    if (body.status === "expired") {
      return {
        kind: "expired",
        quoteReqId,
        offers,
      };
    }
    if (body.status === "rejected") {
      return {
        kind: "rejected",
        quoteReqId,
        offers,
      };
    }
    return LOCATE_CANCEL_NO_ANSWER_VIEW;
  }

  if (body.error === "already_accepted") {
    const quoteReqId = nonEmptyString(body.quoteReqId);
    const offers = Array.isArray(body.offers) ? parseOffersList(body.offers, quoteReqId) : null;
    return {
      kind: "already_accepted",
      message: LOCATE_CANCEL_ALREADY_ACCEPTED_MESSAGE,
      offers,
    };
  }

  // The server's flood guard (lib/tradeZeroRateGuard.ts) answered before the connection was read:
  // nothing was sent, so Accept and Decline both stay, with the guard's one plain line.
  if (body.error === TRADING_DESK_SLOW_DOWN_CODE) {
    return {
      kind: "error",
      outcome: "not_sent",
      error: TRADING_DESK_SLOW_DOWN_CODE,
      message: TRADING_DESK_SLOW_DOWN_MESSAGE,
      canAccept: true,
      reconnect: false,
      reconnectHint: null,
    };
  }

  const reconnect = body.reconnect === true;
  const error = nonEmptyString(body.error);
  const serverOutcome = nonEmptyString(body.outcome);
  const outcome = serverOutcome ?? error ?? (httpStatus >= 400 ? `http_${httpStatus}` : "error");
  // The server says whether Accept can still be sent. A refusal from the route itself (sign-in,
  // permission, bad request: 4xx with an error code and no outcome) never reached TradeZero either.
  // Anything else is treated as "the decline may have been sent".
  const routeRefusal =
    body.canAccept === undefined && serverOutcome === null && error !== null && httpStatus >= 400 && httpStatus < 500;
  const canAccept = body.canAccept === true || routeRefusal;
  const message =
    error === "accept_attempted"
      ? LOCATE_CANCEL_ACCEPT_ATTEMPTED_MESSAGE
      : !canAccept
        ? LOCATE_CANCEL_UNCONFIRMED_MESSAGE
        : serverOutcome === "rejected"
          ? LOCATE_CANCEL_REFUSED_MESSAGE
          : LOCATE_CANCEL_FAILED_MESSAGE;
  return {
    kind: "error",
    outcome,
    error,
    message,
    canAccept: canAccept || error === "accept_attempted",
    reconnect,
    reconnectHint: reconnect ? LOCATE_RECONNECT_HINT : null,
  };
}
