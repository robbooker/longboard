// #612/#613 TradeZero relay guard: the ONLY outgoing calls this service may ever make to TradeZero.
//
// HARD RULE:
//   1. POST /v1/api/oauth2/jwtexchange (token exchange and refresh)
//   2. GET on the eight read-only desk/locate endpoints (/read):
//        /v1/api/accounts
//        /v1/api/account/{accountId}
//        /v1/api/accounts/{accountId}/positions
//        /v1/api/accounts/{accountId}/pnl
//        /v1/api/accounts/{accountId}/orders
//        /v1/api/accounts/{accountId}/is-easy-to-borrow/symbol/{symbol}
//        /v1/api/accounts/{accountId}/locates/history
//        /v1/api/accounts/{accountId}/locates/inventory
//   3. Trading & locate write endpoints (used only via /trade):
//        POST   /v1/api/accounts/{accountId}/order
//        DELETE /v1/api/accounts/{accountId}/orders/{clientOrderId}
//        DELETE /v1/api/accounts/orders  (form body `account=<accountId>` only, optional `?symbol=<SYM>`)
//        GET    /v1/api/accounts/{accountId}/order/{clientOrderId}
//        GET    /v1/api/accounts/{accountId}/routes
//        POST   /v1/api/accounts/locates/quote   (JSON `{account, symbol, quantity, quoteReqID}` only)
//        POST   /v1/api/accounts/locates/accept  (JSON `{accountId, quoteReqID}` only)
//        DELETE /v1/api/accounts/locates/cancel/accounts/{accountId}/quoteReqID/{quoteReqID}  (no body)
//      where accountId matches ^[A-Za-z0-9-]{1,40}$, clientOrderId matches ^[A-Za-z0-9-]{1,40}$,
//      symbol matches ^[A-Z0-9._-]{1,12}$ (not . or ..), and quoteReqID matches
//      ^[A-Za-z0-9_-]{1,40}$ (with optional .SU suffix on accept and cancel only).
//
// Anything else (PUT/PATCH, locates/sell, other paths, bad IDs, extra queries/fields)
// is refused BEFORE any network call is made.

export const DEFAULT_TZ_API_BASE = "https://webapi.tradezero.com";
export const EXCHANGE_PATH = "/v1/api/oauth2/jwtexchange";
export const LOCATE_QUOTE_PATH = "/v1/api/accounts/locates/quote";
export const LOCATE_ACCEPT_PATH = "/v1/api/accounts/locates/accept";

export const CLIENT_IDS = Object.freeze({
  paper: "RBProdTZProdClientDemo",
  live: "RBProdTZProdClientLive",
});

export const ACCOUNT_ID_RE = /^[A-Za-z0-9-]{1,40}$/;
export const CLIENT_ORDER_ID_RE = /^[A-Za-z0-9-]{1,32}$/;
export const ORDER_PATH_ID_RE = /^[A-Za-z0-9-]{1,40}$/;
export const SYMBOL_RE = /^[A-Z0-9._-]{1,12}$/;
export const LOCATE_QUOTE_REQ_ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
export const LOCATE_ACCEPT_REQ_ID_RE = /^[A-Za-z0-9_-]{1,40}(?:\.SU)?$/;
export const LOCATE_CANCEL_REQ_ID_RE = LOCATE_ACCEPT_REQ_ID_RE;

const ALLOWED_READ_PATTERNS = Object.freeze([
  /^\/v1\/api\/accounts$/,
  /^\/v1\/api\/account\/[A-Za-z0-9-]{1,40}$/,
  /^\/v1\/api\/accounts\/[A-Za-z0-9-]{1,40}\/positions$/,
  /^\/v1\/api\/accounts\/[A-Za-z0-9-]{1,40}\/pnl$/,
  /^\/v1\/api\/accounts\/[A-Za-z0-9-]{1,40}\/orders$/,
  /^\/v1\/api\/accounts\/[A-Za-z0-9-]{1,40}\/is-easy-to-borrow\/symbol\/[A-Z0-9._-]{1,12}$/,
  /^\/v1\/api\/accounts\/[A-Za-z0-9-]{1,40}\/locates\/history$/,
  /^\/v1\/api\/accounts\/[A-Za-z0-9-]{1,40}\/locates\/inventory$/,
]);

const ALLOWED_TRADE_GET_PATTERNS = Object.freeze([
  /^\/v1\/api\/accounts\/[A-Za-z0-9-]{1,40}\/order\/[A-Za-z0-9-]{1,40}$/,
  /^\/v1\/api\/accounts\/[A-Za-z0-9-]{1,40}\/routes$/,
]);

