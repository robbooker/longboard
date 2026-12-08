import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { createRelayServer } from "../server.mjs";
import { computeRelaySignature } from "../signature.mjs";
import { parseSealKey, sealTokens, unsealTokens } from "../seal.mjs";
import { validatePlaceOrder, validateTradeRequest } from "../orders.mjs";

const CLIENT_SECRET = "test-tz-client-secret";
const SHARED_KEY = "test-relay-shared-key";
const SEAL_KEY_B64 = Buffer.alloc(32, 0x55).toString("base64");
const SEAL_KEY = parseSealKey(SEAL_KEY_B64);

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

function baseOrder(overrides = {}) {
  return {
    securityType: "Stock",
    symbol: "AAPL",
    side: "Buy",
    openClose: "Open",
    orderType: "Limit",
    orderQuantity: 100,
    timeInForce: "Day",
    limitPrice: 185.5,
    clientOrderId: "rb-abc123def456",
    route: "PAPER",
    ...overrides,
  };
}

describe("#613 relay order validator table", () => {
  it("validates every rule, rejects unknown fields, wrong types, bad decimals, and disallowed combinations", () => {
    const validCases = [
      ["limit >= $1 with 2 decimals", baseOrder()],
      ["market day", baseOrder({ orderType: "Market", limitPrice: undefined })],
      ["market at the open", baseOrder({ orderType: "Market", limitPrice: undefined, timeInForce: "AtTheOpening" })],
      ["limit sub-$1 with 4 decimals", baseOrder({ limitPrice: 0.7425 })],
      ["limit Day_Plus", baseOrder({ timeInForce: "Day_Plus" })],
      ["limit GTC_Plus", baseOrder({ timeInForce: "GTC_Plus" })],
      ["limit IOC", baseOrder({ timeInForce: "ImmediateOrCancel" })],
      ["limit FOK", baseOrder({ timeInForce: "FillOrKill" })],
      ["stop GoodTillCancel", baseOrder({ orderType: "Stop", limitPrice: undefined, stopPrice: 180.25, timeInForce: "GoodTillCancel" })],
      ["buy stop-limit equal prices", baseOrder({ orderType: "StopLimit", side: "Buy", stopPrice: 10, limitPrice: 10 })],
      ["buy stop-limit limit > stop", baseOrder({ orderType: "StopLimit", side: "Buy", stopPrice: 10, limitPrice: 10.25 })],
      ["sell stop-limit equal prices", baseOrder({ orderType: "StopLimit", side: "Sell", openClose: "Close", stopPrice: 10, limitPrice: 10 })],
      ["sell stop-limit limit < stop", baseOrder({ orderType: "StopLimit", side: "Sell", openClose: "Open", stopPrice: 10, limitPrice: 9.75 })],
      ["symbol uppercased with dot", baseOrder({ symbol: " brk.b " })],
      ["max quantity 1,000,000", baseOrder({ orderQuantity: 1_000_000 })],
    ];

    for (const [label, input] of validCases) {
      const res = validatePlaceOrder(input);
      assert.equal(res.ok, true, `${label}: ${res.ok ? "" : res.message}`);
    }

    const invalidCases = [
      ["unknown field", baseOrder({ extraField: true })],
      ["range order rejected", baseOrder({ orderType: "Range" })],
      ["bracket field rejected", baseOrder({ bracket: { takeProfit: 200 } })],
      ["GoodTillCrossing rejected", baseOrder({ timeInForce: "GoodTillCrossing" })],
      ["non-Stock securityType", baseOrder({ securityType: "Option" })],
      ["empty symbol", baseOrder({ symbol: "" })],
      ["symbol too long", baseOrder({ symbol: "ABCDEFGHIJKLM" })],
      ["symbol bad chars", baseOrder({ symbol: "AA/PL" })],
      ["side Short rejected (must be Buy/Sell)", baseOrder({ side: "Short" })],
      ["bad openClose", baseOrder({ openClose: "Hold" })],
      ["quantity 0", baseOrder({ orderQuantity: 0 })],
      ["quantity > 1,000,000", baseOrder({ orderQuantity: 1_000_001 })],
      ["quantity decimal", baseOrder({ orderQuantity: 10.5 })],
      ["quantity string", baseOrder({ orderQuantity: "100" })],
      ["limit price 0", baseOrder({ limitPrice: 0 })],
      ["limit price negative", baseOrder({ limitPrice: -5 })],
      ["limit price string", baseOrder({ limitPrice: "185.50" })],
      ["limit price 3 decimals >= $1", baseOrder({ limitPrice: 1.234 })],
      ["limit price 5 decimals < $1", baseOrder({ limitPrice: 0.12345 })],
      ["market with limitPrice", baseOrder({ orderType: "Market", limitPrice: 10 })],
      ["market with stopPrice", baseOrder({ orderType: "Market", limitPrice: undefined, stopPrice: 10 })],
      ["limit with stopPrice", baseOrder({ stopPrice: 10 })],
      ["stop without stopPrice", baseOrder({ orderType: "Stop", limitPrice: undefined })],
      ["stop with limitPrice", baseOrder({ orderType: "Stop", limitPrice: 10, stopPrice: 10 })],
      ["stopPrice 3 decimals >= $1", baseOrder({ orderType: "Stop", limitPrice: undefined, stopPrice: 2.345 })],
      ["Market + GoodTillCancel", baseOrder({ orderType: "Market", limitPrice: undefined, timeInForce: "GoodTillCancel" })],
      ["Market + GTC_Plus", baseOrder({ orderType: "Market", limitPrice: undefined, timeInForce: "GTC_Plus" })],
      ["Market + Day_Plus", baseOrder({ orderType: "Market", limitPrice: undefined, timeInForce: "Day_Plus" })],
      ["Stop + Day_Plus", baseOrder({ orderType: "Stop", limitPrice: undefined, stopPrice: 10, timeInForce: "Day_Plus" })],
      ["Stop + GTC_Plus", baseOrder({ orderType: "Stop", limitPrice: undefined, stopPrice: 10, timeInForce: "GTC_Plus" })],
      ["Stop + AtTheOpening", baseOrder({ orderType: "Stop", limitPrice: undefined, stopPrice: 10, timeInForce: "AtTheOpening" })],
      ["StopLimit + AtTheOpening", baseOrder({ orderType: "StopLimit", stopPrice: 10, limitPrice: 10.5, timeInForce: "AtTheOpening" })],
      ["Buy StopLimit limit < stop", baseOrder({ orderType: "StopLimit", side: "Buy", stopPrice: 10.5, limitPrice: 10.25 })],
      ["Sell StopLimit limit > stop", baseOrder({ orderType: "StopLimit", side: "Sell", stopPrice: 10.5, limitPrice: 10.75 })],
      ["clientOrderId > 32 chars", baseOrder({ clientOrderId: `rb-${"a".repeat(30)}` })],
      ["clientOrderId bad chars", baseOrder({ clientOrderId: "rb_bad" })],
      ["missing route", baseOrder({ route: "" })],
    ];

    for (const [label, input] of invalidCases) {
      const res = validatePlaceOrder(input);
      assert.equal(res.ok, false, `${label} should be rejected`);
    }

    // Top-level unknown fields / mismatched action fields
    assert.equal(
      validateTradeRequest({ sealed: "s", action: "routes", accountId: "ACC-1", path: "/locates/quote" }).ok,
      false,
    );
    assert.equal(
      validateTradeRequest({ sealed: "s", action: "cancel", accountId: "ACC-1", clientOrderId: "rb-1", order: baseOrder() }).ok,
      false,
    );
    assert.equal(
      validateTradeRequest({ sealed: "s", action: "unknown", accountId: "ACC-1" }).ok,
      false,
    );
  });
});

