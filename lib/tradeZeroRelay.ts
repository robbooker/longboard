// #612 Signed HTTP client for the TradeZero fixed-IP relay (rb-tradezero-relay).
// The chat app NEVER calls TradeZero directly; every exchange and read goes through this client.
// Every request carries a fresh 16-byte base64url X-Relay-Nonce included in the HMAC signature.
// Never logs request or response bodies, codes, tokens, nonces, or sealed strings.
import { createHmac, randomBytes } from "node:crypto";
import {
  TRADEZERO_ACCOUNT_ID_RE,
  readTradeZeroRelayConfig,
  type TradeZeroEnv,
  type TradeZeroRelayConfig,
} from "@/lib/tradeZeroConnect";
import { TRADEZERO_SYMBOL_RE, type ValidatedTradeZeroOrder } from "@/lib/tradeZeroOrders";

export const RELAY_READ_TIMEOUT_MS = 15_000;
export const RELAY_EXCHANGE_TIMEOUT_MS = 15_000;
export const RELAY_TRADE_TIMEOUT_MS = 15_000;

export type RelayCallOptions = {
  config?: TradeZeroRelayConfig | null;
  fetchImpl?: typeof fetch;
  now?: () => number;
  generateNonce?: () => string;
};

export type RelayExchangeResult =
  | { ok: true; sealed: string; accessExpiresAt: number }
  | { ok: false; error: string; status?: number };

export type RelayReadResult =
  | { ok: true; status: number; data: unknown; text?: string; sealed?: string; accessExpiresAt?: number }
  | { ok: false; reconnect: true; retry?: false; status: 401; sealed?: string; accessExpiresAt?: number }
  | {
      ok: false;
      reconnect: false;
      retry: boolean;
      error: string;
      status?: number;
      sealed?: string;
      accessExpiresAt?: number;
    };

export type RelayLocateReadResult =
  | { ok: true; status: number; data: unknown; sealed?: string; accessExpiresAt?: number }
  | { ok: false; reconnect: true; retry?: false; rateLimited?: false; status: 401; sealed?: string; accessExpiresAt?: number }
  | {
      ok: false;
      reconnect: false;
      retry: boolean;
      rateLimited?: boolean;
      error: string;
      status?: number;
      text?: string;
      data?: unknown;
      sealed?: string;
      accessExpiresAt?: number;
    };

export type TradeZeroLocateQuotePayload = {
  account: string;
  symbol: string;
  quantity: number;
  quoteReqID: string;
};

export type TradeZeroLocateAcceptPayload = {
  accountId: string;
  quoteReqID: string;
};

export type TradeZeroLocateCancelPayload = {
  accountId: string;
  quoteReqID: string;
};

export type RelayOrderTradeParams =
  | { action: "place"; sealed: string; accountId: string; order: ValidatedTradeZeroOrder }
  | { action: "cancel"; forReplace?: true; sealed: string; accountId: string; clientOrderId: string }
  | { action: "cancelAll"; sealed: string; accountId: string; symbol?: string }
  | { action: "getOrder"; sealed: string; accountId: string; clientOrderId: string }
  | { action: "routes"; sealed: string; accountId: string };

export type RelayLocateTradeParams =
  | { action: "locateQuote"; sealed: string; accountId: string; quote: TradeZeroLocateQuotePayload }
  | { action: "locateAccept"; sealed: string; accountId: string; accept: TradeZeroLocateAcceptPayload }
  | { action: "locateCancel"; sealed: string; accountId: string; cancel: TradeZeroLocateCancelPayload };

export type RelayTradeParams = RelayOrderTradeParams | RelayLocateTradeParams;

