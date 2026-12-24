// #662 Trade from a Booker Stock Club alert: the small ticket's rules that need no server. Every
// order rule here is the Trading Desk's own (lib/tradeZeroOrders.ts): the ticket only fixes the
// symbol to the alert's and the order type to Limit, and words the status TradeZero sent back.
// Nothing in this file sends, changes or cancels an order, and nothing suggests a size.
import {
  UNRESOLVED_POLL_DURATION_MS,
  formatOrderOutcomeMessage,
  isValidOrderPrice,
  parseIntegerInput,
  parsePositiveNumberInput,
  parseTradeZeroOrderResult,
  traderActionToFields,
  validateTradeZeroOrder,
  type PlaceOrderClassification,
  type TradeZeroOrderResult,
  type TradeZeroOrderValidationResult,
  type TradeZeroRouteInfo,
  type TradeZeroTimeInForce,
} from "@/lib/tradeZeroOrders";

/** Rob's decision 1: the alert ticket opens a position, long or short. Getting out is on the desk. */
export const ALERT_TRADE_ACTIONS = ["Buy", "Short"] as const;
export type AlertTradeAction = (typeof ALERT_TRADE_ACTIONS)[number];

/** Rob's decision 3: limit orders only. */
export const ALERT_TRADE_ORDER_TYPE = "Limit" as const;

/** Shown whenever an order's result is not known. The ticket never sends it again by itself. */
export const ALERT_TRADE_UNCONFIRMED_MESSAGE = "We could not confirm this order. Check the Trading Desk before trying again.";
export const ALERT_TRADE_CHOOSE_SIDE_MESSAGE = "Choose Buy or Short.";

/**
 * A price as the limit box takes it: 2 decimals at $1 and over, 4 under $1 (the desk's own price
 * rule, isValidOrderPrice). Null for a missing or unusable price, so there is nothing to tap.
 */
export function alertPriceFill(price: number | null | undefined): string | null {
  if (typeof price !== "number" || !Number.isFinite(price) || price <= 0) return null;
  const rounded = Number(price.toFixed(price >= 1 ? 2 : 4));
  if (!isValidOrderPrice(rounded)) return null;
  return rounded.toFixed(rounded >= 1 ? 2 : 4);
}

/** The same price for reading: "$2.50", or a dash when there is none. */
export function alertPriceText(price: number | null | undefined): string {
  const fill = alertPriceFill(price);
  return fill === null ? "—" : `$${fill}`;
}

export type AlertOrderDraft = {
  /** The alert's symbol. The ticket has no symbol box. */
  symbol: string;
  /** Neither side is picked in advance. */
  action: AlertTradeAction | null;
  /** As typed. Blank until the member types a number: the ticket never fills this in. */
  shares: string;
  /** As typed, or tapped from one of the two prices. */
  limitPrice: string;
  timeInForce: TradeZeroTimeInForce;
  route: string;
  routeInfo?: TradeZeroRouteInfo | null;
  clientOrderId: string;
};

/**
 * The order the review step will show, or why not. A side must be chosen; after that every check is
 * the desk's validateTradeZeroOrder, with the order type fixed to Limit.
 */
export function buildAlertOrder(draft: AlertOrderDraft): TradeZeroOrderValidationResult {
  if (!draft.action || !(ALERT_TRADE_ACTIONS as readonly string[]).includes(draft.action)) {
    return { ok: false, code: "no_side", message: ALERT_TRADE_CHOOSE_SIDE_MESSAGE };
  }
  const { side, openClose } = traderActionToFields(draft.action);
  return validateTradeZeroOrder(
    {
      securityType: "Stock",
      symbol: draft.symbol,
      side,
      openClose,
      orderType: ALERT_TRADE_ORDER_TYPE,
      orderQuantity: parseIntegerInput(draft.shares),
      timeInForce: draft.timeInForce,
      limitPrice: parsePositiveNumberInput(draft.limitPrice),
      clientOrderId: draft.clientOrderId,
      route: draft.route,
    },
    { routeInfo: draft.routeInfo ?? null },
  );
}

