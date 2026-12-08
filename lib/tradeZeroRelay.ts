// #612 Signed HTTP client for the TradeZero fixed-IP relay (rb-tradezero-relay).
// The chat app NEVER calls TradeZero directly; every exchange and read goes through this client.
// Every request carries a fresh 16-byte base64url X-Relay-Nonce included in the HMAC signature.
// Never logs request or response bodies, codes, tokens, nonces, or sealed strings.
import { createHmac, randomBytes } from "node:crypto";
import { readTradeZeroRelayConfig, type TradeZeroEnv, type TradeZeroRelayConfig } from "@/lib/tradeZeroConnect";
import type { ValidatedTradeZeroOrder } from "@/lib/tradeZeroOrders";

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
  | { ok: true; status: number; data: unknown; sealed?: string; accessExpiresAt?: number }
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

export type RelayTradeParams =
  | { action: "place"; sealed: string; accountId: string; order: ValidatedTradeZeroOrder }
  | { action: "cancel"; sealed: string; accountId: string; clientOrderId: string }
  | { action: "cancelAll"; sealed: string; accountId: string; symbol?: string }
  | { action: "getOrder"; sealed: string; accountId: string; clientOrderId: string }
  | { action: "routes"; sealed: string; accountId: string };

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

  return {
    ok: true,
    status,
    data: obj.data ?? null,
    ...sealUpdate,
  };
}

/** Sends a signed `/trade` request to the fixed-IP TradeZero relay (place, cancel, cancelAll, getOrder, routes). */
export async function tradeTradeZeroRelay(
  params: RelayTradeParams,
  options: RelayCallOptions = {},
): Promise<RelayTradeResult> {
  const res = await postRelay("/trade", params as unknown as Record<string, unknown>, RELAY_TRADE_TIMEOUT_MS, options);
  if (!res.ok) {
    const sealUpdate = extractSealUpdate(res.body);
    // Safety #4: if a place POST fails at network level, times out, or hits 5xx talking to the
    // relay, treat it as uncertain so the caller looks up the order instead of blindly resending.
    if (params.action === "place" && (res.error === "relay_unreachable" || (res.status !== undefined && res.status >= 500))) {
      return {
        ok: false,
        uncertain: true,
        clientOrderId: params.order.clientOrderId,
        status: 0,
        error: res.error,
        ...sealUpdate,
      };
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
    const text =
      typeof errObj?.message === "string"
        ? errObj.message
        : typeof errObj?.text === "string"
          ? errObj.text
          : undefined;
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
    if (params.action === "place") {
      return {
        ok: false,
        uncertain: true,
        clientOrderId: params.order.clientOrderId,
        status: 0,
        error: "relay_invalid_trade_reply",
      };
    }
    return { ok: false, retry: true, error: "relay_invalid_trade_reply" };
  }

  const sealUpdate = extractSealUpdate(obj);

  if (obj.uncertain === true) {
    const cid =
      typeof obj.clientOrderId === "string" && obj.clientOrderId.length > 0
        ? obj.clientOrderId
        : params.action === "place"
          ? params.order.clientOrderId
          : "";
    return {
      ok: false,
      uncertain: true,
      clientOrderId: cid,
      status: 0,
      ...sealUpdate,
    };
  }

  if (obj.reconnect === true) {
    return { ok: false, reconnect: true, status: 401, ...sealUpdate };
  }

  if (obj.error === "live_trading_off" || obj.status === 403 && obj.error === "live_trading_off") {
    return {
      ok: false,
      liveTradingOff: true,
      status: 403,
      error: "live_trading_off",
      ...sealUpdate,
    };
  }

  const status = typeof obj.status === "number" ? obj.status : 0;
  const text = typeof obj.text === "string" && obj.text.trim().length > 0 ? obj.text.trim() : undefined;

  // Place: only a real TradeZero HTTP status (100-599) counts as an answer. Anything else
  // ({} or a missing/odd status) means we don't know whether the order went in: uncertain.
  if (params.action === "place" && obj.retry !== true && (!Number.isInteger(status) || status < 100 || status > 599)) {
    return {
      ok: false,
      uncertain: true,
      clientOrderId: params.order.clientOrderId,
      status: 0,
      error: "relay_unexpected_trade_reply",
      ...sealUpdate,
    };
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
    return {
      ok: false,
      retry: status === 429 || status >= 500,
      ...(status > 0 ? { status } : {}),
      error: typeof obj.error === "string" ? obj.error : `tz_http_${status}`,
      ...(text ? { text } : {}),
      ...sealUpdate,
    };
  }

  return {
    ok: true,
    status,
    data: obj.data ?? null,
    ...sealUpdate,
  };
}
