// #612 TradeZero relay guard: the ONLY outgoing calls this service may ever make to TradeZero.
//
// HARD RULE:
//   1. POST /v1/api/oauth2/jwtexchange (token exchange and refresh)
//   2. GET on the five read-only account endpoints:
//        /v1/api/accounts
//        /v1/api/account/{accountId}
//        /v1/api/accounts/{accountId}/positions
//        /v1/api/accounts/{accountId}/pnl
//        /v1/api/accounts/{accountId}/orders
//      where accountId matches ^[A-Za-z0-9-]{1,40}$ and there are no query strings or fragments.
//
// Anything else (POST/PUT/DELETE/PATCH to orders, locates, anything else) is refused BEFORE any
// network call is made.

export const DEFAULT_TZ_API_BASE = "https://webapi.tradezero.com";
export const EXCHANGE_PATH = "/v1/api/oauth2/jwtexchange";

export const CLIENT_IDS = Object.freeze({
  paper: "RBProdTZProdClientDemo",
  live: "RBProdTZProdClientLive",
});

export const ACCOUNT_ID_RE = /^[A-Za-z0-9-]{1,40}$/;

const ALLOWED_READ_PATTERNS = Object.freeze([
  /^\/v1\/api\/accounts$/,
  /^\/v1\/api\/account\/[A-Za-z0-9-]{1,40}$/,
  /^\/v1\/api\/accounts\/[A-Za-z0-9-]{1,40}\/positions$/,
  /^\/v1\/api\/accounts\/[A-Za-z0-9-]{1,40}\/pnl$/,
  /^\/v1\/api\/accounts\/[A-Za-z0-9-]{1,40}\/orders$/,
]);

export class GuardError extends Error {
  constructor(message) {
    super(message);
    this.name = "GuardError";
  }
}

/** True iff `path` is one of the five exact TradeZero read-only endpoints (no query, no fragment). */
export function isAllowedReadPath(path) {
  if (typeof path !== "string") return false;
  if (path.includes("?") || path.includes("#") || path.includes("\\") || path.includes("%")) return false;
  return ALLOWED_READ_PATTERNS.some((re) => re.test(path));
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
 * Throws GuardError unless (method, path, body) is either:
 *   - POST /v1/api/oauth2/jwtexchange
 *   - GET <one of the five allow-listed read paths> with no body
 */
export function assertAllowedTradeZeroCall(method, path, body = undefined) {
  const upper = typeof method === "string" ? method.toUpperCase() : "";
  if (upper === "POST" && path === EXCHANGE_PATH) {
    return;
  }
  if (upper === "GET" && isAllowedReadPath(path)) {
    if (body !== undefined && body !== null) {
      throw new GuardError("refused: GET read must not include a request body");
    }
    return;
  }
  throw new GuardError(`refused: TradeZero ${upper || "UNKNOWN"} ${String(path).slice(0, 64)} is not allowed`);
}

/**
 * Single guarded outbound function for ALL TradeZero network calls.
 * Refuses any non-allowlisted method/path before touching fetchImpl.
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
  if (url.origin !== origin || url.pathname !== path || url.search !== "" || url.hash !== "") {
    throw new GuardError("refused: resolved URL diverged from allowed path");
  }

  const upper = method.toUpperCase();
  const init = {
    method: upper,
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  };
  if (upper === "POST" && body !== undefined) {
    init.body = body;
  }

  return fetchImpl(url.href, init);
}
