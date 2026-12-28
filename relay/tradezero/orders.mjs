// #613 TradeZero order & /trade request validation for the fixed-IP relay (plain Node, zero deps).
// Mirrors lib/tradeZeroOrders.ts; kept strictly in sync and verified by cross-check tests.

import { ACCOUNT_ID_RE, CLIENT_ORDER_ID_RE, ORDER_PATH_ID_RE, SYMBOL_RE } from "./guard.mjs";

export const TRADE_ACTIONS = Object.freeze(["place", "cancel", "cancelAll", "getOrder", "routes"]);
export const ORDER_SIDES = Object.freeze(["Buy", "Sell"]);
export const ORDER_OPEN_CLOSE = Object.freeze(["Open", "Close"]);
export const ORDER_TYPES = Object.freeze(["Market", "Limit", "Stop", "StopLimit"]);
export const ORDER_TIFS = Object.freeze([
  "Day",
  "Day_Plus",
  "GoodTillCancel",
  "GTC_Plus",
  "AtTheOpening",
  "ImmediateOrCancel",
  "FillOrKill",
]);

export const MIN_ORDER_QUANTITY = 1;
// A format bound only (catches a garbled number), not a trading limit: TradeZero decides size.
export const MAX_ORDER_QUANTITY = 1_000_000_000;
export const MAX_PRICE = 1_000_000_000;
export const ROUTE_NAME_RE = /^[A-Za-z0-9._-]{1,32}$/;

const ALLOWED_ORDER_KEYS = new Set([
  "securityType",
  "symbol",
  "side",
  "openClose",
  "orderType",
  "orderQuantity",
  "timeInForce",
  "limitPrice",
  "stopPrice",
  "clientOrderId",
  "route",
]);

const ALLOWED_TRADE_KEYS_BY_ACTION = Object.freeze({
  place: new Set(["sealed", "action", "accountId", "order"]),
  cancel: new Set(["sealed", "action", "accountId", "clientOrderId", "forReplace"]),
  getOrder: new Set(["sealed", "action", "accountId", "clientOrderId"]),
  cancelAll: new Set(["sealed", "action", "accountId", "symbol"]),
  routes: new Set(["sealed", "action", "accountId"]),
});

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Validates a positive stock price: max 4 decimals under $1, max 2 decimals when >= $1. */
export function isValidOrderPrice(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > MAX_PRICE) {
    return false;
  }
  const maxDecimals = value >= 1 ? 2 : 4;
  return Number(value.toFixed(maxDecimals)) === value;
}

/**
 * Validates a TradeZero place-order payload against every API and safety rule.
 * Rejects unknown fields, invalid types/ranges/decimals, and disallowed combinations.
 * Returns `{ ok: true, order }` with ONLY whitelisted fields, or `{ ok: false, code, message }`.
 */
