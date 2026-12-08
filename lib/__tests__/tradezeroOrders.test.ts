import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { auth, tradeRelayMock, connStore, orderLogRows } = vi.hoisted(() => ({
  auth: vi.fn(),
  tradeRelayMock: vi.fn(),
  connStore: {
    rows: new Map<string, Record<string, unknown>>(),
    updates: [] as Array<Record<string, unknown>>,
  },
  orderLogRows: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/lib/chatAuth", () => ({ requireChatUser: auth }));
vi.mock("@/lib/tradeZeroRelay", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/tradeZeroRelay")>();
  return {
    ...actual,
    tradeTradeZeroRelay: tradeRelayMock,
  };
});
vi.mock("@/lib/tradeZeroStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/tradeZeroStore")>();
  return {
    ...actual,
    readTradeZeroConnection: async (userId: string) => connStore.rows.get(userId) ?? null,
    updateTradeZeroConnection: async (userId: string, generation: string, patch: Record<string, unknown>) => {
      connStore.updates.push({ userId, generation, ...patch });
      const prev = connStore.rows.get(userId);
      if (!prev || prev.generation !== generation) return "stale" as const;
      if (patch.expectSealed !== undefined && prev.sealed !== patch.expectSealed) return "stale" as const;
      connStore.rows.set(userId, {
        ...prev,
        ...(patch.sealed !== undefined ? { sealed: patch.sealed } : {}),
        ...(patch.accountId !== undefined ? { accountId: patch.accountId } : {}),
        ...(patch.status !== undefined ? { status: patch.status } : {}),
      });
      return "saved" as const;
    },
  };
});
vi.mock("@/lib/tradeZeroOrderLog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/tradeZeroOrderLog")>();
  return {
    ...actual,
    writeTradeZeroOrderLog: vi.fn(async (entry: Record<string, unknown>) => {
      orderLogRows.push(entry);
      return "saved" as const;
    }),
  };
});

import { POST as orderPOST } from "@/app/api/trading-desk/tradezero/order/route";
import { GET as orderGET, DELETE as orderDELETE } from "@/app/api/trading-desk/tradezero/order/[clientOrderId]/route";
import { POST as cancelAllPOST } from "@/app/api/trading-desk/tradezero/orders/cancel-all/route";
import { GET as routesGET } from "@/app/api/trading-desk/tradezero/routes/route";
import { CHAT_OWNER_ENV } from "@/lib/chatOwner";
import {
  TRADEZERO_RELAY_SHARED_KEY_ENV,
  TRADEZERO_RELAY_URL_ENV,
  canTradeTradeZero,
} from "@/lib/tradeZeroConnect";
import {
  invalidateTradeZeroDeskCache,
  recordTradeZeroSymbolPrice,
} from "@/lib/tradeZeroDesk";
import {
  TRADEZERO_CLIENT_ORDER_ID_RE,
  TRADEZERO_MAX_ORDER_SHARES_ENV,
  TRADEZERO_MAX_ORDER_VALUE_ENV,
  canCancelOrderStatus,
  checkTradeZeroOrderLimits,
  formatOrderOutcomeMessage,
  formatOrderReviewSentence,
  generateClientOrderId,
  parseTradeZeroRoutes,
  pickDefaultTradeZeroRoute,
  readTradeZeroOrderLimits,
  traderActionToFields,
  validateTradeZeroOrder,
} from "@/lib/tradeZeroOrders";
import { validatePlaceOrder as relayValidatePlaceOrder } from "../../relay/tradezero/orders.mjs";

const ROB = "77a2d10f-0000-4000-8000-0000000000aa";
const OTHER = "6ad10d99-0000-4000-8000-0000000000bb";
const GEN_1 = "11111111-1111-4111-8111-111111111111";
const SHARED_KEY = "test-relay-shared-key";
const RELAY_URL = "https://relay.example.test";

const rob = {
  ok: true as const,
  user: { id: ROB, email: "rob@example.test", role: "admin" as const },
  access: { longboard: true, boardroom: true, shortscout: false, admin: true },
  serverSession: false,
};

