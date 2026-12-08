// #612/#613 TradeZero fixed-IP relay server (Fly.io app: rb-tradezero-relay, region: ewr).
// Plain Node 22+, zero npm dependencies. Holds TZ_CLIENT_SECRET and RELAY_SEAL_KEY.
// Every outgoing TradeZero call goes through guard.mjs (POST jwtexchange, GET allow-listed reads,
// or the allow-listed #613 order/cancel/routes endpoints).

import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { DEFAULT_TZ_API_BASE, DEFAULT_TZ_TIMEOUT_MS, callTradeZero, checkApiBase, isAllowedReadPath } from "./guard.mjs";
import { exchangeAuthorizationCode, refreshAccessToken, shouldRefreshToken } from "./oauth.mjs";
import { decideConfirmedPaper, readAccountDetail, readAccountList } from "./accountType.mjs";
import { validateTradeRequest } from "./orders.mjs";
import {
  DEFAULT_ROTATION_MAX_ENTRIES,
  DEFAULT_ROTATION_TTL_MS,
  createTokenRotationCoordinator,
} from "./rotation.mjs";
import { parseSealKey, sealTokens, unsealTokens } from "./seal.mjs";
import { MAX_NONCE_ENTRIES, NONCE_TTL_MS, createNonceStore, verifyRelaySignature } from "./signature.mjs";

export const MAX_BODY_BYTES = 65_536;
export const DEFAULT_CANCEL_RETRY_DELAY_MS = 2_000;
const DEFAULT_PORT = 8080;

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(payload);
}

function sendText(res, status, text) {
  res.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(text);
}

class BodyTooLargeError extends Error {}

async function readBody(req, maxBytes = MAX_BODY_BYTES) {
  const contentLength = req.headers["content-length"];
  if (contentLength !== undefined) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new BodyTooLargeError();
    }
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new BodyTooLargeError();
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function isValidRedirectUri(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 512) return false;
  try {
    const u = new URL(value);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

function headerString(req, name) {
  const raw = req.headers[name];
  return typeof raw === "string" ? raw : undefined;
}

function extractTzReason(rawText) {
  const trimmed = typeof rawText === "string" ? rawText.trim() : "";
  if (!trimmed) return undefined;
  try {
    const parsed = JSON.parse(trimmed);
    if (typeof parsed === "string" && parsed.trim()) return parsed.trim().slice(0, 500);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const key of ["message", "error", "title", "detail", "text", "error_description"]) {
        if (typeof parsed[key] === "string" && parsed[key].trim()) {
          return parsed[key].trim().slice(0, 500);
        }
      }
    }
  } catch {
    // Plain-text upstream error body.
  }
  return trimmed.slice(0, 500);
}

/**
 * Creates the relay HTTP server with explicit config (for production and tests).
 */