export function validatePlaceOrder(raw) {
  if (!isPlainObject(raw)) {
    return { ok: false, code: "invalid_order", message: "Order must be an object." };
  }

  for (const key of Object.keys(raw)) {
    if (!ALLOWED_ORDER_KEYS.has(key)) {
      return { ok: false, code: "unknown_field", message: `Unknown order field: ${key}` };
    }
  }

  if (raw.securityType !== undefined && raw.securityType !== "Stock") {
    return { ok: false, code: "invalid_security_type", message: "Only Stock orders are supported." };
  }

  if (typeof raw.symbol !== "string") {
    return { ok: false, code: "invalid_symbol", message: "Symbol is required." };
  }
  const symbol = raw.symbol.trim().toUpperCase();
  if (!SYMBOL_RE.test(symbol)) {
    return {
      ok: false,
      code: "invalid_symbol",
      message: "Symbol must be 1–12 characters (letters, numbers, ., _, -).",
    };
  }

  if (typeof raw.side !== "string" || !ORDER_SIDES.includes(raw.side)) {
    return { ok: false, code: "invalid_side", message: "Side must be Buy or Sell." };
  }

  if (typeof raw.openClose !== "string" || !ORDER_OPEN_CLOSE.includes(raw.openClose)) {
    return { ok: false, code: "invalid_open_close", message: "openClose must be Open or Close." };
  }

  if (typeof raw.orderType !== "string" || !ORDER_TYPES.includes(raw.orderType)) {
    return {
      ok: false,
      code: "invalid_order_type",
      message: "Order type must be Market, Limit, Stop, or StopLimit.",
    };
  }

  if (
    typeof raw.orderQuantity !== "number" ||
    !Number.isSafeInteger(raw.orderQuantity) ||
    raw.orderQuantity < MIN_ORDER_QUANTITY ||
    raw.orderQuantity > MAX_ORDER_QUANTITY
  ) {
    return {
      ok: false,
      code: "invalid_quantity",
      message: "Shares must be a whole number from 1 to 1,000,000.",
    };
  }

  if (typeof raw.timeInForce !== "string" || !ORDER_TIFS.includes(raw.timeInForce)) {
    return { ok: false, code: "invalid_tif", message: "Unsupported time in force." };
  }

  if (typeof raw.clientOrderId !== "string" || !CLIENT_ORDER_ID_RE.test(raw.clientOrderId)) {
    return {
      ok: false,
      code: "invalid_client_order_id",
      message: "clientOrderId must be 1–32 letters, numbers, or hyphens.",
    };
  }

  if (typeof raw.route !== "string" || !ROUTE_NAME_RE.test(raw.route.trim())) {
    return { ok: false, code: "invalid_route", message: "A valid route is required." };
  }
  const route = raw.route.trim();

  const needsLimit = raw.orderType === "Limit" || raw.orderType === "StopLimit";
  const needsStop = raw.orderType === "Stop" || raw.orderType === "StopLimit";

  let limitPrice;
  if (needsLimit) {
    if (!isValidOrderPrice(raw.limitPrice)) {
      return {
        ok: false,
        code: "invalid_limit_price",
        message: "Limit price must be above 0 (up to 2 decimals at $1+, up to 4 decimals under $1).",
      };
    }
    limitPrice = raw.limitPrice;
  } else if (raw.limitPrice !== undefined) {
    return {
      ok: false,
      code: "unexpected_limit_price",
      message: `${raw.orderType} orders must not include a limit price.`,
    };
  }

  let stopPrice;
  if (needsStop) {
    if (!isValidOrderPrice(raw.stopPrice)) {
      return {
        ok: false,
        code: "invalid_stop_price",
        message: "Stop price must be above 0 (up to 2 decimals at $1+, up to 4 decimals under $1).",
      };
    }
    stopPrice = raw.stopPrice;
  } else if (raw.stopPrice !== undefined) {
    return {
      ok: false,
      code: "unexpected_stop_price",
      message: `${raw.orderType} orders must not include a stop price.`,
    };
  }

  // TradeZero order type / time-in-force combination rules
  if (raw.orderType === "Market" && (raw.timeInForce === "GoodTillCancel" || raw.timeInForce === "GTC_Plus")) {
    return {
      ok: false,
      code: "invalid_combination",
      message: "Market orders cannot use GTC or GTC+.",
    };
  }

  if ((raw.orderType === "Market" || raw.orderType === "Stop") && raw.timeInForce === "Day_Plus") {
    return {
      ok: false,
      code: "invalid_combination",
      message: "Market and Stop orders cannot use Day+.",
    };
  }

  if (raw.orderType === "Stop" && raw.timeInForce === "GTC_Plus") {
    return {
      ok: false,
      code: "invalid_combination",
      message: "Stop orders cannot use GTC+.",
    };
  }

  if (raw.timeInForce === "AtTheOpening" && raw.orderType !== "Market" && raw.orderType !== "Limit") {
    return {
      ok: false,
      code: "invalid_combination",
      message: "At the open is only allowed for Market or Limit orders.",
    };
  }

  // Stop-Limit sanity check
  if (raw.orderType === "StopLimit") {
    if (raw.side === "Buy" && limitPrice < stopPrice) {
      return {
        ok: false,
        code: "invalid_stop_limit_prices",
        message: "Buy stop-limit orders require limit price to be at least the stop price.",
      };
    }
    if (raw.side === "Sell" && limitPrice > stopPrice) {
      return {
        ok: false,
        code: "invalid_stop_limit_prices",
        message: "Sell stop-limit orders require limit price to be at most the stop price.",
      };
    }
  }

  const clean = {
    securityType: "Stock",
    symbol,
    side: raw.side,
    openClose: raw.openClose,
    orderType: raw.orderType,
    orderQuantity: raw.orderQuantity,
    timeInForce: raw.timeInForce,
    clientOrderId: raw.clientOrderId,
    route,
  };
  if (limitPrice !== undefined) clean.limitPrice = limitPrice;
  if (stopPrice !== undefined) clean.stopPrice = stopPrice;

  return { ok: true, order: clean };
}

