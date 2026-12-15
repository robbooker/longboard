import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { CHAT_OWNER_ENV } from "@/lib/chatOwner";
import { TRADEZERO_RELAY_SHARED_KEY_ENV, TRADEZERO_RELAY_URL_ENV } from "@/lib/tradeZeroConnect";
import type { TradeZeroConnection } from "@/lib/tradeZeroStore";

const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const ADMIN_ID = "22222222-2222-4222-8222-222222222222";
const MEMBER_ID = "33333333-3333-4333-8333-333333333333";
const GEN_1 = "gen-owner-1";

const {
  requireChatUserMock,
  originAllowedMock,
  readConnMock,
  updateConnMock,
  readAccountDetailMock,
  readEtbMock,
  readHistoryMock,
  readInventoryMock,
  requestQuoteMock,
  acceptOfferMock,
  cancelOfferMock,
  logStoreMock,
} = vi.hoisted(() => ({
  requireChatUserMock: vi.fn(),
  originAllowedMock: vi.fn(),
  readConnMock: vi.fn(),
  updateConnMock: vi.fn(),
  readAccountDetailMock: vi.fn(),
  readEtbMock: vi.fn(),
  readHistoryMock: vi.fn(),
  readInventoryMock: vi.fn(),
  requestQuoteMock: vi.fn(),
  acceptOfferMock: vi.fn(),
  cancelOfferMock: vi.fn(),
  logStoreMock: {
    reserveQuote: vi.fn(),
    findQuote: vi.fn(),
    reserveAccept: vi.fn(),
    releaseAccept: vi.fn(),
    reserveCancel: vi.fn(),
    updateLog: vi.fn(),
  },
}));

vi.mock("@/lib/chatAuth", () => ({
  requireChatUser: (...args: unknown[]) => requireChatUserMock(...args),
}));

vi.mock("@/lib/chatAdmin", () => ({
  requestOriginAllowed: (...args: unknown[]) => originAllowedMock(...args),
  createChatAdminClient: () => null,
}));

vi.mock("@/lib/tradeZeroStore", () => ({
  readTradeZeroConnection: (...args: unknown[]) => readConnMock(...args),
  updateTradeZeroConnection: (...args: unknown[]) => updateConnMock(...args),
}));

vi.mock("@/lib/tradeZeroDesk", () => ({
  invalidateTradeZeroDeskCache: vi.fn(),
}));

vi.mock("@/lib/tradeZeroRelay", () => ({
  readTradeZeroAccountDetail: (...args: unknown[]) => readAccountDetailMock(...args),
  readTradeZeroEasyToBorrow: (...args: unknown[]) => readEtbMock(...args),
  readTradeZeroLocateHistory: (...args: unknown[]) => readHistoryMock(...args),
  readTradeZeroLocateInventory: (...args: unknown[]) => readInventoryMock(...args),
  requestTradeZeroLocateQuote: (...args: unknown[]) => requestQuoteMock(...args),
  acceptTradeZeroLocateOffer: (...args: unknown[]) => acceptOfferMock(...args),
  cancelTradeZeroLocateOffer: (...args: unknown[]) => cancelOfferMock(...args),
}));

vi.mock("@/lib/tradeZeroLocateLog", () => ({
  defaultTradeZeroLocateLogStore: logStoreMock,
}));

import { POST as quotePOST } from "@/app/api/trading-desk/tradezero/locates/quote/route";
import { POST as offersPOST } from "@/app/api/trading-desk/tradezero/locates/offers/route";
import { POST as acceptPOST } from "@/app/api/trading-desk/tradezero/locates/accept/route";
import { POST as cancelPOST } from "@/app/api/trading-desk/tradezero/locates/cancel/route";
import { POST as inventoryPOST } from "@/app/api/trading-desk/tradezero/locates/inventory/route";
import { clearLocateHistoryCache } from "@/lib/tradeZeroLocates";

function makeReq(url: string, body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function ownerAuth(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    user: { id: OWNER_ID, email: "rob@example.com", role: "admin" },
    access: { boardroom: true, longboard: true, shortscout: true, shortscoutMember: true, admin: true },
    serverSession: false,
    ...overrides,
  };
}

