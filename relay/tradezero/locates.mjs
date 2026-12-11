// TradeZero short-locate /trade request validation and request building for the fixed-IP relay
// (plain Node, zero deps, in the style of orders.mjs).
// Allows ONLY POST /v1/api/accounts/locates/quote and POST /v1/api/accounts/locates/accept.

import {
  ACCOUNT_ID_RE,
  LOCATE_ACCEPT_PATH,
  LOCATE_ACCEPT_REQ_ID_RE,
  LOCATE_QUOTE_PATH,
  LOCATE_QUOTE_REQ_ID_RE,
  SYMBOL_RE,
} from "./guard.mjs";

export const LOCATE_ACTIONS = Object.freeze(["locateQuote", "locateAccept"]);
export const MIN_LOCATE_QUANTITY = 100;
export const LOCATE_QUANTITY_STEP = 100;

const ALLOWED_QUOTE_KEYS = new Set(["account", "symbol", "quantity", "quoteReqID"]);
const ALLOWED_ACCEPT_KEYS = new Set(["accountId", "quoteReqID"]);

const ALLOWED_LOCATE_TRADE_KEYS_BY_ACTION = Object.freeze({
  locateQuote: new Set(["sealed", "action", "accountId", "quote"]),
  locateAccept: new Set(["sealed", "action", "accountId", "accept"]),
});

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** True iff `action` is one of the two supported locate write actions on `/trade`. */
export function isLocateTradeAction(action) {
  return typeof action === "string" && LOCATE_ACTIONS.includes(action);
}

/**
 * Validates a TradeZero `POST /v1/api/accounts/locates/quote` body:
 * `{ account, symbol, quantity, quoteReqID }`.
 * Rejects unknown/missing fields, non-integer or non-multiple-of-100 quantities,
 * invalid account/symbol, and any `quoteReqID` containing a dot.
 */
export function validateLocateQuote(raw) {
  if (!isPlainObject(raw)) {
    return { ok: false, code: "invalid_locate_quote", message: "Locate quote must be an object." };
  }

  for (const key of Object.keys(raw)) {
    if (!ALLOWED_QUOTE_KEYS.has(key)) {
      return { ok: false, code: "unknown_field", message: `Unknown locate quote field: ${key}` };
    }
  }

  if (typeof raw.account !== "string" || !ACCOUNT_ID_RE.test(raw.account)) {
    return { ok: false, code: "invalid_account", message: "Invalid account." };
  }

  if (typeof raw.symbol !== "string") {
    return { ok: false, code: "invalid_symbol", message: "Symbol is required." };
  }
  const symbol = raw.symbol.trim().toUpperCase();
  if (!SYMBOL_RE.test(symbol) || symbol === "." || symbol === "..") {
    return {
      ok: false,
      code: "invalid_symbol",
      message: "Symbol must be 1–12 characters (letters, numbers, ., _, -).",
    };
  }

  if (
    typeof raw.quantity !== "number" ||
    !Number.isSafeInteger(raw.quantity) ||
    raw.quantity < MIN_LOCATE_QUANTITY ||
    raw.quantity % LOCATE_QUANTITY_STEP !== 0
  ) {
    return {
      ok: false,
      code: "invalid_quantity",
      message: "Locate quantity must be a whole number of at least 100 in multiples of 100.",
    };
  }

  if (typeof raw.quoteReqID !== "string" || !LOCATE_QUOTE_REQ_ID_RE.test(raw.quoteReqID)) {
    return {
      ok: false,
      code: "invalid_quote_req_id",
      message: "quoteReqID must be 1–40 letters, digits, hyphens, or underscores (no dots).",
    };
  }

  return {
    ok: true,
    quote: {
      account: raw.account,
      symbol,
      quantity: raw.quantity,
      quoteReqID: raw.quoteReqID,
    },
  };
}

