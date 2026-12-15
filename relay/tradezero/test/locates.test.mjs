import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { createRelayServer } from "../server.mjs";
import { computeRelaySignature } from "../signature.mjs";
import { parseSealKey, sealTokens, unsealTokens } from "../seal.mjs";
import {
  buildLocateTradeZeroCall,
  validateLocateAccept,
  validateLocateCancel,
  validateLocateQuote,
  validateLocateTradeRequest,
} from "../locates.mjs";

const CLIENT_SECRET = "test-tz-client-secret";
const SHARED_KEY = "test-relay-shared-key";
const SEAL_KEY_B64 = Buffer.alloc(32, 0x66).toString("base64");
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

function baseQuote(overrides = {}) {
  return {
    account: "2TZ35309",
    symbol: "ABCD",
    quantity: 500,
    quoteReqID: "rb_loc-123abc",
    ...overrides,
  };
}

function baseAccept(overrides = {}) {
  return {
    accountId: "2TZ35309",
    quoteReqID: "rb_loc-123abc",
    ...overrides,
  };
}

function baseCancel(overrides = {}) {
  return {
    accountId: "2TZ35309",
    quoteReqID: "rb_loc-123abc",
    ...overrides,
  };
}

describe("relay locate validator (locates.mjs)", () => {
  it("accepts valid locate quote and accept payloads and normalizes symbol to uppercase", () => {
    const validQuotes = [
      ["min 100 shares", baseQuote({ quantity: 100 })],
      ["500 shares", baseQuote({ quantity: 500 })],
      ["no upper share limit (10,000,000,000)", baseQuote({ quantity: 10_000_000_000 })],
      ["symbol uppercased with dot", baseQuote({ symbol: " brk.b " })],
      ["max-length quoteReqID (40 chars)", baseQuote({ quoteReqID: "a".repeat(40) })],
    ];
    for (const [label, input] of validQuotes) {
      const res = validateLocateQuote(input);
      assert.equal(res.ok, true, `${label}: ${res.ok ? "" : res.message}`);
    }

    const normalized = validateLocateQuote(baseQuote({ symbol: " brk.b " }));
    assert.equal(normalized.ok, true);
    assert.equal(normalized.quote.symbol, "BRK.B");

    const validAccepts = [
      ["base quoteReqID", baseAccept()],
      ["single-use .SU suffix", baseAccept({ quoteReqID: "rb_loc-123abc.SU" })],
      ["max-length base + .SU", baseAccept({ quoteReqID: `${"A".repeat(40)}.SU` })],
    ];
    for (const [label, input] of validAccepts) {
      const res = validateLocateAccept(input);
      assert.equal(res.ok, true, `${label}: ${res.ok ? "" : res.message}`);
    }

    const reqQ = validateLocateTradeRequest({
      sealed: "sealed-tok",
      action: "locateQuote",
      accountId: "2TZ35309",
      quote: baseQuote(),
    });
    assert.equal(reqQ.ok, true);
    assert.deepEqual(buildLocateTradeZeroCall(reqQ.request), {
      method: "POST",
      path: "/v1/api/accounts/locates/quote",
      body: JSON.stringify(baseQuote()),
      quoteReqID: "rb_loc-123abc",
    });

    const reqA = validateLocateTradeRequest({
      sealed: "sealed-tok",
      action: "locateAccept",
      accountId: "2TZ35309",
      accept: baseAccept({ quoteReqID: "rb_loc-123abc.SU" }),
    });
    assert.equal(reqA.ok, true);
    assert.deepEqual(buildLocateTradeZeroCall(reqA.request), {
      method: "POST",
      path: "/v1/api/accounts/locates/accept",
      body: JSON.stringify(baseAccept({ quoteReqID: "rb_loc-123abc.SU" })),
      quoteReqID: "rb_loc-123abc.SU",
    });

    const validCancels = [
      ["base quoteReqID", baseCancel()],
      ["single-use .SU suffix", baseCancel({ quoteReqID: "rb_loc-123abc.SU" })],
      ["max-length base + .SU", baseCancel({ quoteReqID: `${"A".repeat(40)}.SU` })],
    ];
    for (const [label, input] of validCancels) {
      const res = validateLocateCancel(input);
      assert.equal(res.ok, true, `${label}: ${res.ok ? "" : res.message}`);
    }

    const reqCBase = validateLocateTradeRequest({
      sealed: "sealed-tok",
      action: "locateCancel",
      accountId: "2TZ35309",
      cancel: baseCancel(),
    });
    assert.equal(reqCBase.ok, true);
    assert.deepEqual(buildLocateTradeZeroCall(reqCBase.request), {
      method: "DELETE",
      path: "/v1/api/accounts/locates/cancel/accounts/2TZ35309/quoteReqID/rb_loc-123abc",
      body: undefined,
      quoteReqID: "rb_loc-123abc",
    });

    const reqCSu = validateLocateTradeRequest({
      sealed: "sealed-tok",
      action: "locateCancel",
      accountId: "2TZ35309",
      cancel: baseCancel({ quoteReqID: "rb_loc-123abc.SU" }),
    });
    assert.equal(reqCSu.ok, true);
    assert.deepEqual(buildLocateTradeZeroCall(reqCSu.request), {
      method: "DELETE",
      path: "/v1/api/accounts/locates/cancel/accounts/2TZ35309/quoteReqID/rb_loc-123abc.SU",
      body: undefined,
      quoteReqID: "rb_loc-123abc.SU",
    });
  });

  it("refuses every near-miss on quote and accept payloads and /trade envelopes", () => {
    const invalidQuotes = [
      ["quantity 0", baseQuote({ quantity: 0 }), "invalid_quantity"],
      ["quantity 50", baseQuote({ quantity: 50 }), "invalid_quantity"],
      ["quantity 150", baseQuote({ quantity: 150 }), "invalid_quantity"],
      ["quantity 100.5", baseQuote({ quantity: 100.5 }), "invalid_quantity"],
      ["quantity string '100'", baseQuote({ quantity: "100" }), "invalid_quantity"],
      ["quantity negative -100", baseQuote({ quantity: -100 }), "invalid_quantity"],
      ["quantity NaN", baseQuote({ quantity: Number.NaN }), "invalid_quantity"],
      ["quantity Infinity", baseQuote({ quantity: Number.POSITIVE_INFINITY }), "invalid_quantity"],
      ["bad symbol empty", baseQuote({ symbol: "" }), "invalid_symbol"],
      ["bad symbol too long", baseQuote({ symbol: "ABCDEFGHIJKLM" }), "invalid_symbol"],
      ["bad symbol slash", baseQuote({ symbol: "AA/PL" }), "invalid_symbol"],
      ["bad symbol dot", baseQuote({ symbol: "." }), "invalid_symbol"],
      ["bad symbol dot-dot", baseQuote({ symbol: ".." }), "invalid_symbol"],
      ["bad symbol non-string", baseQuote({ symbol: 123 }), "invalid_symbol"],
      ["bad account empty", baseQuote({ account: "" }), "invalid_account"],
      ["bad account underscore", baseQuote({ account: "bad_acct" }), "invalid_account"],
      ["bad account > 40 chars", baseQuote({ account: "A".repeat(41) }), "invalid_account"],
      ["quoteReqID with .SU dot on quote", baseQuote({ quoteReqID: "q-123.SU" }), "invalid_quote_req_id"],
      ["quoteReqID with dot on quote", baseQuote({ quoteReqID: "q.123" }), "invalid_quote_req_id"],
      ["quoteReqID empty", baseQuote({ quoteReqID: "" }), "invalid_quote_req_id"],
      ["quoteReqID > 40 chars", baseQuote({ quoteReqID: "a".repeat(41) }), "invalid_quote_req_id"],
      ["quoteReqID bad chars", baseQuote({ quoteReqID: "q/123" }), "invalid_quote_req_id"],
      ["extra body field on quote", baseQuote({ extra: true }), "unknown_field"],
      ["missing symbol on quote", { account: "2TZ35309", quantity: 100, quoteReqID: "q-1" }, "invalid_symbol"],
      ["missing quantity on quote", { account: "2TZ35309", symbol: "ABCD", quoteReqID: "q-1" }, "invalid_quantity"],
      ["wrong field name accountId on quote", { accountId: "2TZ35309", symbol: "ABCD", quantity: 100, quoteReqID: "q-1" }, "unknown_field"],
    ];
    for (const [label, input, expectedCode] of invalidQuotes) {
      const res = validateLocateQuote(input);
      assert.equal(res.ok, false, `quote should fail: ${label}`);
      assert.equal(res.code, expectedCode, `quote error code for ${label}`);
    }

    const invalidAccepts = [
      ["bad accountId", baseAccept({ accountId: "bad_acct" }), "invalid_account"],
      ["wrong field name account on accept", { account: "2TZ35309", quoteReqID: "q-1" }, "unknown_field"],
      ["missing quoteReqID", { accountId: "2TZ35309" }, "invalid_quote_req_id"],
      ["extra body field on accept", baseAccept({ price: 0.05 }), "unknown_field"],
      ["quoteReqID .SUX", baseAccept({ quoteReqID: "q-1.SUX" }), "invalid_quote_req_id"],
      ["quoteReqID ..SU", baseAccept({ quoteReqID: "q-1..SU" }), "invalid_quote_req_id"],
      ["quoteReqID bare .SU", baseAccept({ quoteReqID: ".SU" }), "invalid_quote_req_id"],
      ["quoteReqID lowercase .su", baseAccept({ quoteReqID: "q-1.su" }), "invalid_quote_req_id"],
      ["quoteReqID internal dot", baseAccept({ quoteReqID: "q.1.SU" }), "invalid_quote_req_id"],
      ["quoteReqID base > 40 + .SU", baseAccept({ quoteReqID: `${"a".repeat(41)}.SU` }), "invalid_quote_req_id"],
    ];
    for (const [label, input, expectedCode] of invalidAccepts) {
      const res = validateLocateAccept(input);
      assert.equal(res.ok, false, `accept should fail: ${label}`);
      assert.equal(res.code, expectedCode, `accept error code for ${label}`);
    }

    const invalidCancels = [
      ["bad accountId", baseCancel({ accountId: "bad_acct" }), "invalid_account"],
      ["accountId path traversal", baseCancel({ accountId: "../ACC-1" }), "invalid_account"],
      ["accountId > 40 chars", baseCancel({ accountId: "A".repeat(41) }), "invalid_account"],
      ["wrong field name account on cancel", { account: "2TZ35309", quoteReqID: "q-1" }, "unknown_field"],
      ["missing quoteReqID", { accountId: "2TZ35309" }, "invalid_quote_req_id"],
      ["extra body field on cancel", baseCancel({ reason: "nope" }), "unknown_field"],
      ["quoteReqID .SUX", baseCancel({ quoteReqID: "q-1.SUX" }), "invalid_quote_req_id"],
      ["quoteReqID ..SU", baseCancel({ quoteReqID: "q-1..SU" }), "invalid_quote_req_id"],
      ["quoteReqID bare .SU", baseCancel({ quoteReqID: ".SU" }), "invalid_quote_req_id"],
      ["quoteReqID lowercase .su", baseCancel({ quoteReqID: "q-1.su" }), "invalid_quote_req_id"],
      ["quoteReqID internal dot", baseCancel({ quoteReqID: "q.1.SU" }), "invalid_quote_req_id"],
      ["quoteReqID path traversal ..", baseCancel({ quoteReqID: "../q-1" }), "invalid_quote_req_id"],
      ["quoteReqID slash", baseCancel({ quoteReqID: "q-1/extra" }), "invalid_quote_req_id"],
      ["quoteReqID percent encoded", baseCancel({ quoteReqID: "q-1%2Fextra" }), "invalid_quote_req_id"],
      ["quoteReqID query", baseCancel({ quoteReqID: "q-1?x=1" }), "invalid_quote_req_id"],
      ["quoteReqID hash", baseCancel({ quoteReqID: "q-1#frag" }), "invalid_quote_req_id"],
      ["quoteReqID base > 40 + .SU", baseCancel({ quoteReqID: `${"a".repeat(41)}.SU` }), "invalid_quote_req_id"],
    ];
    for (const [label, input, expectedCode] of invalidCancels) {
      const res = validateLocateCancel(input);
      assert.equal(res.ok, false, `cancel should fail: ${label}`);
      assert.equal(res.code, expectedCode, `cancel error code for ${label}`);
    }

    // Account binding mismatch between envelope accountId and inner body
    const qMismatch = validateLocateTradeRequest({
      sealed: "s",
      action: "locateQuote",
      accountId: "ACC-1",
      quote: baseQuote({ account: "ACC-2" }),
    });
    assert.equal(qMismatch.ok, false);
    assert.equal(qMismatch.code, "account_mismatch");

    const aMismatch = validateLocateTradeRequest({
      sealed: "s",
      action: "locateAccept",
      accountId: "ACC-1",
      accept: baseAccept({ accountId: "ACC-2" }),
    });
    assert.equal(aMismatch.ok, false);
    assert.equal(aMismatch.code, "account_mismatch");

    const cMismatch = validateLocateTradeRequest({
      sealed: "s",
      action: "locateCancel",
      accountId: "ACC-1",
      cancel: baseCancel({ accountId: "ACC-2" }),
    });
    assert.equal(cMismatch.ok, false);
    assert.equal(cMismatch.code, "account_mismatch");

    // Disallowed actions & unknown top-level fields
    const sellAct = validateLocateTradeRequest({ sealed: "s", action: "locateSell", accountId: "ACC-1" });
    assert.equal(sellAct.ok, false);
    assert.equal(sellAct.code, "invalid_action");

    const missingCancelBody = validateLocateTradeRequest({ sealed: "s", action: "locateCancel", accountId: "ACC-1" });
    assert.equal(missingCancelBody.ok, false);
    assert.equal(missingCancelBody.code, "invalid_locate_cancel");

    const extraCancelTop = validateLocateTradeRequest({
      sealed: "s",
      action: "locateCancel",
      accountId: "2TZ35309",
      cancel: baseCancel(),
      path: "/v1/api/accounts/locates/cancel/accounts/2TZ35309/quoteReqID/rb_loc-123abc",
    });
    assert.equal(extraCancelTop.ok, false);
    assert.equal(extraCancelTop.code, "unknown_field");

    const extraTop = validateLocateTradeRequest({
      sealed: "s",
      action: "locateQuote",
      accountId: "2TZ35309",
      quote: baseQuote(),
      extraTop: 1,
    });
    assert.equal(extraTop.ok, false);
    assert.equal(extraTop.code, "unknown_field");
  });
});