const PLACE_ORDER_PATH_RE = /^\/v1\/api\/accounts\/[A-Za-z0-9-]{1,40}\/order$/;
const CANCEL_ONE_PATH_RE = /^\/v1\/api\/accounts\/[A-Za-z0-9-]{1,40}\/orders\/[A-Za-z0-9-]{1,40}$/;
const CANCEL_ALL_PATH_RE = /^\/v1\/api\/accounts\/orders(?:\?symbol=[A-Z0-9._-]{1,12})?$/;
const CANCEL_ALL_BODY_RE = /^account=[A-Za-z0-9-]{1,40}$/;
const LOCATE_CANCEL_PATH_RE =
  /^\/v1\/api\/accounts\/locates\/cancel\/accounts\/[A-Za-z0-9-]{1,40}\/quoteReqID\/[A-Za-z0-9_-]{1,40}(?:\.SU)?$/;

export class GuardError extends Error {
  constructor(message) {
    super(message);
    this.name = "GuardError";
  }
}

function hasUnsafePathChars(path, allowQuery = false) {
  if (typeof path !== "string") return true;
  if (path.includes("#") || path.includes("\\") || path.includes("%")) return true;
  if (!allowQuery && path.includes("?")) return true;
  const pathname = allowQuery ? path.split("?")[0] : path;
  if (pathname.split("/").some((seg) => seg === "." || seg === "..")) return true;
  return false;
}

/** True iff `path` is one of the eight exact TradeZero read-only desk/locate endpoints (no query, no fragment). */
export function isAllowedReadPath(path) {
  if (hasUnsafePathChars(path, false)) return false;
  return ALLOWED_READ_PATTERNS.some((re) => re.test(path));
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function assertValidLocateQuoteBody(body) {
  if (typeof body !== "string" || body.length === 0) {
    throw new GuardError("refused: POST locate quote requires a JSON request body");
  }
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new GuardError("refused: POST locate quote body must be valid JSON");
  }
  if (!isPlainObject(parsed)) {
    throw new GuardError("refused: POST locate quote body must be a JSON object");
  }
  const keys = Object.keys(parsed);
  if (
    keys.length !== 4 ||
    !("account" in parsed) ||
    !("symbol" in parsed) ||
    !("quantity" in parsed) ||
    !("quoteReqID" in parsed)
  ) {
    throw new GuardError("refused: POST locate quote body must contain exact fields account, symbol, quantity, quoteReqID");
  }
  if (typeof parsed.account !== "string" || !ACCOUNT_ID_RE.test(parsed.account)) {
    throw new GuardError("refused: POST locate quote has invalid account");
  }
  if (
    typeof parsed.symbol !== "string" ||
    !SYMBOL_RE.test(parsed.symbol) ||
    parsed.symbol === "." ||
    parsed.symbol === ".."
  ) {
    throw new GuardError("refused: POST locate quote has invalid symbol");
  }
  if (
    typeof parsed.quantity !== "number" ||
    !Number.isSafeInteger(parsed.quantity) ||
    parsed.quantity < 100 ||
    parsed.quantity % 100 !== 0
  ) {
    throw new GuardError("refused: POST locate quote quantity must be an integer >= 100 and a multiple of 100");
  }
  if (typeof parsed.quoteReqID !== "string" || !LOCATE_QUOTE_REQ_ID_RE.test(parsed.quoteReqID)) {
    throw new GuardError("refused: POST locate quote has invalid quoteReqID");
  }
}

function assertValidLocateAcceptBody(body) {
  if (typeof body !== "string" || body.length === 0) {
    throw new GuardError("refused: POST locate accept requires a JSON request body");
  }
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new GuardError("refused: POST locate accept body must be valid JSON");
  }
  if (!isPlainObject(parsed)) {
    throw new GuardError("refused: POST locate accept body must be a JSON object");
  }
  const keys = Object.keys(parsed);
  if (keys.length !== 2 || !("accountId" in parsed) || !("quoteReqID" in parsed)) {
    throw new GuardError("refused: POST locate accept body must contain exact fields accountId, quoteReqID");
  }
  if (typeof parsed.accountId !== "string" || !ACCOUNT_ID_RE.test(parsed.accountId)) {
    throw new GuardError("refused: POST locate accept has invalid accountId");
  }
  if (typeof parsed.quoteReqID !== "string" || !LOCATE_ACCEPT_REQ_ID_RE.test(parsed.quoteReqID)) {
    throw new GuardError("refused: POST locate accept has invalid quoteReqID");
  }
}

function isAllowedTradeGetPath(path) {
  if (hasUnsafePathChars(path, false)) return false;
  return ALLOWED_TRADE_GET_PATTERNS.some((re) => re.test(path));
}

