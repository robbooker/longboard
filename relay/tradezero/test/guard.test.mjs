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

  it("allows POST only to /v1/api/oauth2/jwtexchange", () => {
    assert.doesNotThrow(() => assertAllowedTradeZeroCall("POST", "/v1/api/oauth2/jwtexchange", "grant_type=refresh_token"));
  });

  it("refuses POST/PUT/DELETE/PATCH to order, locate, and other endpoints before any network call", async () => {
    let fetchCalls = 0;
    const fakeFetch = async () => {
      fetchCalls += 1;
      throw new Error("network should never be reached");
    };

    const forbidden = [
      ["POST", "/v1/api/accounts/X/order"],
      ["POST", "/v1/api/accounts/X/orders"],
      ["DELETE", "/v1/api/accounts/X/orders"],
      ["DELETE", "/v1/api/accounts/X/orders/123"],
      ["PUT", "/v1/api/accounts/X/orders/123"],
      ["PATCH", "/v1/api/accounts/X/orders/123"],
      ["POST", "/locates/quote"],
      ["POST", "/v1/api/locates/quote"],
      ["GET", "/v1/api/locates/quote"],
      ["POST", "/v1/api/accounts"],
      ["PUT", "/v1/api/oauth2/jwtexchange"],
      ["DELETE", "/v1/api/oauth2/jwtexchange"],
      ["GET", "/v1/api/oauth2/jwtexchange"],
      ["GET", "/v1/api/accounts?foo=bar"],
      ["GET", "/v1/api/accounts/X/orders?status=open"],
      ["GET", "/v1/api/accounts/X/positions#frag"],
      ["GET", "/v1/api/accounts/../accounts"],
      ["GET", "/v1/api/accounts/bad_id/positions"],
      ["GET", `/v1/api/accounts/${"A".repeat(41)}/positions`],
      ["GET", "/v1/api/accounts/X/orders/"],
    ];

    for (const [method, path] of forbidden) {
      await assert.rejects(
        () =>
          callTradeZero({
            apiBase: "http://127.0.0.1:9999",
            method,
            path,
            body: method === "GET" ? undefined : "x=1",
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