export function createRelayServer({
  clientSecret,
  sharedKey,
  sealKeyBase64,
  tzApiBase = DEFAULT_TZ_API_BASE,
  liveTrading = "off",
  fetchImpl = globalThis.fetch,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log = (line) => process.stdout.write(`${line}\n`),
  timeoutMs = DEFAULT_TZ_TIMEOUT_MS,
  cancelRetryDelayMs = DEFAULT_CANCEL_RETRY_DELAY_MS,
  rotationTtlMs = DEFAULT_ROTATION_TTL_MS,
  rotationMaxEntries = DEFAULT_ROTATION_MAX_ENTRIES,
  nonceTtlMs = NONCE_TTL_MS,
  nonceMaxEntries = MAX_NONCE_ENTRIES,
}) {
  if (typeof clientSecret !== "string" || clientSecret.length === 0) {
    throw new Error("TZ_CLIENT_SECRET is required");
  }
  if (typeof sharedKey !== "string" || sharedKey.length === 0) {
    throw new Error("RELAY_SHARED_KEY is required");
  }
  const sealKey = parseSealKey(sealKeyBase64);
  const apiBase = checkApiBase(tzApiBase);
  const liveTradingEnabled = liveTrading === "on";
  const rotation = createTokenRotationCoordinator({
    sealKey,
    ttlMs: rotationTtlMs,
    maxEntries: rotationMaxEntries,
    now,
  });
  const nonceStore = createNonceStore({
    ttlMs: nonceTtlMs,
    maxEntries: nonceMaxEntries,
  });

  function logRequest({ endpoint, action, status, tzStatus, outcome, startedAt, accountType }) {
    const entry = {
      time: new Date(now()).toISOString(),
      endpoint,
      ...(action ? { action } : {}),
      ...(accountType ? { accountType: String(accountType).replace(/[^A-Za-z0-9 _-]/g, "").slice(0, 24) } : {}),
      status,
      tzStatus: tzStatus ?? null,
      outcome,
      durationMs: Math.max(0, now() - startedAt),
    };
    log(JSON.stringify(entry));
  }

  async function handleExchange(bodyObj, startedAt, res) {
    const code = typeof bodyObj?.code === "string" ? bodyObj.code.trim() : "";
    const env = bodyObj?.env;
    const redirectUri = bodyObj?.redirectUri;

    if (!code || code.length > 2048 || (env !== "paper" && env !== "live") || !isValidRedirectUri(redirectUri)) {
      logRequest({ endpoint: "/exchange", status: 400, tzStatus: null, outcome: "invalid_params", startedAt });
      return sendJson(res, 400, { error: "invalid_params" });
    }

    const result = await exchangeAuthorizationCode({
      apiBase,
      clientSecret,
      code,
      env,
      redirectUri,
      fetchImpl,
      now,
      timeoutMs,
    });

    if (!result.ok) {
      logRequest({
        endpoint: "/exchange",
        status: 502,
        tzStatus: result.tzStatus,
        outcome: result.outcome,
        startedAt,
      });
      return sendJson(res, 502, { error: "exchange_failed", status: result.tzStatus });
    }

    const sealed = sealTokens(sealKey, result.tokens);
    logRequest({
      endpoint: "/exchange",
      status: 200,
      tzStatus: result.tzStatus,
      outcome: "ok",
      startedAt,
    });
    return sendJson(res, 200, { sealed, accessExpiresAt: result.tokens.accessExpiresAt });
  }

  async function handleRead(bodyObj, startedAt, res) {
    const path = bodyObj?.path;
    const sealed = bodyObj?.sealed;

    if (!isAllowedReadPath(path)) {
      logRequest({ endpoint: "/read", status: 400, tzStatus: null, outcome: "path_not_allowed", startedAt });
      return sendJson(res, 400, { error: "path_not_allowed" });
    }

    let tokens;
    try {
      tokens = unsealTokens(sealKey, sealed);
    } catch {
      logRequest({ endpoint: "/read", status: 400, tzStatus: null, outcome: "invalid_sealed_token", startedAt });
      return sendJson(res, 400, { error: "invalid_sealed_token" });
    }

    // Check rotation memory first so callers holding a previously rotated sealed blob heal cleanly.
    const resolved = rotation.resolveLatest(tokens);
    let tokensChanged = resolved.changed;
    let latestSealed = resolved.sealed;
    if (resolved.changed) {
      tokens = resolved.tokens;
    }

    const withUpdatedSeal = (payload) =>
      tokensChanged ? { ...payload, sealed: latestSealed, accessExpiresAt: tokens.accessExpiresAt } : payload;

    const doRefresh = (currentTokens) =>
      rotation.refreshSingleFlight(currentTokens, (target) =>
        refreshAccessToken({
          apiBase,
          clientSecret,
          env: target.env,
          refreshToken: target.refresh,
          fetchImpl,
          now,
          timeoutMs,
        }),
      );

    const sendRefreshFailure = (ref) => {
      if (ref.definitive) {
        logRequest({
          endpoint: "/read",
          status: 200,
          tzStatus: ref.tzStatus,
          outcome: ref.outcome,
          startedAt,
        });
        return sendJson(res, 200, withUpdatedSeal({ status: 401, reconnect: true }));
      }
      logRequest({
        endpoint: "/read",
        status: 200,
        tzStatus: ref.tzStatus,
        outcome: ref.outcome,
        startedAt,
      });
      return sendJson(res, 200, withUpdatedSeal({ status: 503, retry: true }));
    };

    let refreshedThisRequest = false;
    if (shouldRefreshToken(tokens.accessExpiresAt, now())) {
      const ref = await doRefresh(tokens);
      if (!ref.ok) {
        return sendRefreshFailure(ref);
      }
      tokens = ref.tokens;
      latestSealed = ref.sealed;
      tokensChanged = true;
      refreshedThisRequest = !ref.healed;
    }

    const doGet = async (accessToken) => {
      try {
        return await callTradeZero({
          apiBase,
          method: "GET",
          path,
          headers: {
            authorization: `Bearer ${accessToken}`,
            accept: "application/json",
          },
          fetchImpl,
          timeoutMs,
        });
      } catch {
        return null;
      }
    };

    let tzRes = await doGet(tokens.access);
    if (!tzRes) {
      logRequest({ endpoint: "/read", status: 502, tzStatus: 0, outcome: "tz_network_error", startedAt });
      return sendJson(res, 502, withUpdatedSeal({ error: "upstream_unreachable" }));
    }

    // If TradeZero returned 401 before our local expiry window, attempt one refresh + retry
    // through the same single-flight + rotation-memory coordinator.
    if (tzRes.status === 401 && !refreshedThisRequest) {
      await tzRes.text().catch(() => {});
      const ref = await doRefresh(tokens);
      if (!ref.ok) {
        return sendRefreshFailure(ref);
      }
      tokens = ref.tokens;
      latestSealed = ref.sealed;
      tokensChanged = true;
      refreshedThisRequest = true;

      tzRes = await doGet(tokens.access);
      if (!tzRes) {
        logRequest({ endpoint: "/read", status: 502, tzStatus: 0, outcome: "tz_network_error", startedAt });
        return sendJson(res, 502, withUpdatedSeal({ error: "upstream_unreachable" }));
      }
      if (tzRes.status === 401) {
        await tzRes.text().catch(() => {});
        logRequest({ endpoint: "/read", status: 200, tzStatus: 401, outcome: "unauthorized_after_refresh", startedAt });
        return sendJson(res, 200, withUpdatedSeal({ status: 401, reconnect: true }));
      }
    } else if (tzRes.status === 401 && refreshedThisRequest) {
      await tzRes.text().catch(() => {});
      logRequest({ endpoint: "/read", status: 200, tzStatus: 401, outcome: "unauthorized_after_refresh", startedAt });
      return sendJson(res, 200, withUpdatedSeal({ status: 401, reconnect: true }));
    }

    // A body that can't be read in full, or isn't JSON, is a retryable failure, never empty data
    // (an empty answer would wipe the desk's positions and orders).
    let data = null;
    let rawText;
    try {
      rawText = await tzRes.text();
    } catch {
      logRequest({ endpoint: "/read", status: 200, tzStatus: tzRes.status, outcome: "tz_body_unreadable", startedAt });
      return sendJson(res, 200, withUpdatedSeal({ status: 503, retry: true }));
    }
    if (rawText) {
      try {
        data = JSON.parse(rawText);
      } catch {
        logRequest({ endpoint: "/read", status: 200, tzStatus: tzRes.status, outcome: "tz_body_not_json", startedAt });
        return sendJson(res, 200, withUpdatedSeal({ status: 503, retry: true }));
      }
    } else if (tzRes.ok) {
      logRequest({ endpoint: "/read", status: 200, tzStatus: tzRes.status, outcome: "tz_body_empty", startedAt });
      return sendJson(res, 200, withUpdatedSeal({ status: 503, retry: true }));
    }

    const reply = withUpdatedSeal({ status: tzRes.status, data });

    logRequest({
      endpoint: "/read",
      status: 200,
      tzStatus: tzRes.status,
      outcome: tokensChanged ? "ok_refreshed" : "ok",
      startedAt,
    });
    return sendJson(res, 200, reply);
  }

  async function handleTrade(bodyObj, startedAt, res) {
    const validated = validateTradeRequest(bodyObj);
    if (!validated.ok) {
      logRequest({
        endpoint: "/trade",
        action: typeof bodyObj?.action === "string" ? bodyObj.action.slice(0, 16) : undefined,
        status: 400,
        tzStatus: null,
        outcome: validated.code,
        startedAt,
      });
      return sendJson(res, 400, { error: validated.code, message: validated.message });
    }

    const req = validated.request;
    let tokens;
    try {
      tokens = unsealTokens(sealKey, req.sealed);
    } catch {
      logRequest({ endpoint: "/trade", action: req.action, status: 400, tzStatus: null, outcome: "invalid_sealed_token", startedAt });
      return sendJson(res, 400, { error: "invalid_sealed_token" });
    }

    // Safety #2: paper only until TZ_LIVE_TRADING === "on". Reads (getOrder, routes) are unaffected.
    const isOrderMutation = req.action === "place" || req.action === "cancel" || req.action === "cancelAll";
    if (isOrderMutation && tokens.env === "live" && !liveTradingEnabled) {
      logRequest({ endpoint: "/trade", action: req.action, status: 200, tzStatus: null, outcome: "live_trading_off", startedAt });
      return sendJson(res, 200, { status: 403, error: "live_trading_off" });
    }

    // Check rotation memory first so callers holding a previously rotated sealed blob heal cleanly.
    const resolved = rotation.resolveLatest(tokens);
    let tokensChanged = resolved.changed;
    let latestSealed = resolved.sealed;
    if (resolved.changed) {
      tokens = resolved.tokens;
    }

    const withUpdatedSeal = (payload) =>
      tokensChanged ? { ...payload, sealed: latestSealed, accessExpiresAt: tokens.accessExpiresAt } : payload;

    const doRefresh = (currentTokens) =>
      rotation.refreshSingleFlight(currentTokens, (target) =>
        refreshAccessToken({
          apiBase,
          clientSecret,
          env: target.env,
          refreshToken: target.refresh,
          fetchImpl,
          now,
          timeoutMs,
        }),
      );

    const sendRefreshFailure = (ref) => {
      if (ref.definitive) {
        logRequest({
          endpoint: "/trade",
          action: req.action,
          status: 200,
          tzStatus: ref.tzStatus,
          outcome: ref.outcome,
          startedAt,
        });
        return sendJson(res, 200, withUpdatedSeal({ status: 401, reconnect: true }));
      }
      logRequest({
        endpoint: "/trade",
        action: req.action,
        status: 200,
        tzStatus: ref.tzStatus,
        outcome: ref.outcome,
        startedAt,
      });
      return sendJson(res, 200, withUpdatedSeal({ status: 503, retry: true }));
    };

    let refreshedThisRequest = false;
    if (shouldRefreshToken(tokens.accessExpiresAt, now())) {
      const ref = await doRefresh(tokens);
      if (!ref.ok) {
        return sendRefreshFailure(ref);
      }
      tokens = ref.tokens;
      latestSealed = ref.sealed;
      tokensChanged = true;
      refreshedThisRequest = !ref.healed;
    }

    // Safety #2b (12-08 incident): the paper/live label comes from which sign-in button was used, and
    // TradeZero's paper sign-in can still open a real-money account. Until TZ_LIVE_TRADING is on,
    // EVERY order attempt (first try and every retry, with the exact token that attempt uses) needs
    // TradeZero ITSELF to say this account is a paper account. Anything else is refused. Fail closed.
    const mustConfirmPaper = isOrderMutation && !liveTradingEnabled;
    const NOT_PAPER = Symbol("not_confirmed_paper");
    let notPaperType = "unknown";
    const readTzJson = async (accessToken, path) => {
      try {
        const r = await callTradeZero({
          apiBase,
          method: "GET",
          path,
          headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
          fetchImpl,
          timeoutMs,
        });
        if (!r) return { ok: false };
        if (r.status < 200 || r.status >= 300) {
          await r.text().catch(() => {});
          return { ok: false };
        }
        try {
          return { ok: true, body: JSON.parse(await r.text()) };
        } catch {
          return { ok: false };
        }
      } catch {
        return { ok: false };
      }
    };
    const confirmPaper = async (accessToken) => {
      const detailRes = await readTzJson(accessToken, `/v1/api/account/${req.accountId}`);
      const detail = detailRes.ok ? readAccountDetail(detailRes.body, req.accountId) : { kind: "absent" };
      // A clear "not paper" from the detail needs no second look-up.
      const early = decideConfirmedPaper(detail, { kind: "absent" });
      if (detail.kind !== "absent" && !early.paper) return early;
      const listRes = await readTzJson(accessToken, "/v1/api/accounts");
      const list = listRes.ok ? readAccountList(listRes.body, req.accountId) : { kind: "absent" };
      return decideConfirmedPaper(detail, list);
    };
    const refuseNotPaper = () => {
      logRequest({
        endpoint: "/trade",
        action: req.action,
        status: 200,
        tzStatus: null,
        outcome: "not_confirmed_paper",
        accountType: notPaperType,
        startedAt,
      });
      return sendJson(res, 200, withUpdatedSeal({ status: 403, error: "live_trading_off", reason: "account_not_confirmed_paper" }));
    };

    // Build TradeZero call strictly from validated fields — never forward raw paths or bodies.
    const executeTzCallRaw = async (accessToken) => {
      let method;
      let path;
      let body;
      const headers = {
        authorization: `Bearer ${accessToken}`,
        accept: "application/json",
      };

      if (req.action === "place") {
        method = "POST";
        path = `/v1/api/accounts/${req.accountId}/order`;
        headers["content-type"] = "application/json";
        body = JSON.stringify(req.order);
      } else if (req.action === "cancel") {
        method = "DELETE";
        path = `/v1/api/accounts/${req.accountId}/orders/${req.clientOrderId}`;
      } else if (req.action === "cancelAll") {
        method = "DELETE";
        path = req.symbol ? `/v1/api/accounts/orders?symbol=${req.symbol}` : "/v1/api/accounts/orders";
        headers["content-type"] = "application/x-www-form-urlencoded";
        body = `account=${req.accountId}`;
      } else if (req.action === "getOrder") {
        method = "GET";
        path = `/v1/api/accounts/${req.accountId}/order/${req.clientOrderId}`;
      } else {
        method = "GET";
        path = `/v1/api/accounts/${req.accountId}/routes`;
      }

      try {
        return await callTradeZero({
          apiBase,
          method,
          path,
          headers,
          body,
          fetchImpl,
          timeoutMs,
        });
      } catch {
        return null;
      }
    };

    // Every attempt goes through here, so the paper check uses the same token as the order call.
    const executeTzCall = async (accessToken) => {
      if (mustConfirmPaper) {
        const verdict = await confirmPaper(accessToken);
        if (!verdict.paper) {
          notPaperType = verdict.accountType;
          return NOT_PAPER;
        }
      }
      return executeTzCallRaw(accessToken);
    };

    // Safety #4: NEVER automatically retry `place`.
    if (req.action === "place") {
      const clientOrderId = req.order.clientOrderId;
      const tzRes = await executeTzCall(tokens.access);
      if (tzRes === NOT_PAPER) return refuseNotPaper();
      if (!tzRes) {
        logRequest({ endpoint: "/trade", action: "place", status: 200, tzStatus: 0, outcome: "place_uncertain_network", startedAt });
        return sendJson(res, 200, withUpdatedSeal({ status: 0, uncertain: true, clientOrderId }));
      }
      if (tzRes.status >= 500) {
        await tzRes.text().catch(() => {});
        logRequest({ endpoint: "/trade", action: "place", status: 200, tzStatus: tzRes.status, outcome: "place_uncertain_5xx", startedAt });
        return sendJson(res, 200, withUpdatedSeal({ status: 0, uncertain: true, clientOrderId }));
      }
      if (tzRes.status === 401) {
        await tzRes.text().catch(() => {});
        if (!refreshedThisRequest) {
          // Refresh token so the user's next manual retry has fresh credentials, but NEVER resend POST.
          const ref = await doRefresh(tokens);
          if (!ref.ok) {
            return sendRefreshFailure(ref);
          }
          tokens = ref.tokens;
          latestSealed = ref.sealed;
          tokensChanged = true;
          logRequest({ endpoint: "/trade", action: "place", status: 200, tzStatus: 401, outcome: "place_unauthorized_refreshed", startedAt });
          return sendJson(res, 200, withUpdatedSeal({ ok: false, status: 401, error: "unauthorized" }));
        }
        logRequest({ endpoint: "/trade", action: "place", status: 200, tzStatus: 401, outcome: "unauthorized_after_refresh", startedAt });
        return sendJson(res, 200, withUpdatedSeal({ status: 401, reconnect: true }));
      }
      if (tzRes.status === 429) {
        await tzRes.text().catch(() => {});
        logRequest({ endpoint: "/trade", action: "place", status: 200, tzStatus: 429, outcome: "rate_limited", startedAt });
        return sendJson(res, 200, withUpdatedSeal({ ok: false, status: 429, error: "rate_limited" }));
      }
      if (tzRes.status === 400) {
        const rawText = await tzRes.text().catch(() => "");
        const reason = extractTzReason(rawText);
        logRequest({ endpoint: "/trade", action: "place", status: 200, tzStatus: 400, outcome: "tz_bad_request", startedAt });
        return sendJson(res, 200, withUpdatedSeal({ ok: false, status: 400, error: "bad_request", ...(reason ? { text: reason } : {}) }));
      }
      if (!tzRes.ok) {
        const rawText = await tzRes.text().catch(() => "");
        const reason = extractTzReason(rawText);
        logRequest({ endpoint: "/trade", action: "place", status: 200, tzStatus: tzRes.status, outcome: `tz_http_${tzRes.status}`, startedAt });
        return sendJson(res, 200, withUpdatedSeal({ ok: false, status: tzRes.status, error: "tradezero_error", ...(reason ? { text: reason } : {}) }));
      }
      let rawText;
      let data;
      try {
        rawText = await tzRes.text();
        if (!rawText) throw new Error("empty");
        data = JSON.parse(rawText);
      } catch {
        logRequest({ endpoint: "/trade", action: "place", status: 200, tzStatus: tzRes.status, outcome: "place_uncertain_bad_body", startedAt });
        return sendJson(res, 200, withUpdatedSeal({ status: 0, uncertain: true, clientOrderId }));
      }
      logRequest({
        endpoint: "/trade",
        action: "place",
        status: 200,
        tzStatus: tzRes.status,
        outcome: tokensChanged ? "ok_refreshed" : "ok",
        startedAt,
      });
      return sendJson(res, 200, withUpdatedSeal({ ok: true, status: tzRes.status, data }));
    }

    // Idempotent / non-place actions: cancel, cancelAll, getOrder, routes.
    let tzRes = await executeTzCall(tokens.access);
    if (tzRes === NOT_PAPER) return refuseNotPaper();
    if (!tzRes) {
      logRequest({ endpoint: "/trade", action: req.action, status: 502, tzStatus: 0, outcome: "tz_network_error", startedAt });
      return sendJson(res, 502, withUpdatedSeal({ ok: false, error: "upstream_unreachable" }));
    }

    // Retry once on unexpected 401 after refreshing token.
    if (tzRes.status === 401 && !refreshedThisRequest) {
      await tzRes.text().catch(() => {});
      const ref = await doRefresh(tokens);
      if (!ref.ok) {
        return sendRefreshFailure(ref);
      }
      tokens = ref.tokens;
      latestSealed = ref.sealed;
      tokensChanged = true;
      refreshedThisRequest = true;

      tzRes = await executeTzCall(tokens.access);
      if (tzRes === NOT_PAPER) return refuseNotPaper();
      if (!tzRes) {
        logRequest({ endpoint: "/trade", action: req.action, status: 502, tzStatus: 0, outcome: "tz_network_error", startedAt });
        return sendJson(res, 502, withUpdatedSeal({ ok: false, error: "upstream_unreachable" }));
      }
    }

    if (tzRes.status === 401) {
      await tzRes.text().catch(() => {});
      logRequest({ endpoint: "/trade", action: req.action, status: 200, tzStatus: 401, outcome: "unauthorized_after_refresh", startedAt });
      return sendJson(res, 200, withUpdatedSeal({ status: 401, reconnect: true }));
    }

    // Cancel may be retried once after a 429 (wait 2 s).
    if ((req.action === "cancel" || req.action === "cancelAll") && tzRes.status === 429) {
      await tzRes.text().catch(() => {});
      await sleep(cancelRetryDelayMs);
      tzRes = await executeTzCall(tokens.access);
      if (tzRes === NOT_PAPER) return refuseNotPaper();
      if (!tzRes) {
        logRequest({ endpoint: "/trade", action: req.action, status: 502, tzStatus: 0, outcome: "tz_network_error", startedAt });
        return sendJson(res, 502, withUpdatedSeal({ ok: false, error: "upstream_unreachable" }));
      }
      if (tzRes.status === 401) {
        await tzRes.text().catch(() => {});
        logRequest({ endpoint: "/trade", action: req.action, status: 200, tzStatus: 401, outcome: "unauthorized_after_retry", startedAt });
        return sendJson(res, 200, withUpdatedSeal({ status: 401, reconnect: true }));
      }
    }

    if (tzRes.status === 429) {
      await tzRes.text().catch(() => {});
      logRequest({ endpoint: "/trade", action: req.action, status: 200, tzStatus: 429, outcome: "rate_limited", startedAt });
      return sendJson(res, 200, withUpdatedSeal({ ok: false, status: 429, error: "rate_limited" }));
    }

    if (tzRes.status === 404) {
      const rawText = await tzRes.text().catch(() => "");
      if (req.action === "getOrder") {
        logRequest({ endpoint: "/trade", action: req.action, status: 200, tzStatus: 404, outcome: "not_found", startedAt });
        return sendJson(res, 200, withUpdatedSeal({ status: 404, found: false }));
      }
      if (req.action === "cancel") {
        logRequest({ endpoint: "/trade", action: req.action, status: 200, tzStatus: 404, outcome: "not_found", startedAt });
        return sendJson(res, 200, withUpdatedSeal({ status: 404, notFound: true }));
      }
      const reason = extractTzReason(rawText);
      logRequest({ endpoint: "/trade", action: req.action, status: 200, tzStatus: 404, outcome: "tz_http_404", startedAt });
      return sendJson(res, 200, withUpdatedSeal({ ok: false, status: 404, error: "tradezero_error", ...(reason ? { text: reason } : {}) }));
    }

    if (tzRes.status === 400) {
      const rawText = await tzRes.text().catch(() => "");
      const reason = extractTzReason(rawText);
      logRequest({ endpoint: "/trade", action: req.action, status: 200, tzStatus: 400, outcome: "tz_bad_request", startedAt });
      return sendJson(res, 200, withUpdatedSeal({ ok: false, status: 400, error: "bad_request", ...(reason ? { text: reason } : {}) }));
    }

    if (tzRes.status >= 500) {
      const rawText = await tzRes.text().catch(() => "");
      const reason = extractTzReason(rawText);
      logRequest({ endpoint: "/trade", action: req.action, status: 200, tzStatus: tzRes.status, outcome: `tz_http_${tzRes.status}`, startedAt });
      return sendJson(res, 200, withUpdatedSeal({ ok: false, status: tzRes.status, retry: true, error: "tradezero_error", ...(reason ? { text: reason } : {}) }));
    }

    if (!tzRes.ok) {
      const rawText = await tzRes.text().catch(() => "");
      const reason = extractTzReason(rawText);
      logRequest({ endpoint: "/trade", action: req.action, status: 200, tzStatus: tzRes.status, outcome: `tz_http_${tzRes.status}`, startedAt });
      return sendJson(res, 200, withUpdatedSeal({ ok: false, status: tzRes.status, error: "tradezero_error", ...(reason ? { text: reason } : {}) }));
    }

    let rawText;
    let data = null;
    try {
      rawText = await tzRes.text();
    } catch {
      logRequest({ endpoint: "/trade", action: req.action, status: 200, tzStatus: tzRes.status, outcome: "tz_body_unreadable", startedAt });
      return sendJson(res, 200, withUpdatedSeal({ ok: false, status: 503, retry: true, error: "tz_body_unreadable" }));
    }
    if (rawText) {
      try {
        data = JSON.parse(rawText);
      } catch {
        logRequest({ endpoint: "/trade", action: req.action, status: 200, tzStatus: tzRes.status, outcome: "tz_body_not_json", startedAt });
        return sendJson(res, 200, withUpdatedSeal({ ok: false, status: 503, retry: true, error: "tz_body_not_json" }));
      }
    } else {
      logRequest({ endpoint: "/trade", action: req.action, status: 200, tzStatus: tzRes.status, outcome: "tz_body_empty", startedAt });
      return sendJson(res, 200, withUpdatedSeal({ ok: false, status: 503, retry: true, error: "tz_body_empty" }));
    }

    logRequest({
      endpoint: "/trade",
      action: req.action,
      status: 200,
      tzStatus: tzRes.status,
      outcome: tokensChanged ? "ok_refreshed" : "ok",
      startedAt,
    });
    return sendJson(res, 200, withUpdatedSeal({ ok: true, status: tzRes.status, data }));
  }

  return createServer(async (req, res) => {
    const startedAt = now();
    const method = (req.method || "GET").toUpperCase();
    let pathname = "/";
    let hasQuery = false;
    try {
      const u = new URL(req.url || "/", "http://relay.local");
      pathname = u.pathname;
      hasQuery = u.search.length > 0;
    } catch {
      logRequest({ endpoint: "invalid", status: 404, tzStatus: null, outcome: "not_found", startedAt });
      return sendJson(res, 404, { error: "not_found" });
    }

    if (method === "GET" && pathname === "/healthz" && !hasQuery) {
      logRequest({ endpoint: "/healthz", status: 200, tzStatus: null, outcome: "ok", startedAt });
      return sendText(res, 200, "ok");
    }

    if (method !== "POST" || hasQuery || (pathname !== "/exchange" && pathname !== "/read" && pathname !== "/trade")) {
      logRequest({ endpoint: "other", status: 404, tzStatus: null, outcome: "not_found", startedAt });
      return sendJson(res, 404, { error: "not_found" });
    }

    let rawBody;
    try {
      rawBody = await readBody(req, MAX_BODY_BYTES);
    } catch (err) {
      if (err instanceof BodyTooLargeError) {
        logRequest({ endpoint: pathname, status: 413, tzStatus: null, outcome: "body_too_large", startedAt });
        return sendJson(res, 413, { error: "body_too_large" });
      }
      logRequest({ endpoint: pathname, status: 400, tzStatus: null, outcome: "body_read_error", startedAt });
      return sendJson(res, 400, { error: "body_read_error" });
    }

    const sigCheck = verifyRelaySignature(sharedKey, {
      timeHeader: headerString(req, "x-relay-time"),
      nonceHeader: headerString(req, "x-relay-nonce"),
      sigHeader: headerString(req, "x-relay-signature"),
      method,
      path: pathname,
      body: rawBody,
      nowMs: now(),
      nonceStore,
    });

    if (!sigCheck.ok) {
      logRequest({ endpoint: pathname, status: 401, tzStatus: null, outcome: sigCheck.reason, startedAt });
      return sendJson(res, 401, { error: "unauthorized" });
    }

    let bodyObj;
    try {
      bodyObj = JSON.parse(rawBody);
    } catch {
      logRequest({ endpoint: pathname, status: 400, tzStatus: null, outcome: "invalid_json", startedAt });
      return sendJson(res, 400, { error: "invalid_json" });
    }

    if (pathname === "/exchange") {
      return handleExchange(bodyObj, startedAt, res);
    }
    if (pathname === "/trade") {
      return handleTrade(bodyObj, startedAt, res);
    }
    return handleRead(bodyObj, startedAt, res);
  });
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const port = Number(process.env.PORT || DEFAULT_PORT);
  const server = createRelayServer({
    clientSecret: process.env.TZ_CLIENT_SECRET,
    sharedKey: process.env.RELAY_SHARED_KEY,
    sealKeyBase64: process.env.RELAY_SEAL_KEY,
    tzApiBase: process.env.TZ_API_BASE || DEFAULT_TZ_API_BASE,
    liveTrading: process.env.TZ_LIVE_TRADING,
  });
  server.listen(port, "0.0.0.0", () => {
    process.stdout.write(`${JSON.stringify({ time: new Date().toISOString(), event: "listening", port })}\n`);
  });
}