function seedConnection(overrides: Record<string, unknown> = {}) {
  connStore.rows.set(ROB, {
    userId: ROB,
    env: "paper",
    sealed: "v1.initial.sealed.blob",
    accessExpiresAt: null,
    accountId: "PAPER-1",
    status: "connected",
    generation: GEN_1,
    createdAt: "2026-12-08T00:00:00Z",
    updatedAt: "2026-12-08T00:00:00Z",
    ...overrides,
  });
}

function makeOrder(overrides: Record<string, unknown> = {}) {
  return {
    securityType: "Stock" as const,
    symbol: "AAPL",
    side: "Buy" as const,
    openClose: "Open" as const,
    orderType: "Limit" as const,
    orderQuantity: 100,
    timeInForce: "Day" as const,
    limitPrice: 185.5,
    clientOrderId: "rb-order0000000000000000000001",
    route: "PAPER",
    ...overrides,
  };
}

function sameOriginReq(url: string, init: { method: string; body?: string }) {
  return new NextRequest(url, {
    ...init,
    headers: {
      "content-type": "application/json",
      host: "chat.robbooker.com",
      origin: "https://chat.robbooker.com",
    },
  });
}

beforeEach(() => {
  vi.stubEnv(CHAT_OWNER_ENV, ROB);
  vi.stubEnv(TRADEZERO_RELAY_URL_ENV, RELAY_URL);
  vi.stubEnv(TRADEZERO_RELAY_SHARED_KEY_ENV, SHARED_KEY);
  auth.mockResolvedValue(rob);
  tradeRelayMock.mockReset();
  connStore.rows.clear();
  connStore.updates = [];
  orderLogRows.length = 0;
  invalidateTradeZeroDeskCache();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  auth.mockReset();
  invalidateTradeZeroDeskCache();
});

