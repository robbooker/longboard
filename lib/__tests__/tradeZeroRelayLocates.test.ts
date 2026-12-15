import { describe, expect, it, vi } from "vitest";
import {
  acceptTradeZeroLocateOffer,
  cancelTradeZeroLocateOffer,
  readTradeZeroEasyToBorrow,
  readTradeZeroLocateHistory,
  readTradeZeroLocateInventory,
  requestTradeZeroLocateQuote,
} from "@/lib/tradeZeroRelay";

const CFG = {
  relayUrl: "https://relay.example.test",
  sharedKey: "test-relay-shared-key",
  redirectUri: "https://chat.robbooker.com/api/trading-desk/tradezero/callback",
};

function mockJsonFetch(body: unknown, httpStatus = 200) {
  return vi.fn(async (_input?: RequestInfo | URL, _init?: RequestInit) =>
    new Response(JSON.stringify(body), {
      status: httpStatus,
      headers: { "content-type": "application/json" },
    }),
  );
}

describe("lib/tradeZeroRelay locate helpers", () => {
  it("routes the three locate read helpers to the exact /read paths and preserves fields", async () => {
    const etbFetch = mockJsonFetch({ status: 200, data: { isEasyToBorrow: false } });
    const etb = await readTradeZeroEasyToBorrow(
      { sealed: "s-1", accountId: "2TZ35309", symbol: " abcd " },
      { config: CFG, fetchImpl: etbFetch as never },
    );
    expect(etb).toEqual({ ok: true, status: 200, data: { isEasyToBorrow: false } });
    expect(JSON.parse(String(etbFetch.mock.calls[0]?.[1]?.body))).toEqual({
      sealed: "s-1",
      path: "/v1/api/accounts/2TZ35309/is-easy-to-borrow/symbol/ABCD",
    });

    const histRows = [{ quoteReqID: "q-1", locateStatus: 65, locatePrice: 0.04, locateType: 3, text: "Offered" }];
    const histFetch = mockJsonFetch({ status: 200, data: histRows, sealed: "s-2", accessExpiresAt: 9999 });
    const hist = await readTradeZeroLocateHistory(
      { sealed: "s-1", accountId: "2TZ35309" },
      { config: CFG, fetchImpl: histFetch as never },
    );
    expect(hist).toEqual({ ok: true, status: 200, data: histRows, sealed: "s-2", accessExpiresAt: 9999 });
    expect(JSON.parse(String(histFetch.mock.calls[0]?.[1]?.body))).toEqual({
      sealed: "s-1",
      path: "/v1/api/accounts/2TZ35309/locates/history",
    });

    const invRows = [{ symbol: "ABCD", available: 500, sold: 0, toBeSold: 0, unavailable: 0, locateType: 3 }];
    const invFetch = mockJsonFetch({ status: 200, data: invRows });
    const inv = await readTradeZeroLocateInventory(
      { sealed: "s-1", accountId: "2TZ35309" },
      { config: CFG, fetchImpl: invFetch as never },
    );
    expect(inv).toEqual({ ok: true, status: 200, data: invRows });
    expect(JSON.parse(String(invFetch.mock.calls[0]?.[1]?.body))).toEqual({
      sealed: "s-1",
      path: "/v1/api/accounts/2TZ35309/locates/inventory",
    });
  });

  it("surfaces 429, validation errors, and sanitized plain-text rejections as ok:false on locate reads", async () => {
    const fetch429 = mockJsonFetch({ status: 429, data: null, sealed: "s-rot", accessExpiresAt: 12345 });
    const r429 = await readTradeZeroLocateHistory(
      { sealed: "s-1", accountId: "2TZ35309" },
      { config: CFG, fetchImpl: fetch429 as never },
    );
    expect(r429).toEqual({
      ok: false,
      reconnect: false,
      retry: true,
      rateLimited: true,
      status: 429,
      error: "rate_limited",
      sealed: "s-rot",
      accessExpiresAt: 12345,
    });

    // Validation-style errors object appends messages after title
    const fetchValObj = mockJsonFetch({
      status: 400,
      data: {
        title: "One or more validation errors occurred.",
        errors: { symbol: ["Symbol not found"], account: ["Invalid account"] },
      },
    });
    const rValObj = await readTradeZeroEasyToBorrow(
      { sealed: "s-1", accountId: "2TZ35309", symbol: "ZZZZ" },
      { config: CFG, fetchImpl: fetchValObj as never },
    );
    expect(rValObj.ok).toBe(false);
    if (!rValObj.ok && !rValObj.reconnect) {
      expect(rValObj.text).toBe("One or more validation errors occurred. - Symbol not found; Invalid account");
    }

    // Validation-style errors array appends messages after title
    const fetchValArr = mockJsonFetch({
      status: 400,
      data: { title: "Validation failed", errors: ["Bad ticker", "Try again"] },
    });
    const rValArr = await readTradeZeroEasyToBorrow(
      { sealed: "s-1", accountId: "2TZ35309", symbol: "ZZZZ" },
      { config: CFG, fetchImpl: fetchValArr as never },
    );
    expect(rValArr.ok).toBe(false);
    if (!rValArr.ok && !rValArr.reconnect) {
      expect(rValArr.text).toBe("Validation failed - Bad ticker; Try again");
    }

    // Unclosed HTML tag sanitization: strip tags, remove remaining < and >, decode nothing
    const fetchHtml = mockJsonFetch({
      status: 403,
      data: { message: "<b>x</b><img src=x onerror=..." },
    });
    const rHtml = await readTradeZeroEasyToBorrow(
      { sealed: "s-1", accountId: "2TZ35309", symbol: "ZZZZ" },
      { config: CFG, fetchImpl: fetchHtml as never },
    );
    expect(rHtml.ok).toBe(false);
    if (!rHtml.ok && !rHtml.reconnect) {
      expect(rHtml.text).toBe("x img src=x onerror=...");
      expect(rHtml.text).not.toContain("<");
      expect(rHtml.text).not.toContain(">");
    }

    // Local guard against path tricks before touching fetch
    const unusedFetch = vi.fn();
    const badSym = await readTradeZeroEasyToBorrow(
      { sealed: "s-1", accountId: "2TZ35309", symbol: ".." },
      { config: CFG, fetchImpl: unusedFetch as never },
    );
    expect(badSym.ok).toBe(false);
    expect(unusedFetch).not.toHaveBeenCalled();
  });

  it("enforces locate 200 ack flags (true/false/missing) on both quote and accept helpers", async () => {
    // Quote: true / "true" -> ok
    for (const flag of [true, "true"]) {
      const f = mockJsonFetch({ ok: true, status: 200, data: { locateQuoteSent: flag } });
      const res = await requestTradeZeroLocateQuote(
        { sealed: "s-1", accountId: "2TZ35309", symbol: "abcd", quantity: 500, quoteReqID: "q-1" },
        { config: CFG, fetchImpl: f as never },
      );
      expect(res).toEqual({ ok: true, status: 200, data: { locateQuoteSent: flag } });
    }

    // Quote: false / "false" -> ok: false (not uncertain), with TradeZero message
    for (const flag of [false, "false"]) {
      const f = mockJsonFetch({
        ok: true,
        status: 200,
        data: { locateQuoteSent: flag, message: "No shares available" },
      });
      const res = await requestTradeZeroLocateQuote(
        { sealed: "s-1", accountId: "2TZ35309", symbol: "abcd", quantity: 500, quoteReqID: "q-1" },
        { config: CFG, fetchImpl: f as never },
      );
      expect(res).toEqual({
        ok: false,
        retry: false,
        status: 200,
        error: "locate_rejected",
        text: "No shares available",
      });
    }

    // Quote: missing ack flag -> uncertain: true with quoteReqID and NO clientOrderId
    const qMissing = await requestTradeZeroLocateQuote(
      { sealed: "s-1", accountId: "2TZ35309", symbol: "abcd", quantity: 500, quoteReqID: "q-miss" },
      { config: CFG, fetchImpl: mockJsonFetch({ ok: true, status: 200, data: { status: "ok" } }) as never },
    );
    expect(qMissing).toEqual({
      ok: false,
      uncertain: true,
      quoteReqID: "q-miss",
      status: 0,
      error: "locate_missing_ack",
    });
    expect("clientOrderId" in qMissing).toBe(false);

    // Accept: true / "true" -> ok
    for (const flag of [true, "true"]) {
      const f = mockJsonFetch({ ok: true, status: 200, data: { locateAcceptSent: flag } });
      const res = await acceptTradeZeroLocateOffer(
        { sealed: "s-1", accountId: "2TZ35309", quoteReqID: "q-1.SU" },
        { config: CFG, fetchImpl: f as never },
      );
      expect(res).toEqual({ ok: true, status: 200, data: { locateAcceptSent: flag } });
    }

    // Accept: false / "false" -> ok: false (not uncertain), with TradeZero message
    for (const flag of [false, "false"]) {
      const f = mockJsonFetch({
        ok: true,
        status: 200,
        data: { locateAcceptSent: flag, reason: "Offer expired" },
      });
      const res = await acceptTradeZeroLocateOffer(
        { sealed: "s-1", accountId: "2TZ35309", quoteReqID: "q-1.SU" },
        { config: CFG, fetchImpl: f as never },
      );
      expect(res).toEqual({
        ok: false,
        retry: false,
        status: 200,
        error: "locate_rejected",
        text: "Offer expired",
      });
    }

    // Accept: missing ack flag -> uncertain: true with quoteReqID and NO clientOrderId
    const aMissing = await acceptTradeZeroLocateOffer(
      { sealed: "s-1", accountId: "2TZ35309", quoteReqID: "q-1.SU" },
      { config: CFG, fetchImpl: mockJsonFetch({ ok: true, status: 200, data: {} }) as never },
    );
    expect(aMissing).toEqual({
      ok: false,
      uncertain: true,
      quoteReqID: "q-1.SU",
      status: 0,
      error: "locate_missing_ack",
    });
    expect("clientOrderId" in aMissing).toBe(false);
  });

  it("maps quote (account) and accept (accountId) through /trade, treats 408/network/uncertain as uncertain without clientOrderId, and sanitizes errors", async () => {
    const qFetch = mockJsonFetch({ ok: true, status: 200, data: { locateQuoteSent: "true" } });
    await requestTradeZeroLocateQuote(
      { sealed: "s-1", accountId: "2TZ35309", symbol: "abcd", quantity: 500, quoteReqID: "q-1" },
      { config: CFG, fetchImpl: qFetch as never },
    );
    expect(JSON.parse(String(qFetch.mock.calls[0]?.[1]?.body))).toEqual({
      action: "locateQuote",
      sealed: "s-1",
      accountId: "2TZ35309",
      quote: { account: "2TZ35309", symbol: "ABCD", quantity: 500, quoteReqID: "q-1" },
    });

    const aFetch = mockJsonFetch({ ok: true, status: 200, data: { locateAcceptSent: "true" } });
    await acceptTradeZeroLocateOffer(
      { sealed: "s-1", accountId: "2TZ35309", quoteReqID: "q-1.SU" },
      { config: CFG, fetchImpl: aFetch as never },
    );
    expect(JSON.parse(String(aFetch.mock.calls[0]?.[1]?.body))).toEqual({
      action: "locateAccept",
      sealed: "s-1",
      accountId: "2TZ35309",
      accept: { accountId: "2TZ35309", quoteReqID: "q-1.SU" },
    });

    // Network drop -> uncertain with quoteReqID, no clientOrderId
    const netDrop = vi.fn(async () => {
      throw new Error("timeout");
    });
    const uAccept = await acceptTradeZeroLocateOffer(
      { sealed: "s-1", accountId: "2TZ35309", quoteReqID: "q-1.SU" },
      { config: CFG, fetchImpl: netDrop as never },
    );
    expect(uAccept).toEqual({
      ok: false,
      uncertain: true,
      quoteReqID: "q-1.SU",
      status: 0,
      error: "relay_unreachable",
    });
    expect("clientOrderId" in uAccept).toBe(false);

    // HTTP 408 -> uncertain with quoteReqID, no clientOrderId
    const u408Quote = await requestTradeZeroLocateQuote(
      { sealed: "s-1", accountId: "2TZ35309", symbol: "ABCD", quantity: 100, quoteReqID: "q-408" },
      { config: CFG, fetchImpl: mockJsonFetch({ status: 408, error: "timeout" }) as never },
    );
    expect(u408Quote).toEqual({
      ok: false,
      uncertain: true,
      quoteReqID: "q-408",
      status: 0,
    });
    expect("clientOrderId" in u408Quote).toBe(false);

    const u408Accept = await acceptTradeZeroLocateOffer(
      { sealed: "s-1", accountId: "2TZ35309", quoteReqID: "q-408.SU" },
      { config: CFG, fetchImpl: mockJsonFetch({}, 408) as never },
    );
    expect(u408Accept).toEqual({
      ok: false,
      uncertain: true,
      quoteReqID: "q-408.SU",
      status: 0,
      error: "relay_http_408",
    });
    expect("clientOrderId" in u408Accept).toBe(false);

    // Relay uncertain reply preserves quoteReqID and rotated seal, omits clientOrderId
    const uFetch = mockJsonFetch({ status: 0, uncertain: true, quoteReqID: "q-1", sealed: "s-rot", accessExpiresAt: 555 });
    const uQuote = await requestTradeZeroLocateQuote(
      { sealed: "s-1", accountId: "2TZ35309", symbol: "ABCD", quantity: 100, quoteReqID: "q-1" },
      { config: CFG, fetchImpl: uFetch as never },
    );
    expect(uQuote).toEqual({
      ok: false,
      uncertain: true,
      quoteReqID: "q-1",
      status: 0,
      sealed: "s-rot",
      accessExpiresAt: 555,
    });
    expect("clientOrderId" in uQuote).toBe(false);

    // Unclosed HTML tag sanitized on trade rejection text too
    const htmlRej = await requestTradeZeroLocateQuote(
      { sealed: "s-1", accountId: "2TZ35309", symbol: "ABCD", quantity: 100, quoteReqID: "q-1" },
      { config: CFG, fetchImpl: mockJsonFetch({ ok: false, status: 400, error: "bad_request", text: "<b>x</b><img src=x onerror=..." }) as never },
    );
    expect(htmlRej).toEqual({
      ok: false,
      retry: false,
      status: 400,
      error: "bad_request",
      text: "x img src=x onerror=...",
    });

    // 429 visible with text
    const r429 = await requestTradeZeroLocateQuote(
      { sealed: "s-1", accountId: "2TZ35309", symbol: "ABCD", quantity: 100, quoteReqID: "q-1" },
      { config: CFG, fetchImpl: mockJsonFetch({ ok: false, status: 429, error: "rate_limited", text: "Daily limit" }) as never },
    );
    expect(r429).toEqual({ ok: false, retry: true, status: 429, error: "rate_limited", text: "Daily limit" });
  });

  it("routes cancelTradeZeroLocateOffer through /trade and enforces locateCancelSent ack flags and uncertain outcomes", async () => {
    // True / "true" -> ok
    for (const flag of [true, "true"]) {
      const f = mockJsonFetch({ ok: true, status: 200, data: { locateCancelSent: flag } });
      const res = await cancelTradeZeroLocateOffer(
        { sealed: "s-1", accountId: "2TZ35309", quoteReqID: "q-cancel-1" },
        { config: CFG, fetchImpl: f as never },
      );
      expect(res).toEqual({ ok: true, status: 200, data: { locateCancelSent: flag } });
      expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body))).toEqual({
        action: "locateCancel",
        sealed: "s-1",
        accountId: "2TZ35309",
        cancel: { accountId: "2TZ35309", quoteReqID: "q-cancel-1" },
      });
    }

    // False / "false" -> ok: false (locate_rejected)
    for (const flag of [false, "false"]) {
      const f = mockJsonFetch({
        ok: true,
        status: 200,
        data: { locateCancelSent: flag, message: "Cancel rejected" },
      });
      const res = await cancelTradeZeroLocateOffer(
        { sealed: "s-1", accountId: "2TZ35309", quoteReqID: "q-cancel-1" },
        { config: CFG, fetchImpl: f as never },
      );
      expect(res).toEqual({
        ok: false,
        retry: false,
        status: 200,
        error: "locate_rejected",
        text: "Cancel rejected",
      });
    }

    // Missing ack flag -> uncertain: true with quoteReqID and NO clientOrderId
    const cMissing = await cancelTradeZeroLocateOffer(
      { sealed: "s-1", accountId: "2TZ35309", quoteReqID: "q-cancel-miss" },
      { config: CFG, fetchImpl: mockJsonFetch({ ok: true, status: 200, data: {} }) as never },
    );
    expect(cMissing).toEqual({
      ok: false,
      uncertain: true,
      quoteReqID: "q-cancel-miss",
      status: 0,
      error: "locate_missing_ack",
    });
    expect("clientOrderId" in cMissing).toBe(false);

    // Network drop -> uncertain with quoteReqID
    const netDrop = vi.fn(async () => {
      throw new Error("timeout");
    });
    const cDrop = await cancelTradeZeroLocateOffer(
      { sealed: "s-1", accountId: "2TZ35309", quoteReqID: "q-cancel-net" },
      { config: CFG, fetchImpl: netDrop as never },
    );
    expect(cDrop).toEqual({
      ok: false,
      uncertain: true,
      quoteReqID: "q-cancel-net",
      status: 0,
      error: "relay_unreachable",
    });
  });
});
