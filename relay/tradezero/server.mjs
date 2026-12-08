// #612 TradeZero fixed-IP relay server (Fly.io app: rb-tradezero-relay, region: ewr).
// Plain Node 22+, zero npm dependencies. Holds TZ_CLIENT_SECRET and RELAY_SEAL_KEY.
// Every outgoing TradeZero call goes through guard.mjs (POST jwtexchange or GET allow-listed reads).

import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { DEFAULT_TZ_API_BASE, DEFAULT_TZ_TIMEOUT_MS, callTradeZero, checkApiBase, isAllowedReadPath } from "./guard.mjs";
import { exchangeAuthorizationCode, refreshAccessToken, shouldRefreshToken } from "./oauth.mjs";
import {
  DEFAULT_ROTATION_MAX_ENTRIES,
  DEFAULT_ROTATION_TTL_MS,
  createTokenRotationCoordinator,
} from "./rotation.mjs";
import { parseSealKey, sealTokens, unsealTokens } from "./seal.mjs";
import { MAX_NONCE_ENTRIES, NONCE_TTL_MS, createNonceStore, verifyRelaySignature } from "./signature.mjs";

export const MAX_BODY_BYTES = 65_536;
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

/**
 * Creates the relay HTTP server with explicit config (for production and tests).
 */
export function createRelayServer({
  clientSecret,
  sharedKey,
  sealKeyBase64,
  tzApiBase = DEFAULT_TZ_API_BASE,
  fetchImpl = globalThis.fetch,
  now = Date.now,
  log = (line) => process.stdout.write(`${line}\n`),
  timeoutMs = DEFAULT_TZ_TIMEOUT_MS,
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

  function logRequest({ endpoint, status, tzStatus, outcome, startedAt }) {
    const entry = {
      time: new Date(now()).toISOString(),
      endpoint,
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

    if (method !== "POST" || hasQuery || (pathname !== "/exchange" && pathname !== "/read")) {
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
  });
  server.listen(port, "0.0.0.0", () => {
    process.stdout.write(`${JSON.stringify({ time: new Date().toISOString(), event: "listening", port })}\n`);
  });
}