describe("#613 order rules table & client/server/relay agreement", () => {
  const agreementCases: Array<[string, Record<string, unknown>, boolean]> = [
    ["valid limit >= $1", makeOrder(), true],
    ["valid limit < $1 with 4 decimals", makeOrder({ limitPrice: 0.7425 }), true],
    ["valid limit $1.00", makeOrder({ limitPrice: 1 }), true],
    ["valid market day", makeOrder({ orderType: "Market", limitPrice: undefined }), true],
    ["valid market AtTheOpening", makeOrder({ orderType: "Market", limitPrice: undefined, timeInForce: "AtTheOpening" }), true],
    ["valid limit Day_Plus", makeOrder({ timeInForce: "Day_Plus" }), true],
    ["valid limit GoodTillCancel", makeOrder({ timeInForce: "GoodTillCancel" }), true],
    ["valid limit GTC_Plus", makeOrder({ timeInForce: "GTC_Plus" }), true],
    ["valid limit AtTheOpening", makeOrder({ timeInForce: "AtTheOpening" }), true],
    ["valid limit ImmediateOrCancel", makeOrder({ timeInForce: "ImmediateOrCancel" }), true],
    ["valid limit FillOrKill", makeOrder({ timeInForce: "FillOrKill" }), true],
    ["valid stop Day", makeOrder({ orderType: "Stop", limitPrice: undefined, stopPrice: 180.25 }), true],
    ["valid stop GoodTillCancel", makeOrder({ orderType: "Stop", limitPrice: undefined, stopPrice: 0.4525, timeInForce: "GoodTillCancel" }), true],
    ["valid buy stop-limit limit >= stop", makeOrder({ orderType: "StopLimit", side: "Buy", stopPrice: 12.4, limitPrice: 12.55 }), true],
    ["valid buy stop-limit limit === stop", makeOrder({ orderType: "StopLimit", side: "Buy", stopPrice: 12.4, limitPrice: 12.4 }), true],
    ["valid sell stop-limit limit <= stop", makeOrder({ orderType: "StopLimit", side: "Sell", openClose: "Close", stopPrice: 12.4, limitPrice: 12.2 }), true],
    ["valid short stop-limit limit === stop", makeOrder({ orderType: "StopLimit", side: "Sell", openClose: "Open", stopPrice: 12.4, limitPrice: 12.4 }), true],
    ["valid lowercase symbol with dot", makeOrder({ symbol: " brk.b " }), true],
    ["valid qty 1", makeOrder({ orderQuantity: 1 }), true],
    ["valid qty 1,000,000", makeOrder({ orderQuantity: 1_000_000 }), true],
    ["invalid unknown field", makeOrder({ foo: "bar" }), false],
    ["invalid securityType Option", makeOrder({ securityType: "Option" }), false],
    ["invalid orderType Range", makeOrder({ orderType: "Range" }), false],
    ["invalid TIF GoodTillCrossing", makeOrder({ timeInForce: "GoodTillCrossing" }), false],
    ["invalid side Short", makeOrder({ side: "Short" }), false],
    ["invalid openClose Neither", makeOrder({ openClose: "Neither" }), false],
    ["invalid symbol empty", makeOrder({ symbol: "" }), false],
    ["invalid symbol > 12 chars", makeOrder({ symbol: "ABCDEFGHIJKLM" }), false],
    ["invalid symbol slash", makeOrder({ symbol: "AA/PL" }), false],
    ["invalid qty 0", makeOrder({ orderQuantity: 0 }), false],
    ["invalid qty 1,000,001", makeOrder({ orderQuantity: 1_000_001 }), false],
    ["invalid qty fractional", makeOrder({ orderQuantity: 10.5 }), false],
    ["invalid qty string", makeOrder({ orderQuantity: "100" }), false],
    ["invalid limitPrice 3 decimals >= $1", makeOrder({ limitPrice: 185.555 }), false],
    ["invalid limitPrice 5 decimals < $1", makeOrder({ limitPrice: 0.12345 }), false],
    ["invalid limitPrice 0", makeOrder({ limitPrice: 0 }), false],
    ["invalid limitPrice negative", makeOrder({ limitPrice: -10 }), false],
    ["invalid market with limitPrice", makeOrder({ orderType: "Market", limitPrice: 10 }), false],
    ["invalid stop with limitPrice", makeOrder({ orderType: "Stop", limitPrice: 10, stopPrice: 10 }), false],
    ["invalid limit with stopPrice", makeOrder({ stopPrice: 10 }), false],
    ["invalid Market + GoodTillCancel", makeOrder({ orderType: "Market", limitPrice: undefined, timeInForce: "GoodTillCancel" }), false],
    ["invalid Market + GTC_Plus", makeOrder({ orderType: "Market", limitPrice: undefined, timeInForce: "GTC_Plus" }), false],
    ["invalid Market + Day_Plus", makeOrder({ orderType: "Market", limitPrice: undefined, timeInForce: "Day_Plus" }), false],
    ["invalid Stop + Day_Plus", makeOrder({ orderType: "Stop", limitPrice: undefined, stopPrice: 10, timeInForce: "Day_Plus" }), false],
    ["invalid Stop + GTC_Plus", makeOrder({ orderType: "Stop", limitPrice: undefined, stopPrice: 10, timeInForce: "GTC_Plus" }), false],
    ["invalid Stop + AtTheOpening", makeOrder({ orderType: "Stop", limitPrice: undefined, stopPrice: 10, timeInForce: "AtTheOpening" }), false],
    ["invalid StopLimit + AtTheOpening", makeOrder({ orderType: "StopLimit", stopPrice: 10, limitPrice: 10.5, timeInForce: "AtTheOpening" }), false],
    ["invalid Buy StopLimit limit < stop", makeOrder({ orderType: "StopLimit", side: "Buy", stopPrice: 10.5, limitPrice: 10.25 }), false],
    ["invalid Sell StopLimit limit > stop", makeOrder({ orderType: "StopLimit", side: "Sell", stopPrice: 10.5, limitPrice: 10.75 }), false],
    ["invalid clientOrderId > 32", makeOrder({ clientOrderId: `rb-${"a".repeat(30)}` }), false],
    ["invalid clientOrderId underscore", makeOrder({ clientOrderId: "rb_bad" }), false],
    ["invalid empty route", makeOrder({ route: "" }), false],
  ];

  it("chat validator (TS) and relay validator (JS) agree on every case in the table", () => {
    for (const [label, input, expectedOk] of agreementCases) {
      const chatRes = validateTradeZeroOrder(input);
      const relayRes = relayValidatePlaceOrder(input);
      expect(chatRes.ok, `chat: ${label}`).toBe(expectedOk);
      expect(relayRes.ok, `relay: ${label}`).toBe(expectedOk);
      if (chatRes.ok && relayRes.ok) {
        expect(chatRes.order, `normalized agreement: ${label}`).toEqual(relayRes.order);
      }
    }
  });

  it("maps Buy/Sell/Short/Cover, enforces route capabilities, filters routes, picks defaults, and checks cancellable statuses", () => {
    expect(traderActionToFields("Buy")).toEqual({ side: "Buy", openClose: "Open" });
    expect(traderActionToFields("Sell")).toEqual({ side: "Sell", openClose: "Close" });
    expect(traderActionToFields("Short")).toEqual({ side: "Sell", openClose: "Open" });
    expect(traderActionToFields("Cover")).toEqual({ side: "Buy", openClose: "Close" });

    const id = generateClientOrderId();
    expect(id.startsWith("rb-")).toBe(true);
    expect(id.length).toBeLessThanOrEqual(32);
    expect(TRADEZERO_CLIENT_ORDER_ID_RE.test(id)).toBe(true);

    // Parse routes: strips Range and GoodTillCrossing, strips non-Stock routes
    const parsedRoutes = parseTradeZeroRoutes({
      routes: [
        {
          routeName: "PAPER",
          orderTypes: ["Market", "Limit", "Stop", "StopLimit", "Range"],
          securityTypes: ["Stock"],
          timesInForce: ["Day", "GoodTillCancel", "GoodTillCrossing"],
        },
        {
          routeName: "OPTS",
          orderTypes: ["Limit"],
          securityTypes: ["Option"],
          timesInForce: ["Day"],
        },
        {
          routeName: "SMART",
          orderTypes: ["Market", "Limit", "Stop", "StopLimit"],
          securityTypes: ["Stock"],
          timesInForce: ["Day", "Day_Plus", "GoodTillCancel", "GTC_Plus", "ImmediateOrCancel"],
        },
      ],
    });
    expect(parsedRoutes).toHaveLength(2);
    expect(parsedRoutes[0].orderTypes).not.toContain("Range");
    expect(parsedRoutes[0].timesInForce).not.toContain("GoodTillCrossing");

    expect(pickDefaultTradeZeroRoute(parsedRoutes, "paper", "Limit")).toBe("PAPER");
    expect(pickDefaultTradeZeroRoute(parsedRoutes, "live", "Limit")).toBe("SMART");

    // Route capability check blocks Day_Plus on PAPER
    const onPaper = validateTradeZeroOrder(makeOrder({ route: "PAPER", timeInForce: "Day_Plus" }), {
      routeInfo: parsedRoutes[0],
    });
    expect(onPaper.ok).toBe(false);

    // Cancellable statuses
    expect(canCancelOrderStatus("New")).toBe(true);
    expect(canCancelOrderStatus("PendingNew")).toBe(true);
    expect(canCancelOrderStatus("PartiallyFilled")).toBe(true);
    expect(canCancelOrderStatus("Working")).toBe(true);
    expect(canCancelOrderStatus("Rejected")).toBe(false);
    expect(canCancelOrderStatus("Filled")).toBe(false);
    expect(canCancelOrderStatus("Canceled")).toBe(false);
    expect(canCancelOrderStatus("Expired")).toBe(false);
    expect(canCancelOrderStatus("DoneForDay")).toBe(false);
    expect(canCancelOrderStatus("PendingCancel")).toBe(false);
  });
});