export type RelayTradeResult =
  | { ok: true; status: number; data: unknown; sealed?: string; accessExpiresAt?: number }
  | {
      ok: false;
      uncertain: true;
      reconnect?: false;
      liveTradingOff?: false;
      notFound?: false;
      retry?: false;
      clientOrderId: string;
      status: 0;
      error?: string;
      text?: string;
      sealed?: string;
      accessExpiresAt?: number;
    }
  | {
      ok: false;
      uncertain?: false;
      reconnect: true;
      liveTradingOff?: false;
      notFound?: false;
      retry?: false;
      status: 401;
      error?: string;
      text?: string;
      sealed?: string;
      accessExpiresAt?: number;
    }
  | {
      ok: false;
      uncertain?: false;
      reconnect?: false;
      liveTradingOff: true;
      notFound?: false;
      retry?: false;
      status: 403;
      error: "live_trading_off";
      text?: string;
      sealed?: string;
      accessExpiresAt?: number;
    }
  | {
      ok: false;
      uncertain?: false;
      reconnect?: false;
      liveTradingOff?: false;
      notFound: true;
      found?: false;
      retry: false;
      status: 404;
      error: "not_found";
      text?: string;
      sealed?: string;
      accessExpiresAt?: number;
    }
  | {
      ok: false;
      uncertain?: false;
      reconnect?: false;
      liveTradingOff?: false;
      notFound?: false;
      retry: boolean;
      status?: number;
      error: string;
      text?: string;
      sealed?: string;
      accessExpiresAt?: number;
    };

export type RelayLocateTradeResult =
  | { ok: true; status: number; data: unknown; sealed?: string; accessExpiresAt?: number }
  | {
      ok: false;
      uncertain: true;
      reconnect?: false;
      liveTradingOff?: false;
      retry?: false;
      quoteReqID: string;
      status: 0;
      error?: string;
      text?: string;
      sealed?: string;
      accessExpiresAt?: number;
    }
  | {
      ok: false;
      uncertain?: false;
      reconnect: true;
      liveTradingOff?: false;
      retry?: false;
      status: 401;
      error?: string;
      text?: string;
      sealed?: string;
      accessExpiresAt?: number;
    }
  | {
      ok: false;
      uncertain?: false;
      reconnect?: false;
      liveTradingOff: true;
      retry?: false;
      status: 403;
      error: "live_trading_off";
      text?: string;
      sealed?: string;
      accessExpiresAt?: number;
    }
  | {
      ok: false;
      uncertain?: false;
      reconnect?: false;
      liveTradingOff?: false;
      retry: boolean;
      status?: number;
      error: string;
      text?: string;
      sealed?: string;
      accessExpiresAt?: number;
    };

export function generateRelayNonce(): string {
  return randomBytes(16).toString("base64url");
}

export function signRelayBody(
  sharedKey: string,
  params: { time: string; nonce: string; method: string; path: string; body: string },
): string {
  const canonical = `${params.time}\n${params.nonce}\n${params.method.toUpperCase()}\n${params.path}\n${params.body}`;
  return createHmac("sha256", sharedKey).update(canonical, "utf8").digest("hex");
}

function extractSealUpdate(body: unknown): { sealed?: string; accessExpiresAt?: number } {
  if (!body || typeof body !== "object") return {};
  const obj = body as Record<string, unknown>;
  const sealed = typeof obj.sealed === "string" && obj.sealed.length > 0 ? obj.sealed : undefined;
  const accessExpiresAt =
    typeof obj.accessExpiresAt === "number" && Number.isFinite(obj.accessExpiresAt) ? obj.accessExpiresAt : undefined;
  return {
    ...(sealed ? { sealed } : {}),
    ...(accessExpiresAt !== undefined ? { accessExpiresAt } : {}),
  };
}

async function postRelay(
  path: "/exchange" | "/read" | "/trade",
  payload: Record<string, unknown>,
  timeoutMs: number,
  options: RelayCallOptions = {},
): Promise<
  | { ok: true; status: number; body: unknown }
  | { ok: false; error: string; status?: number; body?: unknown; retryable?: boolean }
