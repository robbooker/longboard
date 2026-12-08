import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { createRelayServer } from "../server.mjs";
import { computeRelaySignature } from "../signature.mjs";
import { parseSealKey, unsealTokens } from "../seal.mjs";
import { hashRefreshToken } from "../rotation.mjs";

const CLIENT_SECRET = "test-tz-client-secret";
const SHARED_KEY = "test-relay-shared-key";
const SEAL_KEY_B64 = Buffer.alloc(32, 0x42).toString("base64");
const SEAL_KEY = parseSealKey(SEAL_KEY_B64);
const REDIRECT_URI = "https://chat.robbooker.com/api/trading-desk/tradezero/callback";

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve(`http://127.0.0.1:${addr.port}`);
    });
  });
}

function close(server) {
  return new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
}

describe("relay server integration against fake TradeZero server", () => {
  let fakeTzServer;
  let fakeTzBase;
  let relayServer;
  let relayBase;

  let fakeNowMs = 1_750_000_000_000;
  let tzRequests = [];
  let tzHandler = null;
  let logs = [];

  before(async () => {
    fakeTzServer = createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const rawBody = Buffer.concat(chunks).toString("utf8");
      const entry = {
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: rawBody,
      };
      tzRequests.push(entry);

      if (tzHandler) {
        return tzHandler(entry, res);
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not_found" }));
    });
    fakeTzBase = await listen(fakeTzServer);

    relayServer = createRelayServer({
      clientSecret: CLIENT_SECRET,
      sharedKey: SHARED_KEY,
      sealKeyBase64: SEAL_KEY_B64,
      tzApiBase: fakeTzBase,
      now: () => fakeNowMs,
      log: (line) => logs.push(line),
    });
    relayBase = await listen(relayServer);
  });

  after(async () => {
    await close(relayServer);
    await close(fakeTzServer);
  });

  beforeEach(() => {
    fakeNowMs = 1_750_000_000_000;
    tzRequests = [];
    tzHandler = null;
    logs = [];
  });

  async function signedPost(path, bodyObj, overrides = {}) {
    const rawBody = typeof bodyObj === "string" ? bodyObj : JSON.stringify(bodyObj);
    const time = "time" in overrides ? overrides.time : String(fakeNowMs);
    const nonce = "nonce" in overrides ? overrides.nonce : randomBytes(16).toString("base64url");
    const sig =
      "signature" in overrides
        ? overrides.signature
        : computeRelaySignature(overrides.sharedKey ?? SHARED_KEY, {
            time: time ?? "",
            nonce: nonce ?? "",
            method: "POST",
            path,
            body: rawBody,
          });
    const headers = { "content-type": "application/json" };
    if (time !== null) headers["x-relay-time"] = time;
    if (nonce !== null) headers["x-relay-nonce"] = nonce;
    if (sig !== null) headers["x-relay-signature"] = sig;
    return fetch(`${relayBase}${path}`, { method: "POST", headers, body: rawBody });
  }

  it("answers GET /healthz unsigned with ok and returns 404 for unknown routes/methods", async () => {
    const health = await fetch(`${relayBase}/healthz`);
    assert.equal(health.status, 200);
    assert.equal(await health.text(), "ok");

    for (const [method, path] of [
      ["GET", "/"],
      ["GET", "/exchange"],
      ["GET", "/read"],
      ["POST", "/healthz"],
      ["POST", "/unknown"],
      ["DELETE", "/read"],
      ["POST", "/read?extra=1"],
    ]) {
      const r = await fetch(`${relayBase}${path}`, { method });
      assert.equal(r.status, 404, `${method} ${path}`);
    }
  });

  it("verifies HMAC signature, rejects missing/replayed nonce, wrong signature, tampered body, stale/future time (>60s), and bodies >64KB", async () => {
    const body = { code: "test-code", env: "paper", redirectUri: REDIRECT_URI };

    // Missing headers
    assert.equal((await signedPost("/exchange", body, { time: null, nonce: null, signature: null })).status, 401);
    // Missing nonce
    assert.equal((await signedPost("/exchange", body, { nonce: null })).status, 401);
    // Wrong key
    assert.equal((await signedPost("/exchange", body, { sharedKey: "wrong-key" })).status, 401);
    // Tampered body after signing
    const tamperNonce = randomBytes(16).toString("base64url");
    const validSig = computeRelaySignature(SHARED_KEY, {
      time: String(fakeNowMs),
      nonce: tamperNonce,
      method: "POST",
      path: "/exchange",
      body: JSON.stringify(body),
    });
    assert.equal(
      (await signedPost("/exchange", { ...body, code: "tampered" }, { nonce: tamperNonce, signature: validSig })).status,
      401,
    );
    // Too old (61s)
    assert.equal((await signedPost("/exchange", body, { time: String(fakeNowMs - 61_000) })).status, 401);
    // Too far in future (61s)
    assert.equal((await signedPost("/exchange", body, { time: String(fakeNowMs + 61_000) })).status, 401);
    // Oversized body (> 64 KB)
    const big = JSON.stringify({ code: "x".repeat(70_000), env: "paper", redirectUri: REDIRECT_URI });
    assert.equal((await signedPost("/exchange", big)).status, 413);

    // None of those should ever touch TradeZero
    assert.equal(tzRequests.length, 0);

    // Replay of a previously accepted signed request (same nonce) is rejected with 401
    tzHandler = (_entry, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ access_token: "test-a-rep", refresh_token: "test-r-rep", expires_in: 600 }));
    };
    const replayNonce = randomBytes(16).toString("base64url");
    const first = await signedPost("/exchange", body, { nonce: replayNonce });
    assert.equal(first.status, 200);
    const replay = await signedPost("/exchange", body, { nonce: replayNonce });
    assert.equal(replay.status, 401);
    assert.equal(tzRequests.length, 1, "replayed request must not touch TradeZero");
  });

  it("exchanges code with form-encoded body, exact redirect_uri, env-specific client_id, and returns sealed token", async () => {
    tzHandler = (entry, res) => {
      assert.equal(entry.method, "POST");
      assert.equal(entry.url, "/v1/api/oauth2/jwtexchange");
      assert.ok(entry.headers["content-type"].startsWith("application/x-www-form-urlencoded"));
      const form = new URLSearchParams(entry.body);
      assert.equal(form.get("grant_type"), "authorization_code");
      assert.equal(form.get("code"), "test-auth-code-30s");
      assert.equal(form.get("client_id"), "RBProdTZProdClientLive");
      assert.equal(form.get("client_secret"), CLIENT_SECRET);
      assert.equal(form.get("redirect_uri"), REDIRECT_URI);

      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          token_type: "Bearer",
          access_token: "test-access-live-1",
          expires_in: 900,
          refresh_token: "test-refresh-live-1",
        }),
      );
    };

    const res = await signedPost("/exchange", {
      code: "test-auth-code-30s",
      env: "live",
      redirectUri: REDIRECT_URI,
    });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.accessExpiresAt, fakeNowMs + 900_000);
    assert.equal(typeof json.sealed, "string");
    assert.ok(!json.sealed.includes("test-access-live-1"));
    assert.ok(!json.sealed.includes("test-refresh-live-1"));
    assert.equal(json.access_token, undefined);
    assert.equal(json.refresh_token, undefined);

    const unsealed = unsealTokens(SEAL_KEY, json.sealed);
    assert.deepEqual(unsealed, {
      v: 1,
      env: "live",
      access: "test-access-live-1",
      refresh: "test-refresh-live-1",
      accessExpiresAt: fakeNowMs + 900_000,
    });

    // Check log hygiene: UTC time, endpoint, tzStatus, duration, NO secrets/codes/tokens/sealed
    assert.equal(logs.length, 1);
    const parsedLog = JSON.parse(logs[0]);
    assert.equal(parsedLog.endpoint, "/exchange");
    assert.equal(parsedLog.tzStatus, 200);
    assert.equal(typeof parsedLog.durationMs, "number");
    assert.match(parsedLog.time, /^\d{4}-\d{2}-\d{2}T.*Z$/);
    for (const secret of ["test-auth-code-30s", "test-access-live-1", "test-refresh-live-1", CLIENT_SECRET, json.sealed]) {
      assert.ok(!logs[0].includes(secret), `log must not contain ${secret}`);
    }
  });

  it("reads allow-listed path without refreshing when >60s left, refreshes dynamically from expires_in when <=60s left, and keeps old refresh_token if omitted", async () => {
    // Step 1: exchange for a paper account with expires_in = 180s
    tzHandler = (entry, res) => {
      if (entry.url === "/v1/api/oauth2/jwtexchange") {
        const form = new URLSearchParams(entry.body);
        if (form.get("grant_type") === "authorization_code") {
          assert.equal(form.get("client_id"), "RBProdTZProdClientDemo");
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              token_type: "Bearer",
              access_token: "test-access-1",
              expires_in: 180,
              refresh_token: "test-refresh-1",
            }),
          );
          return;
        }
        if (form.get("grant_type") === "refresh_token") {
          assert.equal(form.get("refresh_token"), "test-refresh-1");
          assert.equal(form.get("client_id"), "RBProdTZProdClientDemo");
          assert.equal(form.get("client_secret"), CLIENT_SECRET);
          // Omit refresh_token to verify old one is kept; return a different expires_in (420s)
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              token_type: "Bearer",
              access_token: "test-access-2",
              expires_in: 420,
            }),
          );
          return;
        }
      }
      if (entry.url === "/v1/api/accounts/ACC-1/pnl") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ accountValue: 42000.55, dayPnl: 312.1 }));
        return;
      }
      res.writeHead(404);
      res.end();
    };

    const ex = await (await signedPost("/exchange", { code: "test-c1", env: "paper", redirectUri: REDIRECT_URI })).json();

    // Step 2: 119s later (61s left -> should NOT refresh)
    fakeNowMs += 119_000;
    const r1 = await (await signedPost("/read", { sealed: ex.sealed, path: "/v1/api/accounts/ACC-1/pnl" })).json();
    assert.equal(r1.status, 200);
    assert.equal(r1.data.dayPnl, 312.1);
    assert.equal(r1.sealed, undefined, "sealed should only be returned when refreshed");
    assert.equal(tzRequests.length, 2); // 1 exchange + 1 GET
    assert.equal(tzRequests[1].headers.authorization, "Bearer test-access-1");

    // Step 3: 2s later (59s left -> MUST refresh first, then GET with new access token)
    fakeNowMs += 2_000;
    const r2 = await (await signedPost("/read", { sealed: ex.sealed, path: "/v1/api/accounts/ACC-1/pnl" })).json();
    assert.equal(r2.status, 200);
    assert.equal(r2.data.accountValue, 42000.55);
    assert.equal(typeof r2.sealed, "string");
    assert.equal(r2.accessExpiresAt, fakeNowMs + 420_000);
    assert.equal(tzRequests.length, 4); // +1 refresh + 1 GET
    assert.equal(tzRequests[3].headers.authorization, "Bearer test-access-2");

    // Verify old refresh token was preserved since TradeZero omitted it
    const unsealed2 = unsealTokens(SEAL_KEY, r2.sealed);
    assert.equal(unsealed2.refresh, "test-refresh-1");
    assert.equal(unsealed2.access, "test-access-2");
    assert.equal(unsealed2.accessExpiresAt, fakeNowMs + 420_000);

    // Ensure logs never contain balances, tokens, sealed, or account id
    const allLogs = logs.join("\n");
    for (const sensitive of ["42000.55", "312.1", "test-access-1", "test-access-2", "test-refresh-1", "ACC-1", r2.sealed]) {
      assert.ok(!allLogs.includes(sensitive), `logs must not leak ${sensitive}`);
    }
  });

  it("returns { status: 401, reconnect: true } and logs UTC time + outcome when refresh fails", async () => {
    tzHandler = (entry, res) => {
      const form = new URLSearchParams(entry.body);
      if (form.get("grant_type") === "authorization_code") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ access_token: "test-a1", refresh_token: "test-r1", expires_in: 120 }));
        return;
      }
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "invalid_grant" }));
    };

    const ex = await (await signedPost("/exchange", { code: "test-c2", env: "paper", redirectUri: REDIRECT_URI })).json();
    fakeNowMs += 70_000; // 50s left -> triggers refresh
    logs = [];

    const r = await signedPost("/read", { sealed: ex.sealed, path: "/v1/api/accounts" });
    assert.equal(r.status, 200);
    const json = await r.json();
    assert.deepEqual(json, { status: 401, reconnect: true });

    assert.equal(logs.length, 1);
    const logObj = JSON.parse(logs[0]);
    assert.match(logObj.time, /^\d{4}-\d{2}-\d{2}T.*Z$/);
    assert.equal(logObj.tzStatus, 400);
    assert.equal(logObj.outcome, "refresh_http_400");
    assert.ok(!logs[0].includes("test-r1"));
    assert.ok(!logs[0].includes("test-a1"));
  });

  it("replaces refresh_token when TradeZero rotates it and retries once on unexpected 401", async () => {
    let getCalls = 0;
    tzHandler = (entry, res) => {
      if (entry.url === "/v1/api/oauth2/jwtexchange") {
        const form = new URLSearchParams(entry.body);
        if (form.get("grant_type") === "authorization_code") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ access_token: "test-a1", refresh_token: "test-r1", expires_in: 600 }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ access_token: "test-a2", refresh_token: "test-r2-rotated", expires_in: 720 }));
        return;
      }
      getCalls += 1;
      if (getCalls === 1) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "expired" }));
        return;
      }
      assert.equal(entry.headers.authorization, "Bearer test-a2");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([{ account: "ACC-1", accountType: "Paper" }]));
    };

    const ex = await (await signedPost("/exchange", { code: "test-c4", env: "paper", redirectUri: REDIRECT_URI })).json();
    const r = await (await signedPost("/read", { sealed: ex.sealed, path: "/v1/api/accounts" })).json();
    assert.equal(r.status, 200);
    assert.equal(r.data[0].account, "ACC-1");
    assert.equal(typeof r.sealed, "string");
    assert.equal(unsealTokens(SEAL_KEY, r.sealed).refresh, "test-r2-rotated");
  });

  it("refuses disallowed read paths before touching TradeZero", async () => {
    tzHandler = (_entry, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ access_token: "test-a", refresh_token: "test-r", expires_in: 600 }));
    };
    const ex = await (await signedPost("/exchange", { code: "test-c3", env: "paper", redirectUri: REDIRECT_URI })).json();
    tzRequests = [];

    for (const badPath of [
      "/v1/api/accounts/X/order",
      "/locates/quote",
      "/v1/api/accounts?x=1",
      "/v1/api/oauth2/jwtexchange",
    ]) {
      const r = await signedPost("/read", { sealed: ex.sealed, path: badPath });
      assert.equal(r.status, 400, badPath);
    }
    assert.equal(tzRequests.length, 0);
  });

  it("single-use rotating refresh tokens: (a) 5 parallel reads do 1 refresh and return same sealed, (b) GET failure still returns new sealed, (c) old sealed heals via rotation memory, (d) two rotations in a row still heal oldest sealed", async () => {
    let tokenGen = 0;
    const spentRefreshTokens = new Set();
    let activeRefresh = null;
    let activeAccess = null;
    let refreshCalls = 0;
    let getMode = "ok"; // "ok" | "http500" | "drop"

    tzHandler = async (entry, res) => {
      if (entry.url === "/v1/api/oauth2/jwtexchange") {
        const form = new URLSearchParams(entry.body);
        const grant = form.get("grant_type");
        if (grant === "authorization_code") {
          tokenGen += 1;
          activeAccess = `su-access-${tokenGen}`;
          activeRefresh = `su-refresh-${tokenGen}`;
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              access_token: activeAccess,
              refresh_token: activeRefresh,
              expires_in: 120,
            }),
          );
          return;
        }
        if (grant === "refresh_token") {
          refreshCalls += 1;
          // Small delay so concurrent requests truly overlap in flight.
          await new Promise((r) => setTimeout(r, 25));
          const presented = form.get("refresh_token");
          if (spentRefreshTokens.has(presented) || presented !== activeRefresh) {
            res.writeHead(400, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: "invalid_grant" }));
            return;
          }
          spentRefreshTokens.add(presented);
          tokenGen += 1;
          activeAccess = `su-access-${tokenGen}`;
          activeRefresh = `su-refresh-${tokenGen}`;
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              access_token: activeAccess,
              refresh_token: activeRefresh,
              expires_in: 300,
            }),
          );
          return;
        }
      }

      if (entry.headers.authorization !== `Bearer ${activeAccess}`) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }

      if (getMode === "http500") {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "upstream_boom" }));
        return;
      }
      if (getMode === "drop") {
        res.destroy();
        return;
      }

      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([{ account: "ACC-SU", accountType: "Paper" }]));
    };

    const ex = await (
      await signedPost("/exchange", { code: "test-su-1", env: "paper", redirectUri: REDIRECT_URI })
    ).json();
    const oldestSealed = ex.sealed;

    // (a) 5 parallel /reads with the same near-expired sealed -> 1 refresh call, all 5 succeed, all return exact same sealed.
    fakeNowMs += 70_000; // 50s left -> near expiry
    const parallelReplies = await Promise.all(
      Array.from({ length: 5 }, () =>
        signedPost("/read", { sealed: oldestSealed, path: "/v1/api/accounts" }).then((r) => r.json()),
      ),
    );
    assert.equal(refreshCalls, 1, "5 parallel reads must share 1 single-flight refresh");
    const sealedAfterFirstRotation = parallelReplies[0].sealed;
    assert.equal(typeof sealedAfterFirstRotation, "string");
    for (const reply of parallelReplies) {
      assert.equal(reply.status, 200);
      assert.equal(reply.data[0].account, "ACC-SU");
      assert.equal(reply.sealed, sealedAfterFirstRotation, "all 5 replies must return the exact same new sealed");
      assert.equal(reply.accessExpiresAt, fakeNowMs + 300_000);
    }
    assert.equal(unsealTokens(SEAL_KEY, sealedAfterFirstRotation).refresh, "su-refresh-2");

    // (c) A later request with the OLD sealed succeeds via rotation memory without calling refresh again.
    const healed1 = await (
      await signedPost("/read", { sealed: oldestSealed, path: "/v1/api/accounts" })
    ).json();
    assert.equal(refreshCalls, 1, "old sealed must heal from rotation memory without calling refresh");
    assert.equal(healed1.status, 200);
    assert.equal(healed1.sealed, sealedAfterFirstRotation);
    assert.equal(healed1.accessExpiresAt, fakeNowMs + 300_000);

    // (b) Second rotation succeeds, but GET fails (both HTTP 500 and connection drop/502) -> reply ALWAYS has the new sealed!
    fakeNowMs += 250_000; // 50s left on su-access-2 -> triggers second rotation (r2 -> r3)
    getMode = "http500";
    const failHttpRes = await signedPost("/read", { sealed: sealedAfterFirstRotation, path: "/v1/api/accounts" });
    assert.equal(failHttpRes.status, 200);
    const failHttpJson = await failHttpRes.json();
    assert.equal(refreshCalls, 2);
    assert.equal(failHttpJson.status, 500);
    const sealedAfterSecondRotation = failHttpJson.sealed;
    assert.equal(typeof sealedAfterSecondRotation, "string");
    assert.equal(failHttpJson.accessExpiresAt, fakeNowMs + 300_000);
    assert.equal(unsealTokens(SEAL_KEY, sealedAfterSecondRotation).refresh, "su-refresh-3");

    // Also prove 502 / upstream network drop carries the new sealed (here via healing from oldestSealed).
    getMode = "drop";
    const dropRes = await signedPost("/read", { sealed: oldestSealed, path: "/v1/api/accounts" });
    assert.equal(dropRes.status, 502);
    const dropJson = await dropRes.json();
    assert.equal(dropJson.error, "upstream_unreachable");
    assert.equal(dropJson.sealed, sealedAfterSecondRotation);
    assert.equal(dropJson.accessExpiresAt, fakeNowMs + 300_000);

    // (d) Two rotations in a row (r1 -> r2 -> r3): oldest sealed still works via chained rotation memory without refreshing.
    getMode = "ok";
    const healedChain = await (
      await signedPost("/read", { sealed: oldestSealed, path: "/v1/api/accounts" })
    ).json();
    assert.equal(refreshCalls, 2, "chained rotation memory must not call refresh again");
    assert.equal(healedChain.status, 200);
    assert.equal(healedChain.data[0].account, "ACC-SU");
    assert.equal(healedChain.sealed, sealedAfterSecondRotation);
    assert.equal(healedChain.accessExpiresAt, fakeNowMs + 300_000);

    // Verify neither raw refresh tokens nor their SHA-256 hashes ever appeared in logs.
    const allLogs = logs.join("\n");
    for (const secret of [
      "su-refresh-1",
      "su-refresh-2",
      "su-refresh-3",
      hashRefreshToken("su-refresh-1"),
      hashRefreshToken("su-refresh-2"),
      hashRefreshToken("su-refresh-3"),
    ]) {
      assert.ok(!allLogs.includes(secret), `logs must not contain token or hash ${secret}`);
    }
  });

  it("401-then-refresh-once path uses single flight and rotation memory with single-use refresh tokens", async () => {
    const spent = new Set();
    let activeAccess = "early-a1";
    let activeRefresh = "early-r1";
    let refreshCalls = 0;

    tzHandler = async (entry, res) => {
      if (entry.url === "/v1/api/oauth2/jwtexchange") {
        const form = new URLSearchParams(entry.body);
        if (form.get("grant_type") === "authorization_code") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ access_token: activeAccess, refresh_token: activeRefresh, expires_in: 600 }));
          return;
        }
        refreshCalls += 1;
        await new Promise((r) => setTimeout(r, 20));
        const r = form.get("refresh_token");
        if (spent.has(r) || r !== activeRefresh) {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "invalid_grant" }));
          return;
        }
        spent.add(r);
        activeAccess = "early-a2";
        activeRefresh = "early-r2";
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ access_token: activeAccess, refresh_token: activeRefresh, expires_in: 600 }));
        return;
      }

      if (entry.headers.authorization !== "Bearer early-a2") {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "revoked_access" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([{ account: "ACC-401", accountType: "Paper" }]));
    };

    const ex = await (
      await signedPost("/exchange", { code: "test-401-sf", env: "paper", redirectUri: REDIRECT_URI })
    ).json();

    // 5 parallel reads with non-expired access token that TradeZero rejects with 401 -> 1 refresh, all 5 succeed!
    const replies = await Promise.all(
      Array.from({ length: 5 }, () =>
        signedPost("/read", { sealed: ex.sealed, path: "/v1/api/accounts" }).then((r) => r.json()),
      ),
    );
    assert.equal(refreshCalls, 1);
    const newSealed = replies[0].sealed;
    assert.equal(typeof newSealed, "string");
    for (const reply of replies) {
      assert.equal(reply.status, 200);
      assert.equal(reply.data[0].account, "ACC-401");
      assert.equal(reply.sealed, newSealed);
    }
  });

  it("returns { status: 503, retry: true } for 503/429/network refresh failures without poisoning rotation memory, and { status: 401, reconnect: true } for 400 invalid_grant", async () => {
    let refreshBehavior = "503";
    tzHandler = (entry, res) => {
      if (entry.url === "/v1/api/oauth2/jwtexchange") {
        const form = new URLSearchParams(entry.body);
        if (form.get("grant_type") === "authorization_code") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ access_token: "tmp-a1", refresh_token: "tmp-r1", expires_in: 100 }));
          return;
        }
        if (refreshBehavior === "503") {
          res.writeHead(503, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "temporarily_unavailable" }));
          return;
        }
        if (refreshBehavior === "429") {
          res.writeHead(429, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "rate_limited" }));
          return;
        }
        if (refreshBehavior === "network") {
          res.destroy();
          return;
        }
        if (refreshBehavior === "400") {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "invalid_grant" }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ access_token: "tmp-a2", refresh_token: "tmp-r2", expires_in: 300 }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([{ account: "ACC-RETRY" }]));
    };

    const ex = await (
      await signedPost("/exchange", { code: "test-retry-1", env: "paper", redirectUri: REDIRECT_URI })
    ).json();
    fakeNowMs += 50_000; // 50s left -> needs refresh

    // 503 -> retry: true (no reconnect)
    refreshBehavior = "503";
    const r503 = await (await signedPost("/read", { sealed: ex.sealed, path: "/v1/api/accounts" })).json();
    assert.deepEqual(r503, { status: 503, retry: true });

    // 429 -> retry: true (no reconnect)
    refreshBehavior = "429";
    const r429 = await (await signedPost("/read", { sealed: ex.sealed, path: "/v1/api/accounts" })).json();
    assert.deepEqual(r429, { status: 503, retry: true });

    // Network drop -> retry: true (no reconnect)
    refreshBehavior = "network";
    const rNet = await (await signedPost("/read", { sealed: ex.sealed, path: "/v1/api/accounts" })).json();
    assert.deepEqual(rNet, { status: 503, retry: true });

    // Recovery works because failed refreshes were NOT remembered in rotation memory
    refreshBehavior = "ok";
    const rOk = await (await signedPost("/read", { sealed: ex.sealed, path: "/v1/api/accounts" })).json();
    assert.equal(rOk.status, 200);
    assert.equal(rOk.data[0].account, "ACC-RETRY");
    assert.equal(typeof rOk.sealed, "string");

    // Now test 400 invalid_grant on next expiry -> definitive reconnect
    fakeNowMs += 250_000;
    refreshBehavior = "400";
    const r400 = await (await signedPost("/read", { sealed: rOk.sealed, path: "/v1/api/accounts" })).json();
    assert.deepEqual(r400, { status: 401, reconnect: true });

    // If an OLD sealed blob heals via rotation memory to a token that is now near-expired and the
    // subsequent refresh fails with 503, the { status: 503, retry: true } reply still carries the healed sealed!
    refreshBehavior = "503";
    const rHealed503 = await (await signedPost("/read", { sealed: ex.sealed, path: "/v1/api/accounts" })).json();
    assert.equal(rHealed503.status, 503);
    assert.equal(rHealed503.retry, true);
    assert.equal(rHealed503.sealed, rOk.sealed);
    assert.equal(rHealed503.accessExpiresAt, rOk.accessExpiresAt);
  });
});