describe("#613 review sentence wording and outcome messages", () => {
  it("formats clear plain-English review sentences for every order type, action, TIF, and env", () => {
    const limitOrder = validateTradeZeroOrder(makeOrder({ route: "SMART", limitPrice: 185.5 }));
    expect(limitOrder.ok).toBe(true);
    if (limitOrder.ok) {
      expect(formatOrderReviewSentence(limitOrder.order, "paper")).toBe(
        "Buy 100 AAPL at a limit of $185.50, good for the day, route SMART, paper account",
      );
    }

    const marketOrder = validateTradeZeroOrder(
      makeOrder({ side: "Sell", openClose: "Close", orderType: "Market", limitPrice: undefined, orderQuantity: 250, route: "PAPER" }),
    );
    expect(marketOrder.ok).toBe(true);
    if (marketOrder.ok) {
      expect(formatOrderReviewSentence(marketOrder.order, "paper")).toBe(
        "Sell 250 AAPL at market, good for the day, route PAPER, paper account",
      );
    }

    const stopOrder = validateTradeZeroOrder(
      makeOrder({
        side: "Sell",
        openClose: "Open",
        symbol: "NVDA",
        orderType: "Stop",
        limitPrice: undefined,
        stopPrice: 120,
        orderQuantity: 1000,
        timeInForce: "GoodTillCancel",
        route: "SMART",
      }),
    );
    expect(stopOrder.ok).toBe(true);
    if (stopOrder.ok) {
      expect(formatOrderReviewSentence(stopOrder.order, "live")).toBe(
        "Short 1,000 NVDA at a stop of $120.00, good till canceled, route SMART, live account",
      );
    }

    const stopLimitOrder = validateTradeZeroOrder(
      makeOrder({
        side: "Buy",
        openClose: "Close",
        symbol: "PENN",
        orderType: "StopLimit",
        stopPrice: 0.75,
        limitPrice: 0.7825,
        orderQuantity: 500,
        timeInForce: "Day_Plus",
        route: "ARCA",
      }),
    );
    expect(stopLimitOrder.ok).toBe(true);
    if (stopLimitOrder.ok) {
      expect(formatOrderReviewSentence(stopLimitOrder.order, "live")).toBe(
        "Cover 500 PENN at a stop of $0.7500 and a limit of $0.7825, good for the day plus extended hours, route ARCA, live account",
      );
    }

    expect(
      formatOrderOutcomeMessage({
        clientOrderId: "TZ-9",
        orderStatus: "Rejected",
        text: "R23: Insufficient buying power",
        orderQuantity: 100,
        leavesQuantity: 0,
        executed: 0,
        canceledQuantity: 0,
        limitPrice: 185.5,
        priceStop: null,
        priceAvg: null,
        orderType: "Limit",
        side: "Buy",
        openClose: "Open",
        route: "PAPER",
        symbol: "AAPL",
        timeInForce: "Day",
        startTime: null,
        lastUpdated: null,
      }),
    ).toEqual({ kind: "rejected", headline: "Rejected: R23: Insufficient buying power" });
  });
});