describe("#613 relay POST /trade integration", () => {
  let fakeTzServer;
  let fakeTzBase;
  let relayPaperOnly;
  let relayPaperOnlyBase;
  let relayLiveOn;
  let relayLiveOnBase;

  let fakeNowMs = 1_750_000_000_000;
  let tzRequests = [];
  let tzHandler = null;
  let logs = [];
  // What the fake TradeZero says each account is (12-08 paper guard). Account-type look-ups are
  // answered here and kept out of `tzRequests`, so the order-call assertions stay exact.
  let tzAccountLookups = [];
  let tzAccountDetail = (accountId) => ({ status: 200, body: { account: accountId, accountType: "Paper" } });
  let tzAccountList = () => ({ status: 200, body: [] });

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
      const detailMatch = req.method === "GET" ? /^\/v1\/api\/account\/([^/?]+)$/.exec(req.url) : null;
      if (detailMatch || (req.method === "GET" && req.url === "/v1/api/accounts")) {
        tzAccountLookups.push(entry);
        const reply = detailMatch ? tzAccountDetail(detailMatch[1]) : tzAccountList();
        res.writeHead(reply.status, { "content-type": "application/json" });
        res.end(typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body));
        return;
      }
      tzRequests.push(entry);

      if (tzHandler) {
        return tzHandler(entry, res);
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not_found" }));
    });
    fakeTzBase = await listen(fakeTzServer);

    relayPaperOnly = createRelayServer({
      clientSecret: CLIENT_SECRET,
      sharedKey: SHARED_KEY,
      sealKeyBase64: SEAL_KEY_B64,
      tzApiBase: fakeTzBase,
      liveTrading: "off",
      now: () => fakeNowMs,
      timeoutMs: 150,
      cancelRetryDelayMs: 10,
      log: (line) => logs.push(line),
    });
    relayPaperOnlyBase = await listen(relayPaperOnly);

    relayLiveOn = createRelayServer({
      clientSecret: CLIENT_SECRET,
      sharedKey: SHARED_KEY,
      sealKeyBase64: SEAL_KEY_B64,
      tzApiBase: fakeTzBase,
      liveTrading: "on",
      now: () => fakeNowMs,
      timeoutMs: 150,
      cancelRetryDelayMs: 10,
      log: (line) => logs.push(line),
    });
    relayLiveOnBase = await listen(relayLiveOn);
  });

  after(async () => {
    await close(relayPaperOnly);
    await close(relayLiveOn);
    await close(fakeTzServer);
  });

  beforeEach(() => {
    fakeNowMs = 1_750_000_000_000;
    tzRequests = [];
    tzHandler = null;
    logs = [];
    tzAccountLookups = [];
    tzAccountDetail = (accountId) => ({ status: 200, body: { account: accountId, accountType: "Paper" } });
    tzAccountList = () => ({ status: 200, body: [] });
  });

  function makeSealed(env = "paper", overrides = {}) {
    return sealTokens(SEAL_KEY, {
      v: 1,
      env,
      access: `access-${env}-1`,
      refresh: `refresh-${env}-1`,
      accessExpiresAt: fakeNowMs + 600_000,
      ...overrides,
    });
  }

  async function signedPost(base, path, bodyObj) {
    const rawBody = JSON.stringify(bodyObj);
    const time = String(fakeNowMs);
    const nonce = randomBytes(16).toString("base64url");
    const sig = computeRelaySignature(SHARED_KEY, {
      time,
      nonce,
      method: "POST",
      path,
      body: rawBody,
    });
    return fetch(`${base}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-relay-time": time,
        "x-relay-nonce": nonce,
        "x-relay-signature": sig,
      },
      body: rawBody,
    });
  }

  it("enforces TZ_LIVE_TRADING switch: blocks live place/cancel/cancelAll when off, allows live reads and paper trades, allows live trades when on", async () => {
    tzHandler = (entry, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      if (entry.url.endsWith("/routes")) {
        res.end(JSON.stringify({ routes: [{ routeName: "SMART", orderTypes: ["Limit"], securityTypes: ["Stock"], timesInForce: ["Day"] }] }));
        return;
      }
      if (entry.url.includes("/order/")) {
        res.end(JSON.stringify({ clientOrderId: "rb-1", orderStatus: "New" }));
        return;
      }
      if (entry.method === "DELETE" && entry.url.startsWith("/v1/api/accounts/orders")) {
        res.end(JSON.stringify({ message: "Cancel Request Submitted Successfully" }));
        return;
      }
      res.end(JSON.stringify({ clientOrderId: "rb-abc123def456", orderStatus: "New" }));
    };

    const liveSealed = makeSealed("live");
    const paperSealed = makeSealed("paper");

    // Live trading OFF: place, cancel, cancelAll on live -> 403 live_trading_off, 0 TZ calls!
    const livePlaceOff = await (
      await signedPost(relayPaperOnlyBase, "/trade", {
        sealed: liveSealed,
        action: "place",
        accountId: "LIVE-1",
        order: baseOrder({ route: "SMART" }),
      })
    ).json();
    assert.deepEqual(livePlaceOff, { status: 403, error: "live_trading_off" });

    const liveCancelOff = await (
      await signedPost(relayPaperOnlyBase, "/trade", {
        sealed: liveSealed,
        action: "cancel",
        accountId: "LIVE-1",
        clientOrderId: "rb-1",
      })
    ).json();
    assert.deepEqual(liveCancelOff, { status: 403, error: "live_trading_off" });

    const liveCancelAllOff = await (
      await signedPost(relayPaperOnlyBase, "/trade", {
        sealed: liveSealed,
        action: "cancelAll",
        accountId: "LIVE-1",
      })
    ).json();
    assert.deepEqual(liveCancelAllOff, { status: 403, error: "live_trading_off" });
    assert.equal(tzRequests.length, 0, "live_trading_off must not touch TradeZero");

    // Live trading OFF: reads (routes, getOrder) on live STILL WORK!
    const liveRoutes = await (
      await signedPost(relayPaperOnlyBase, "/trade", { sealed: liveSealed, action: "routes", accountId: "LIVE-1" })
    ).json();
    assert.equal(liveRoutes.status, 200);
    assert.equal(liveRoutes.data.routes[0].routeName, "SMART");

    const liveGetOrder = await (
      await signedPost(relayPaperOnlyBase, "/trade", {
        sealed: liveSealed,
        action: "getOrder",
        accountId: "LIVE-1",
        clientOrderId: "rb-1",
      })
    ).json();
    assert.equal(liveGetOrder.status, 200);

    // Live trading OFF: paper place STILL WORKS!
    const paperPlace = await (
      await signedPost(relayPaperOnlyBase, "/trade", {
        sealed: paperSealed,
        action: "place",
        accountId: "PAPER-1",
        order: baseOrder(),
      })
    ).json();
    assert.equal(paperPlace.status, 200);
    assert.equal(paperPlace.data.orderStatus, "New");

    // Live trading ON: live place, cancel, cancelAll ALL WORK!
    tzRequests = [];
    const livePlaceOn = await (
      await signedPost(relayLiveOnBase, "/trade", {
        sealed: liveSealed,
        action: "place",
        accountId: "LIVE-1",
        order: baseOrder({ route: "SMART" }),
      })
    ).json();
    assert.equal(livePlaceOn.status, 200);
    assert.equal(tzRequests.length, 1);
    assert.equal(tzRequests[0].method, "POST");
    assert.equal(tzRequests[0].url, "/v1/api/accounts/LIVE-1/order");
  });

  it("never retries place automatically on timeout, network drop, or 5xx (exactly 1 POST seen) and returns uncertain: true", async () => {
    const paperSealed = makeSealed("paper");

    // (1) Timeout
    let timers = [];
    tzHandler = (_entry, res) => {
      const t = setTimeout(() => {
        if (!res.destroyed && !res.writableEnded) {
          res.writeHead(200);
          res.end("{}");
        }
      }, 400);
      t.unref();
      timers.push(t);
    };
    const rTimeout = await (
      await signedPost(relayPaperOnlyBase, "/trade", {
        sealed: paperSealed,
        action: "place",
        accountId: "PAPER-1",
        order: baseOrder({ clientOrderId: "rb-timeout-1" }),
      })
    ).json();
    for (const t of timers) clearTimeout(t);
    assert.deepEqual(rTimeout, { status: 0, uncertain: true, clientOrderId: "rb-timeout-1" });
    assert.equal(tzRequests.length, 1, "timeout must produce exactly 1 POST");

    // (2) Network drop
    tzRequests = [];
    tzHandler = (_entry, res) => res.destroy();
    const rDrop = await (
      await signedPost(relayPaperOnlyBase, "/trade", {
        sealed: paperSealed,
        action: "place",
        accountId: "PAPER-1",
        order: baseOrder({ clientOrderId: "rb-drop-1" }),
      })
    ).json();
    assert.deepEqual(rDrop, { status: 0, uncertain: true, clientOrderId: "rb-drop-1" });
    assert.equal(tzRequests.length, 1, "network drop must produce exactly 1 POST");

    // (3) HTTP 503
    tzRequests = [];
    tzHandler = (_entry, res) => {
      res.writeHead(503, { "content-type": "text/plain" });
      res.end("upstream error");
    };
    const r503 = await (
      await signedPost(relayPaperOnlyBase, "/trade", {
        sealed: paperSealed,
        action: "place",
        accountId: "PAPER-1",
        order: baseOrder({ clientOrderId: "rb-503-1" }),
      })
    ).json();
    assert.deepEqual(r503, { status: 0, uncertain: true, clientOrderId: "rb-503-1" });
    assert.equal(tzRequests.length, 1, "5xx must produce exactly 1 POST");

    // (4) HTTP 400 plain text schema error (NOT uncertain, returns text)
    tzRequests = [];
    tzHandler = (_entry, res) => {
      res.writeHead(400, { "content-type": "text/plain" });
      res.end("Invalid route for symbol");
    };
    const r400 = await (
      await signedPost(relayPaperOnlyBase, "/trade", {
        sealed: paperSealed,
        action: "place",
        accountId: "PAPER-1",
        order: baseOrder({ clientOrderId: "rb-400-1" }),
      })
    ).json();
    assert.deepEqual(r400, { ok: false, status: 400, error: "bad_request", text: "Invalid route for symbol" });
    assert.equal(tzRequests.length, 1);
  });

  it("maps non-2xx TradeZero replies as failures (ok:false) except getOrder 404 (found:false) and cancel 404 (notFound:true)", async () => {
    const paperSealed = makeSealed("paper");

    // getOrder 404 -> { status: 404, found: false }
    tzHandler = (_entry, res) => {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ message: "Not found" }));
    };
    const rGet404 = await (
      await signedPost(relayPaperOnlyBase, "/trade", {
        sealed: paperSealed,
        action: "getOrder",
        accountId: "PAPER-1",
        clientOrderId: "rb-missing",
      })
    ).json();
    assert.deepEqual(rGet404, { status: 404, found: false });

    // cancel 404 -> { status: 404, notFound: true }
    const rCancel404 = await (
      await signedPost(relayPaperOnlyBase, "/trade", {
        sealed: paperSealed,
        action: "cancel",
        accountId: "PAPER-1",
        clientOrderId: "rb-finished",
      })
    ).json();
    assert.deepEqual(rCancel404, { status: 404, notFound: true });

    // cancelAll 404 -> failure (ok: false)
    const rCancelAll404 = await (
      await signedPost(relayPaperOnlyBase, "/trade", {
        sealed: paperSealed,
        action: "cancelAll",
        accountId: "PAPER-1",
      })
    ).json();
    assert.deepEqual(rCancelAll404, { ok: false, status: 404, error: "tradezero_error", text: "Not found" });

    // cancel 403 -> failure with JSON reason
    tzHandler = (_entry, res) => {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ message: "Account trading disabled" }));
    };
    const rCancel403 = await (
      await signedPost(relayPaperOnlyBase, "/trade", {
        sealed: paperSealed,
        action: "cancel",
        accountId: "PAPER-1",
        clientOrderId: "rb-1",
      })
    ).json();
    assert.deepEqual(rCancel403, {
      ok: false,
      status: 403,
      error: "tradezero_error",
      text: "Account trading disabled",
    });

    // cancel 400 -> failure with plain text reason
    tzHandler = (_entry, res) => {
      res.writeHead(400, { "content-type": "text/plain" });
      res.end("Bad order id");
    };
    const rCancel400 = await (
      await signedPost(relayPaperOnlyBase, "/trade", {
        sealed: paperSealed,
        action: "cancel",
        accountId: "PAPER-1",
        clientOrderId: "rb-1",
      })
    ).json();
    assert.deepEqual(rCancel400, { ok: false, status: 400, error: "bad_request", text: "Bad order id" });

    // cancel 500 -> failure with retry: true
    tzHandler = (_entry, res) => {
      res.writeHead(500, { "content-type": "text/plain" });
      res.end("Internal broker error");
    };
    const rCancel500 = await (
      await signedPost(relayPaperOnlyBase, "/trade", {
        sealed: paperSealed,
        action: "cancel",
        accountId: "PAPER-1",
        clientOrderId: "rb-1",
      })
    ).json();
    assert.deepEqual(rCancel500, {
      ok: false,
      status: 500,
      retry: true,
      error: "tradezero_error",
      text: "Internal broker error",
    });

    // place 403 -> failure (not uncertain, ok: false)
    tzHandler = (_entry, res) => {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Forbidden account" }));
    };
    const rPlace403 = await (
      await signedPost(relayPaperOnlyBase, "/trade", {
        sealed: paperSealed,
        action: "place",
        accountId: "PAPER-1",
        order: baseOrder({ clientOrderId: "rb-403-1" }),
      })
    ).json();
    assert.deepEqual(rPlace403, {
      ok: false,
      status: 403,
      error: "tradezero_error",
      text: "Forbidden account",
    });
  });

  it("cancelAll sends form-encoded account body (with optional ?symbol=) and cancel retries once after 429", async () => {
    const paperSealed = makeSealed("paper");
    let cancelCalls = 0;

    tzHandler = (entry, res) => {
      if (entry.method === "DELETE" && entry.url.startsWith("/v1/api/accounts/orders")) {
        assert.ok(entry.headers["content-type"].startsWith("application/x-www-form-urlencoded"));
        assert.equal(entry.body, "account=PAPER-9");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ message: "Cancel Request Submitted Successfully" }));
        return;
      }
      if (entry.method === "DELETE" && entry.url === "/v1/api/accounts/PAPER-9/orders/rb-cancel-429") {
        cancelCalls += 1;
        if (cancelCalls === 1) {
          res.writeHead(429);
          res.end();
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ clientOrderId: "rb-cancel-429", orderStatus: "Canceled" }));
        return;
      }
      res.writeHead(404);
      res.end();
    };

    const caAll = await (
      await signedPost(relayPaperOnlyBase, "/trade", {
        sealed: paperSealed,
        action: "cancelAll",
        accountId: "PAPER-9",
      })
    ).json();
    assert.equal(caAll.status, 200);
    assert.equal(caAll.data.message, "Cancel Request Submitted Successfully");
    assert.equal(tzRequests[0].url, "/v1/api/accounts/orders");

    const caSym = await (
      await signedPost(relayPaperOnlyBase, "/trade", {
        sealed: paperSealed,
        action: "cancelAll",
        accountId: "PAPER-9",
        symbol: "brk.b",
      })
    ).json();
    assert.equal(caSym.status, 200);
    assert.equal(tzRequests[1].url, "/v1/api/accounts/orders?symbol=BRK.B");

    const c429 = await (
      await signedPost(relayPaperOnlyBase, "/trade", {
        sealed: paperSealed,
        action: "cancel",
        accountId: "PAPER-9",
        clientOrderId: "rb-cancel-429",
      })
    ).json();
    assert.equal(c429.status, 200);
    assert.equal(c429.data.orderStatus, "Canceled");
    assert.equal(cancelCalls, 2);
  });

  it("rotates near-expiry tokens on /trade and always returns the rotated sealed blob (even on uncertain place)", async () => {
    const expiringSealed = makeSealed("paper", {
      access: "old-access",
      refresh: "old-refresh-rot",
      accessExpiresAt: fakeNowMs + 30_000, // <= 60s triggers refresh
    });

    tzHandler = (entry, res) => {
      if (entry.url === "/v1/api/oauth2/jwtexchange") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            access_token: "fresh-access-trade",
            refresh_token: "fresh-refresh-trade",
            expires_in: 600,
          }),
        );
        return;
      }
      assert.equal(entry.headers.authorization, "Bearer fresh-access-trade");
      res.writeHead(500);
      res.end("boom");
    };

    const reply = await (
      await signedPost(relayPaperOnlyBase, "/trade", {
        sealed: expiringSealed,
        action: "place",
        accountId: "PAPER-1",
        order: baseOrder({ clientOrderId: "rb-rot-1" }),
      })
    ).json();

    assert.equal(reply.status, 0);
    assert.equal(reply.uncertain, true);
    assert.equal(reply.clientOrderId, "rb-rot-1");
    assert.equal(typeof reply.sealed, "string");
    assert.equal(reply.accessExpiresAt, fakeNowMs + 600_000);
    const unsealed = unsealTokens(SEAL_KEY, reply.sealed);
    assert.equal(unsealed.access, "fresh-access-trade");
    assert.equal(unsealed.refresh, "fresh-refresh-trade");

    // Verify no secrets leaked to relay logs
    const joinedLogs = logs.join("\n");
    for (const secret of ["old-access", "old-refresh-rot", "fresh-access-trade", "fresh-refresh-trade", reply.sealed]) {
      assert.ok(!joinedLogs.includes(secret), `log must not contain ${secret}`);
    }
  });

  it("12-08 paper guard: a paper sign-in on an account TradeZero calls Live (or can't confirm) never places, cancels or cancels all", async () => {
    tzHandler = (entry, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ clientOrderId: "rb-abc123def456", orderStatus: "New" }));
    };
    const sealed = makeSealed("paper");
    const actions = [
      { action: "place", sealed, accountId: "2TZREAL1", order: baseOrder() },
      { action: "cancel", sealed, accountId: "2TZREAL1", clientOrderId: "rb-abc123def456" },
      { action: "cancelAll", sealed, accountId: "2TZREAL1" },
    ];
    const scenarios = [
      ["TradeZero says Live", () => ({ status: 200, body: { account: "2TZREAL1", accountType: "Live" } }), () => ({ status: 200, body: [] })],
      ["TradeZero says Real", () => ({ status: 200, body: { accountType: "Real" } }), () => ({ status: 200, body: [] })],
      ["type missing everywhere", () => ({ status: 200, body: { account: "2TZREAL1" } }), () => ({ status: 200, body: [{ account: "2TZREAL1" }] })],
      ["detail names a different account", () => ({ status: 200, body: { account: "PAPER-9", accountType: "Paper" } }), () => ({ status: 200, body: [] })],
      ["only another account is paper in the list", () => ({ status: 404, body: {} }), () => ({ status: 200, body: [{ account: "PAPER-9", accountType: "Paper" }] })],
      ["look-ups fail", () => ({ status: 500, body: "oops" }), () => ({ status: 500, body: "oops" })],
      ["unknown word", () => ({ status: 200, body: { accountType: "Margin" } }), () => ({ status: 200, body: [] })],
      ["padded word that truncates to Paper", () => ({ status: 200, body: { accountType: `Paper${" ".repeat(19)}Live` } }), () => ({ status: 200, body: [] })],
      ["outer id names another account", () => ({ status: 200, body: { accountId: "OTHER", account: { accountType: "Paper" } } }), () => ({ status: 200, body: [] })],
      ["malformed account masks a mismatching id", () => ({ status: 200, body: { account: false, accountId: "OTHER", accountType: "Paper" } }), () => ({ status: 200, body: [] })],
      ["nested and outer types disagree", () => ({ status: 200, body: { accountType: "Paper", account: { account: "2TZREAL1", accountType: "Live" } } }), () => ({ status: 200, body: [] })],
      ["type is not a string", () => ({ status: 200, body: { accountType: { is: "Paper" } } }), () => ({ status: 200, body: [] })],
      ["detail is an array", () => ({ status: 200, body: [{ accountType: "Paper" }] }), () => ({ status: 200, body: [] })],
      ["detail says Paper but the list says Live", () => ({ status: 200, body: { accountType: "Paper" } }), () => ({ status: 200, body: [{ account: "2TZREAL1", accountType: "Live" }] })],
      ["duplicate list rows disagree", () => ({ status: 200, body: {} }), () => ({ status: 200, body: [{ account: "2TZREAL1", accountType: "Paper" }, { account: "2TZREAL1", accountType: "Live" }] })],
      ["list row names two ids", () => ({ status: 200, body: {} }), () => ({ status: 200, body: [{ account: "2TZREAL1", accountId: "OTHER", accountType: "Paper" }] })],
    ];
    for (const [label, detail, list] of scenarios) {
      tzAccountDetail = detail;
      tzAccountList = list;
      for (const body of actions) {
        tzRequests = [];
        const res = await signedPost(relayPaperOnlyBase, "/trade", body);
        const json = await res.json();
        assert.equal(json.status, 403, `${label} ${body.action}`);
        assert.equal(json.error, "live_trading_off", `${label} ${body.action}`);
        assert.equal(json.reason, "account_not_confirmed_paper", `${label} ${body.action}`);
        assert.equal(tzRequests.length, 0, `${label} ${body.action}: no order call may reach TradeZero`);
      }
    }
    assert.ok(logs.some((l) => JSON.parse(l).outcome === "not_confirmed_paper"));
  });

  it("12-08 paper guard: confirmed paper (detail, or the accounts list when detail omits the type) is allowed; reads are never blocked", async () => {
    tzHandler = (entry, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      if (entry.url.endsWith("/routes")) {
        res.end(JSON.stringify({ routes: [] }));
        return;
      }
      res.end(JSON.stringify({ clientOrderId: "rb-abc123def456", orderStatus: "New" }));
    };
    const sealed = makeSealed("paper");

    // Detail omits the type; TradeZero's accounts list says Paper for this account.
    tzAccountDetail = () => ({ status: 200, body: { account: "PAPER-9" } });
    tzAccountList = () => ({ status: 200, body: { accounts: [{ account: "PAPER-9", accountType: "Demo" }] } });
    const placed = await (await signedPost(relayPaperOnlyBase, "/trade", { action: "place", sealed, accountId: "PAPER-9", order: baseOrder() })).json();
    assert.equal(placed.status, 200);
    assert.equal(tzRequests.length, 1);
    assert.equal(tzRequests[0].url, "/v1/api/accounts/PAPER-9/order");

    // A real-money account can still be READ (routes, getOrder): only order actions are refused.
    tzAccountDetail = () => ({ status: 200, body: { accountType: "Live" } });
    tzRequests = [];
    tzAccountLookups = [];
    const routes = await (await signedPost(relayPaperOnlyBase, "/trade", { action: "routes", sealed, accountId: "2TZREAL1" })).json();
    assert.equal(routes.status, 200);
    assert.equal(tzAccountLookups.length, 0);
    assert.equal(tzRequests.length, 1);
  });

  it("12-08 paper guard: a cancel retried after a token refresh is checked again with the new token", async () => {
    // Token A sees a Paper account; after the 401 refresh, token B's look-up says Live. The retry must not run.
    tzAccountDetail = () => {
      const auth = tzAccountLookups[tzAccountLookups.length - 1].headers.authorization;
      return { status: 200, body: { accountType: auth === "Bearer access-paper-1" ? "Paper" : "Live" } };
    };
    tzHandler = (entry, res) => {
      if (entry.url === "/v1/api/oauth2/jwtexchange") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ access_token: "access-B", refresh_token: "refresh-B", expires_in: 3600 }));
        return;
      }
      res.writeHead(entry.headers.authorization === "Bearer access-paper-1" ? 401 : 200, { "content-type": "application/json" });
      res.end(JSON.stringify({ clientOrderId: "rb-abc123def456", orderStatus: "Canceled" }));
    };
    for (const body of [
      { action: "cancel", sealed: makeSealed("paper"), accountId: "PAPER-9", clientOrderId: "rb-abc123def456" },
      { action: "cancelAll", sealed: makeSealed("paper", { refresh: "refresh-paper-2" }), accountId: "PAPER-9" },
    ]) {
      tzRequests = [];
      const json = await (await signedPost(relayPaperOnlyBase, "/trade", body)).json();
      assert.equal(json.error, "live_trading_off", body.action);
      assert.equal(json.reason, "account_not_confirmed_paper", body.action);
      const orderCalls = tzRequests.filter((r) => r.method === "DELETE");
      // Exactly one order call (the 401 with the old token); none with the refreshed token.
      assert.equal(orderCalls.length, 1, body.action);
      assert.equal(orderCalls[0].headers.authorization, "Bearer access-paper-1", body.action);
      assert.equal(tzRequests.filter((r) => r.url === "/v1/api/oauth2/jwtexchange").length, 1, body.action);
    }
  });
});