/** Shares times the limit price, once both are numbers; null until then. Arithmetic only. */
export function alertOrderValue(shares: string, limitPrice: string): number | null {
  const quantity = parseIntegerInput(shares);
  const price = parsePositiveNumberInput(limitPrice);
  if (!Number.isFinite(quantity) || quantity <= 0 || price === undefined || !Number.isFinite(price) || price <= 0) return null;
  return Number((quantity * price).toFixed(4));
}

export type AlertOrderState = "accepted" | "pending_new" | "partial" | "filled" | "rejected" | "canceled" | "expired" | "done" | "pending_cancel" | "other";

export type AlertOrderStatusView = {
  state: AlertOrderState;
  tone: "ok" | "rejected" | "pending";
  /** What the ticket says, built from TradeZero's own status and reason. */
  headline: string;
  /** TradeZero's status word as it sent it. */
  tradeZeroStatus: string;
  /** True when TradeZero's status says the order is over (nothing more will happen to it). */
  final: boolean;
};

const statusKey = (status: string) => status.toLowerCase().replace(/[^a-z]/g, "");

// TradeZero's status words, however it spells them, grouped the way the desk reads them
// (formatOrderOutcomeMessage for a ticket's result, the Orders table's "Working", "Pending",
// "Partially filled", "Pending cancel"). A word in none of these groups is shown as TradeZero sent it.
const PARTIAL_KEYS = new Set(["partiallyfilled", "partialfill", "partialfilled", "partiallyfill", "partial", "partfilled", "partfill"]);
const PENDING_NEW_KEYS = new Set(["pendingnew", "pending"]);
const ACCEPTED_KEYS = new Set(["new", "accepted", "open", "working"]);
const CANCELED_KEYS = new Set(["canceled", "cancelled"]);
const DONE_KEYS = new Set(["doneforday", "done"]);

const sharesOf = (order: TradeZeroOrderResult): string =>
  order.executed !== null && order.executed > 0 && order.orderQuantity !== null && order.orderQuantity > 0
    ? ` (${order.executed.toLocaleString("en-US")} of ${order.orderQuantity.toLocaleString("en-US")} shares)`
    : "";

/**
 * What the ticket says about an order, from the order TradeZero returned. The words are the desk's
 * own (formatOrderOutcomeMessage). Only TradeZero's "Filled" reads as filled; an order with shares
 * already executed never reads "not filled yet", whatever its status word; a pending order is not
 * called accepted; and a status word this code does not know is shown as TradeZero sent it.
 */
export function alertOrderStatus(order: TradeZeroOrderResult): AlertOrderStatusView {
  const key = statusKey(order.orderStatus);
  const base = { tradeZeroStatus: order.orderStatus };
  const desk = (status: string) => formatOrderOutcomeMessage({ ...order, orderStatus: status }).headline;
  const someFilled = order.executed !== null && order.executed > 0;
  if (key === "rejected") return { ...base, state: "rejected", tone: "rejected", headline: desk("Rejected"), final: true };
  if (key === "filled") return { ...base, state: "filled", tone: "ok", headline: desk("Filled"), final: true };
  if (CANCELED_KEYS.has(key)) {
    return { ...base, state: "canceled", tone: "ok", headline: someFilled ? `Canceled, partly filled${sharesOf(order)}` : desk("Canceled"), final: true };
  }
  if (key === "expired") return { ...base, state: "expired", tone: "ok", headline: someFilled ? `Expired, partly filled${sharesOf(order)}` : desk("Expired"), final: true };
  if (DONE_KEYS.has(key)) return { ...base, state: "done", tone: "ok", headline: someFilled ? `Done for day, partly filled${sharesOf(order)}` : desk("DoneForDay"), final: true };
  if (key === "pendingcancel") return { ...base, state: "pending_cancel", tone: "pending", headline: `${desk("PendingCancel")}${someFilled ? `, partly filled${sharesOf(order)}` : ""}`, final: false };
  // A partial fill by TradeZero's word, or by its numbers on an order it still calls open.
  if (PARTIAL_KEYS.has(key) || (someFilled && (ACCEPTED_KEYS.has(key) || PENDING_NEW_KEYS.has(key)))) {
    const done = order.leavesQuantity !== null && order.leavesQuantity <= 0;
    return { ...base, state: "partial", tone: "ok", headline: `${desk("PartiallyFilled")}${sharesOf(order)}`, final: done };
  }
  if (PENDING_NEW_KEYS.has(key)) return { ...base, state: "pending_new", tone: "pending", headline: "Pending at TradeZero. Not filled yet.", final: false };
  if (ACCEPTED_KEYS.has(key)) return { ...base, state: "accepted", tone: "ok", headline: "Accepted by TradeZero. Working, not filled yet.", final: false };
  const word = order.orderStatus.trim();
  return { ...base, state: "other", tone: "pending", headline: word ? `Status from TradeZero: ${word}${someFilled ? sharesOf(order) : ""}` : "TradeZero sent no status for this order.", final: false };
}