/**
 * Validates a TradeZero `POST /v1/api/accounts/locates/accept` body:
 * `{ accountId, quoteReqID }`.
 * Allows an optional `.SU` suffix on `quoteReqID` (Reg-SHO single-use offers).
 */
export function validateLocateAccept(raw) {
  if (!isPlainObject(raw)) {
    return { ok: false, code: "invalid_locate_accept", message: "Locate accept must be an object." };
  }

  for (const key of Object.keys(raw)) {
    if (!ALLOWED_ACCEPT_KEYS.has(key)) {
      return { ok: false, code: "unknown_field", message: `Unknown locate accept field: ${key}` };
    }
  }

  if (typeof raw.accountId !== "string" || !ACCOUNT_ID_RE.test(raw.accountId)) {
    return { ok: false, code: "invalid_account", message: "Invalid accountId." };
  }

  if (typeof raw.quoteReqID !== "string" || !LOCATE_ACCEPT_REQ_ID_RE.test(raw.quoteReqID)) {
    return {
      ok: false,
      code: "invalid_quote_req_id",
      message: "quoteReqID must be 1–40 letters, digits, hyphens, or underscores, with an optional .SU suffix.",
    };
  }

  return {
    ok: true,
    accept: {
      accountId: raw.accountId,
      quoteReqID: raw.quoteReqID,
    },
  };
}

/**
 * Validates a signed `POST /trade` JSON payload for `locateQuote` or `locateAccept`.
 * Whitelists top-level fields and enforces account binding between the envelope `accountId`
 * and the inner TradeZero body (`quote.account` / `accept.accountId`).
 */
export function validateLocateTradeRequest(bodyObj) {
  if (!isPlainObject(bodyObj)) {
    return { ok: false, code: "invalid_params", message: "Request body must be a JSON object." };
  }

  const action = bodyObj.action;
  if (!isLocateTradeAction(action)) {
    return { ok: false, code: "invalid_action", message: "Unsupported locate action." };
  }

  const allowedKeys = ALLOWED_LOCATE_TRADE_KEYS_BY_ACTION[action];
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

  if (action === "locateQuote") {
    const quoteCheck = validateLocateQuote(bodyObj.quote);
    if (!quoteCheck.ok) {
      return quoteCheck;
    }
    if (quoteCheck.quote.account !== bodyObj.accountId) {
      return {
        ok: false,
        code: "account_mismatch",
        message: "quote.account must match accountId.",
      };
    }
    return {
      ok: true,
      request: {
        action,
        sealed: bodyObj.sealed,
        accountId: bodyObj.accountId,
        quote: quoteCheck.quote,
      },
    };
  }

  // action === "locateAccept"
  const acceptCheck = validateLocateAccept(bodyObj.accept);
  if (!acceptCheck.ok) {
    return acceptCheck;
  }
  if (acceptCheck.accept.accountId !== bodyObj.accountId) {
    return {
      ok: false,
      code: "account_mismatch",
      message: "accept.accountId must match accountId.",
    };
  }
  return {
    ok: true,
    request: {
      action,
      sealed: bodyObj.sealed,
      accountId: bodyObj.accountId,
      accept: acceptCheck.accept,
    },
  };
}

/**
 * Builds the exact outbound TradeZero `{ method, path, body, quoteReqID }` from a validated
 * locate trade request. Never forwards raw paths or unvalidated fields.
 */
export function buildLocateTradeZeroCall(req) {
  if (req.action === "locateQuote") {
    return {
      method: "POST",
      path: LOCATE_QUOTE_PATH,
      body: JSON.stringify(req.quote),
      quoteReqID: req.quote.quoteReqID,
    };
  }
  if (req.action === "locateAccept") {
    return {
      method: "POST",
      path: LOCATE_ACCEPT_PATH,
      body: JSON.stringify(req.accept),
      quoteReqID: req.accept.quoteReqID,
    };
  }
  throw new Error(`Unsupported locate action: ${String(req?.action)}`);
}