function adminAuth() {
  return {
    ok: true,
    user: { id: ADMIN_ID, email: "admin@example.com", role: "admin" },
    access: { boardroom: true, longboard: true, shortscout: true, shortscoutMember: true, admin: true },
    serverSession: false,
  };
}

function memberAuth() {
  return {
    ok: true,
    user: { id: MEMBER_ID, email: "member@example.com", role: "user" },
    access: { boardroom: true, longboard: true, shortscout: false, shortscoutMember: false, admin: false },
    serverSession: false,
  };
}

const CONNECTED_LIVE: TradeZeroConnection = {
  userId: OWNER_ID,
  env: "live",
  sealed: "sealed-secret-blob-never-return",
  accessExpiresAt: "2026-12-11T22:00:00.000Z",
  accountId: "2TZ35309",
  status: "connected",
  generation: GEN_1,
  createdAt: "2026-12-11T14:00:00.000Z",
  updatedAt: "2026-12-11T14:00:00.000Z",
};

const prevEnv = {
  owner: process.env[CHAT_OWNER_ENV],
  relayUrl: process.env[TRADEZERO_RELAY_URL_ENV],
  sharedKey: process.env[TRADEZERO_RELAY_SHARED_KEY_ENV],
};

beforeEach(() => {
  vi.clearAllMocks();
  clearLocateHistoryCache();
  process.env[CHAT_OWNER_ENV] = OWNER_ID;
  process.env[TRADEZERO_RELAY_URL_ENV] = "https://relay.example.test";
  process.env[TRADEZERO_RELAY_SHARED_KEY_ENV] = "test-shared-key";
  originAllowedMock.mockReturnValue(true);
  readConnMock.mockResolvedValue(CONNECTED_LIVE);
  updateConnMock.mockResolvedValue("saved");
  readAccountDetailMock.mockResolvedValue({
    ok: true,
    status: 200,
    data: { account: "2TZ35309", accountType: "Live", totalLocateCosts: 17.5 },
  });
  readEtbMock.mockResolvedValue({ ok: true, status: 200, data: { isEasyToBorrow: false } });
  readHistoryMock.mockResolvedValue({
    ok: true,
    status: 200,
    data: [{ quoteReqID: "rbl-abc", locateStatus: 65, locatePrice: 0.035, locateType: 1, quantity: 500 }],
  });
  readInventoryMock.mockResolvedValue({
    ok: true,
    status: 200,
    data: [{ symbol: "ABCD", available: 500, sold: 0, toBeSold: 0, unavailable: 0, locateType: 1 }],
  });
  requestQuoteMock.mockResolvedValue({ ok: true, status: 200, data: { locateQuoteSent: "true" } });
  acceptOfferMock.mockResolvedValue({ ok: true, status: 200, data: { locateAcceptSent: "true" } });
  cancelOfferMock.mockResolvedValue({ ok: true, status: 200, data: { locateCancelSent: "true" } });
  logStoreMock.reserveQuote.mockResolvedValue({ status: "reserved", id: 99 });
  logStoreMock.findQuote.mockResolvedValue({
    status: "found",
    row: {
      id: 99,
      userId: OWNER_ID,
      accountId: "2TZ35309",
      generation: GEN_1,
      action: "quote",
      quoteReqId: "rbl-abc",
      acceptReqId: null,
      symbol: "ABCD",
      quantity: 500,
      shownPrice: null,
      locateType: null,
      resultStatus: "quoted",
      resultText: null,
      httpStatus: 200,
      createdAt: "2026-12-11T15:00:00.000Z",
      updatedAt: "2026-12-11T15:00:00.000Z",
    },
  });
  logStoreMock.reserveAccept.mockResolvedValue({ status: "reserved", id: 100 });
  logStoreMock.releaseAccept.mockResolvedValue("saved");
  logStoreMock.reserveCancel.mockResolvedValue({ status: "reserved", id: 101, repeat: false });
  logStoreMock.updateLog.mockResolvedValue("saved");
});