/** Shown when the server refuses a new order because an EARLIER one is still unconfirmed. Nothing was sent. */
export const ALERT_TRADE_EARLIER_UNCONFIRMED_MESSAGE = "An earlier order has not been confirmed yet. Check the Trading Desk.";

export type AlertPlaceOutcome =
  /** TradeZero answered: show its status. */
  | { kind: "status"; clientOrderId: string; status: AlertOrderStatusView }
  /** The server refused before anything was sent: show its reason. */
  | { kind: "not_sent"; message: string; reconnect: boolean }
  /** The server refused because an earlier order is still unconfirmed. This one was not sent. */
  | { kind: "earlier_unconfirmed"; message: string; earlierOrderId: string | null }
  /** This order's result is unknown. Show the check-the-desk message; never send again. */
  | { kind: "unconfirmed"; message: string };

/**
 * Turns the desk's own reading of the place-order reply (classifyPlaceOrderResponse) into what the
 * alert ticket shows. `body` is the reply itself, for the order TradeZero returned.
 */
export function alertPlaceOutcome(classified: PlaceOrderClassification, body: unknown): AlertPlaceOutcome {
  if (classified.kind === "unresolved") return { kind: "unconfirmed", message: ALERT_TRADE_UNCONFIRMED_MESSAGE };
  if (classified.kind === "not_sent") {
    // The server is still holding an EARLIER order it could not confirm. This order was not sent.
    if (classified.error === "unconfirmed_order") {
      return { kind: "earlier_unconfirmed", message: ALERT_TRADE_EARLIER_UNCONFIRMED_MESSAGE, earlierOrderId: classified.unconfirmedOrder?.id ?? null };
    }
    return {
      kind: "not_sent",
      message: classified.message,
      reconnect: classified.error === "reconnect_required" || classified.error === "not_connected",
    };
  }
  const order = parseTradeZeroOrderResult(body && typeof body === "object" ? (body as Record<string, unknown>).order : null);
  if (order) return { kind: "status", clientOrderId: classified.clientOrderId, status: alertOrderStatus(order) };
  // A confirmed reply always carries the order; without it, say only what the server's headline said.
  const rejected = classified.feedback.kind === "rejected";
  return {
    kind: "status",
    clientOrderId: classified.clientOrderId,
    status: {
      state: rejected ? "rejected" : "other",
      tone: rejected ? "rejected" : "pending",
      headline: classified.feedback.headline,
      tradeZeroStatus: "",
      final: rejected,
    },
  };
}

/**
 * Reads the desk's order look-up reply (GET /api/trading-desk/tradezero/order/<id>) for a status
 * check. Null when it carries no order: the ticket then keeps showing the last status TradeZero sent.
 */
export function alertLookupStatus(httpStatus: number, body: unknown): AlertOrderStatusView | null {
  if (httpStatus !== 200 || !body || typeof body !== "object") return null;
  const reply = body as Record<string, unknown>;
  if (reply.ok !== true) return null;
  const order = parseTradeZeroOrderResult(reply.order);
  return order ? alertOrderStatus(order) : null;
}

/**
 * Whether the ticket looks the order's status up again by itself: only while TradeZero says it is
 * still open, and only for the desk's own two-minute window. A look-up reads; it never sends.
 */
export function shouldFollowAlertOrder(status: AlertOrderStatusView | null, startedAtMs: number, nowMs: number): boolean {
  if (!status || status.final) return false;
  return nowMs - startedAtMs < UNRESOLVED_POLL_DURATION_MS;
}