function isAllowedPlacePath(path) {
  if (hasUnsafePathChars(path, false)) return false;
  return PLACE_ORDER_PATH_RE.test(path);
}

function isAllowedCancelOnePath(path) {
  if (hasUnsafePathChars(path, false)) return false;
  return CANCEL_ONE_PATH_RE.test(path);
}

function isAllowedCancelAllPath(path) {
  if (hasUnsafePathChars(path, true)) return false;
  return CANCEL_ALL_PATH_RE.test(path);
}

function isAllowedLocateCancelPath(path) {
  if (hasUnsafePathChars(path, false)) return false;
  return LOCATE_CANCEL_PATH_RE.test(path);
}

/** Validates the TradeZero API base URL: https://webapi.tradezero.com, or loopback http for tests. */
export function checkApiBase(apiBase = DEFAULT_TZ_API_BASE) {
  let url;
  try {
    url = new URL(String(apiBase));
  } catch {
    throw new GuardError("invalid TZ_API_BASE URL");
  }
  const isLoopback =
    url.protocol === "http:" &&
    (url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]");
  const isProd = url.protocol === "https:" && url.hostname === "webapi.tradezero.com" && !url.port;
  if (!isLoopback && !isProd) {
    throw new GuardError("TZ_API_BASE must be https://webapi.tradezero.com or loopback for tests");
  }
  if (url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
    throw new GuardError("TZ_API_BASE must be a bare origin");
  }
  return url.origin;
}

/**
 * Throws GuardError unless (method, path, body) is on the strict TradeZero allow-list.
 */
export function assertAllowedTradeZeroCall(method, path, body = undefined) {
  const upper = typeof method === "string" ? method.toUpperCase() : "";
  if (upper === "POST" && path === EXCHANGE_PATH) {
    return;
  }
  if (upper === "POST" && isAllowedPlacePath(path)) {
    if (typeof body !== "string" || body.length === 0) {
      throw new GuardError("refused: POST order requires a JSON request body");
    }
    return;
  }
  if (upper === "POST" && !hasUnsafePathChars(path, false) && path === LOCATE_QUOTE_PATH) {
    assertValidLocateQuoteBody(body);
    return;
  }
  if (upper === "POST" && !hasUnsafePathChars(path, false) && path === LOCATE_ACCEPT_PATH) {
    assertValidLocateAcceptBody(body);
    return;
  }
  if (upper === "GET" && (isAllowedReadPath(path) || isAllowedTradeGetPath(path))) {
    if (body !== undefined && body !== null) {
      throw new GuardError("refused: GET request must not include a request body");
    }
    return;
  }
  if (upper === "DELETE" && isAllowedCancelOnePath(path)) {
    if (body !== undefined && body !== null) {
      throw new GuardError("refused: DELETE single order must not include a request body");
    }
    return;
  }
  if (upper === "DELETE" && isAllowedCancelAllPath(path)) {
    if (typeof body !== "string" || !CANCEL_ALL_BODY_RE.test(body)) {
      throw new GuardError("refused: DELETE cancel-all requires form body with account field only");
    }
    return;
  }
  if (upper === "DELETE" && isAllowedLocateCancelPath(path)) {
    if (body !== undefined && body !== null) {
      throw new GuardError("refused: DELETE locate cancel must not include a request body");
    }
    return;
  }
  throw new GuardError(`refused: TradeZero ${upper || "UNKNOWN"} ${String(path).slice(0, 64)} is not allowed`);
}

/**
 * Single guarded outbound function for ALL TradeZero network calls.
 * Refuses any non-allowlisted method/path/body before touching fetchImpl.
 */
export const DEFAULT_TZ_TIMEOUT_MS = 5_000;

export async function callTradeZero({
  apiBase = DEFAULT_TZ_API_BASE,
  method,
  path,
  headers = {},
  body = undefined,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TZ_TIMEOUT_MS,
}) {
  assertAllowedTradeZeroCall(method, path, body);
  const origin = checkApiBase(apiBase);
  const url = new URL(path, origin);
  const upper = method.toUpperCase();
  const isCancelAll = upper === "DELETE" && isAllowedCancelAllPath(path);

  if (isCancelAll) {
    if (url.origin !== origin || `${url.pathname}${url.search}` !== path || url.hash !== "") {
      throw new GuardError("refused: resolved URL diverged from allowed path");
    }
  } else if (url.origin !== origin || url.pathname !== path || url.search !== "" || url.hash !== "") {
    throw new GuardError("refused: resolved URL diverged from allowed path");
  }

  const init = {
    method: upper,
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  };
  if ((upper === "POST" || isCancelAll) && body !== undefined) {
    init.body = body;
  }

  return fetchImpl(url.href, init);
}