afterEach(() => {
  process.env[CHAT_OWNER_ENV] = prevEnv.owner;
  process.env[TRADEZERO_RELAY_URL_ENV] = prevEnv.relayUrl;
  process.env[TRADEZERO_RELAY_SHARED_KEY_ENV] = prevEnv.sharedKey;
});

const ROUTE_CASES = [
  {
    name: "quote",
    handler: quotePOST,
    url: "https://chat.robbooker.com/api/trading-desk/tradezero/locates/quote",
    body: { accountId: "2TZ35309", generation: GEN_1, symbol: "ABCD", quantity: 500 },
  },
  {
    name: "offers",
    handler: offersPOST,
    url: "https://chat.robbooker.com/api/trading-desk/tradezero/locates/offers",
    body: { accountId: "2TZ35309", generation: GEN_1, quoteReqId: "rbl-abc", inventory: true },
  },
  {
    name: "accept",
    handler: acceptPOST,
    url: "https://chat.robbooker.com/api/trading-desk/tradezero/locates/accept",
    body: { accountId: "2TZ35309", generation: GEN_1, quoteReqId: "rbl-abc", acceptId: "rbl-abc", shownPrice: 0.035 },
  },
  {
    name: "cancel",
    handler: cancelPOST,
    url: "https://chat.robbooker.com/api/trading-desk/tradezero/locates/cancel",
    body: { accountId: "2TZ35309", generation: GEN_1, quoteReqId: "rbl-abc" },
  },
  {
    name: "inventory",
    handler: inventoryPOST,
    url: "https://chat.robbooker.com/api/trading-desk/tradezero/locates/inventory",
    body: { accountId: "2TZ35309", generation: GEN_1 },
  },
] as const;