describe("relay locate integration (/read and /trade)", () => {
  let fakeTzServer;
  let fakeTzBase;
  let relayLiveOff;
  let relayLiveOffBase;
  let relayLiveOn;
  let relayLiveOnBase;

  let fakeNowMs = 1_750_000_000_000;
  let tzRequests = [];
  let tzHandler = null;
  // Accumulate EVERY log line and EVERY secret across all tests in this suite for leak auditing.
  const allLogs = [];
  const allSecrets = new Set([CLIENT_SECRET, SHARED_KEY, "2TZ35309"]);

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

    relayLiveOff = createRelayServer({
      clientSecret: CLIENT_SECRET,
      sharedKey: SHARED_KEY,
      sealKeyBase64: SEAL_KEY_B64,
      tzApiBase: fakeTzBase,
      liveTrading: "off",
      now: () => fakeNowMs,
      timeoutMs: 150,
      log: (line) => allLogs.push(line),
    });
    relayLiveOffBase = await listen(relayLiveOff);

    relayLiveOn = createRelayServer({
      clientSecret: CLIENT_SECRET,
      sharedKey: SHARED_KEY,
      sealKeyBase64: SEAL_KEY_B64,
      tzApiBase: fakeTzBase,
      liveTrading: "on",
      now: () => fakeNowMs,
      timeoutMs: 150,
      log: (line) => allLogs.push(line),
    });
    relayLiveOnBase = await listen(relayLiveOn);
  });

  after(async () => {
    await close(relayLiveOff);
    await close(relayLiveOn);
    await close(fakeTzServer);

    // Assert zero secret leaks across ALL logs from every test case in this file.
    assert.ok(allLogs.length > 0, "expected relay logs to be captured");
    const joined = allLogs.join("\n");
    for (const secret of allSecrets) {
      assert.ok(!joined.includes(secret), `relay logs leaked secret: ${secret.slice(0, 12)}...`);
    }
  });

  beforeEach(() => {
    fakeNowMs = 1_750_000_000_000;
    tzRequests = [];
    tzHandler = null;
  });

  function makeSealed(env = "live", overrides = {}) {
    const tokens = {
      v: 1,
      env,
      access: `access-${env}-1`,
      refresh: `refresh-${env}-1`,
      accessExpiresAt: fakeNowMs + 600_000,
      ...overrides,
    };
    const sealed = sealTokens(SEAL_KEY, tokens);
    allSecrets.add(tokens.access);
    allSecrets.add(tokens.refresh);
    allSecrets.add(sealed);
    return sealed;
  }

  async function signedPost(base, path, bodyObj, overrides = {}) {
    const rawBody = JSON.stringify(bodyObj);
    const time = "time" in overrides ? overrides.time : String(fakeNowMs);
    const nonce = "nonce" in overrides ? overrides.nonce : randomBytes(16).toString("base64url");
    const sig =
      "signature" in overrides
        ? overrides.signature
        : computeRelaySignature(SHARED_KEY, {
            time,
            nonce,
            method: "POST",
            path,
            body: rawBody,
          });
    if (nonce) allSecrets.add(nonce);
    if (sig) allSecrets.add(sig);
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

  it("allows all five locate calls and passes through history/inventory fields intact", async () => {
    const historyPayload = [
      {
        accountId: "2TZ35309",
        quoteReqID: "q-100",
        symbol: "ABCD",
        locateStatus: 65,
        locatePrice: 0.035,
        locateType: 3,
        text: "Pre-borrow offered",
      },
      {
        accountId: "2TZ35309",
        quoteReqID: "q-100.SU",
        symbol: "ABCD",
        locateStatus: 56,
        locatePrice: 0,
        locateType: 4,
        reason: "No single-use shares available",
      },
    ];
    const inventoryPayload = [
      {
        symbol: "ABCD",
        available: 500,
        sold: 0,
        toBeSold: 0,
        unavailable: 0,
        locateType: 3,
      },
    ];

    tzHandler = (entry, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      if (entry.url === "/v1/api/accounts/2TZ35309/is-easy-to-borrow/symbol/AAPL") {
        res.end(JSON.stringify({ isEasyToBorrow: true }));
        return;
      }
      if (entry.url === "/v1/api/accounts/2TZ35309/locates/history") {
        res.end(JSON.stringify(historyPayload));
        return;
      }
      if (entry.url === "/v1/api/accounts/2TZ35309/locates/inventory") {
        res.end(JSON.stringify(inventoryPayload));
        return;
      }
      if (entry.url === "/v1/api/accounts/locates/quote") {
        res.end(JSON.stringify({ locateQuoteSent: "true" }));
        return;
      }
      if (entry.url === "/v1/api/accounts/locates/accept") {
        res.end(JSON.stringify({ locateAcceptSent: "true" }));
        return;
      }
      if (
        entry.method === "DELETE" &&
        entry.url === "/v1/api/accounts/locates/cancel/accounts/2TZ35309/quoteReqID/q-100"
      ) {
        res.end(JSON.stringify({ locateCancelSent: "true" }));
        return;
      }
      res.writeHead(404);
      res.end();
    };

    const liveSealed = makeSealed("live");

    // 1. GET is-easy-to-borrow
    const etb = await (
      await signedPost(relayLiveOnBase, "/read", {
        sealed: liveSealed,
        path: "/v1/api/accounts/2TZ35309/is-easy-to-borrow/symbol/AAPL",
      })
    ).json();
    assert.equal(etb.status, 200);
    assert.deepEqual(etb.data, { isEasyToBorrow: true });

    // 2. GET locates/history
    const hist = await (
      await signedPost(relayLiveOnBase, "/read", {
        sealed: liveSealed,
        path: "/v1/api/accounts/2TZ35309/locates/history",
      })
    ).json();
    assert.equal(hist.status, 200);
    assert.deepEqual(hist.data, historyPayload);

    // 3. GET locates/inventory
    const inv = await (
      await signedPost(relayLiveOnBase, "/read", {
        sealed: liveSealed,
        path: "/v1/api/accounts/2TZ35309/locates/inventory",
      })
    ).json();
    assert.equal(inv.status, 200);
    assert.deepEqual(inv.data, inventoryPayload);

    // 4. POST locates/quote
    const quote = await (
      await signedPost(relayLiveOnBase, "/trade", {
        sealed: liveSealed,
        action: "locateQuote",
        accountId: "2TZ35309",
        quote: baseQuote({ quoteReqID: "q-100" }),
      })
    ).json();
    assert.equal(quote.ok, true);
    assert.equal(quote.status, 200);
    assert.deepEqual(quote.data, { locateQuoteSent: "true" });
    assert.deepEqual(JSON.parse(tzRequests[3].body), {
      account: "2TZ35309",
      symbol: "ABCD",
      quantity: 500,
      quoteReqID: "q-100",
    });

    // 5. POST locates/accept (with .SU suffix)
    const accept = await (
      await signedPost(relayLiveOnBase, "/trade", {
        sealed: liveSealed,
        action: "locateAccept",
        accountId: "2TZ35309",
        accept: baseAccept({ quoteReqID: "q-100.SU" }),
      })
    ).json();
    assert.equal(accept.ok, true);
    assert.equal(accept.status, 200);
    assert.deepEqual(accept.data, { locateAcceptSent: "true" });
    assert.deepEqual(JSON.parse(tzRequests[4].body), {
      accountId: "2TZ35309",
      quoteReqID: "q-100.SU",
    });

    // 6. DELETE locates/cancel (no body)
    const cancel = await (
      await signedPost(relayLiveOnBase, "/trade", {
        sealed: liveSealed,
        action: "locateCancel",
        accountId: "2TZ35309",
        cancel: baseCancel({ quoteReqID: "q-100" }),
      })
    ).json();
    assert.equal(cancel.ok, true);
    assert.equal(cancel.status, 200);
    assert.deepEqual(cancel.data, { locateCancelSent: "true" });
    assert.equal(tzRequests[5].method, "DELETE");
    assert.equal(tzRequests[5].url, "/v1/api/accounts/locates/cancel/accounts/2TZ35309/quoteReqID/q-100");
    assert.equal(tzRequests[5].body, "");
    assert.equal(tzRequests[5].headers["content-type"], undefined);

    assert.equal(tzRequests.length, 6);
  });

  it("handles 200 locate ack flags strictly (true/'true' -> ok, false/'false' -> ok:false with message, missing -> uncertain)", async () => {
    const liveSealed = makeSealed("live");

    for (const [action, bodyKey, flagKey, makePayload] of [
      ["locateQuote", "quote", "locateQuoteSent", (id) => baseQuote({ quoteReqID: id })],
      ["locateAccept", "accept", "locateAcceptSent", (id) => baseAccept({ quoteReqID: id })],
      ["locateCancel", "cancel", "locateCancelSent", (id) => baseCancel({ quoteReqID: id })],
    ]) {
      // Boolean true -> ok: true
      tzHandler = (_entry, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ [flagKey]: true }));
      };
      const rTrueBool = await (
        await signedPost(relayLiveOnBase, "/trade", {
          sealed: liveSealed,
          action,
          accountId: "2TZ35309",
          [bodyKey]: makePayload(`q-${action}-bool-true`),
        })
      ).json();
      assert.equal(rTrueBool.ok, true);
      assert.equal(rTrueBool.status, 200);

      // String "true" -> ok: true
      tzHandler = (_entry, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ [flagKey]: "true" }));
      };
      const rTrueStr = await (
        await signedPost(relayLiveOnBase, "/trade", {
          sealed: liveSealed,
          action,
          accountId: "2TZ35309",
          [bodyKey]: makePayload(`q-${action}-str-true`),
        })
      ).json();
      assert.equal(rTrueStr.ok, true);
      assert.equal(rTrueStr.status, 200);

      // Boolean false -> ok: false (NOT uncertain), carries TradeZero message text
      tzHandler = (_entry, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ [flagKey]: false, message: "No shares available" }));
      };
      const rFalseBool = await (
        await signedPost(relayLiveOnBase, "/trade", {
          sealed: liveSealed,
          action,
          accountId: "2TZ35309",
          [bodyKey]: makePayload(`q-${action}-bool-false`),
        })
      ).json();
      assert.equal(rFalseBool.ok, false);
      assert.equal(rFalseBool.uncertain, undefined);
      assert.equal(rFalseBool.status, 200);
      assert.equal(rFalseBool.error, "locate_rejected");
      assert.equal(rFalseBool.text, "No shares available");

      // String "false" -> ok: false (NOT uncertain), carries TradeZero message text
      tzHandler = (_entry, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ [flagKey]: "false", reason: "Offer already expired" }));
      };
      const rFalseStr = await (
        await signedPost(relayLiveOnBase, "/trade", {
          sealed: liveSealed,
          action,
          accountId: "2TZ35309",
          [bodyKey]: makePayload(`q-${action}-str-false`),
        })
      ).json();
      assert.equal(rFalseStr.ok, false);
      assert.equal(rFalseStr.uncertain, undefined);
      assert.equal(rFalseStr.status, 200);
      assert.equal(rFalseStr.error, "locate_rejected");
      assert.equal(rFalseStr.text, "Offer already expired");

      // Missing ack flag on 2xx JSON -> uncertain: true (no clientOrderId)
      tzHandler = (_entry, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ status: "received" }));
      };
      const rMissing = await (
        await signedPost(relayLiveOnBase, "/trade", {
          sealed: liveSealed,
          action,
          accountId: "2TZ35309",
          [bodyKey]: makePayload(`q-${action}-missing-ack`),
        })
      ).json();
      assert.deepEqual(rMissing, { status: 0, uncertain: true, quoteReqID: `q-${action}-missing-ack` });
      assert.equal("clientOrderId" in rMissing, false);
    }
  });

  it("enforces TZ_LIVE_TRADING, HMAC signature, nonce replay, sealing, and refuses sell/cancel/path tricks with exact error codes", async () => {
    const liveSealed = makeSealed("live");

    // Live trading OFF blocks locateQuote and locateAccept on live tokens (same as place)
    const quoteOff = await (
      await signedPost(relayLiveOffBase, "/trade", {
        sealed: liveSealed,
        action: "locateQuote",
        accountId: "2TZ35309",
        quote: baseQuote(),
      })
    ).json();
    assert.deepEqual(quoteOff, { status: 403, error: "live_trading_off" });

    const acceptOff = await (
      await signedPost(relayLiveOffBase, "/trade", {
        sealed: liveSealed,
        action: "locateAccept",
        accountId: "2TZ35309",
        accept: baseAccept(),
      })
    ).json();
    assert.deepEqual(acceptOff, { status: 403, error: "live_trading_off" });

    const cancelOff = await (
      await signedPost(relayLiveOffBase, "/trade", {
        sealed: liveSealed,
        action: "locateCancel",
        accountId: "2TZ35309",
        cancel: baseCancel(),
      })
    ).json();
    assert.deepEqual(cancelOff, { status: 403, error: "live_trading_off" });

    // Refused read paths (sell, cancel, path tricks)
    for (const badPath of [
      "/v1/api/accounts/2TZ35309/locates/sell",
      "/v1/api/accounts/2TZ35309/locates/cancel",
      "/v1/api/accounts/2TZ35309/locates/history?extra=1",
      "/v1/api/accounts/2TZ35309/locates/history/extra",
      "/v1/api/accounts/2TZ35309/is-easy-to-borrow/symbol/..",
      "/v1/api/accounts/2TZ35309/is-easy-to-borrow/symbol/AA%2FPL",
      "/v1/api/accounts/../2TZ35309/locates/inventory",
    ]) {
      const r = await signedPost(relayLiveOnBase, "/read", { sealed: liveSealed, path: badPath });
      assert.equal(r.status, 400, badPath);
      const body = await r.json();
      assert.equal(body.error, "path_not_allowed", badPath);
    }

    // Refused trade payloads — assert exact error code for each case
    const badTrades = [
      ["locateSell action", { sealed: liveSealed, action: "locateSell", accountId: "2TZ35309" }, "invalid_action"],
      [
        "locateCancel missing cancel payload",
        { sealed: liveSealed, action: "locateCancel", accountId: "2TZ35309" },
        "invalid_locate_cancel",
      ],
      [
        "locateCancel account mismatch",
        {
          sealed: liveSealed,
          action: "locateCancel",
          accountId: "2TZ35309",
          cancel: baseCancel({ accountId: "OTHER-1" }),
        },
        "account_mismatch",
      ],
      [
        "locateCancel path traversal quoteReqID",
        {
          sealed: liveSealed,
          action: "locateCancel",
          accountId: "2TZ35309",
          cancel: baseCancel({ quoteReqID: "../q1" }),
        },
        "invalid_quote_req_id",
      ],
      [
        "locateCancel extra field",
        {
          sealed: liveSealed,
          action: "locateCancel",
          accountId: "2TZ35309",
          cancel: baseCancel({ extra: 1 }),
        },
        "unknown_field",
      ],
      [
        "wrong field name accountId on quote",
        {
          sealed: liveSealed,
          action: "locateQuote",
          accountId: "2TZ35309",
          quote: { accountId: "2TZ35309", symbol: "ABCD", quantity: 100, quoteReqID: "q1" },
        },
        "unknown_field",
      ],
      [
        ".SU dot on quote",
        {
          sealed: liveSealed,
          action: "locateQuote",
          accountId: "2TZ35309",
          quote: baseQuote({ quoteReqID: "q1.SU" }),
        },
        "invalid_quote_req_id",
      ],
      [
        "bad quantity on quote",
        {
          sealed: liveSealed,
          action: "locateQuote",
          accountId: "2TZ35309",
          quote: baseQuote({ quantity: 150 }),
        },
        "invalid_quantity",
      ],
      [
        "bad symbol on quote",
        {
          sealed: liveSealed,
          action: "locateQuote",
          accountId: "2TZ35309",
          quote: baseQuote({ symbol: ".." }),
        },
        "invalid_symbol",
      ],
      [
        "account mismatch on accept",
        {
          sealed: liveSealed,
          action: "locateAccept",
          accountId: "2TZ35309",
          accept: baseAccept({ accountId: "OTHER-1" }),
        },
        "account_mismatch",
      ],
    ];
    for (const [label, payload, expectedError] of badTrades) {
      const r = await signedPost(relayLiveOnBase, "/trade", payload);
      assert.equal(r.status, 400, label);
      const body = await r.json();
      assert.equal(body.error, expectedError, label);
    }

    // Bad HMAC signature -> 401, 0 TZ calls
    const badSig = await signedPost(
      relayLiveOnBase,
      "/trade",
      { sealed: liveSealed, action: "locateQuote", accountId: "2TZ35309", quote: baseQuote() },
      { signature: "0".repeat(64) },
    );
    assert.equal(badSig.status, 401);

    // Invalid sealed token -> 400 invalid_sealed_token, 0 TZ calls
    const badSeal = await signedPost(relayLiveOnBase, "/trade", {
      sealed: "not-a-valid-sealed-blob",
      action: "locateAccept",
      accountId: "2TZ35309",
      accept: baseAccept(),
    });
    assert.equal(badSeal.status, 400);
    assert.equal((await badSeal.json()).error, "invalid_sealed_token");

    assert.equal(tzRequests.length, 0, "refused locate calls must never touch TradeZero");

    // Real replayed nonce test: first signed call succeeds (1 TZ call), replay is refused (401, 0 extra TZ calls)
    tzHandler = (_entry, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ locateQuoteSent: "true" }));
    };
    const fixedNonce = randomBytes(16).toString("base64url");
    const replayPayload = {
      sealed: liveSealed,
      action: "locateQuote",
      accountId: "2TZ35309",
      quote: baseQuote({ quoteReqID: "q-replay-1" }),
    };
    const first = await signedPost(relayLiveOnBase, "/trade", replayPayload, { nonce: fixedNonce });
    assert.equal(first.status, 200);
    assert.equal(tzRequests.length, 1);

    const replayed = await signedPost(relayLiveOnBase, "/trade", replayPayload, { nonce: fixedNonce });
    assert.equal(replayed.status, 401);
    assert.equal(tzRequests.length, 1, "replayed nonce must not touch TradeZero");
  });

  it("never retries quote or accept on timeout, socket reset, 408, 5xx, or 401 (both fresh and post-refresh); reports uncertain and persists rotated seals", async () => {
    for (const [action, bodyKey, makePayload] of [
      ["locateQuote", "quote", (id) => baseQuote({ quoteReqID: id })],
      ["locateAccept", "accept", (id) => baseAccept({ quoteReqID: id })],
      ["locateCancel", "cancel", (id) => baseCancel({ quoteReqID: id })],
    ]) {
      const sealed = makeSealed("live");

      // (1) Timeout -> exactly 1 POST, uncertain: true, no clientOrderId
      tzRequests = [];
      const timers = [];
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
        await signedPost(relayLiveOnBase, "/trade", {
          sealed,
          action,
          accountId: "2TZ35309",
          [bodyKey]: makePayload(`q-${action}-timeout`),
        })
      ).json();
      for (const t of timers) clearTimeout(t);
      assert.deepEqual(rTimeout, { status: 0, uncertain: true, quoteReqID: `q-${action}-timeout` });
      assert.equal("clientOrderId" in rTimeout, false);
      assert.equal(tzRequests.length, 1, `${action} timeout must send exactly 1 POST`);

      // (2) Connection reset (socket destroyed) -> exactly 1 POST, uncertain: true
      tzRequests = [];
      tzHandler = (_entry, res) => res.destroy();
      const rReset = await (
        await signedPost(relayLiveOnBase, "/trade", {
          sealed,
          action,
          accountId: "2TZ35309",
          [bodyKey]: makePayload(`q-${action}-reset`),
        })
      ).json();
      assert.deepEqual(rReset, { status: 0, uncertain: true, quoteReqID: `q-${action}-reset` });
      assert.equal("clientOrderId" in rReset, false);
      assert.equal(tzRequests.length, 1, `${action} socket reset must send exactly 1 POST`);

      // (3) HTTP 408 -> exactly 1 POST, uncertain: true (not a definite failure)
      tzRequests = [];
      tzHandler = (_entry, res) => {
        res.writeHead(408, { "content-type": "text/plain" });
        res.end("Request Timeout");
      };
      const r408 = await (
        await signedPost(relayLiveOnBase, "/trade", {
          sealed,
          action,
          accountId: "2TZ35309",
          [bodyKey]: makePayload(`q-${action}-408`),
        })
      ).json();
      assert.deepEqual(r408, { status: 0, uncertain: true, quoteReqID: `q-${action}-408` });
      assert.equal("clientOrderId" in r408, false);
      assert.equal(tzRequests.length, 1, `${action} HTTP 408 must send exactly 1 POST`);

      // (4) 5xx with proactive token rotation -> exactly 1 POST, uncertain: true, AND returns rotated seal
      tzRequests = [];
      const expiringSealed = makeSealed("live", {
        access: `old-acc-${action}`,
        refresh: `old-ref-${action}`,
        accessExpiresAt: fakeNowMs + 30_000,
      });
      allSecrets.add(`fresh-acc-${action}`);
      allSecrets.add(`fresh-ref-${action}`);
      tzHandler = (entry, res) => {
        if (entry.url === "/v1/api/oauth2/jwtexchange") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              access_token: `fresh-acc-${action}`,
              refresh_token: `fresh-ref-${action}`,
              expires_in: 600,
            }),
          );
          return;
        }
        res.writeHead(503, { "content-type": "text/plain" });
        res.end("upstream error");
      };
      const r503 = await (
        await signedPost(relayLiveOnBase, "/trade", {
          sealed: expiringSealed,
          action,
          accountId: "2TZ35309",
          [bodyKey]: makePayload(`q-${action}-503`),
        })
      ).json();
      if (typeof r503.sealed === "string") allSecrets.add(r503.sealed);
      assert.equal(r503.status, 0);
      assert.equal(r503.uncertain, true);
      assert.equal(r503.quoteReqID, `q-${action}-503`);
      assert.equal("clientOrderId" in r503, false);
      assert.equal(typeof r503.sealed, "string");
      assert.equal(unsealTokens(SEAL_KEY, r503.sealed).access, `fresh-acc-${action}`);
      const locatePosts503 = tzRequests.filter((r) => r.url.startsWith("/v1/api/accounts/locates/"));
      assert.equal(locatePosts503.length, 1, `${action} 5xx must send exactly 1 locate POST`);

      // (5) Unexpected 401 -> refreshes token once, does NOT resend locate POST, returns rotated seal
      tzRequests = [];
      const freshSealed = makeSealed("live", {
        access: `unexp-acc-${action}`,
        refresh: `unexp-ref-${action}`,
      });
      allSecrets.add(`post401-acc-${action}`);
      allSecrets.add(`post401-ref-${action}`);
      tzHandler = (entry, res) => {
        if (entry.url === "/v1/api/oauth2/jwtexchange") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              access_token: `post401-acc-${action}`,
              refresh_token: `post401-ref-${action}`,
              expires_in: 600,
            }),
          );
          return;
        }
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "token_expired" }));
      };
      const r401 = await (
        await signedPost(relayLiveOnBase, "/trade", {
          sealed: freshSealed,
          action,
          accountId: "2TZ35309",
          [bodyKey]: makePayload(`q-${action}-401`),
        })
      ).json();
      if (typeof r401.sealed === "string") allSecrets.add(r401.sealed);
      assert.equal(r401.ok, false);
      assert.equal(r401.status, 401);
      assert.equal(r401.error, "unauthorized");
      assert.equal(typeof r401.sealed, "string");
      assert.equal(unsealTokens(SEAL_KEY, r401.sealed).access, `post401-acc-${action}`);
      const locatePosts401 = tzRequests.filter((r) => r.url.startsWith("/v1/api/accounts/locates/"));
      assert.equal(locatePosts401.length, 1, `${action} 401 must NEVER resend locate POST`);

      // (6) 401 when proactive refresh ALREADY happened in the same request -> no second refresh, no second POST
      tzRequests = [];
      const nearExpSealed = makeSealed("live", {
        access: `pre401-old-acc-${action}`,
        refresh: `pre401-old-ref-${action}`,
        accessExpiresAt: fakeNowMs + 20_000,
      });
      allSecrets.add(`pre401-new-acc-${action}`);
      allSecrets.add(`pre401-new-ref-${action}`);
      tzHandler = (entry, res) => {
        if (entry.url === "/v1/api/oauth2/jwtexchange") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              access_token: `pre401-new-acc-${action}`,
              refresh_token: `pre401-new-ref-${action}`,
              expires_in: 600,
            }),
          );
          return;
        }
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "still_unauthorized" }));
      };
      const r401AfterRefresh = await (
        await signedPost(relayLiveOnBase, "/trade", {
          sealed: nearExpSealed,
          action,
          accountId: "2TZ35309",
          [bodyKey]: makePayload(`q-${action}-401-after-refresh`),
        })
      ).json();
      if (typeof r401AfterRefresh.sealed === "string") allSecrets.add(r401AfterRefresh.sealed);
      assert.equal(r401AfterRefresh.status, 401);
      assert.equal(r401AfterRefresh.reconnect, true);
      assert.equal(typeof r401AfterRefresh.sealed, "string");
      const refreshCallsAfter = tzRequests.filter((r) => r.url === "/v1/api/oauth2/jwtexchange");
      const locatePostsAfter = tzRequests.filter((r) => r.url.startsWith("/v1/api/accounts/locates/"));
      assert.equal(refreshCallsAfter.length, 1, `${action} must not refresh twice`);
      assert.equal(locatePostsAfter.length, 1, `${action} must NOT send a second POST after 401`);
    }
  });

  it("preserves TradeZero validation errors & rejection messages as plain text (stripping tags and <>) and surfaces 429 on /read and /trade", async () => {
    const liveSealed = makeSealed("live");

    // 400 JSON rejection message on quote
    tzHandler = (_entry, res) => {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ message: "Symbol ABCD is not shortable" }));
    };
    const r400 = await (
      await signedPost(relayLiveOnBase, "/trade", {
        sealed: liveSealed,
        action: "locateQuote",
        accountId: "2TZ35309",
        quote: baseQuote(),
      })
    ).json();
    assert.deepEqual(r400, {
      ok: false,
      status: 400,
      error: "bad_request",
      text: "Symbol ABCD is not shortable",
    });

    // 400 validation-style JSON with `errors` object -> includes messages after title
    tzHandler = (_entry, res) => {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          title: "One or more validation errors occurred.",
          status: 400,
          errors: {
            quantity: ["Quantity must be a multiple of 100"],
            symbol: ["Symbol not shortable"],
          },
        }),
      );
    };
    const rValObj = await (
      await signedPost(relayLiveOnBase, "/trade", {
        sealed: liveSealed,
        action: "locateQuote",
        accountId: "2TZ35309",
        quote: baseQuote(),
      })
    ).json();
    assert.equal(rValObj.ok, false);
    assert.equal(rValObj.status, 400);
    assert.equal(
      rValObj.text,
      "One or more validation errors occurred. - Quantity must be a multiple of 100; Symbol not shortable",
    );

    // 400 validation-style JSON with `errors` array -> includes messages after title
    tzHandler = (_entry, res) => {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          title: "Validation failed",
          errors: ["Account not approved for locates", "Market closed"],
        }),
      );
    };
    const rValArr = await (
      await signedPost(relayLiveOnBase, "/trade", {
        sealed: liveSealed,
        action: "locateAccept",
        accountId: "2TZ35309",
        accept: baseAccept(),
      })
    ).json();
    assert.equal(rValArr.ok, false);
    assert.equal(rValArr.status, 400);
    assert.equal(rValArr.text, "Validation failed - Account not approved for locates; Market closed");

    // Unclosed HTML tag + entity sanitization: strip tags, remove remaining < and >, decode nothing, collapse whitespace
    tzHandler = (_entry, res) => {
      res.writeHead(403, { "content-type": "text/html" });
      res.end("<b>x</b><img src=x onerror=...");
    };
    const rUnclosed = await (
      await signedPost(relayLiveOnBase, "/trade", {
        sealed: liveSealed,
        action: "locateAccept",
        accountId: "2TZ35309",
        accept: baseAccept(),
      })
    ).json();
    assert.equal(rUnclosed.ok, false);
    assert.equal(rUnclosed.status, 403);
    assert.equal(rUnclosed.text, "x img src=x onerror=...");
    assert.ok(!rUnclosed.text.includes("<") && !rUnclosed.text.includes(">"));

    // Entities are not decoded; whitespace collapsed; capped at 500 chars
    tzHandler = (_entry, res) => {
      res.writeHead(400, { "content-type": "text/plain" });
      res.end(`  &lt;div&gt;   ${"A".repeat(600)}  `);
    };
    const rCap = await (
      await signedPost(relayLiveOnBase, "/trade", {
        sealed: liveSealed,
        action: "locateQuote",
        accountId: "2TZ35309",
        quote: baseQuote(),
      })
    ).json();
    assert.ok(rCap.text.startsWith("&lt;div&gt; A"));
    assert.equal(rCap.text.length, 500);

    // 429 on /trade (empty body and with message) — never retried
    tzRequests = [];
    tzHandler = (_entry, res) => {
      res.writeHead(429);
      res.end();
    };
    const r429Empty = await (
      await signedPost(relayLiveOnBase, "/trade", {
        sealed: liveSealed,
        action: "locateQuote",
        accountId: "2TZ35309",
        quote: baseQuote(),
      })
    ).json();
    assert.deepEqual(r429Empty, { ok: false, status: 429, error: "rate_limited" });
    assert.equal(tzRequests.length, 1);

    tzHandler = (_entry, res) => {
      res.writeHead(429, { "content-type": "text/plain" });
      res.end("Daily quote limit reached");
    };
    const r429Text = await (
      await signedPost(relayLiveOnBase, "/trade", {
        sealed: liveSealed,
        action: "locateQuote",
        accountId: "2TZ35309",
        quote: baseQuote(),
      })
    ).json();
    assert.deepEqual(r429Text, {
      ok: false,
      status: 429,
      error: "rate_limited",
      text: "Daily quote limit reached",
    });

    // 429 on /read (empty body) and plain-text 400 on /read stay visible (not turned into 503)
    tzHandler = (_entry, res) => {
      res.writeHead(429);
      res.end();
    };
    const rRead429 = await (
      await signedPost(relayLiveOnBase, "/read", {
        sealed: liveSealed,
        path: "/v1/api/accounts/2TZ35309/locates/history",
      })
    ).json();
    assert.deepEqual(rRead429, { status: 429, data: null });

    tzHandler = (_entry, res) => {
      res.writeHead(400, { "content-type": "text/plain" });
      res.end("Unknown symbol");
    };
    const rRead400 = await (
      await signedPost(relayLiveOnBase, "/read", {
        sealed: liveSealed,
        path: "/v1/api/accounts/2TZ35309/is-easy-to-borrow/symbol/ZZZZ",
      })
    ).json();
    assert.deepEqual(rRead400, { status: 400, data: null, text: "Unknown symbol" });
  });
});
