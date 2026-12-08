// #612 TradeZero OAuth2 token exchange and refresh (via the guarded TradeZero caller).
// Never hard-codes token lifetime: always computes accessExpiresAt from TradeZero's `expires_in`.

import { CLIENT_IDS, DEFAULT_TZ_API_BASE, DEFAULT_TZ_TIMEOUT_MS, EXCHANGE_PATH, callTradeZero } from "./guard.mjs";

/** Renew access tokens when this many ms or less remain before expiry. */
export const REFRESH_EARLY_MS = 60_000;

/** Only 400 or 401 from TradeZero on refresh is a definitive refusal requiring reconnect. */
export function isDefinitiveRefreshStatus(tzStatus) {
  return tzStatus === 400 || tzStatus === 401;
}

function parseExpiresInSeconds(raw) {
  const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function shouldRefreshToken(accessExpiresAt, nowMs = Date.now(), earlyMs = REFRESH_EARLY_MS) {
  return !Number.isFinite(accessExpiresAt) || accessExpiresAt - nowMs <= earlyMs;
}

/**
 * Exchanges a 30-second authorization code immediately for access + refresh tokens.
 */
export async function exchangeAuthorizationCode({
  apiBase = DEFAULT_TZ_API_BASE,
  clientSecret,
  code,
  env,
  redirectUri,
  fetchImpl = globalThis.fetch,
  now = Date.now,
  timeoutMs = DEFAULT_TZ_TIMEOUT_MS,
}) {
  const clientId = CLIENT_IDS[env];
  if (!clientId) {
    return { ok: false, tzStatus: 0, outcome: "invalid_env" };
  }
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirectUri,
  });

  let response;
  try {
    response = await callTradeZero({
      apiBase,
      method: "POST",
      path: EXCHANGE_PATH,
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: form.toString(),
      fetchImpl,
      timeoutMs,
    });
  } catch {
    return { ok: false, tzStatus: 0, outcome: "network_error" };
  }

  if (!response.ok) {
    // Drain body without logging it.
    await response.text().catch(() => {});
    return { ok: false, tzStatus: response.status, outcome: `tz_http_${response.status}` };
  }

  let data;
  try {
    data = await response.json();
  } catch {
    return { ok: false, tzStatus: response.status, outcome: "invalid_json" };
  }

  const access = typeof data?.access_token === "string" ? data.access_token : "";
  const refresh = typeof data?.refresh_token === "string" ? data.refresh_token : "";
  const expiresIn = parseExpiresInSeconds(data?.expires_in);
  if (!access || !refresh || expiresIn === null) {
    return { ok: false, tzStatus: response.status, outcome: "incomplete_token_response" };
  }

  const accessExpiresAt = now() + Math.floor(expiresIn * 1000);
  return {
    ok: true,
    tzStatus: response.status,
    outcome: "exchanged",
    tokens: { v: 1, env, access, refresh, accessExpiresAt },
  };
}

/**
 * Refreshes an expired or near-expiry access token.
 * Keeps the previous refresh_token if TradeZero does not return a new one.
 */
export async function refreshAccessToken({
  apiBase = DEFAULT_TZ_API_BASE,
  clientSecret,
  env,
  refreshToken,
  fetchImpl = globalThis.fetch,
  now = Date.now,
  timeoutMs = DEFAULT_TZ_TIMEOUT_MS,
}) {
  const clientId = CLIENT_IDS[env];
  if (!clientId) {
    return { ok: false, tzStatus: 0, outcome: "invalid_env" };
  }
  const form = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: clientId,
    client_secret: clientSecret,
  });

  let response;
  try {
    response = await callTradeZero({
      apiBase,
      method: "POST",
      path: EXCHANGE_PATH,
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: form.toString(),
      fetchImpl,
      timeoutMs,
    });
  } catch {
    return { ok: false, tzStatus: 0, outcome: "refresh_network_error", definitive: false };
  }

  if (!response.ok) {
    await response.text().catch(() => {});
    return {
      ok: false,
      tzStatus: response.status,
      outcome: `refresh_http_${response.status}`,
      definitive: isDefinitiveRefreshStatus(response.status),
    };
  }

  let data;
  try {
    data = await response.json();
  } catch {
    return { ok: false, tzStatus: response.status, outcome: "refresh_invalid_json", definitive: false };
  }

  const access = typeof data?.access_token === "string" ? data.access_token : "";
  const nextRefresh =
    typeof data?.refresh_token === "string" && data.refresh_token.length > 0 ? data.refresh_token : refreshToken;
  const expiresIn = parseExpiresInSeconds(data?.expires_in);
  if (!access || expiresIn === null) {
    return { ok: false, tzStatus: response.status, outcome: "refresh_incomplete_response", definitive: false };
  }

  const accessExpiresAt = now() + Math.floor(expiresIn * 1000);
  return {
    ok: true,
    tzStatus: response.status,
    outcome: "refreshed",
    tokens: { v: 1, env, access, refresh: nextRefresh, accessExpiresAt },
  };
}