> {
  const config = options.config !== undefined ? options.config : readTradeZeroRelayConfig();
  if (!config) return { ok: false, error: "relay_not_configured", retryable: false };

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const now = options.now ?? Date.now;
  const nonce = (options.generateNonce ?? generateRelayNonce)();
  const rawBody = JSON.stringify(payload);
  const time = String(now());
  const signature = signRelayBody(config.sharedKey, { time, nonce, method: "POST", path, body: rawBody });

  let response: Response;
  try {
    response = await fetchImpl(`${config.relayUrl}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        "x-relay-time": time,
        "x-relay-nonce": nonce,
        "x-relay-signature": signature,
      },
      body: rawBody,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return { ok: false, error: "relay_unreachable", retryable: true };
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  if (!response.ok) {
    const retryable = response.status === 429 || response.status >= 500;
    return { ok: false, error: `relay_http_${response.status}`, status: response.status, body, retryable };
  }
  return { ok: true, status: response.status, body };
}

/** Exchanges an authorization code via the relay (15 s timeout). */
export async function exchangeTradeZeroCode(
  params: { code: string; env: TradeZeroEnv; redirectUri: string },
  options: RelayCallOptions = {},
): Promise<RelayExchangeResult> {
  const res = await postRelay("/exchange", params, RELAY_EXCHANGE_TIMEOUT_MS, options);
  if (!res.ok) return { ok: false, error: res.error, status: res.status };

  const obj = res.body && typeof res.body === "object" ? (res.body as Record<string, unknown>) : null;
  const sealed = typeof obj?.sealed === "string" ? obj.sealed : "";
  const accessExpiresAt = typeof obj?.accessExpiresAt === "number" ? obj.accessExpiresAt : NaN;
  if (!sealed || !Number.isFinite(accessExpiresAt)) {
    return { ok: false, error: "relay_invalid_exchange_reply" };
  }
  return { ok: true, sealed, accessExpiresAt };
}

/** Reads an allow-listed TradeZero path via the relay (15 s timeout). */
export async function readTradeZeroRelay(
  params: { sealed: string; path: string },
  options: RelayCallOptions = {},
): Promise<RelayReadResult> {
  const res = await postRelay("/read", params, RELAY_READ_TIMEOUT_MS, options);
  if (!res.ok) {
    const sealUpdate = extractSealUpdate(res.body);
    return {
      ok: false,
      reconnect: false,
      retry: Boolean(res.retryable),
      error: res.error,
      status: res.status,
      ...sealUpdate,
    };
  }

  const obj = res.body && typeof res.body === "object" ? (res.body as Record<string, unknown>) : null;
  if (!obj) return { ok: false, reconnect: false, retry: true, error: "relay_invalid_read_reply" };

  const sealUpdate = extractSealUpdate(obj);

  if (obj.reconnect === true) {
    return { ok: false, reconnect: true, status: 401, ...sealUpdate };
  }

  if (obj.retry === true) {
    const status = typeof obj.status === "number" ? obj.status : 503;
    return {
      ok: false,
      reconnect: false,
      retry: true,
      error: "tradezero_unavailable",
      status,
      ...sealUpdate,
    };
  }

  const status = typeof obj.status === "number" ? obj.status : 0;
  const text = typeof obj.text === "string" && obj.text.trim().length > 0 ? obj.text.trim() : undefined;

  return {
    ok: true,
    status,
    data: obj.data ?? null,
    ...(text ? { text } : {}),
    ...sealUpdate,
  };
}

function isLocateTradeParams(params: RelayTradeParams): params is RelayLocateTradeParams {
  return params.action === "locateQuote" || params.action === "locateAccept" || params.action === "locateCancel";
}

function isNoRetryTradeAction(action: RelayTradeParams["action"]): boolean {
  return action === "place" || action === "locateQuote" || action === "locateAccept" || action === "locateCancel";
}

function parseLocateAckFlag(
  data: unknown,
  action: RelayLocateTradeParams["action"],
): "true" | "false" | "missing" {
  if (!data || typeof data !== "object" || Array.isArray(data)) return "missing";
  const key =
    action === "locateQuote"
      ? "locateQuoteSent"
      : action === "locateAccept"
        ? "locateAcceptSent"
        : "locateCancelSent";
  const obj = data as Record<string, unknown>;
  if (!(key in obj)) return "missing";
  const raw = obj[key];
  if (raw === true) return "true";
  if (raw === false) return "false";
  if (typeof raw === "string") {
    const lower = raw.trim().toLowerCase();
    if (lower === "true") return "true";
    if (lower === "false") return "false";
  }
  return "missing";
}

function buildUncertainResult(
  params: RelayTradeParams,
  extra: { error?: string; sealUpdate?: { sealed?: string; accessExpiresAt?: number }; obj?: Record<string, unknown> | null } = {},
): RelayTradeResult | RelayLocateTradeResult {
  const sealUpdate = extra.sealUpdate ?? {};
  const errorPart = extra.error ? { error: extra.error } : {};
  if (isLocateTradeParams(params)) {
    const fallbackId =
      params.action === "locateQuote"
        ? params.quote.quoteReqID
        : params.action === "locateAccept"
          ? params.accept.quoteReqID
          : params.cancel.quoteReqID;
    const quoteReqID =
      typeof extra.obj?.quoteReqID === "string" && extra.obj.quoteReqID.length > 0 ? extra.obj.quoteReqID : fallbackId;
    return {
      ok: false,
      uncertain: true,
      quoteReqID,
      status: 0,
      ...errorPart,
      ...sealUpdate,
    };
  }
  const fallbackCid = params.action === "place" ? params.order.clientOrderId : "";
  const clientOrderId =
    typeof extra.obj?.clientOrderId === "string" && extra.obj.clientOrderId.length > 0
      ? extra.obj.clientOrderId
      : fallbackCid;
  return {
    ok: false,
    uncertain: true,
    clientOrderId,
    status: 0,
    ...errorPart,
    ...sealUpdate,
  };
}

/** Sends a signed `/trade` request to the fixed-IP TradeZero relay (orders and locate quote/accept). */
export async function tradeTradeZeroRelay(
  params: RelayOrderTradeParams,
  options?: RelayCallOptions,
): Promise<RelayTradeResult>;
export async function tradeTradeZeroRelay(
  params: RelayLocateTradeParams,
  options?: RelayCallOptions,
): Promise<RelayLocateTradeResult>;
export async function tradeTradeZeroRelay(
  params: RelayTradeParams,
  options?: RelayCallOptions,
): Promise<RelayTradeResult | RelayLocateTradeResult>;
export async function tradeTradeZeroRelay(
  params: RelayTradeParams,
  options: RelayCallOptions = {},
): Promise<RelayTradeResult | RelayLocateTradeResult> {
  const noRetry = isNoRetryTradeAction(params.action);
  const isLocate = isLocateTradeParams(params);
  const res = await postRelay("/trade", params as unknown as Record<string, unknown>, RELAY_TRADE_TIMEOUT_MS, options);
  if (!res.ok) {
    const sealUpdate = extractSealUpdate(res.body);
    // Safety #4: if a place/locateQuote/locateAccept POST fails at network level, times out, or hits
    // 5xx (or 408 on locate) talking to the relay, treat it as uncertain instead of resending.
    if (
      noRetry &&
      (res.error === "relay_unreachable" ||
        (res.status !== undefined && (res.status >= 500 || (isLocate && res.status === 408))))
    ) {
      return buildUncertainResult(params, { error: res.error, sealUpdate });
    }
    const errObj = res.body && typeof res.body === "object" ? (res.body as Record<string, unknown>) : null;
    if (errObj?.error === "live_trading_off") {
      return {
        ok: false,
        liveTradingOff: true,
        status: 403,
        error: "live_trading_off",
        ...sealUpdate,
      };
    }
    const rawText =
      typeof errObj?.message === "string"
        ? errObj.message
        : typeof errObj?.text === "string"
          ? errObj.text
          : undefined;
    const text = rawText ? sanitizePlainReason(rawText) : undefined;
    return {
      ok: false,
      retry: Boolean(res.retryable),
      status: res.status,
      error: typeof errObj?.error === "string" ? errObj.error : res.error,
      ...(text ? { text } : {}),
      ...sealUpdate,
    };
  }

  const obj = res.body && typeof res.body === "object" ? (res.body as Record<string, unknown>) : null;
  if (!obj) {
    if (noRetry) {
      return buildUncertainResult(params, { error: "relay_invalid_trade_reply" });
    }
    return { ok: false, retry: true, error: "relay_invalid_trade_reply" };
  }

  const sealUpdate = extractSealUpdate(obj);

  if (obj.uncertain === true) {
    return buildUncertainResult(params, { obj, sealUpdate });
  }

  if (obj.reconnect === true) {
    return { ok: false, reconnect: true, status: 401, ...sealUpdate };
  }

  if (obj.error === "live_trading_off" || (obj.status === 403 && obj.error === "live_trading_off")) {
    return {
      ok: false,
      liveTradingOff: true,
      status: 403,
      error: "live_trading_off",
      ...sealUpdate,
    };
  }

  const status = typeof obj.status === "number" ? obj.status : 0;
  const text = typeof obj.text === "string" ? sanitizePlainReason(obj.text) : undefined;

  // HTTP 408 on locate quote/accept is uncertain, never a definite failure.
  if (isLocate && status === 408) {
    return buildUncertainResult(params, { obj, sealUpdate });
  }

  // Place / locateQuote / locateAccept: only a real TradeZero HTTP status (100-599) counts as an
  // answer. Anything else ({} or a missing/odd status) means we don't know whether it went through.
  if (noRetry && obj.retry !== true && (!Number.isInteger(status) || status < 100 || status > 599)) {
    return buildUncertainResult(params, { obj, error: "relay_unexpected_trade_reply", sealUpdate });
  }

  if (params.action === "getOrder" && (obj.found === false || status === 404)) {
    return {
      ok: false,
      notFound: true,
      found: false,
      retry: false,
      status: 404,
      error: "not_found",
      ...sealUpdate,
    };
  }

  if (params.action === "cancel" && (obj.notFound === true || status === 404)) {
    return {
      ok: false,
      notFound: true,
      retry: false,
      status: 404,
      error: "not_found",
      ...sealUpdate,
    };
  }

  if (obj.retry === true) {
    const retryStatus = status > 0 ? status : 503;
    return {
      ok: false,
      retry: true,
      status: retryStatus,
      error: typeof obj.error === "string" ? obj.error : "tradezero_unavailable",
      ...(text ? { text } : {}),
      ...sealUpdate,
    };
  }

  if (obj.ok === false || typeof obj.error === "string" || status < 200 || status >= 300) {
    const resolvedText = text ?? extractReasonFromData(obj.data);
    return {
      ok: false,
      retry: status === 429 || status >= 500,
      ...(status > 0 ? { status } : {}),
      error: typeof obj.error === "string" ? obj.error : `tz_http_${status}`,
      ...(resolvedText ? { text: resolvedText } : {}),
      ...sealUpdate,
    };
  }

  if (isLocate) {
    const ack = parseLocateAckFlag(obj.data, params.action);
    if (ack === "missing") {
      return buildUncertainResult(params, { obj, error: "locate_missing_ack", sealUpdate });
    }
    if (ack === "false") {
      const reason = text ?? extractReasonFromData(obj.data);
      return {
        ok: false,
        retry: false,
        status,
        error: "locate_rejected",
        ...(reason ? { text: reason } : {}),
        ...sealUpdate,
      };
    }
  }

  return {
    ok: true,
    status,
    data: obj.data ?? null,
    ...sealUpdate,
  };
}

function sanitizePlainReason(raw: string): string | undefined {
  const cleaned = raw
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/[<>]/g, "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned ? cleaned.slice(0, 500) : undefined;
}

const REASON_KEYS = [
  "message",
  "Message",
  "reason",
  "Reason",
  "errorMessage",
  "ErrorMessage",
  "error",
  "Error",
  "title",
  "Title",
  "detail",
  "Detail",
  "text",
  "Text",
  "error_description",
] as const;

function extractValidationErrors(errors: unknown): string[] {
  const out: string[] = [];
  const pushClean = (val: unknown) => {
    if (typeof val === "string") {
      const clean = sanitizePlainReason(val);
      if (clean) out.push(clean);
    }
  };
  const visitItem = (item: unknown) => {
    if (typeof item === "string") {
      pushClean(item);
      return;
    }
    if (item && typeof item === "object" && !Array.isArray(item)) {
      const rec = item as Record<string, unknown>;
      for (const key of REASON_KEYS) {
        if (typeof rec[key] === "string") {
          pushClean(rec[key]);
          return;
        }
      }
    }
  };
  if (Array.isArray(errors)) {
    for (const item of errors) visitItem(item);
  } else if (errors && typeof errors === "object") {
    for (const val of Object.values(errors as Record<string, unknown>)) {
      if (Array.isArray(val)) {
        for (const item of val) visitItem(item);
      } else {
        visitItem(val);
      }
    }
  }
  return out;
}

function extractReasonFromData(data: unknown): string | undefined {
  if (typeof data === "string") return sanitizePlainReason(data);
  if (!data || typeof data !== "object" || Array.isArray(data)) return undefined;
  const obj = data as Record<string, unknown>;
  let primary: string | undefined;
  for (const key of REASON_KEYS) {
    if (typeof obj[key] === "string") {
      const clean = sanitizePlainReason(obj[key]);
      if (clean) {
        primary = clean;
        break;
      }
    }
  }
  const details = extractValidationErrors(obj.errors ?? obj.Errors);
  if (details.length > 0) {
    const joined = details.join("; ");
    if (primary) {
      return sanitizePlainReason(`${primary} - ${joined}`);
    }
    return sanitizePlainReason(joined);
  }
  return primary;
}

async function readLocatePath(
  params: { sealed: string; path: string },
  options: RelayCallOptions = {},
): Promise<RelayLocateReadResult> {
  const res = await readTradeZeroRelay(params, options);
  if (!res.ok) return res;

  const sealUpdate = {
    ...(res.sealed ? { sealed: res.sealed } : {}),
    ...(res.accessExpiresAt !== undefined ? { accessExpiresAt: res.accessExpiresAt } : {}),
  };

  if (res.status >= 200 && res.status < 300) {
    return {
      ok: true,
      status: res.status,
      data: res.data,
      ...sealUpdate,
    };
  }

  const text = (res.text ? sanitizePlainReason(res.text) : undefined) ?? extractReasonFromData(res.data);

  if (res.status === 429) {
    return {
      ok: false,
      reconnect: false,
      retry: true,
      rateLimited: true,
      status: 429,
      error: "rate_limited",
      ...(text ? { text } : {}),
      ...(res.data !== null ? { data: res.data } : {}),
      ...sealUpdate,
    };
  }

  return {
    ok: false,
    reconnect: false,
    retry: res.status >= 500,
    status: res.status,
    error: res.status === 400 ? "bad_request" : `tz_http_${res.status}`,
    ...(text ? { text } : {}),
    ...(res.data !== null ? { data: res.data } : {}),
    ...sealUpdate,
  };
}

/** Reads GET `/v1/api/account/{accountId}` via the relay `/read` path (for accountType and totalLocateCosts). */
export async function readTradeZeroAccountDetail(
  params: { sealed: string; accountId: string },
  options: RelayCallOptions = {},
): Promise<RelayLocateReadResult> {
  if (!TRADEZERO_ACCOUNT_ID_RE.test(params.accountId)) {
    return { ok: false, reconnect: false, retry: false, status: 400, error: "invalid_account" };
  }
  return readLocatePath(
    { sealed: params.sealed, path: `/v1/api/account/${params.accountId}` },
    options,
  );
}

/** Reads GET `/v1/api/accounts/{accountId}/is-easy-to-borrow/symbol/{symbol}` via the relay `/read` path. */
export async function readTradeZeroEasyToBorrow(
  params: { sealed: string; accountId: string; symbol: string },
  options: RelayCallOptions = {},
): Promise<RelayLocateReadResult> {
  if (!TRADEZERO_ACCOUNT_ID_RE.test(params.accountId)) {
    return { ok: false, reconnect: false, retry: false, status: 400, error: "invalid_account" };
  }
  const symbol = params.symbol.trim().toUpperCase();
  if (!TRADEZERO_SYMBOL_RE.test(symbol) || symbol === "." || symbol === "..") {
    return { ok: false, reconnect: false, retry: false, status: 400, error: "invalid_symbol" };
  }
  return readLocatePath(
    { sealed: params.sealed, path: `/v1/api/accounts/${params.accountId}/is-easy-to-borrow/symbol/${symbol}` },
    options,
  );
}

/** Reads GET `/v1/api/accounts/{accountId}/locates/history` via the relay `/read` path. */
export async function readTradeZeroLocateHistory(
  params: { sealed: string; accountId: string },
  options: RelayCallOptions = {},
): Promise<RelayLocateReadResult> {
  if (!TRADEZERO_ACCOUNT_ID_RE.test(params.accountId)) {
    return { ok: false, reconnect: false, retry: false, status: 400, error: "invalid_account" };
  }
  return readLocatePath(
    { sealed: params.sealed, path: `/v1/api/accounts/${params.accountId}/locates/history` },
    options,
  );
}

/** Reads GET `/v1/api/accounts/{accountId}/locates/inventory` via the relay `/read` path. */
export async function readTradeZeroLocateInventory(
  params: { sealed: string; accountId: string },
  options: RelayCallOptions = {},
): Promise<RelayLocateReadResult> {
  if (!TRADEZERO_ACCOUNT_ID_RE.test(params.accountId)) {
    return { ok: false, reconnect: false, retry: false, status: 400, error: "invalid_account" };
  }
  return readLocatePath(
    { sealed: params.sealed, path: `/v1/api/accounts/${params.accountId}/locates/inventory` },
    options,
  );
}

/** Sends a signed locate quote request via the relay `/trade` path (never auto-retried). */
export async function requestTradeZeroLocateQuote(
  params: { sealed: string; accountId: string; symbol: string; quantity: number; quoteReqID: string },
  options: RelayCallOptions = {},
): Promise<RelayLocateTradeResult> {
  return tradeTradeZeroRelay(
    {
      action: "locateQuote",
      sealed: params.sealed,
      accountId: params.accountId,
      quote: {
        account: params.accountId,
        symbol: params.symbol.trim().toUpperCase(),
        quantity: params.quantity,
        quoteReqID: params.quoteReqID,
      },
    },
    options,
  );
}

/** Sends a signed locate accept request via the relay `/trade` path (never auto-retried). */
export async function acceptTradeZeroLocateOffer(
  params: { sealed: string; accountId: string; quoteReqID: string },
  options: RelayCallOptions = {},
): Promise<RelayLocateTradeResult> {
  return tradeTradeZeroRelay(
    {
      action: "locateAccept",
      sealed: params.sealed,
      accountId: params.accountId,
      accept: {
        accountId: params.accountId,
        quoteReqID: params.quoteReqID,
      },
    },
    options,
  );
}

/** Sends a signed locate cancel request via the relay `/trade` path. */
export async function cancelTradeZeroLocateOffer(
  params: { sealed: string; accountId: string; quoteReqID: string },
  options: RelayCallOptions = {},
): Promise<RelayLocateTradeResult> {
  return tradeTradeZeroRelay(
    {
      action: "locateCancel",
      sealed: params.sealed,
      accountId: params.accountId,
      cancel: {
        accountId: params.accountId,
        quoteReqID: params.quoteReqID,
      },
    },
    options,
  );
}