describe("#613 chat trading routes (gate, limits, log rows, seal rotation, uncertain -> lookup)", () => {
  it("gates all trading routes with canTradeTradeZero (404 for non-owners, 403 for bad origin)", async () => {
    expect(canTradeTradeZero(rob, { [CHAT_OWNER_ENV]: ROB })).toBe(true);
    expect(canTradeTradeZero({ ...rob, user: { id: OTHER } }, { [CHAT_OWNER_ENV]: ROB })).toBe(false);

    auth.mockResolvedValue({ ...rob, user: { ...rob.user, id: OTHER } });
    expect((await routesGET(new NextRequest("https://chat.robbooker.com/api/trading-desk/tradezero/routes"))).status).toBe(404);
    expect(
      (await orderPOST(sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order", { method: "POST", body: "{}" }))).status,
    ).toBe(404);
    expect(
      (await orderGET(new NextRequest("https://chat.robbooker.com/api/trading-desk/tradezero/order/rb-1"), { params: Promise.resolve({ clientOrderId: "rb-1" }) })).status,
    ).toBe(404);
    expect(
      (await orderDELETE(sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order/rb-1", { method: "DELETE" }), { params: Promise.resolve({ clientOrderId: "rb-1" }) })).status,
    ).toBe(404);
    expect(
      (await cancelAllPOST(sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/orders/cancel-all", { method: "POST", body: "{}" }))).status,
    ).toBe(404);

    // Cross-origin POST is rejected with 403
    auth.mockResolvedValue(rob);
    const crossOrigin = await orderPOST(
      new NextRequest("https://chat.robbooker.com/api/trading-desk/tradezero/order", {
        method: "POST",
        headers: { host: "chat.robbooker.com", origin: "https://evil.example.test" },
        body: "{}",
      }),
    );
    expect(crossOrigin.status).toBe(403);
    expect(tradeRelayMock).not.toHaveBeenCalled();
  });

  it("enforces share & dollar limits (including Market order with known price), refuses before relay, and writes an audit log row", async () => {
    seedConnection();
    vi.stubEnv(TRADEZERO_MAX_ORDER_SHARES_ENV, "500");
    vi.stubEnv(TRADEZERO_MAX_ORDER_VALUE_ENV, "10000");
    expect(readTradeZeroOrderLimits()).toEqual({ maxShares: 500, maxValue: 10_000 });

    // Over share limit -> refused 400, 0 relay calls, log row written
    const overShares = await orderPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order", {
        method: "POST",
        body: JSON.stringify({ order: makeOrder({ orderQuantity: 501, limitPrice: 5 }) }),
      }),
    );
    expect(overShares.status).toBe(400);
    const overSharesBody = await overShares.json();
    expect(overSharesBody.error).toBe("max_shares_exceeded");
    expect(tradeRelayMock).not.toHaveBeenCalled();
    expect(orderLogRows).toHaveLength(1);
    expect(orderLogRows[0]).toMatchObject({ action: "place", resultStatus: "refused", httpStatus: 400, quantity: 501 });

    // Over dollar value limit on Limit order -> refused 400
    const overValue = await orderPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order", {
        method: "POST",
        body: JSON.stringify({ order: makeOrder({ orderQuantity: 100, limitPrice: 150 }) }),
      }),
    );
    expect(overValue.status).toBe(400);
    expect((await overValue.json()).error).toBe("max_value_exceeded");
    expect(tradeRelayMock).not.toHaveBeenCalled();

    // Market order with known symbol price exceeding max value -> refused 400
    recordTradeZeroSymbolPrice({ userId: ROB, generation: GEN_1, accountId: "PAPER-1" }, "AAPL", 200);
    const overMarketValue = await orderPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order", {
        method: "POST",
        body: JSON.stringify({
          order: makeOrder({ orderType: "Market", limitPrice: undefined, orderQuantity: 60 }),
        }),
      }),
    );
    expect(overMarketValue.status).toBe(400);
    expect((await overMarketValue.json()).error).toBe("max_value_exceeded");

    // Market order on unknown symbol (price unknown) passes dollar check when shares <= maxShares
    const checkUnknown = checkTradeZeroOrderLimits(
      validateTradeZeroOrder(makeOrder({ symbol: "NEWCO", orderType: "Market", limitPrice: undefined, orderQuantity: 400 })).ok
        ? (validateTradeZeroOrder(makeOrder({ symbol: "NEWCO", orderType: "Market", limitPrice: undefined, orderQuantity: 400 })) as { ok: true; order: never }).order
        : (null as never),
      { maxShares: 500, maxValue: 10_000 },
      null,
    );
    expect(checkUnknown).toEqual({ ok: true });
  });

  it("places an order, persists rotated sealed, uses TradeZero's rewritten clientOrderId, and writes a secret-free log row", async () => {
    seedConnection();
    tradeRelayMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      sealed: "v1.rotated.after.place",
      accessExpiresAt: 1_750_000_900_000,
      data: {
        clientOrderId: "TZ-REWRITTEN-999",
        orderStatus: "Rejected",
        text: "R23: Buying power exceeded",
        symbol: "AAPL",
        orderQuantity: 100,
        limitPrice: 185.5,
      },
    });

    const res = await orderPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order", {
        method: "POST",
        body: JSON.stringify({ accountId: "PAPER-1", order: makeOrder() }),
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.clientOrderId).toBe("TZ-REWRITTEN-999");
    expect(body.outcome).toEqual({ kind: "rejected", headline: "Rejected: R23: Buying power exceeded" });

    // Compare-and-set seal update persisted
    expect(connStore.rows.get(ROB)?.sealed).toBe("v1.rotated.after.place");
    expect(connStore.updates[0]).toMatchObject({ expectSealed: "v1.initial.sealed.blob", sealed: "v1.rotated.after.place" });

    // Audit log written with rewritten clientOrderId and NO sealed blobs/tokens
    expect(orderLogRows).toHaveLength(1);
    expect(orderLogRows[0]).toMatchObject({
      action: "place",
      clientOrderId: "TZ-REWRITTEN-999",
      resultStatus: "Rejected",
      resultText: "R23: Buying power exceeded",
      httpStatus: 200,
    });
    expect(JSON.stringify(orderLogRows[0])).not.toContain("v1.rotated.after.place");
    expect(JSON.stringify(orderLogRows[0])).not.toContain("v1.initial.sealed.blob");
  });

  it("uncertain place outcome -> never resends place, looks up via getOrder (working & not-placed cases)", async () => {
    vi.useFakeTimers();
    seedConnection();

    // Case 1: place -> uncertain, getOrder #1 -> 404, getOrder #2 -> 200 New ("Order is working")
    tradeRelayMock
      .mockResolvedValueOnce({
        ok: false,
        uncertain: true,
        status: 0,
        clientOrderId: "rb-uncertain-1",
      })
      .mockResolvedValueOnce({ ok: true, status: 404, data: null })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { clientOrderId: "TZ-CONFIRMED-1", orderStatus: "New", symbol: "AAPL", orderQuantity: 100 },
      });

    const p1 = orderPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order", {
        method: "POST",
        body: JSON.stringify({ order: makeOrder({ clientOrderId: "rb-uncertain-1" }) }),
      }),
    );
    await vi.runAllTimersAsync();
    const r1 = await p1;
    expect(r1.status).toBe(200);
    const b1 = await r1.json();
    expect(b1.ok).toBe(true);
    expect(b1.resolvedFromUncertain).toBe(true);
    expect(b1.clientOrderId).toBe("TZ-CONFIRMED-1");
    expect(b1.outcome.headline).toBe("Order is working");

    const actions1 = tradeRelayMock.mock.calls.map((c) => c[0].action);
    expect(actions1).toEqual(["place", "getOrder", "getOrder"]);

    // Case 2: place -> uncertain, getOrder x3 -> 404 -> "Order wasn't placed"
    tradeRelayMock.mockReset();
    tradeRelayMock
      .mockResolvedValueOnce({ ok: false, uncertain: true, status: 0, clientOrderId: "rb-uncertain-2" })
      .mockResolvedValueOnce({ ok: true, status: 404, data: null })
      .mockResolvedValueOnce({ ok: true, status: 404, data: null })
      .mockResolvedValueOnce({ ok: true, status: 404, data: null });

    const p2 = orderPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order", {
        method: "POST",
        body: JSON.stringify({ order: makeOrder({ clientOrderId: "rb-uncertain-2" }) }),
      }),
    );
    await vi.runAllTimersAsync();
    const r2 = await p2;
    expect(r2.status).toBe(504);
    const b2 = await r2.json();
    expect(b2.ok).toBe(false);
    expect(b2.uncertain).toBe(true);
    expect(b2.found).toBe(false);
    expect(b2.message).toBe("Order wasn't placed");

    const actions2 = tradeRelayMock.mock.calls.map((c) => c[0].action);
    expect(actions2).toEqual(["place", "getOrder", "getOrder", "getOrder"]);
    expect(orderLogRows.at(-1)).toMatchObject({ action: "place", resultStatus: "uncertain_not_placed", httpStatus: 0 });
  });

  it("loads & caches routes, cancels one order, cancels all, and handles live_trading_off", async () => {
    seedConnection({ env: "live", accountId: "LIVE-1" });

    // GET /routes
    tradeRelayMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: {
        routes: [
          {
            routeName: "SMART",
            orderTypes: ["Market", "Limit", "Range"],
            securityTypes: ["Stock"],
            timesInForce: ["Day", "GoodTillCrossing"],
          },
        ],
      },
    });
    const rRoutes = await routesGET(new NextRequest("https://chat.robbooker.com/api/trading-desk/tradezero/routes"));
    expect(rRoutes.status).toBe(200);
    const routesBody = await rRoutes.json();
    expect(routesBody.routes).toEqual([
      { routeName: "SMART", orderTypes: ["Market", "Limit"], securityTypes: ["Stock"], timesInForce: ["Day"] },
    ]);

    // Second GET /routes hits server cache (0 new relay calls)
    await routesGET(new NextRequest("https://chat.robbooker.com/api/trading-desk/tradezero/routes"));
    expect(tradeRelayMock).toHaveBeenCalledTimes(1);

    // Cached route blocks Stop order on SMART (not listed in SMART.orderTypes)
    const blockedByRoute = await orderPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order", {
        method: "POST",
        body: JSON.stringify({
          order: makeOrder({ route: "SMART", orderType: "Stop", limitPrice: undefined, stopPrice: 100 }),
        }),
      }),
    );
    expect(blockedByRoute.status).toBe(400);
    expect((await blockedByRoute.json()).error).toBe("order_type_not_on_route");

    // DELETE /order/[clientOrderId] -> live_trading_off -> 403 + logged
    tradeRelayMock.mockResolvedValueOnce({
      ok: false,
      liveTradingOff: true,
      status: 403,
      error: "live_trading_off",
    });
    const rCancelOff = await orderDELETE(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order/rb-1", { method: "DELETE" }),
      { params: Promise.resolve({ clientOrderId: "rb-1" }) },
    );
    expect(rCancelOff.status).toBe(403);
    expect(orderLogRows.at(-1)).toMatchObject({ action: "cancel", resultStatus: "live_trading_off", httpStatus: 403 });

    // POST /orders/cancel-all -> 200 + logged
    tradeRelayMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: { message: "Cancel Request Submitted Successfully" },
    });
    const rCancelAll = await cancelAllPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/orders/cancel-all", {
        method: "POST",
        body: JSON.stringify({ symbol: "aapl" }),
      }),
    );
    expect(rCancelAll.status).toBe(200);
    expect(tradeRelayMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: "cancelAll", accountId: "LIVE-1", symbol: "AAPL" }),
      expect.any(Object),
    );
    expect(orderLogRows.at(-1)).toMatchObject({ action: "cancel_all", symbol: "AAPL", resultStatus: "submitted" });
  });

  it("writeTradeZeroOrderLog never throws when DB table is missing (emits one clean warning line)", async () => {
    const actualLog = await vi.importActual<typeof import("@/lib/tradeZeroOrderLog")>("@/lib/tradeZeroOrderLog");
    const warnings: string[] = [];
    const fakeDb = {
      from: () => ({
        insert: async () => ({ error: { message: 'relation "chat_tradezero_order_log" does not exist' } }),
      }),
    };
    const res = await actualLog.writeTradeZeroOrderLog(
      {
        userId: ROB,
        env: "paper",
        accountId: "PAPER-1",
        action: "place",
        clientOrderId: "rb-1",
        resultStatus: "New",
        httpStatus: 200,
      },
      fakeDb as never,
      (line) => warnings.push(line),
    );
    expect(res).toBe("unavailable");
    expect(warnings).toHaveLength(1);
    expect(JSON.parse(warnings[0]).event).toBe("tradezero_order_log_failed");
  });

  it("new chat TradeZero files never reference webapi.tradezero.com, locates, or relay secrets", () => {
    const root = process.cwd();
    for (const rel of [
      "lib/tradeZeroOrders.ts",
      "lib/tradeZeroOrderLog.ts",
      "lib/tradeZeroTradeServer.ts",
      "app/api/trading-desk/tradezero/order/route.ts",
      "app/api/trading-desk/tradezero/order/[clientOrderId]/route.ts",
      "app/api/trading-desk/tradezero/orders/cancel-all/route.ts",
      "app/api/trading-desk/tradezero/routes/route.ts",
    ]) {
      const source = readFileSync(resolve(root, rel), "utf8");
      expect(source, rel).not.toContain("webapi.tradezero.com");
      expect(source, rel).not.toContain("/oauth2/jwtexchange");
      expect(source, rel).not.toContain("/locates/");
      expect(source, rel).not.toContain("TZ_CLIENT_SECRET");
      expect(source, rel).not.toContain("RELAY_SEAL_KEY");
    }
  });
});
