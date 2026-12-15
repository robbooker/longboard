import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { GuardError, assertAllowedTradeZeroCall, callTradeZero, checkApiBase, isAllowedReadPath } from "../guard.mjs";

describe("relay guard: allow-listed TradeZero calls only", () => {
  it("allows GET on the exact five read endpoints", () => {
    const allowed = [
      "/v1/api/accounts",
      "/v1/api/account/ACC-12345",
      "/v1/api/accounts/ACC-12345/positions",
      "/v1/api/accounts/ACC-12345/pnl",
      "/v1/api/accounts/ACC-12345/orders",
    ];
    for (const path of allowed) {
      assert.equal(isAllowedReadPath(path), true, path);
      assert.doesNotThrow(() => assertAllowedTradeZeroCall("GET", path));
    }
  });

  it("allows POST only to /v1/api/oauth2/jwtexchange and /v1/api/accounts/{id}/order", () => {
    assert.doesNotThrow(() => assertAllowedTradeZeroCall("POST", "/v1/api/oauth2/jwtexchange", "grant_type=refresh_token"));
    assert.doesNotThrow(() =>
      assertAllowedTradeZeroCall("POST", "/v1/api/accounts/ACC-12345/order", JSON.stringify({ symbol: "AAPL" })),
    );
  });

  it("allows the five #613 order/cancel/routes endpoints with exact method and body rules", () => {
    assert.doesNotThrow(() =>
      assertAllowedTradeZeroCall("POST", "/v1/api/accounts/ACC-1/order", '{"symbol":"AAPL"}'),
    );
    assert.doesNotThrow(() =>
      assertAllowedTradeZeroCall("DELETE", "/v1/api/accounts/ACC-1/orders/rb-abc123"),
    );
    assert.doesNotThrow(() =>
      assertAllowedTradeZeroCall("DELETE", "/v1/api/accounts/orders", "account=ACC-1"),
    );
    assert.doesNotThrow(() =>
      assertAllowedTradeZeroCall("DELETE", "/v1/api/accounts/orders?symbol=BRK.B", "account=ACC-1"),
    );
    assert.doesNotThrow(() =>
      assertAllowedTradeZeroCall("GET", "/v1/api/accounts/ACC-1/order/rb-abc123"),
    );
    assert.doesNotThrow(() =>
      assertAllowedTradeZeroCall("GET", "/v1/api/accounts/ACC-1/routes"),
    );
  });

  it("allows the exact five locate endpoints with strict path and body rules", () => {
    const locateReads = [
      "/v1/api/accounts/ACC-1/is-easy-to-borrow/symbol/AAPL",
      "/v1/api/accounts/ACC-1/is-easy-to-borrow/symbol/BRK.B",
      "/v1/api/accounts/ACC-1/locates/history",
      "/v1/api/accounts/ACC-1/locates/inventory",
    ];
    for (const path of locateReads) {
      assert.equal(isAllowedReadPath(path), true, path);
      assert.doesNotThrow(() => assertAllowedTradeZeroCall("GET", path));
    }

    assert.doesNotThrow(() =>
      assertAllowedTradeZeroCall(
        "POST",
        "/v1/api/accounts/locates/quote",
        JSON.stringify({ account: "ACC-1", symbol: "ABCD", quantity: 100, quoteReqID: "q_1-abc" }),
      ),
    );
    assert.doesNotThrow(() =>
      assertAllowedTradeZeroCall(
        "POST",
        "/v1/api/accounts/locates/accept",
        JSON.stringify({ accountId: "ACC-1", quoteReqID: "q_1-abc" }),
      ),
    );
    assert.doesNotThrow(() =>
      assertAllowedTradeZeroCall(
        "POST",
        "/v1/api/accounts/locates/accept",
        JSON.stringify({ accountId: "ACC-1", quoteReqID: "q_1-abc.SU" }),
      ),
    );
    assert.doesNotThrow(() =>
      assertAllowedTradeZeroCall(
        "DELETE",
        "/v1/api/accounts/locates/cancel/accounts/ACC-1/quoteReqID/q_1-abc",
      ),
    );
    assert.doesNotThrow(() =>
      assertAllowedTradeZeroCall(
        "DELETE",
        "/v1/api/accounts/locates/cancel/accounts/ACC-1/quoteReqID/q_1-abc.SU",
      ),
    );
  });

  it("refuses PUT/PATCH, locates, disallowed order paths, bad IDs, and bad bodies before any network call", async () => {
    let fetchCalls = 0;
    const fakeFetch = async () => {
      fetchCalls += 1;
      throw new Error("network should never be reached");
    };

    const forbidden = [
      ["POST", "/v1/api/accounts/X/orders", "{}"],
      ["POST", "/v1/api/accounts/X/order", undefined],
      ["POST", "/v1/api/accounts/X/order", ""],
      ["POST", "/v1/api/accounts/bad_id/order", "{}"],
      ["POST", "/v1/api/accounts/X/order?extra=1", "{}"],
      ["DELETE", "/v1/api/accounts/X/orders", "account=X"],
      ["DELETE", "/v1/api/accounts/X/orders/123", "unexpected=1"],
      ["DELETE", "/v1/api/accounts/X/orders/bad_id", undefined],
      ["DELETE", `/v1/api/accounts/X/orders/${"A".repeat(41)}`, undefined],
      ["DELETE", "/v1/api/accounts/orders", undefined],
      ["DELETE", "/v1/api/accounts/orders", "account=X&extra=1"],
      ["DELETE", "/v1/api/accounts/orders", "other=X"],
      ["DELETE", "/v1/api/accounts/orders", "account=bad_id"],
      ["DELETE", "/v1/api/accounts/orders?symbol=aapl", "account=X"],
      ["DELETE", "/v1/api/accounts/orders?symbol=AAPL&extra=1", "account=X"],
      ["DELETE", "/v1/api/accounts/orders?foo=bar", "account=X"],
      ["DELETE", `/v1/api/accounts/orders?symbol=${"A".repeat(13)}`, "account=X"],
      ["DELETE", "/v1/api/accounts/orders?symbol=AAPL#frag", "account=X"],
      ["PUT", "/v1/api/accounts/X/order", "{}"],
      ["PUT", "/v1/api/accounts/X/orders/123", "{}"],
      ["PATCH", "/v1/api/accounts/X/orders/123", "{}"],
      ["POST", "/locates/quote", "{}"],
      ["POST", "/v1/api/locates/quote", "{}"],
      ["GET", "/v1/api/locates/quote", undefined],
      ["POST", "/v1/api/accounts/locates/sell", JSON.stringify({ account: "X", symbol: "AAPL", quantity: 100 })],
      ["POST", "/v1/api/accounts/X/locates/sell", "{}"],
      ["DELETE", "/v1/api/accounts/locates/cancel", JSON.stringify({ accountId: "X", quoteReqID: "q1" })],
      ["DELETE", "/v1/api/accounts/X/locates/cancel", undefined],
      ["GET", "/v1/api/accounts/locates/cancel/accounts/X/quoteReqID/q1", undefined],
      ["POST", "/v1/api/accounts/locates/cancel/accounts/X/quoteReqID/q1", "{}"],
      ["PUT", "/v1/api/accounts/locates/cancel/accounts/X/quoteReqID/q1", undefined],
      ["PATCH", "/v1/api/accounts/locates/cancel/accounts/X/quoteReqID/q1", undefined],
      ["DELETE", "/v1/api/accounts/locates/cancel/accounts/X/quoteReqID/q1", "{}"],
      ["DELETE", "/v1/api/accounts/locates/cancel/accounts/X/quoteReqID/q1", "unexpected"],
      ["DELETE", "/v1/api/accounts/locates/cancel/accounts/bad_acct/quoteReqID/q1", undefined],
      ["DELETE", `/v1/api/accounts/locates/cancel/accounts/${"A".repeat(41)}/quoteReqID/q1`, undefined],
      ["DELETE", "/v1/api/accounts/locates/cancel/accounts/X/quoteReqID/q1.SUX", undefined],
      ["DELETE", "/v1/api/accounts/locates/cancel/accounts/X/quoteReqID/q1..SU", undefined],
      ["DELETE", "/v1/api/accounts/locates/cancel/accounts/X/quoteReqID/.SU", undefined],
      ["DELETE", "/v1/api/accounts/locates/cancel/accounts/X/quoteReqID/q1.su", undefined],
      ["DELETE", `/v1/api/accounts/locates/cancel/accounts/X/quoteReqID/${"a".repeat(41)}`, undefined],
      ["DELETE", "/v1/api/accounts/locates/cancel/accounts/X/quoteReqID/..", undefined],
      ["DELETE", "/v1/api/accounts/locates/cancel/accounts/X/quoteReqID/q1?x=1", undefined],
      ["DELETE", "/v1/api/accounts/locates/cancel/accounts/X/quoteReqID/q1#frag", undefined],
      ["DELETE", "/v1/api/accounts/locates/cancel/accounts/X/quoteReqID/q1%2Fextra", undefined],
      ["DELETE", "/v1/api/accounts/locates/cancel/accounts/X/quoteReqID/q1/extra", undefined],
      ["DELETE", "/v1/api/accounts/locates/cancel/accounts/../X/quoteReqID/q1", undefined],
      ["GET", "/v1/api/accounts/locates/quote", undefined],
      ["GET", "/v1/api/accounts/locates/accept", undefined],
      ["POST", "/v1/api/accounts/X/locates/history", "{}"],
      ["POST", "/v1/api/accounts/X/locates/inventory", "{}"],
      ["POST", "/v1/api/accounts/X/is-easy-to-borrow/symbol/AAPL", "{}"],
      ["DELETE", "/v1/api/accounts/X/locates/history", undefined],
      ["GET", "/v1/api/accounts/X/locates/history?limit=10", undefined],
      ["GET", "/v1/api/accounts/X/locates/history/extra", undefined],
      ["GET", "/v1/api/accounts/X/locates/inventory?all=1", undefined],
      ["GET", "/v1/api/accounts/X/locates/inventory/", undefined],
      ["GET", "/v1/api/accounts/X/is-easy-to-borrow/symbol/aapl", undefined],
      ["GET", "/v1/api/accounts/X/is-easy-to-borrow/symbol/..", undefined],
      ["GET", "/v1/api/accounts/X/is-easy-to-borrow/symbol/.", undefined],
      ["GET", "/v1/api/accounts/X/is-easy-to-borrow/symbol/AA%2FPL", undefined],
      ["GET", "/v1/api/accounts/X/is-easy-to-borrow/symbol/AAPL/extra", undefined],
      ["GET", "/v1/api/accounts/X/is-easy-to-borrow/symbol/AAPL?x=1", undefined],
      ["GET", "/v1/api/accounts/../accounts/X/locates/history", undefined],
      ["POST", "/v1/api/accounts/locates/quote?x=1", JSON.stringify({ account: "X", symbol: "AAPL", quantity: 100, quoteReqID: "q1" })],
      ["POST", "/v1/api/accounts/locates/quote", JSON.stringify({ accountId: "X", symbol: "AAPL", quantity: 100, quoteReqID: "q1" })],
      ["POST", "/v1/api/accounts/locates/quote", JSON.stringify({ account: "X", symbol: "AAPL", quantity: 100, quoteReqID: "q1.SU" })],
      ["POST", "/v1/api/accounts/locates/quote", JSON.stringify({ account: "X", symbol: "AAPL", quantity: 150, quoteReqID: "q1" })],
      ["POST", "/v1/api/accounts/locates/quote", JSON.stringify({ account: "X", symbol: "AAPL", quantity: 100, quoteReqID: "q1", extra: 1 })],
      ["POST", "/v1/api/accounts/locates/accept", JSON.stringify({ account: "X", quoteReqID: "q1" })],
      ["POST", "/v1/api/accounts/locates/accept", JSON.stringify({ accountId: "X", quoteReqID: "q1.SUX" })],
      ["POST", "/v1/api/accounts/locates/accept", JSON.stringify({ accountId: "X", quoteReqID: "q1..SU" })],
      ["POST", "/v1/api/accounts/locates/accept", JSON.stringify({ accountId: "X", quoteReqID: "q1", extra: 1 })],
      ["POST", "/v1/api/accounts", "{}"],
      ["PUT", "/v1/api/oauth2/jwtexchange", "x=1"],
      ["DELETE", "/v1/api/oauth2/jwtexchange", "x=1"],
      ["GET", "/v1/api/oauth2/jwtexchange", undefined],
      ["GET", "/v1/api/accounts?foo=bar", undefined],
      ["GET", "/v1/api/accounts/X/orders?status=open", undefined],
      ["GET", "/v1/api/accounts/X/positions#frag", undefined],
      ["GET", "/v1/api/accounts/../accounts", undefined],
      ["GET", "/v1/api/accounts/bad_id/positions", undefined],
      ["GET", `/v1/api/accounts/${"A".repeat(41)}/positions`, undefined],
      ["GET", "/v1/api/accounts/X/orders/", undefined],
      ["GET", "/v1/api/accounts/X/order/bad_id", undefined],
      ["GET", "/v1/api/accounts/X/order/", undefined],
      ["GET", "/v1/api/accounts/bad_id/routes", undefined],
      ["GET", "/v1/api/accounts/X/routes?all=1", undefined],
      ["GET", "/v1/api/accounts/X/routes", "body-not-allowed"],
      ["GET", "/v1/api/accounts/X/order/rb-1", "body-not-allowed"],
    ];

    for (const [method, path, body] of forbidden) {
      await assert.rejects(
        () =>
          callTradeZero({
            apiBase: "http://127.0.0.1:9999",
            method,
            path,
            body,
            fetchImpl: fakeFetch,
          }),
        GuardError,
        `${method} ${path} should be refused`,
      );
    }

    // Also refuse GET with a body.
    await assert.rejects(
      () =>
        callTradeZero({
          apiBase: "http://127.0.0.1:9999",
          method: "GET",
          path: "/v1/api/accounts",
          body: "unexpected",
          fetchImpl: fakeFetch,
        }),
      GuardError,
    );

    assert.equal(fetchCalls, 0);
  });

  it("validates TZ_API_BASE origin strictly", () => {
    assert.equal(checkApiBase("https://webapi.tradezero.com"), "https://webapi.tradezero.com");
    assert.equal(checkApiBase("http://127.0.0.1:12345"), "http://127.0.0.1:12345");
    assert.throws(() => checkApiBase("https://evil.example.com"), GuardError);
    assert.throws(() => checkApiBase("https://webapi.tradezero.com/extra"), GuardError);
    assert.throws(() => checkApiBase("http://webapi.tradezero.com"), GuardError);
  });
});
