// #612 Signed HTTP client for the TradeZero fixed-IP relay (rb-tradezero-relay).
// The chat app NEVER calls TradeZero directly; every exchange and read goes through this client.
// Never logs request or response bodies, codes, tokens, or sealed strings.
import { createHmac } from "node:crypto";
import { readTradeZeroRelayConfig, type TradeZeroEnv, type TradeZeroRelayConfig } from "@/lib/tradeZeroConnect";

export const RELAY_READ_TIMEOUT_MS = 5_000;
export const RELAY_EXCHANGE_TIMEOUT_MS = 10_000;

export type RelayCallOptions = {
  config?: TradeZeroRelayConfig | null;
  fetchImpl?: typeof fetch;
  now?: () => number;
};

export type RelayExchangeResult =
  | { ok: true; sealed: string; accessExpiresAt: number }
  | { ok: false; error: string; status?: number };

export type RelayReadResult =
  | { ok: true; status: number; data: unknown; sealed?: string; accessExpiresAt?: number }
  | { ok: false; reconnect: true; status: 401 }
  | { ok: false; reconnect: false; error: string; status?: number };

export function signRelayBody(
  sharedKey: string,
  params: { time: string; method: string; path: string; body: string },
): string {
  const canonical = `${params.time}\n${params.method.toUpperCase()}\n${params.path}\n${params.body}`;
  return createHmac("sha256", sharedKey).update(canonical, "utf8").digest("hex");
}

async function postRelay(
  path: "/exchange" | "/read",
  payload: Record<string, unknown>,
  timeoutMs: number,
  options: RelayCallOptions = {},
): Promise<{ ok: true; status: number; body: unknown } | { ok: false; error: string; status?: number }> {
  const config = options.config !== undefined ? options.config : readTradeZeroRelayConfig();
  if (!config) return { ok: false, error: "relay_not_configured" };

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const now = options.now ?? Date.now;
  const rawBody = JSON.stringify(payload);
  const time = String(now());
  const signature = signRelayBody(config.sharedKey, { time, method: "POST", path, body: rawBody });

  let response: Response;
  try {
    response = await fetchImpl(`${config.relayUrl}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        "x-relay-time": time,
        "x-relay-signature": signature,
      },
      body: rawBody,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return { ok: false, error: "relay_unreachable" };
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  if (!response.ok) {
    return { ok: false, error: `relay_http_${response.status}`, status: response.status };
  }
  return { ok: true, status: response.status, body };
}

/** Exchanges an authorization code via the relay (10 s timeout). */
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

/** Reads an allow-listed TradeZero path via the relay (5 s timeout). */
export async function readTradeZeroRelay(
  params: { sealed: string; path: string },
  options: RelayCallOptions = {},
): Promise<RelayReadResult> {
  const res = await postRelay("/read", params, RELAY_READ_TIMEOUT_MS, options);
  if (!res.ok) return { ok: false, reconnect: false, error: res.error, status: res.status };

  const obj = res.body && typeof res.body === "object" ? (res.body as Record<string, unknown>) : null;
  if (!obj) return { ok: false, reconnect: false, error: "relay_invalid_read_reply" };

  if (obj.reconnect === true) {
    return { ok: false, reconnect: true, status: 401 };
  }

  const status = typeof obj.status === "number" ? obj.status : 0;
  const sealed = typeof obj.sealed === "string" && obj.sealed.length > 0 ? obj.sealed : undefined;
  const accessExpiresAt =
    typeof obj.accessExpiresAt === "number" && Number.isFinite(obj.accessExpiresAt) ? obj.accessExpiresAt : undefined;

  return {
    ok: true,
    status,
    data: obj.data ?? null,
    ...(sealed ? { sealed } : {}),
    ...(accessExpiresAt !== undefined ? { accessExpiresAt } : {}),
  };
}