describe("app/api/trading-desk/tradezero/locates/* auth, origin, seal persistence, and owner-and-admin gate", () => {
  it("refuses cross-origin (403), signed-out (401), admin API token (403), member (403), API token (403), and agent token (403) on all five routes with zero relay calls", async () => {
    for (const rc of ROUTE_CASES) {
      originAllowedMock.mockReturnValueOnce(false);
      const rOrigin = await rc.handler(makeReq(rc.url, rc.body));
      expect(rOrigin.status, `${rc.name} origin`).toBe(403);
      expect(rOrigin.headers.get("cache-control")).toBe("private, no-store");

      requireChatUserMock.mockResolvedValueOnce({ ok: false, status: 401, error: "unauthorized" });
      const rSignedOut = await rc.handler(makeReq(rc.url, rc.body));
      expect(rSignedOut.status, `${rc.name} signed-out`).toBe(401);

      // Rob 12-14: admins may use locates on their own signed-in browser, never through an API token.
      requireChatUserMock.mockResolvedValueOnce({ ...adminAuth(), apiToken: true });
      const rAdmin = await rc.handler(makeReq(rc.url, rc.body));
      expect(rAdmin.status, `${rc.name} admin API token`).toBe(403);

      requireChatUserMock.mockResolvedValueOnce(memberAuth());
      const rMember = await rc.handler(makeReq(rc.url, rc.body));
      expect(rMember.status, `${rc.name} member`).toBe(403);

      requireChatUserMock.mockResolvedValueOnce(ownerAuth({ apiToken: true }));
      const rApiToken = await rc.handler(makeReq(rc.url, rc.body));
      expect(rApiToken.status, `${rc.name} apiToken`).toBe(403);

      requireChatUserMock.mockResolvedValueOnce(ownerAuth({ agent: { id: "agent-1", name: "Bot" } }));
      const rAgent = await rc.handler(makeReq(rc.url, rc.body));
      expect(rAgent.status, `${rc.name} agent`).toBe(403);
    }

    expect(readAccountDetailMock).not.toHaveBeenCalled();
    expect(readEtbMock).not.toHaveBeenCalled();
    expect(readHistoryMock).not.toHaveBeenCalled();
    expect(readInventoryMock).not.toHaveBeenCalled();
    expect(requestQuoteMock).not.toHaveBeenCalled();
    expect(acceptOfferMock).not.toHaveBeenCalled();
    expect(cancelOfferMock).not.toHaveBeenCalled();
  });

  it("allows owner browser sign-in on all four routes, persists rotated seals on every route (including errors), and never leaks sealed blobs", async () => {
    requireChatUserMock.mockResolvedValue(ownerAuth());

    // 1. quote (error path persists rotated seal too)
    requestQuoteMock.mockResolvedValueOnce({
      ok: false,
      retry: false,
      status: 400,
      error: "bad_request",
      text: "Not shortable",
      sealed: "sealed-quote-err-rot",
      accessExpiresAt: 111111,
    });
    const rQuoteErr = await quotePOST(makeReq(ROUTE_CASES[0].url, ROUTE_CASES[0].body));
    expect(rQuoteErr.status).toBe(400);
    const quoteErrBody = await rQuoteErr.json();
    expect(quoteErrBody).toMatchObject({ ok: false, outcome: "rejected", message: "Not shortable" });
    expect(JSON.stringify(quoteErrBody)).not.toContain("sealed-");
    expect(updateConnMock).toHaveBeenCalledWith(
      OWNER_ID,
      GEN_1,
      expect.objectContaining({ sealed: "sealed-quote-err-rot", expectSealed: CONNECTED_LIVE.sealed }),
    );

    // 2. offers (error path 429 persists rotated seal)
    updateConnMock.mockClear();
    readHistoryMock.mockResolvedValueOnce({
      ok: false,
      reconnect: false,
      retry: true,
      rateLimited: true,
      status: 429,
      error: "rate_limited",
      sealed: "sealed-offers-429-rot",
      accessExpiresAt: 222222,
    });
    const rOffersErr = await offersPOST(makeReq(ROUTE_CASES[1].url, ROUTE_CASES[1].body));
    expect(rOffersErr.status).toBe(429);
    expect(updateConnMock).toHaveBeenCalledWith(
      OWNER_ID,
      GEN_1,
      expect.objectContaining({ sealed: "sealed-offers-429-rot", expectSealed: CONNECTED_LIVE.sealed }),
    );

    // 3. accept (error path 400 persists rotated seal, and happy path succeeds)
    updateConnMock.mockClear();
    clearLocateHistoryCache();
    readHistoryMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: [{ quoteReqID: "rbl-abc", locateStatus: 65, locatePrice: 0.035, locateType: 1, quantity: 500 }],
    });
    acceptOfferMock.mockResolvedValueOnce({
      ok: false,
      retry: false,
      status: 400,
      error: "bad_request",
      text: "Insufficient buying power",
      sealed: "sealed-accept-err-rot",
      accessExpiresAt: 333333,
    });
    const rAcceptErr = await acceptPOST(makeReq(ROUTE_CASES[2].url, ROUTE_CASES[2].body));
    expect(rAcceptErr.status).toBe(400);
    const acceptErrBody = await rAcceptErr.json();
    expect(acceptErrBody).toMatchObject({ ok: false, outcome: "rejected", message: "Insufficient buying power" });
    expect(JSON.stringify(acceptErrBody)).not.toContain("sealed-");
    expect(updateConnMock).toHaveBeenCalledWith(
      OWNER_ID,
      GEN_1,
      expect.objectContaining({ sealed: "sealed-accept-err-rot", expectSealed: CONNECTED_LIVE.sealed }),
    );

    // 4. inventory (persists rotated seal AND still returns inventory with totalLocateCosts: null on account-detail reconnect)
    updateConnMock.mockClear();
    readInventoryMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: [{ symbol: "ABCD", available: 500, sold: 0, toBeSold: 0, unavailable: 0, locateType: 1 }],
      sealed: "sealed-inv-rot",
      accessExpiresAt: 444444,
    });
    readAccountDetailMock.mockResolvedValueOnce({
      ok: false,
      reconnect: true,
      status: 401,
    });
    const rInv = await inventoryPOST(makeReq(ROUTE_CASES[4].url, ROUTE_CASES[4].body));
    expect(rInv.status).toBe(200);
    const invBody = await rInv.json();
    expect(invBody).toEqual({
      ok: true,
      totalLocateCosts: null,
      inventory: [
        {
          symbol: "ABCD",
          available: 500,
          sold: 0,
          toBeSold: 0,
          unavailable: 0,
          locateType: "Locate",
          rawLocateType: 1,
        },
      ],
    });
    expect(JSON.stringify(invBody)).not.toContain("sealed-");
    expect(updateConnMock).toHaveBeenCalledWith(
      OWNER_ID,
      GEN_1,
      expect.objectContaining({ sealed: "sealed-inv-rot", expectSealed: CONNECTED_LIVE.sealed }),
    );
  });

  it("handles cancel route bad ids, error seal persistence, reconnect, and admin browser access", async () => {
    requireChatUserMock.mockResolvedValue(adminAuth());
    readConnMock.mockResolvedValue({ ...CONNECTED_LIVE, userId: ADMIN_ID });
    logStoreMock.findQuote.mockResolvedValue({
      status: "found",
      row: {
        id: 99,
        userId: ADMIN_ID,
        accountId: "2TZ35309",
        generation: GEN_1,
        action: "quote",
        quoteReqId: "rbl-abc",
        acceptReqId: null,
        symbol: "ABCD",
        quantity: 500,
        shownPrice: null,
        locateType: null,
        resultStatus: "quoted",
        resultText: null,
        httpStatus: 200,
        createdAt: "2026-12-11T15:00:00.000Z",
        updatedAt: "2026-12-11T15:00:00.000Z",
      },
    });

    // Bad quoteReqIds -> 400 invalid_quote_req_id, 0 relay calls
    for (const badId of ["", "../bad", "rbl/1", "rbl-abc.SU", "a".repeat(41), 123]) {
      const rBad = await cancelPOST(
        makeReq(ROUTE_CASES[3].url, { accountId: "2TZ35309", generation: GEN_1, quoteReqId: badId }),
      );
      expect(rBad.status, `bad quoteReqId ${String(badId)}`).toBe(400);
      expect(await rBad.json()).toMatchObject({ ok: false, error: "invalid_quote_req_id" });
    }
    expect(cancelOfferMock).not.toHaveBeenCalled();

    // Error path persists rotated seal and never leaks sealed blob
    updateConnMock.mockClear();
    cancelOfferMock.mockResolvedValueOnce({
      ok: false,
      retry: false,
      status: 400,
      error: "bad_request",
      text: "Cancel failed",
      sealed: "sealed-cancel-err-rot",
      accessExpiresAt: 555555,
    });
    const rErr = await cancelPOST(makeReq(ROUTE_CASES[3].url, ROUTE_CASES[3].body));
    expect(rErr.status).toBe(400);
    const errBody = await rErr.json();
    expect(errBody).toMatchObject({
      ok: false,
      outcome: "rejected",
      canAccept: true,
      message: "Could not decline. You can still accept, or the offer expires by itself in 30 seconds.",
    });
    expect(JSON.stringify(errBody)).not.toContain("sealed-");
    expect(updateConnMock).toHaveBeenCalledWith(
      ADMIN_ID,
      GEN_1,
      expect.objectContaining({ sealed: "sealed-cancel-err-rot", expectSealed: CONNECTED_LIVE.sealed }),
    );

    // Reconnect path returns 401 with reconnect: true
    updateConnMock.mockClear();
    cancelOfferMock.mockResolvedValueOnce({
      ok: false,
      reconnect: true,
      status: 401,
    });
    const rReconn = await cancelPOST(makeReq(ROUTE_CASES[3].url, ROUTE_CASES[3].body));
    expect(rReconn.status).toBe(401);
    expect(await rReconn.json()).toMatchObject({
      ok: false,
      reconnect: true,
      error: "reconnect_required",
      canAccept: true,
      message: "Could not decline. The offer expires by itself in 30 seconds.",
    });
    expect(updateConnMock).toHaveBeenCalledWith(
      ADMIN_ID,
      GEN_1,
      expect.objectContaining({ status: "reconnect" }),
    );
  });
});