/**
 * Validates the entire signed POST /trade JSON payload.
 * Whitelists top-level fields per action so raw paths or unknown fields can never pass through.
 */
export function validateTradeRequest(bodyObj) {
  if (!isPlainObject(bodyObj)) {
    return { ok: false, code: "invalid_params", message: "Request body must be a JSON object." };
  }

  const action = bodyObj.action;
  if (typeof action !== "string" || !TRADE_ACTIONS.includes(action)) {
    return { ok: false, code: "invalid_action", message: "Unsupported trade action." };
  }

  const allowedKeys = ALLOWED_TRADE_KEYS_BY_ACTION[action];
  for (const key of Object.keys(bodyObj)) {
    if (!allowedKeys.has(key)) {
      return { ok: false, code: "unknown_field", message: `Unknown field for ${action}: ${key}` };
    }
  }

  if (typeof bodyObj.sealed !== "string" || bodyObj.sealed.length === 0) {
    return { ok: false, code: "invalid_sealed_token", message: "Missing sealed token." };
  }

  if (typeof bodyObj.accountId !== "string" || !ACCOUNT_ID_RE.test(bodyObj.accountId)) {
    return { ok: false, code: "invalid_account", message: "Invalid accountId." };
  }

  if (action === "place") {
    const orderCheck = validatePlaceOrder(bodyObj.order);
    if (!orderCheck.ok) {
      return orderCheck;
    }
    return {
      ok: true,
      request: {
        action,
        sealed: bodyObj.sealed,
        accountId: bodyObj.accountId,
        order: orderCheck.order,
      },
    };
  }

  if (action === "cancel" || action === "getOrder") {
    if (bodyObj.forReplace !== undefined && bodyObj.forReplace !== true) {
      return { ok: false, code: "invalid_replace", message: "Invalid replacement flag." };
    }
    if (typeof bodyObj.clientOrderId !== "string" || !ORDER_PATH_ID_RE.test(bodyObj.clientOrderId)) {
      return { ok: false, code: "invalid_client_order_id", message: "Invalid clientOrderId." };
    }
    return {
      ok: true,
      request: {
        action,
        sealed: bodyObj.sealed,
        accountId: bodyObj.accountId,
        clientOrderId: bodyObj.clientOrderId,
        ...(bodyObj.forReplace ? { forReplace: true } : {}),
      },
    };
  }

  if (action === "cancelAll") {
    let symbol;
    if (bodyObj.symbol !== undefined) {
      if (typeof bodyObj.symbol !== "string") {
        return { ok: false, code: "invalid_symbol", message: "Invalid symbol." };
      }
      const upper = bodyObj.symbol.trim().toUpperCase();
      if (!SYMBOL_RE.test(upper)) {
        return { ok: false, code: "invalid_symbol", message: "Invalid symbol." };
      }
      symbol = upper;
    }
    return {
      ok: true,
      request: {
        action,
        sealed: bodyObj.sealed,
        accountId: bodyObj.accountId,
        ...(symbol !== undefined ? { symbol } : {}),
      },
    };
  }

  // action === "routes"
  return {
    ok: true,
    request: {
      action,
      sealed: bodyObj.sealed,
      accountId: bodyObj.accountId,
    },
  };
}
