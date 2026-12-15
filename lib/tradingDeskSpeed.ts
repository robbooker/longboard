// Pure client-safe helpers for Trading Desk speed-ups:
// 1. Pre-filling the order ticket once per confirmed locate accept (symbol, 100 shares, Short).
// 2. Click-to-fill from the compact Desk Gainers list into the locate and order-ticket symbol boxes.
// Never sends, modifies, or cancels any order or locate.
import type { TradeZeroOrderType, TradeZeroTraderAction } from "@/lib/tradeZeroOrders";

/** Always 100 shares when pre-filling the order ticket from a confirmed locate. */
export const LOCATE_AUTOFILL_SHARES = "100";

/** Side selected when pre-filling the order ticket from a confirmed locate. */
export const LOCATE_AUTOFILL_ACTION: TradeZeroTraderAction = "Short";

/** Ticket's default order type for a fresh symbol. */
export const LOCATE_AUTOFILL_ORDER_TYPE: TradeZeroOrderType = "Limit";

/** Duration (ms) to show the small notice under the ticket when replacing a different typed symbol. */
export const LOCATE_FILL_NOTICE_MS = 5_000;

/** Duration (ms) for the gentle visual highlight on the ticket after a locate fill. */
export const LOCATE_FILL_HIGHLIGHT_MS = 2_400;

/** LocalStorage key remembering whether the desk's Gainers panel is collapsed on this device. */
export const DESK_GAINERS_COLLAPSED_STORAGE_KEY = "longboard-desk-gainers-collapsed-v1";

export type OrderTicketBusyState = {
  hasReviewOpen: boolean;
  submitting: boolean;
  /** The ticket holds an open order the member is changing: a fill would turn that change into a new order. */
  editing?: boolean;
};

export type TicketDraftSnapshot = {
  symbol: string;
  shares: string;
  action: TradeZeroTraderAction;
  orderType: TradeZeroOrderType;
  limitPrice: string;
  stopPrice: string;
};

export type LocateAcceptedFillInput = {
  /** Unique key for this confirmed accept (e.g. accountId + acceptId). */
  acceptKey: string;
  /** Located symbol (may include a `.SU` single-use suffix). */
  symbol: string;
};

export type LocateAcceptedFillResult =
  | {
      applied: false;
      reason: "empty_symbol" | "already_handled" | "ticket_busy";
      handledKeys: ReadonlySet<string>;
    }
  | {
      applied: true;
      next: TicketDraftSnapshot;
      /** Non-null only when a different non-empty symbol was replaced in the ticket. */
      notice: string | null;
      handledKeys: ReadonlySet<string>;
    };

export type GainerClickFillResult = {
  symbol: string;
  fillLocate: boolean;
  fillTicket: boolean;
};

/**
 * Normalises a located symbol to the real stock ticker: trims, uppercases, and strips
 * a trailing `.SU` suffix (single-use locate variant) if present.
 */
export function normalizeLocateAcceptedSymbol(raw: string): string {
  const upper = raw.trim().toUpperCase();
  if (!upper) return "";
  return upper.endsWith(".SU") ? upper.slice(0, -3) : upper;
}

/** Formats the small notice shown under the ticket when a locate replaces a different typed symbol. */
export function formatLocateFillNotice(symbol: string): string {
  return `Filled in from your ${symbol} locate.`;
}

/** True when the member has a pending confirmation open, an order being sent, or an open order loaded for a change. */
export function isOrderTicketBusy(state: OrderTicketBusyState): boolean {
  return state.hasReviewOpen || state.submitting || state.editing === true;
}

/**
 * Decides how a confirmed locate accept updates the order ticket:
 * - Strips `.SU` and uppercases the symbol.
 * - Runs at most once per `acceptKey` (never again on re-renders or polls).
 * - If the ticket has a pending confirmation open or an order in flight, leaves the ticket untouched
 *   and still records `acceptKey` as handled so it cannot ambush the member later.
 * - Otherwise sets symbol, 100 shares, Short, and the ticket's normal fresh defaults (Limit, blank prices).
 * - Emits the small replacement notice only when the ticket held a different non-empty symbol.
 */
export function resolveLocateAcceptedTicketFill(params: {
  input: LocateAcceptedFillInput;
  current: Pick<TicketDraftSnapshot, "symbol">;
  busy: OrderTicketBusyState;
  handledKeys: ReadonlySet<string>;
}): LocateAcceptedFillResult {
  const symbol = normalizeLocateAcceptedSymbol(params.input.symbol);
  if (!symbol) {
    return { applied: false, reason: "empty_symbol", handledKeys: params.handledKeys };
  }

  const key = params.input.acceptKey.trim();
  if (!key || params.handledKeys.has(key)) {
    return { applied: false, reason: "already_handled", handledKeys: params.handledKeys };
  }

  const nextHandled = new Set<string>(params.handledKeys);
  nextHandled.add(key);

  if (isOrderTicketBusy(params.busy)) {
    return { applied: false, reason: "ticket_busy", handledKeys: nextHandled };
  }

  const previousSymbol = params.current.symbol.trim().toUpperCase();
  const replacedDifferentSymbol = previousSymbol.length > 0 && previousSymbol !== symbol;

  return {
    applied: true,
    next: {
      symbol,
      shares: LOCATE_AUTOFILL_SHARES,
      action: LOCATE_AUTOFILL_ACTION,
      orderType: LOCATE_AUTOFILL_ORDER_TYPE,
      limitPrice: "",
      stopPrice: "",
    },
    notice: replacedDifferentSymbol ? formatLocateFillNotice(symbol) : null,
    handledKeys: nextHandled,
  };
}

/**
 * Decides which boxes a click on a Gainers ticker fills:
 * - Always fills the locate/borrow symbol box.
 * - Fills the order ticket symbol box unless a confirmation is open or an order is being sent.
 * - Never changes quantity, side, order type, or price, and never sends anything.
 */
export function resolveGainerClickFill(
  rawSymbol: string,
  ticketBusy: OrderTicketBusyState,
): GainerClickFillResult | null {
  const symbol = rawSymbol.trim().toUpperCase();
  if (!symbol) return null;
  return {
    symbol,
    fillLocate: true,
    fillTicket: !isOrderTicketBusy(ticketBusy),
  };
}

/**
 * Whether the desk Gainers panel should subscribe/render for this viewer:
 * requires an active trading ticket (`canTrade`), permission to read the gainers room
 * (`canReadGainers`), and an authorized data payload (`rows !== null` once loaded).
 */
export function canSubscribeDeskGainers(params: {
  canTrade: boolean;
  canReadGainers: boolean;
}): boolean {
  return params.canTrade && params.canReadGainers;
}

export function shouldRenderDeskGainers(params: {
  canTrade: boolean;
  canReadGainers: boolean;
  rows: readonly unknown[] | null;
}): boolean {
  return canSubscribeDeskGainers(params) && params.rows !== null;
}
