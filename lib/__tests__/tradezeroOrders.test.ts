import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { auth, tradeRelayMock, readRelayMock, polygonFetchMock, connStore, orderLogState } = vi.hoisted(() => ({
  auth: vi.fn(),
  tradeRelayMock: vi.fn(),
  readRelayMock: vi.fn(),
  polygonFetchMock: vi.fn(),
  connStore: {
    rows: new Map<string, Record<string, unknown>>(),
    updates: [] as Array<Record<string, unknown>>,
  },
  orderLogState: {
    nextId: 1,
    unavailable: false,
    rows: [] as Array<Record<string, unknown>>,
    byId: new Map<number, Record<string, unknown>>(),
    placeIndex: new Map<string, number>(),
  },
}));

vi.mock("@/lib/chatAuth", () => ({ requireChatUser: auth }));
vi.mock("@/lib/polygon-api", () => ({ polygonFetch: polygonFetchMock }));
vi.mock("@/lib/tradeZeroRelay", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/tradeZeroRelay")>();
  return {
    ...actual,
    tradeTradeZeroRelay: tradeRelayMock,
    readTradeZeroRelay: readRelayMock,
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
  const toRow = (existing: Record<string, unknown>) => ({
    id: existing.id as number,
    userId: existing.userId as string,
    env: existing.env as "paper" | "live",
    accountId: (existing.accountId as string | null) ?? null,
    action: (existing.action as "place" | "cancel" | "cancel_all" | "clear") ?? "place",
    clientOrderId: (existing.clientOrderId as string | null) ?? null,
    tzClientOrderId: (existing.tzClientOrderId as string | null) ?? null,
    requestHash: (existing.requestHash as string | null) ?? null,
    symbol: (existing.symbol as string | null) ?? null,
    side: (existing.side as string | null) ?? null,
    openClose: (existing.openClose as string | null) ?? null,
    orderType: (existing.orderType as string | null) ?? null,
    quantity: (existing.quantity as number | null) ?? null,
    limitPrice: (existing.limitPrice as number | null) ?? null,
    stopPrice: (existing.stopPrice as number | null) ?? null,
    timeInForce: (existing.timeInForce as string | null) ?? null,
    route: (existing.route as string | null) ?? null,
    resultStatus: (existing.resultStatus as string | null) ?? null,
    resultText: (existing.resultText as string | null) ?? null,
    httpStatus: (existing.httpStatus as number | null) ?? null,
    createdAt: (existing.createdAt as string | null) ?? null,
  });
  const unconfirmedSet = new Set<string>(actual.UNCONFIRMED_ORDER_STATUSES);

  return {
    ...actual,
    writeTradeZeroOrderLog: vi.fn(async (entry: Record<string, unknown>) => {
      if (orderLogState.unavailable) return "unavailable" as const;
      const id = orderLogState.nextId++;
      const row = { id, createdAt: new Date().toISOString(), ...entry };
      orderLogState.rows.push(row);
      orderLogState.byId.set(id, row);
      return "saved" as const;
    }),
    reserveTradeZeroPlaceOrder: vi.fn(async (entry: Record<string, unknown>) => {
      if (orderLogState.unavailable) return { status: "unavailable" as const };
      const key = `${entry.userId}\0${entry.clientOrderId}`;
      const existingId = orderLogState.placeIndex.get(key);
      if (existingId !== undefined) {
        const existing = orderLogState.byId.get(existingId);
        if (!existing) return { status: "unavailable" as const };
        return {
          status: "duplicate" as const,
          existing: toRow(existing),
        };
      }
      const id = orderLogState.nextId++;
      const row: Record<string, unknown> = {
        id,
        ...entry,
        action: "place",
        tzClientOrderId: null,
        resultStatus: "sending",
        resultText: (entry.resultText as string | null | undefined) ?? null,
        httpStatus: null,
        createdAt: new Date().toISOString(),
      };
      orderLogState.rows.push(row);
      orderLogState.byId.set(id, row);
      orderLogState.placeIndex.set(key, id);
      return { status: "reserved" as const, id };
    }),
    updateTradeZeroPlaceOrderLog: vi.fn(async (id: number, patch: Record<string, unknown>) => {
      if (orderLogState.unavailable) return "unavailable" as const;
      const row = orderLogState.byId.get(id);
      if (!row) return "unavailable" as const;
      row.resultStatus = patch.resultStatus;
      row.resultText = patch.resultText ?? null;
      row.httpStatus = patch.httpStatus ?? null;
      if (patch.tzClientOrderId !== undefined) {
        row.tzClientOrderId = patch.tzClientOrderId;
      }
      if (patch.quantity !== undefined) {
        row.quantity = patch.quantity;
      }
      return "saved" as const;
    }),
    claimTradeZeroReplaceOrder: vi.fn(async (entry: Record<string, unknown>) => {
      if (orderLogState.unavailable) return { status: "unavailable" as const };
      const conflict = orderLogState.rows.find(
        (r) =>
          r.userId === entry.userId &&
          r.accountId === entry.accountId &&
          r.clientOrderId === entry.clientOrderId &&
          r.action === "cancel" &&
          (r.resultStatus === "replacing" || r.resultStatus === "replaced"),
      );
      if (conflict) return { status: "already_replacing" as const };
      const id = orderLogState.nextId++;
      const row: Record<string, unknown> = {
        id,
        userId: entry.userId,
        env: entry.env,
        accountId: entry.accountId,
        action: "cancel",
        clientOrderId: entry.clientOrderId,
        tzClientOrderId: null,
        resultStatus: "replacing",
        resultText: (entry.resultText as string | null | undefined) ?? null,
        httpStatus: null,
        createdAt: new Date().toISOString(),
      };
      orderLogState.rows.push(row);
      orderLogState.byId.set(id, row);
      return { status: "claimed" as const, id };
    }),
    updateTradeZeroReplaceClaimLog: vi.fn(async (id: number, patch: Record<string, unknown>) => {
      if (orderLogState.unavailable) return "unavailable" as const;
      const row = orderLogState.byId.get(id);
      if (!row) return "unavailable" as const;
      row.resultStatus = patch.resultStatus;
      row.resultText = patch.resultText ?? null;
      row.httpStatus = patch.httpStatus ?? null;
      for (const field of [
        "tzClientOrderId",
        "symbol",
        "side",
        "openClose",
        "orderType",
        "quantity",
        "limitPrice",
        "stopPrice",
        "timeInForce",
        "route",
      ]) {
        if (patch[field] !== undefined) {
          row[field] = patch[field];
        }
      }
      return "saved" as const;
    }),
    findUnconfirmedTradeZeroOrder: vi.fn(async (userId: string, options?: { nowMs?: number }) => {
      if (orderLogState.unavailable) return { status: "unavailable" as const };
      const nowMs = options?.nowMs ?? Date.now();
      const matching = orderLogState.rows
        .filter(
          (r) =>
            r.userId === userId &&
            r.action === "place" &&
            typeof r.resultStatus === "string" &&
            unconfirmedSet.has(r.resultStatus),
        )
        .sort((a, b) => {
          const ta = typeof a.createdAt === "string" ? Date.parse(a.createdAt) : 0;
          const tb = typeof b.createdAt === "string" ? Date.parse(b.createdAt) : 0;
          if (ta !== tb) return ta - tb;
          return (a.id as number) - (b.id as number);
        });
      if (matching.length === 0) return { status: "none" as const };
      const oldest = matching[0];
      const row = toRow(oldest);
      const staleSending = actual.isStaleSendingOrder(row, nowMs);
      if (staleSending) {
        oldest.resultStatus = "unresolved";
        oldest.httpStatus = 0;
        return {
          status: "found" as const,
          row: { ...row, resultStatus: "unresolved", httpStatus: 0 },
          staleSending: true,
        };
      }
      return { status: "found" as const, row, staleSending: false };
    }),
    reconcileTradeZeroOrderStatus: vi.fn(
      async (params: {
        userId: string;
        clientOrderId: string;
        orderStatus: string;
        tzClientOrderId?: string | null;
        resultText?: string | null;
        httpStatus?: number | null;
      }) => {
        if (orderLogState.unavailable) return "unavailable" as const;
        if (!params.orderStatus || unconfirmedSet.has(params.orderStatus.toLowerCase())) {
          return "noop" as const;
        }
        const matched = orderLogState.rows.filter(
          (r) =>
            r.userId === params.userId &&
            r.action === "place" &&
            typeof r.resultStatus === "string" &&
            unconfirmedSet.has(r.resultStatus) &&
            (r.clientOrderId === params.clientOrderId || r.tzClientOrderId === params.clientOrderId),
        );
        if (matched.length === 0) return "noop" as const;
        for (const row of matched) {
          row.resultStatus = params.orderStatus;
          if (params.resultText !== undefined) row.resultText = params.resultText;
          row.httpStatus = params.httpStatus ?? 200;
          if (params.tzClientOrderId && params.tzClientOrderId !== params.clientOrderId) {
            row.tzClientOrderId = params.tzClientOrderId;
          }
        }
        return "updated" as const;
      },
    ),
    reconcileTradeZeroOpenOrders: vi.fn(
      async (
        userId: string,
        foundOrders: ReadonlyArray<{ clientOrderId: string; orderStatus: string; text?: string | null }>,
      ) => {
        if (orderLogState.unavailable || foundOrders.length === 0) return 0;
        const byId = new Map(foundOrders.map((o) => [o.clientOrderId, o]));
        let count = 0;
        for (const row of orderLogState.rows) {
          if (
            row.userId !== userId ||
            row.action !== "place" ||
            typeof row.resultStatus !== "string" ||
            !unconfirmedSet.has(row.resultStatus)
          ) {
            continue;
          }
          const match =
            (typeof row.clientOrderId === "string" ? byId.get(row.clientOrderId) : undefined) ??
            (typeof row.tzClientOrderId === "string" ? byId.get(row.tzClientOrderId) : undefined);
          if (!match) continue;
          row.resultStatus = match.orderStatus;
          row.resultText = match.text ?? null;
          row.httpStatus = 200;
          count += 1;
        }
        return count;
      },
    ),
    findTradeZeroPlaceLogRow: vi.fn(async (userId: string, clientOrderId: string) => {
      if (orderLogState.unavailable) return { status: "unavailable" as const };
      const hit = [...orderLogState.rows]
        .reverse()
        .find(
          (r) =>
            r.userId === userId &&
            r.action === "place" &&
            (r.clientOrderId === clientOrderId || r.tzClientOrderId === clientOrderId),
        );
      return hit ? { status: "found" as const, row: toRow(hit) } : { status: "none" as const };
    }),
    clearUnconfirmedTradeZeroOrder: vi.fn(
      async (params: { userId: string; clientOrderId: string; accountId?: string | null }) => {
        if (orderLogState.unavailable) return { status: "unavailable" as const };
        const target = orderLogState.rows.find(
          (r) =>
            r.userId === params.userId &&
            r.action === "place" &&
            typeof r.resultStatus === "string" &&
            unconfirmedSet.has(r.resultStatus) &&
            (r.clientOrderId === params.clientOrderId || r.tzClientOrderId === params.clientOrderId),
        );
        if (!target) return { status: "not_unconfirmed" as const };
        target.resultStatus = "cleared_by_user";
        target.resultText = "Cleared by user after checking TradeZero";
        return { status: "cleared" as const, row: toRow(target) };
      },
    ),
  };
});

import { GET as deskGET } from "@/app/api/chat/trading-desk/route";
import { POST as orderPOST } from "@/app/api/trading-desk/tradezero/order/route";
import { GET as orderGET, DELETE as orderDELETE } from "@/app/api/trading-desk/tradezero/order/[clientOrderId]/route";
import { POST as clearPOST } from "@/app/api/trading-desk/tradezero/order/[clientOrderId]/clear/route";
import { POST as replacePOST } from "@/app/api/trading-desk/tradezero/order/[clientOrderId]/replace/route";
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
  setCachedTradeZeroRoutes,
} from "@/lib/tradeZeroDesk";
import {
  claimTradeZeroReplaceOrder,
  computeTradeZeroPlaceRequestHash,
  reserveTradeZeroPlaceOrder,
  runTradeZeroReplaceCleanupWrite,
  updateTradeZeroPlaceOrderLog,
  updateTradeZeroReplaceClaimLog,
} from "@/lib/tradeZeroOrderLog";
import {
  ACCOUNT_CHANGED_CONFIRMATION_MESSAGE,
  REPLACE_UNKNOWN_MESSAGE,
  TRADEZERO_CLIENT_ORDER_ID_RE,
  TRADEZERO_MAX_ORDER_SHARES_ENV,
  TRADEZERO_MAX_ORDER_VALUE_ENV,
  TRADEZERO_REFERENCE_PRICE_UNAVAILABLE_MESSAGE,
  UNRESOLVED_POLL_DURATION_MS,
  applyUnresolvedLookupResult,
  canCancelOrderStatus,
  canPlaceNewOrder,
  checkTradeZeroOrderLimits,
  classifyCancelOrderStatus,
  classifyPlaceOrderResponse,
  classifyReplaceOrderResponse,
  clearUnresolvedOrderAfterConfirm,
  createUnresolvedOrderState,
  defaultTradeZeroTimeInForce,
  extractTradeZeroOrderStatuses,
  formatOrderOutcomeMessage,
  formatOrderReviewSentence,
  formatReplaceOrderReviewSentence,
  formatReplaceUnresolvedBannerMessage,
  formatUnresolvedOrderBannerMessage,
  generateClientOrderId,
  hasConnectionBindingChanged,
  isOrderTypeTifValid,
  openOrderToTicketDraft,
  parseTradeZeroOrderResult,
  parseTradeZeroRoutes,
  pickDefaultTradeZeroRoute,
  positionToTicketFill,
  readTradeZeroOrderLimits,
  reconcileCancelAllConfirmation,
  reconcileCancelOrderConfirmation,
  reconcileOrderReview,
  resolveSessionTimeInForce,
  shouldAutoCheckUnresolvedOrder,
  syncUnresolvedOrderWithServer,
  tradeZeroMarketSession,
  traderActionToFields,
  validateTradeZeroOrder,
  type TradeZeroRouteInfo,
} from "@/lib/tradeZeroOrders";
import {
  ACCOUNT_MISMATCH_MESSAGE,
  CANCEL_CONFIRM_DELAY_MS,
  CANCEL_CONFIRM_MAX_ATTEMPTS,
  confirmTradeZeroOrderCancelled,
  createTradeZeroSealTracker,
  extractFreshPolygonReferencePrice,
  isUsRegularMarketHours,
} from "@/lib/tradeZeroTradeServer";
import { validatePlaceOrder as relayValidatePlaceOrder } from "../../relay/tradezero/orders.mjs";

const ROB = "77a2d10f-0000-4000-8000-0000000000aa";
const OTHER = "6ad10d99-0000-4000-8000-0000000000bb";
const GEN_1 = "11111111-1111-4111-8111-111111111111";
const GEN_2 = "22222222-2222-4222-8222-222222222222";
const SHARED_KEY = "test-relay-shared-key";
const RELAY_URL = "https://relay.example.test";

const adminAccess = { longboard: true, boardroom: true, shortscout: false, admin: true };
const memberAccess = { longboard: true, boardroom: true, shortscout: false, admin: false };
const rob = {
  ok: true as const,
  user: { id: ROB, email: "rob@example.test", role: "admin" as const },
  access: adminAccess,
  serverSession: false,
};
const otherAdmin = {
  ok: true as const,
  user: { id: OTHER, email: "admin2@example.test", role: "admin" as const },
  access: adminAccess,
  serverSession: false,
};
const plainMember = {
  ok: true as const,
  user: { id: "88b3e210-0000-4000-8000-0000000000cc", email: "member@example.test", role: "user" as const },
  access: memberAccess,
  serverSession: false,
};

const DEFAULT_PAPER_ROUTES: TradeZeroRouteInfo[] = [
  {
    routeName: "PAPER",
    orderTypes: ["Market", "Limit", "Stop", "StopLimit"],
    securityTypes: ["Stock"],
    timesInForce: ["Day", "Day_Plus", "GoodTillCancel", "GTC_Plus", "AtTheOpening"],
  },
];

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

function seedPaperRoutes(accountId = "PAPER-1", generation = GEN_1, routes = DEFAULT_PAPER_ROUTES) {
  setCachedTradeZeroRoutes({ userId: ROB, generation, accountId }, routes);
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

function makePlaceBody(orderOverrides: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  return JSON.stringify({
    accountId: "PAPER-1",
    generation: GEN_1,
    order: makeOrder(orderOverrides),
    ...extra,
  });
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
  readRelayMock.mockReset();
  polygonFetchMock.mockReset();
  connStore.rows.clear();
  connStore.updates = [];
  orderLogState.nextId = 1;
  orderLogState.unavailable = false;
  orderLogState.rows.length = 0;
  orderLogState.byId.clear();
  orderLogState.placeIndex.clear();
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
    ["valid qty 5,000,000", makeOrder({ orderQuantity: 5_000_000 }), true],
    ["invalid qty 1,000,000,001", makeOrder({ orderQuantity: 1_000_000_001 }), false],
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

  it("maps Buy/Sell/Short/Cover, enforces fail-closed route capabilities (including positive Stock/type/TIF), picks defaults, and checks cancellable statuses", () => {
    expect(traderActionToFields("Buy")).toEqual({ side: "Buy", openClose: "Open" });
    expect(traderActionToFields("Sell")).toEqual({ side: "Sell", openClose: "Close" });
    expect(traderActionToFields("Short")).toEqual({ side: "Sell", openClose: "Open" });
    expect(traderActionToFields("Cover")).toEqual({ side: "Buy", openClose: "Close" });

    const id = generateClientOrderId();
    expect(id.startsWith("rb-")).toBe(true);
    expect(id.length).toBeLessThanOrEqual(32);
    expect(TRADEZERO_CLIENT_ORDER_ID_RE.test(id)).toBe(true);

    // Parse routes: strips Range and GoodTillCrossing, strips non-Stock AND empty-securityTypes routes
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
          routeName: "NOSEC",
          orderTypes: ["Limit"],
          securityTypes: [],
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

    // Fail closed when route has empty orderTypes, empty timesInForce, or missing Stock
    expect(
      validateTradeZeroOrder(makeOrder({ route: "PAPER" }), {
        routeInfo: { routeName: "PAPER", orderTypes: [], securityTypes: ["Stock"], timesInForce: ["Day"] },
      }).ok,
    ).toBe(false);
    expect(
      validateTradeZeroOrder(makeOrder({ route: "PAPER" }), {
        routeInfo: { routeName: "PAPER", orderTypes: ["Limit"], securityTypes: ["Stock"], timesInForce: [] },
      }).ok,
    ).toBe(false);
    expect(
      validateTradeZeroOrder(makeOrder({ route: "PAPER" }), {
        routeInfo: { routeName: "PAPER", orderTypes: ["Limit"], securityTypes: [], timesInForce: ["Day"] },
      }).ok,
    ).toBe(false);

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
  it("formats clear plain-English review sentences (naming the account when provided) and outcome messages", () => {
    const limitOrder = validateTradeZeroOrder(makeOrder({ route: "SMART", limitPrice: 185.5 }));
    expect(limitOrder.ok).toBe(true);
    if (limitOrder.ok) {
      expect(formatOrderReviewSentence(limitOrder.order, "paper")).toBe(
        "Buy 100 AAPL at a limit of $185.50, good for the day, route SMART, paper account",
      );
      expect(formatOrderReviewSentence(limitOrder.order, "paper", "PAPER-1")).toBe(
        "Buy 100 AAPL at a limit of $185.50, good for the day, route SMART, paper account PAPER-1",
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
      expect(formatOrderReviewSentence(stopOrder.order, "live", "LIVE-7")).toBe(
        "Short 1,000 NVDA at a stop of $120.00, good till canceled, route SMART, real-money account LIVE-7",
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
        "Cover 500 PENN at a stop of $0.7500 and a limit of $0.7825, good for the day plus extended hours, route ARCA, real-money account",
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

describe("#613 Fix 1: Polygon reference price dollar limits (fail closed for Market & Stop)", () => {
  it("extracts fresh Polygon prices (lastTrade or quote ask/bid), rejects stale prices (60s market / 5m extended)", () => {
    // Tuesday 2026-12-08 10:30 AM ET (regular market hours) = 15:30:00Z
    const marketNow = Date.parse("2026-12-08T15:30:00.000Z");
    expect(isUsRegularMarketHours(marketNow)).toBe(true);

    // Tuesday 2026-12-08 07:30 AM ET (pre-market extended hours) = 12:30:00Z
    const extendedNow = Date.parse("2026-12-08T12:30:00.000Z");
    expect(isUsRegularMarketHours(extendedNow)).toBe(false);

    // Regular hours: 30s old lastTrade is fresh; 61s old is stale
    expect(
      extractFreshPolygonReferencePrice(
        { tickers: [{ ticker: "AAPL", lastTrade: { p: 185.25, t: (marketNow - 30_000) * 1_000_000 } }] },
        "Buy",
        marketNow,
        "AAPL",
      ),
    ).toBe(185.25);
    expect(
      extractFreshPolygonReferencePrice(
        { tickers: [{ ticker: "AAPL", lastTrade: { p: 185.25, t: (marketNow - 61_000) * 1_000_000 } }] },
        "Buy",
        marketNow,
        "AAPL",
      ),
    ).toBeNull();

    // Extended hours: 4m old is fresh; 5m1s old is stale
    expect(
      extractFreshPolygonReferencePrice(
        { tickers: [{ ticker: "AAPL", lastTrade: { p: 186.0, t: (extendedNow - 240_000) * 1_000_000 } }] },
        "Buy",
        extendedNow,
        "AAPL",
      ),
    ).toBe(186.0);
    expect(
      extractFreshPolygonReferencePrice(
        { tickers: [{ ticker: "AAPL", lastTrade: { p: 186.0, t: (extendedNow - 301_000) * 1_000_000 } }] },
        "Buy",
        extendedNow,
        "AAPL",
      ),
    ).toBeNull();

    // Quote uses ask (P) for Buy/Cover and bid (p) for Sell/Short
    const quoteSnap = {
      tickers: [{ ticker: "AAPL", lastQuote: { P: 185.6, p: 185.4, t: (marketNow - 5_000) * 1_000_000 } }],
    };
    expect(extractFreshPolygonReferencePrice(quoteSnap, "Buy", marketNow, "AAPL")).toBe(185.6);
    expect(extractFreshPolygonReferencePrice(quoteSnap, "Sell", marketNow, "AAPL")).toBe(185.4);
  });

  it("has no share or dollar limit: a big order goes to TradeZero with no price look-up (Rob 12-08)", async () => {
    seedConnection();
    seedPaperRoutes();
    vi.stubEnv(TRADEZERO_MAX_ORDER_SHARES_ENV, "500");
    vi.stubEnv(TRADEZERO_MAX_ORDER_VALUE_ENV, "10000");
    polygonFetchMock.mockReset();
    tradeRelayMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: { clientOrderId: "rb-big-1", orderStatus: "New", symbol: "AAPL", orderQuantity: 100_000 },
    });
    const big = await orderPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order", {
        method: "POST",
        body: makePlaceBody({ orderType: "Market", limitPrice: undefined, orderQuantity: 100_000, clientOrderId: "rb-big-1" }),
      }),
    );
    expect(big.status).toBe(200);
    expect(tradeRelayMock).toHaveBeenCalledTimes(1);
    expect(polygonFetchMock).not.toHaveBeenCalled();
  });
});

describe("#613 Fix 2: One clientOrderId = at most one placement (idempotency & fail-closed log)", () => {
  it("sends at most one relay place call for the same clientOrderId, returns 409 on different order, and fails closed when log table is unavailable", async () => {
    seedConnection();
    seedPaperRoutes();

    // 1. Same clientOrderId + same order twice -> exactly ONE relay place call
    tradeRelayMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: { clientOrderId: "TZ-REWRITTEN-1", orderStatus: "New", symbol: "AAPL", orderQuantity: 100 },
    });

    const first = await orderPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order", {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-idem-1" }),
      }),
    );
    expect(first.status).toBe(200);
    expect((await first.json()).clientOrderId).toBe("TZ-REWRITTEN-1");
    expect(tradeRelayMock).toHaveBeenCalledTimes(1);

    // Same row updated with tzClientOrderId (never inserted a duplicate row)
    expect(orderLogState.rows).toHaveLength(1);
    expect(orderLogState.rows[0]).toMatchObject({
      clientOrderId: "rb-idem-1",
      tzClientOrderId: "TZ-REWRITTEN-1",
      resultStatus: "New",
      httpStatus: 200,
    });

    // Repeat identical request -> returns existing status with ZERO additional relay place calls
    const second = await orderPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order", {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-idem-1" }),
      }),
    );
    expect(second.status).toBe(200);
    const secondBody = await second.json();
    expect(secondBody.ok).toBe(true);
    expect(secondBody.deduplicated).toBe(true);
    expect(secondBody.clientOrderId).toBe("TZ-REWRITTEN-1");
    expect(tradeRelayMock).toHaveBeenCalledTimes(1);

    // 2. Same clientOrderId + DIFFERENT order -> 409 "This order id was already used.", 0 new relay calls
    const different = await orderPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order", {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-idem-1", orderQuantity: 200 }),
      }),
    );
    expect(different.status).toBe(409);
    expect(await different.json()).toEqual({
      error: "duplicate_client_order_id",
      message: "This order id was already used.",
    });
    expect(tradeRelayMock).toHaveBeenCalledTimes(1);

    // 3. Existing row still "sending" with matching hash -> does getOrder lookup (never place)
    orderLogState.rows[0].resultStatus = "sending";
    tradeRelayMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: { clientOrderId: "TZ-REWRITTEN-1", orderStatus: "Filled", priceAvg: 185.25 },
    });
    const retryWhileSending = await orderPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order", {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-idem-1" }),
      }),
    );
    expect(retryWhileSending.status).toBe(200);
    const sendingBody = await retryWhileSending.json();
    expect(sendingBody.deduplicated).toBe(true);
    expect(sendingBody.outcome.headline).toBe("Filled at $185.25");
    expect(tradeRelayMock.mock.calls.map((c) => c[0].action)).toEqual(["place", "getOrder"]);

    // 4. Table unavailable -> place fails closed (503, 0 relay place calls)
    orderLogState.unavailable = true;
    tradeRelayMock.mockReset();
    const tableDown = await orderPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order", {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-table-down" }),
      }),
    );
    expect(tableDown.status).toBe(503);
    expect((await tableDown.json()).error).toBe("order_log_unavailable");
    expect(tradeRelayMock).not.toHaveBeenCalled();

    // Cancel may still proceed when log table is unavailable
    tradeRelayMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: { clientOrderId: "rb-1", orderStatus: "Canceled" },
    });
    const cancelWhileDown = await orderDELETE(
      sameOriginReq(
        `https://chat.robbooker.com/api/trading-desk/tradezero/order/rb-1?accountId=PAPER-1&generation=${GEN_1}`,
        { method: "DELETE" },
      ),
      { params: Promise.resolve({ clientOrderId: "rb-1" }) },
    );
    expect(cancelWhileDown.status).toBe(200);
  });

  it("actual reserveTradeZeroPlaceOrder handles unique 23505 collision, updateTradeZeroPlaceOrderLog updates row, and missing table returns unavailable", async () => {
    const actualLog = await vi.importActual<typeof import("@/lib/tradeZeroOrderLog")>("@/lib/tradeZeroOrderLog");
    const warnings: string[] = [];

    // Missing table -> unavailable + 1 warning line
    const missingDb = {
      from: () => ({
        insert: () => ({
          select: () => ({
            single: async () => ({ data: null, error: { message: 'relation "chat_tradezero_order_log" does not exist' } }),
          }),
        }),
      }),
    };
    const resMissing = await actualLog.reserveTradeZeroPlaceOrder(
      {
        userId: ROB,
        env: "paper",
        accountId: "PAPER-1",
        clientOrderId: "rb-1",
        requestHash: "abc",
        symbol: "AAPL",
        side: "Buy",
        openClose: "Open",
        orderType: "Limit",
        quantity: 100,
        limitPrice: 185.5,
        stopPrice: null,
        timeInForce: "Day",
        route: "PAPER",
      },
      missingDb as never,
      (line) => warnings.push(line),
    );
    expect(resMissing).toEqual({ status: "unavailable" });
    expect(warnings).toHaveLength(1);
    expect(JSON.parse(warnings[0]).event).toBe("tradezero_order_reserve_failed");

    // Unique 23505 -> reads existing row and returns { status: "duplicate", existing }
    const existingRow = {
      id: 42,
      user_id: ROB,
      env: "paper",
      account_id: "PAPER-1",
      action: "place",
      client_order_id: "rb-dup",
      tz_client_order_id: "TZ-42",
      request_hash: "hash-1",
      symbol: "AAPL",
      side: "Buy",
      open_close: "Open",
      order_type: "Limit",
      quantity: 100,
      limit_price: 185.5,
      stop_price: null,
      time_in_force: "Day",
      route: "PAPER",
      result_status: "New",
      result_text: "Working",
      http_status: 200,
    };
    const updates: Array<Record<string, unknown>> = [];
    const dupDb = {
      from: () => ({
        insert: () => ({
          select: () => ({
            single: async () => ({ data: null, error: { code: "23505", message: "duplicate key value violates unique constraint" } }),
          }),
        }),
        select: () => ({
          eq: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: existingRow, error: null }),
              }),
            }),
          }),
        }),
        update: (patch: Record<string, unknown>) => ({
          eq: async (_col: string, id: number) => {
            updates.push({ id, ...patch });
            return { error: null };
          },
        }),
      }),
    };
    const resDup = await actualLog.reserveTradeZeroPlaceOrder(
      {
        userId: ROB,
        env: "paper",
        accountId: "PAPER-1",
        clientOrderId: "rb-dup",
        requestHash: "hash-1",
        symbol: "AAPL",
        side: "Buy",
        openClose: "Open",
        orderType: "Limit",
        quantity: 100,
        limitPrice: 185.5,
        stopPrice: null,
        timeInForce: "Day",
        route: "PAPER",
      },
      dupDb as never,
    );
    expect(resDup.status).toBe("duplicate");
    if (resDup.status === "duplicate") {
      expect(resDup.existing.id).toBe(42);
      expect(resDup.existing.tzClientOrderId).toBe("TZ-42");
      expect(resDup.existing.requestHash).toBe("hash-1");
    }

    const updated = await actualLog.updateTradeZeroPlaceOrderLog(
      42,
      { resultStatus: "Filled", resultText: "Filled", httpStatus: 200, tzClientOrderId: "TZ-42" },
      dupDb as never,
    );
    expect(updated).toBe("saved");
    expect(updates[0]).toMatchObject({ id: 42, result_status: "Filled", tz_client_order_id: "TZ-42", http_status: 200 });
  });
});

describe("#613 Fix 3: 'Not found' is not 'not placed' (unresolved server outcome & UI state logic)", () => {
  it("server returns outcome: 'unresolved' (never 'Order wasn't placed') after 3 x 404 lookups and sets log result_status='unresolved'", async () => {
    vi.useFakeTimers();
    seedConnection();
    seedPaperRoutes();

    // Case 1: uncertain -> 404 -> 200 New ("Order is working")
    tradeRelayMock
      .mockResolvedValueOnce({ ok: false, uncertain: true, status: 0, clientOrderId: "rb-uncertain-1" })
      .mockResolvedValueOnce({ ok: false, notFound: true, found: false, retry: false, status: 404, error: "not_found" })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { clientOrderId: "TZ-CONFIRMED-1", orderStatus: "New", symbol: "AAPL", orderQuantity: 100 },
      });

    const p1 = orderPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order", {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-uncertain-1" }),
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
    expect(tradeRelayMock.mock.calls.map((c) => c[0].action)).toEqual(["place", "getOrder", "getOrder"]);

    // Case 2: uncertain -> 3 x 404 -> { ok: false, outcome: "unresolved", clientOrderId }
    tradeRelayMock.mockReset();
    tradeRelayMock
      .mockResolvedValueOnce({ ok: false, uncertain: true, status: 0, clientOrderId: "rb-uncertain-2" })
      .mockResolvedValueOnce({ ok: false, notFound: true, found: false, retry: false, status: 404, error: "not_found" })
      .mockResolvedValueOnce({ ok: false, notFound: true, found: false, retry: false, status: 404, error: "not_found" })
      .mockResolvedValueOnce({ ok: false, notFound: true, found: false, retry: false, status: 404, error: "not_found" });

    const p2 = orderPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order", {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-uncertain-2" }),
      }),
    );
    await vi.runAllTimersAsync();
    const r2 = await p2;
    expect(r2.status).toBe(504);
    const b2 = await r2.json();
    expect(b2.ok).toBe(false);
    expect(b2.outcome).toBe("unresolved");
    expect(b2.clientOrderId).toBe("rb-uncertain-2");
    expect(b2.message).not.toContain("Order wasn't placed");
    expect(b2.message).toBe(formatUnresolvedOrderBannerMessage("rb-uncertain-2"));
    expect(tradeRelayMock.mock.calls.map((c) => c[0].action)).toEqual(["place", "getOrder", "getOrder", "getOrder"]);
    expect(orderLogState.rows.at(-1)).toMatchObject({
      action: "place",
      clientOrderId: "rb-uncertain-2",
      resultStatus: "unresolved",
      httpStatus: 0,
    });
  });

  it("UI unresolved state logic disables Place order, keeps unresolved on 404, auto-polls for 2 min, clears on found or confirmed manual clear", () => {
    const t0 = 1_750_000_000_000;
    const initial = createUnresolvedOrderState({
      clientOrderId: "rb-unres-99",
      accountId: "PAPER-1",
      generation: GEN_1,
      nowMs: t0,
    });

    expect(formatUnresolvedOrderBannerMessage("rb-unres-99")).toBe(
      "We can't confirm this order yet (id rb-unres-99). It may still reach TradeZero. Don't place it again until it shows up or you've checked in TradeZero.",
    );

    // Place order disabled while unresolved
    expect(canPlaceNewOrder({ submitting: false, unresolved: initial })).toBe(false);
    expect(canPlaceNewOrder({ submitting: false, unresolved: null })).toBe(true);

    // Auto-polling runs within 2 minutes and stops at 2 minutes
    expect(shouldAutoCheckUnresolvedOrder(initial, t0 + 5_000)).toBe(true);
    expect(shouldAutoCheckUnresolvedOrder(initial, t0 + UNRESOLVED_POLL_DURATION_MS - 1)).toBe(true);
    expect(shouldAutoCheckUnresolvedOrder(initial, t0 + UNRESOLVED_POLL_DURATION_MS)).toBe(false);

    // 404 lookup keeps unresolved state (never "Order wasn't placed")
    const after404 = applyUnresolvedLookupResult(initial, { kind: "not_found" }, t0 + 5_000);
    expect(after404.unresolved).not.toBeNull();
    expect(after404.unresolved?.clientOrderId).toBe("rb-unres-99");
    expect(after404.unresolved?.autoPollingExpired).toBe(false);
    expect(after404.feedback).toBeNull();

    // Manual clear requires confirmation
    expect(clearUnresolvedOrderAfterConfirm(false, after404.unresolved)).toBe(after404.unresolved);
    expect(clearUnresolvedOrderAfterConfirm(true, after404.unresolved)).toBeNull();

    // Order appears (any status) -> shows status and clears banner
    const afterFound = applyUnresolvedLookupResult(
      after404.unresolved!,
      { kind: "found", clientOrderId: "TZ-99", outcome: { kind: "rejected", headline: "Rejected: Insufficient BP" } },
      t0 + 10_000,
    );
    expect(afterFound.unresolved).toBeNull();
    expect(afterFound.feedback).toEqual({
      kind: "rejected",
      headline: "Rejected: Insufficient BP",
      detail: "Order ID TZ-99",
    });
    expect(canPlaceNewOrder({ submitting: false, unresolved: afterFound.unresolved })).toBe(true);
  });
});

describe("#613 Fix 4: Account & generation binding on place, getOrder, cancel, and cancel-all", () => {
  it("refuses 409 'Your account changed — refresh the desk' with 0 relay calls on any accountId or generation mismatch", async () => {
    seedConnection({ accountId: "PAPER-1", generation: GEN_1 });
    seedPaperRoutes("PAPER-1", GEN_1);

    // Place: wrong generation -> 409
    const placeWrongGen = await orderPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order", {
        method: "POST",
        body: makePlaceBody({}, { accountId: "PAPER-1", generation: GEN_2 }),
      }),
    );
    expect(placeWrongGen.status).toBe(409);
    expect((await placeWrongGen.json()).message).toBe(ACCOUNT_MISMATCH_MESSAGE);

    // Place: wrong accountId -> 409
    const placeWrongAcct = await orderPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order", {
        method: "POST",
        body: makePlaceBody({}, { accountId: "PAPER-2", generation: GEN_1 }),
      }),
    );
    expect(placeWrongAcct.status).toBe(409);
    expect((await placeWrongAcct.json()).message).toBe(ACCOUNT_MISMATCH_MESSAGE);

    // GET /order/[id]: missing generation -> 409
    const getMissingGen = await orderGET(
      new NextRequest("https://chat.robbooker.com/api/trading-desk/tradezero/order/rb-1?accountId=PAPER-1"),
      { params: Promise.resolve({ clientOrderId: "rb-1" }) },
    );
    expect(getMissingGen.status).toBe(409);
    expect((await getMissingGen.json()).message).toBe(ACCOUNT_MISMATCH_MESSAGE);

    // DELETE /order/[id]: wrong accountId -> 409
    const delWrongAcct = await orderDELETE(
      sameOriginReq(
        `https://chat.robbooker.com/api/trading-desk/tradezero/order/rb-1?accountId=PAPER-2&generation=${GEN_1}`,
        { method: "DELETE" },
      ),
      { params: Promise.resolve({ clientOrderId: "rb-1" }) },
    );
    expect(delWrongAcct.status).toBe(409);
    expect((await delWrongAcct.json()).message).toBe(ACCOUNT_MISMATCH_MESSAGE);

    // DELETE /order/[id]: wrong generation in JSON body -> 409
    const delWrongGen = await orderDELETE(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order/rb-1", {
        method: "DELETE",
        body: JSON.stringify({ accountId: "PAPER-1", generation: GEN_2 }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-1" }) },
    );
    expect(delWrongGen.status).toBe(409);
    expect((await delWrongGen.json()).message).toBe(ACCOUNT_MISMATCH_MESSAGE);

    // POST /orders/cancel-all: wrong generation -> 409
    const cancelAllWrongGen = await cancelAllPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/orders/cancel-all", {
        method: "POST",
        body: JSON.stringify({ accountId: "PAPER-1", generation: GEN_2 }),
      }),
    );
    expect(cancelAllWrongGen.status).toBe(409);
    expect((await cancelAllWrongGen.json()).message).toBe(ACCOUNT_MISMATCH_MESSAGE);

    expect(tradeRelayMock).not.toHaveBeenCalled();
  });
});

describe("#613 Fix 5: Failures must look like failures (relay client & cancel routes)", () => {
  it("tradeTradeZeroRelay never returns ok:true for any non-2xx status and maps getOrder/cancel 404 precisely", async () => {
    const actualRelay = await vi.importActual<typeof import("@/lib/tradeZeroRelay")>("@/lib/tradeZeroRelay");
    const cfg = {
      relayUrl: RELAY_URL,
      sharedKey: SHARED_KEY,
      redirectUri: "https://chat.robbooker.com/api/trading-desk/tradezero/callback",
    };

    const mockJsonFetch = (body: unknown, httpStatus = 200) =>
      vi.fn(async () => new Response(JSON.stringify(body), { status: httpStatus, headers: { "content-type": "application/json" } }));

    // Non-2xx 403 -> ok: false (even if relay omitted ok: false)
    const r403 = await actualRelay.tradeTradeZeroRelay(
      { action: "cancel", sealed: "s", accountId: "PAPER-1", clientOrderId: "rb-1" },
      { config: cfg, fetchImpl: mockJsonFetch({ status: 403, text: "Forbidden" }) as never },
    );
    expect(r403.ok).toBe(false);
    if (!r403.ok) {
      expect(r403.status).toBe(403);
      expect(r403.text).toBe("Forbidden");
    }

    // cancelAll 404 -> ok: false (NOT notFound, NOT ok: true)
    const rCa404 = await actualRelay.tradeTradeZeroRelay(
      { action: "cancelAll", sealed: "s", accountId: "PAPER-1" },
      { config: cfg, fetchImpl: mockJsonFetch({ ok: false, status: 404, error: "tradezero_error", text: "Not found" }) as never },
    );
    expect(rCa404.ok).toBe(false);
    if (!rCa404.ok) {
      expect(rCa404.status).toBe(404);
      expect(rCa404.notFound).toBeFalsy();
    }

    // cancel 404 -> { ok: false, notFound: true, status: 404 }
    const rC404 = await actualRelay.tradeTradeZeroRelay(
      { action: "cancel", sealed: "s", accountId: "PAPER-1", clientOrderId: "rb-1" },
      { config: cfg, fetchImpl: mockJsonFetch({ status: 404, notFound: true }) as never },
    );
    expect(rC404).toMatchObject({ ok: false, notFound: true, status: 404 });

    // getOrder 404 -> { ok: false, notFound: true, found: false, status: 404 }
    const rG404 = await actualRelay.tradeTradeZeroRelay(
      { action: "getOrder", sealed: "s", accountId: "PAPER-1", clientOrderId: "rb-1" },
      { config: cfg, fetchImpl: mockJsonFetch({ status: 404, found: false }) as never },
    );
    expect(rG404).toMatchObject({ ok: false, notFound: true, found: false, status: 404 });
  });

  it("shows failures for 403/400/500 on cancel, shows exact message on cancel 404, and fails cancel-all on 404 or missing documented message", async () => {
    seedConnection({ env: "live", accountId: "LIVE-1", generation: GEN_1 });
    const delUrl = `https://chat.robbooker.com/api/trading-desk/tradezero/order/rb-1?accountId=LIVE-1&generation=${GEN_1}`;

    // Cancel 403 -> failure 403
    tradeRelayMock.mockResolvedValueOnce({
      ok: false,
      retry: false,
      status: 403,
      error: "tradezero_error",
      text: "Account cannot cancel",
    });
    const c403 = await orderDELETE(sameOriginReq(delUrl, { method: "DELETE" }), {
      params: Promise.resolve({ clientOrderId: "rb-1" }),
    });
    expect(c403.status).toBe(403);
    expect(await c403.json()).toMatchObject({ ok: false, message: "Account cannot cancel" });

    // Cancel 400 -> failure 400
    tradeRelayMock.mockResolvedValueOnce({
      ok: false,
      retry: false,
      status: 400,
      error: "bad_request",
      text: "Bad order id",
    });
    const c400 = await orderDELETE(sameOriginReq(delUrl, { method: "DELETE" }), {
      params: Promise.resolve({ clientOrderId: "rb-1" }),
    });
    expect(c400.status).toBe(400);
    expect(await c400.json()).toMatchObject({ ok: false, message: "Bad order id" });

    // Cancel 500 -> failure 503
    tradeRelayMock.mockResolvedValueOnce({
      ok: false,
      retry: true,
      status: 500,
      error: "tradezero_error",
      text: "Broker down",
    });
    const c500 = await orderDELETE(sameOriginReq(delUrl, { method: "DELETE" }), {
      params: Promise.resolve({ clientOrderId: "rb-1" }),
    });
    expect(c500.status).toBe(503);
    expect(await c500.json()).toMatchObject({ ok: false, message: "Broker down" });

    // Cancel 404 -> exact message "That order is already finished or wasn't found."
    tradeRelayMock.mockResolvedValueOnce({
      ok: false,
      notFound: true,
      retry: false,
      status: 404,
      error: "not_found",
    });
    const c404 = await orderDELETE(sameOriginReq(delUrl, { method: "DELETE" }), {
      params: Promise.resolve({ clientOrderId: "rb-1" }),
    });
    expect(c404.status).toBe(404);
    expect(await c404.json()).toEqual({
      ok: false,
      error: "order_not_found",
      message: "That order is already finished or wasn't found.",
    });

    // Cancel-all 404 -> failure (NOT 200!)
    tradeRelayMock.mockResolvedValueOnce({
      ok: false,
      retry: false,
      status: 404,
      error: "tradezero_error",
      text: "Endpoint not found",
    });
    const ca404 = await cancelAllPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/orders/cancel-all", {
        method: "POST",
        body: JSON.stringify({ accountId: "LIVE-1", generation: GEN_1 }),
      }),
    );
    expect(ca404.status).toBe(502);
    expect(await ca404.json()).toMatchObject({ ok: false, message: "Endpoint not found" });

    // Cancel-all 200 WITHOUT documented message -> failure 502
    tradeRelayMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: { message: "Something unexpected" },
    });
    const caBadMsg = await cancelAllPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/orders/cancel-all", {
        method: "POST",
        body: JSON.stringify({ accountId: "LIVE-1", generation: GEN_1 }),
      }),
    );
    expect(caBadMsg.status).toBe(502);
    expect((await caBadMsg.json()).ok).toBe(false);

    // Cancel-all 200 WITH documented message -> 200 ok: true
    tradeRelayMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: { message: "Cancel Request Submitted Successfully" },
    });
    const caOk = await cancelAllPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/orders/cancel-all", {
        method: "POST",
        body: JSON.stringify({ accountId: "LIVE-1", generation: GEN_1, symbol: "aapl" }),
      }),
    );
    expect(caOk.status).toBe(200);
    expect(await caOk.json()).toEqual({ ok: true, message: "Cancel Request Submitted Successfully" });
  });
});

describe("#613 Fix 6: Route checks fail closed", () => {
  it("fetches routes on cache miss, refuses 503 if routes fetch fails (0 place calls), and refuses unsupported combinations", async () => {
    seedConnection({ env: "live", accountId: "LIVE-1", generation: GEN_1 });

    // 1. Cache miss + routes fetch fails -> 503 "Can't check the route right now — try again.", 0 place calls
    tradeRelayMock.mockResolvedValueOnce({
      ok: false,
      retry: true,
      status: 503,
      error: "tradezero_unavailable",
    });
    const failRoutes = await orderPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order", {
        method: "POST",
        body: makePlaceBody(
          { route: "SMART", clientOrderId: "rb-rt-fail" },
          { accountId: "LIVE-1", generation: GEN_1 },
        ),
      }),
    );
    expect(failRoutes.status).toBe(503);
    expect(await failRoutes.json()).toEqual({
      error: "routes_unavailable",
      message: "Can't check the route right now — try again.",
    });
    expect(tradeRelayMock.mock.calls.map((c) => c[0].action)).toEqual(["routes"]);

    // 2. Cache miss -> fetches routes via relay -> unsupported orderType refused (0 place calls)
    tradeRelayMock.mockReset();
    tradeRelayMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: {
        routes: [
          {
            routeName: "SMART",
            orderTypes: ["Limit"],
            securityTypes: ["Stock"],
            timesInForce: ["Day"],
          },
        ],
      },
    });
    const badType = await orderPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order", {
        method: "POST",
        body: makePlaceBody(
          { route: "SMART", orderType: "Stop", limitPrice: undefined, stopPrice: 100, clientOrderId: "rb-rt-badtype" },
          { accountId: "LIVE-1", generation: GEN_1 },
        ),
      }),
    );
    expect(badType.status).toBe(400);
    expect((await badType.json()).error).toBe("order_type_not_on_route");
    expect(tradeRelayMock.mock.calls.map((c) => c[0].action)).toEqual(["routes"]);

    // 3. Routes are now cached -> unsupported TIF refused with 0 new relay calls
    const badTif = await orderPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order", {
        method: "POST",
        body: makePlaceBody(
          { route: "SMART", orderType: "Limit", timeInForce: "Day_Plus", clientOrderId: "rb-rt-badtif" },
          { accountId: "LIVE-1", generation: GEN_1 },
        ),
      }),
    );
    expect(badTif.status).toBe(400);
    expect((await badTif.json()).error).toBe("tif_not_on_route");
    expect(tradeRelayMock).toHaveBeenCalledTimes(1);

    // 4. Supported combination uses cached routes and places order cleanly
    tradeRelayMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: { clientOrderId: "rb-rt-ok", orderStatus: "New", symbol: "AAPL", orderQuantity: 100 },
    });
    const okPlace = await orderPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order", {
        method: "POST",
        body: makePlaceBody(
          { route: "SMART", orderType: "Limit", timeInForce: "Day", clientOrderId: "rb-rt-ok" },
          { accountId: "LIVE-1", generation: GEN_1 },
        ),
      }),
    );
    expect(okPlace.status).toBe(200);
    expect(tradeRelayMock.mock.calls.map((c) => c[0].action)).toEqual(["routes", "place"]);
  });
});

describe("#613 gates, seal rotation, and source safety checks", () => {
  it("gates all trading routes with canTradeTradeZero (allows owner and admin browser sign-in, 404 for members/bots/tokens, 403 for bad origin) and persists rotated sealed tokens", async () => {
    expect(canTradeTradeZero(rob, { [CHAT_OWNER_ENV]: ROB })).toBe(true);
    expect(canTradeTradeZero(otherAdmin, { [CHAT_OWNER_ENV]: ROB })).toBe(true);
    expect(canTradeTradeZero(plainMember, { [CHAT_OWNER_ENV]: ROB })).toBe(false);
    expect(canTradeTradeZero({ ...rob, access: { ...adminAccess, botRooms: ["social"] } }, { [CHAT_OWNER_ENV]: ROB })).toBe(false);
    expect(canTradeTradeZero({ ...rob, apiToken: true }, { [CHAT_OWNER_ENV]: ROB })).toBe(false);
    expect(canTradeTradeZero({ ...rob, agent: { id: "agent-1" } }, { [CHAT_OWNER_ENV]: ROB })).toBe(false);

    // Another admin browser sign-in passes the gate (same 409 not_connected as owner before connecting)
    for (const allowed of [rob, otherAdmin]) {
      auth.mockResolvedValue(allowed);
      expect((await routesGET(new NextRequest("https://chat.robbooker.com/api/trading-desk/tradezero/routes"))).status).toBe(409);
      expect(
        (await orderPOST(sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order", { method: "POST", body: "{}" }))).status,
      ).toBe(409);
      expect(
        (await orderGET(new NextRequest("https://chat.robbooker.com/api/trading-desk/tradezero/order/rb-1"), { params: Promise.resolve({ clientOrderId: "rb-1" }) })).status,
      ).toBe(409);
      expect(
        (await orderDELETE(sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order/rb-1", { method: "DELETE" }), { params: Promise.resolve({ clientOrderId: "rb-1" }) })).status,
      ).toBe(409);
      expect(
        (await cancelAllPOST(sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/orders/cancel-all", { method: "POST", body: "{}" }))).status,
      ).toBe(409);
    }

    // Plain member, bot account, personal API token, and agent token -> 404 on every trading route
    for (const refused of [
      plainMember,
      { ...rob, access: { ...adminAccess, botRooms: ["social"] } },
      { ...rob, apiToken: true },
      { ...rob, agent: { id: "agent-1" } },
    ]) {
      auth.mockResolvedValue(refused);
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
    }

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

    // Rotated sealed token persisted via compare-and-set and never logged
    seedConnection();
    seedPaperRoutes();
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
    const placed = await orderPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order", {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-rot-seal" }),
      }),
    );
    expect(placed.status).toBe(200);
    expect(connStore.rows.get(ROB)?.sealed).toBe("v1.rotated.after.place");
    expect(connStore.updates[0]).toMatchObject({
      expectSealed: "v1.initial.sealed.blob",
      sealed: "v1.rotated.after.place",
    });
    expect(JSON.stringify(orderLogState.rows)).not.toContain("v1.rotated.after.place");
    expect(JSON.stringify(orderLogState.rows)).not.toContain("v1.initial.sealed.blob");
  });

  it("new chat TradeZero files never reference webapi.tradezero.com, locates, or relay secrets", () => {
    const root = process.cwd();
    for (const rel of [
      "lib/tradeZeroOrders.ts",
      "lib/tradeZeroOrderLog.ts",
      "lib/tradeZeroPlaceOrder.ts",
      "lib/tradeZeroTradeServer.ts",
      "app/api/trading-desk/tradezero/order/route.ts",
      "app/api/trading-desk/tradezero/order/[clientOrderId]/route.ts",
      "app/api/trading-desk/tradezero/order/[clientOrderId]/clear/route.ts",
      "app/api/trading-desk/tradezero/order/[clientOrderId]/replace/route.ts",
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

describe("#613 Round 3 Gap A: Server-side unconfirmed-order block, reconcile, clear route, and desk API", () => {
  function seedLogRow(overrides: Record<string, unknown>) {
    const id = orderLogState.nextId++;
    const row: Record<string, unknown> = {
      id,
      userId: ROB,
      env: "paper",
      accountId: "PAPER-1",
      action: "place",
      clientOrderId: `rb-seed-${id}`,
      tzClientOrderId: null,
      requestHash: `hash-${id}`,
      symbol: "AAPL",
      side: "Buy",
      openClose: "Open",
      orderType: "Limit",
      quantity: 100,
      limitPrice: 185.5,
      stopPrice: null,
      timeInForce: "Day",
      route: "PAPER",
      resultStatus: "unresolved",
      resultText: null,
      httpStatus: 0,
      createdAt: "2026-12-08T15:00:00.000Z",
      ...overrides,
    };
    orderLogState.rows.push(row);
    orderLogState.byId.set(id, row);
    if (row.action === "place" && typeof row.clientOrderId === "string") {
      orderLogState.placeIndex.set(`${row.userId}\0${row.clientOrderId}`, id);
    }
    return row;
  }

  it("blocks new placements with 409 unconfirmed_order and 0 relay calls for sending, stale sending (>2m), uncertain, and unresolved rows", async () => {
    seedConnection();
    seedPaperRoutes();

    for (const status of ["sending", "uncertain", "unresolved"] as const) {
      orderLogState.rows.length = 0;
      orderLogState.byId.clear();
      orderLogState.placeIndex.clear();
      tradeRelayMock.mockReset();

      const createdAt = new Date(Date.now() - 10_000).toISOString();
      seedLogRow({
        clientOrderId: `rb-block-${status}`,
        symbol: "NVDA",
        side: "Sell",
        quantity: 250,
        resultStatus: status,
        createdAt,
      });

      const res = await orderPOST(
        sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order", {
          method: "POST",
          body: makePlaceBody({ clientOrderId: `rb-new-after-${status}` }),
        }),
      );
      expect(res.status, status).toBe(409);
      const body = await res.json();
      expect(body).toMatchObject({
        error: "unconfirmed_order",
        clientOrderId: `rb-block-${status}`,
        symbol: "NVDA",
        side: "Sell",
        quantity: 250,
        createdAt,
      });
      expect(tradeRelayMock).not.toHaveBeenCalled();
    }

    // Stale sending (> 2 minutes old): promoted to unresolved and blocks even with 0 relay calls
    orderLogState.rows.length = 0;
    orderLogState.byId.clear();
    orderLogState.placeIndex.clear();
    tradeRelayMock.mockReset();

    const staleCreatedAt = new Date(Date.now() - 3 * 60_000).toISOString();
    const staleRow = seedLogRow({
      clientOrderId: "rb-stale-sending",
      symbol: "TSLA",
      side: "Buy",
      quantity: 50,
      resultStatus: "sending",
      createdAt: staleCreatedAt,
    });

    const staleRes = await orderPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order", {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-after-stale" }),
      }),
    );
    expect(staleRes.status).toBe(409);
    expect(await staleRes.json()).toMatchObject({
      error: "unconfirmed_order",
      clientOrderId: "rb-stale-sending",
      symbol: "TSLA",
      side: "Buy",
      quantity: 50,
      createdAt: staleCreatedAt,
    });
    expect(staleRow.resultStatus).toBe("unresolved");
    expect(tradeRelayMock).not.toHaveBeenCalled();
  });

  it("reconciles unconfirmed rows via GET order route and via desk open-orders read, and returns oldest unconfirmedOrder on desk API", async () => {
    seedConnection();
    seedPaperRoutes();

    const older = seedLogRow({
      clientOrderId: "rb-unconf-old",
      symbol: "AAPL",
      side: "Buy",
      quantity: 100,
      resultStatus: "unresolved",
      createdAt: "2026-12-08T14:00:00.000Z",
    });
    const newer = seedLogRow({
      clientOrderId: "rb-unconf-new",
      symbol: "MSFT",
      side: "Sell",
      quantity: 200,
      resultStatus: "uncertain",
      createdAt: "2026-12-08T14:05:00.000Z",
    });

    // 1. Desk API returns the oldest unconfirmed order when TradeZero doesn't list either id yet
    readRelayMock
      .mockResolvedValueOnce({ ok: true, status: 200, data: [{ account: "PAPER-1", accountType: "Paper" }] })
      .mockResolvedValueOnce({ ok: true, status: 200, data: { equity: 50_000, buyingPower: 100_000 } })
      .mockResolvedValueOnce({ ok: true, status: 200, data: [] })
      .mockResolvedValueOnce({ ok: true, status: 200, data: { dayPnl: 0, pnl: [] } })
      .mockResolvedValueOnce({ ok: true, status: 200, data: [] });

    const desk1 = await deskGET();
    expect(desk1.status).toBe(200);
    const deskBody1 = await desk1.json();
    expect(deskBody1.unconfirmedOrder).toEqual({
      id: "rb-unconf-old",
      accountId: "PAPER-1",
      env: "paper",
      symbol: "AAPL",
      side: "Buy",
      quantity: 100,
      createdAt: "2026-12-08T14:00:00.000Z",
    });

    // 2. GET /order/[clientOrderId] reconciles the older row when TradeZero returns any status (e.g. Rejected)
    tradeRelayMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: {
        clientOrderId: "TZ-OLD-1",
        orderStatus: "Rejected",
        text: "R23: Insufficient buying power",
      },
    });
    const getRes = await orderGET(
      new NextRequest(
        `https://chat.robbooker.com/api/trading-desk/tradezero/order/rb-unconf-old?accountId=PAPER-1&generation=${GEN_1}`,
      ),
      { params: Promise.resolve({ clientOrderId: "rb-unconf-old" }) },
    );
    expect(getRes.status).toBe(200);
    expect(older.resultStatus).toBe("Rejected");
    expect(older.tzClientOrderId).toBe("TZ-OLD-1");

    // 3. Desk's open-orders read reconciles the remaining row (rb-unconf-new) when it appears in /orders -> unconfirmedOrder becomes null
    invalidateTradeZeroDeskCache();
    readRelayMock
      .mockResolvedValueOnce({ ok: true, status: 200, data: [{ account: "PAPER-1", accountType: "Paper" }] })
      .mockResolvedValueOnce({ ok: true, status: 200, data: { equity: 50_000, buyingPower: 100_000 } })
      .mockResolvedValueOnce({ ok: true, status: 200, data: [] })
      .mockResolvedValueOnce({ ok: true, status: 200, data: { dayPnl: 0, pnl: [] } })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: [
          {
            clientOrderId: "rb-unconf-new",
            symbol: "MSFT",
            side: "Sell",
            openClose: "Close",
            orderQuantity: 200,
            leavesQuantity: 200,
            orderStatus: "New",
            orderType: "Limit",
            limitPrice: 410,
            timeInForce: "Day",
            route: "PAPER",
          },
        ],
      });

    const desk2 = await deskGET();
    expect(desk2.status).toBe(200);
    const deskBody2 = await desk2.json();
    expect(newer.resultStatus).toBe("New");
    expect(deskBody2.unconfirmedOrder).toBeNull();

    // Now placing a new order succeeds
    seedPaperRoutes();
    tradeRelayMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: { clientOrderId: "rb-fresh-ok", orderStatus: "New", symbol: "AAPL", orderQuantity: 100 },
    });
    const afterReconcile = await orderPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order", {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-fresh-ok" }),
      }),
    );
    expect(afterReconcile.status).toBe(200);
  });

  it("POST /order/[clientOrderId]/clear enforces origin, owner gate, account/generation binding, and only clears sending/uncertain/unresolved rows", async () => {
    seedConnection({ accountId: "PAPER-1", generation: GEN_1 });
    seedPaperRoutes();

    const row = seedLogRow({
      clientOrderId: "rb-to-clear",
      resultStatus: "unresolved",
    });

    // Cross-origin -> 403
    const badOrigin = await clearPOST(
      new NextRequest("https://chat.robbooker.com/api/trading-desk/tradezero/order/rb-to-clear/clear", {
        method: "POST",
        headers: { host: "chat.robbooker.com", origin: "https://evil.example.test" },
        body: JSON.stringify({ accountId: "PAPER-1", generation: GEN_1 }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-to-clear" }) },
    );
    expect(badOrigin.status).toBe(403);

    // Another admin browser sign-in passes the gate (409 not_connected on their own id; owner's row untouched)
    auth.mockResolvedValueOnce(otherAdmin);
    const otherAdminClear = await clearPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order/rb-to-clear/clear", {
        method: "POST",
        body: JSON.stringify({ accountId: "PAPER-1", generation: GEN_1 }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-to-clear" }) },
    );
    expect(otherAdminClear.status).toBe(409);
    expect((await otherAdminClear.json()).error).toBe("not_connected");
    expect(row.resultStatus).toBe("unresolved");

    // Plain member, bot, personal API token, and agent token -> 404
    for (const refused of [
      plainMember,
      { ...rob, access: { ...adminAccess, botRooms: ["social"] } },
      { ...rob, apiToken: true },
      { ...rob, agent: { id: "agent-1" } },
    ]) {
      auth.mockResolvedValueOnce(refused);
      const denied = await clearPOST(
        sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order/rb-to-clear/clear", {
          method: "POST",
          body: JSON.stringify({ accountId: "PAPER-1", generation: GEN_1 }),
        }),
        { params: Promise.resolve({ clientOrderId: "rb-to-clear" }) },
      );
      expect(denied.status).toBe(404);
    }

    // Wrong generation -> 409 account_mismatch (row unchanged)
    const wrongGen = await clearPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order/rb-to-clear/clear", {
        method: "POST",
        body: JSON.stringify({ accountId: "PAPER-1", generation: GEN_2 }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-to-clear" }) },
    );
    expect(wrongGen.status).toBe(409);
    expect((await wrongGen.json()).error).toBe("account_mismatch");
    expect(row.resultStatus).toBe("unresolved");

    // Wrong accountId -> 409 account_mismatch (row unchanged)
    const wrongAcct = await clearPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order/rb-to-clear/clear", {
        method: "POST",
        body: JSON.stringify({ accountId: "PAPER-2", generation: GEN_1 }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-to-clear" }) },
    );
    expect(wrongAcct.status).toBe(409);
    expect(row.resultStatus).toBe("unresolved");

    // Valid clear -> 200, sets result_status='cleared_by_user', writes clear audit row, unblocks place
    const okClear = await clearPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order/rb-to-clear/clear", {
        method: "POST",
        body: JSON.stringify({ accountId: "PAPER-1", generation: GEN_1 }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-to-clear" }) },
    );
    expect(okClear.status).toBe(200);
    expect(await okClear.json()).toEqual({
      ok: true,
      clientOrderId: "rb-to-clear",
      resultStatus: "cleared_by_user",
    });
    expect(row.resultStatus).toBe("cleared_by_user");
    expect(orderLogState.rows.some((r) => r.action === "clear" && r.clientOrderId === "rb-to-clear")).toBe(true);

    // Clearing again when already cleared_by_user -> 409 not_unconfirmed
    const repeatClear = await clearPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order/rb-to-clear/clear", {
        method: "POST",
        body: JSON.stringify({ accountId: "PAPER-1", generation: GEN_1 }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-to-clear" }) },
    );
    expect(repeatClear.status).toBe(409);
    expect((await repeatClear.json()).error).toBe("not_unconfirmed");

    // Clearing a confirmed row (e.g. Filled) -> 409 not_unconfirmed, status untouched
    const filledRow = seedLogRow({ clientOrderId: "rb-filled-1", resultStatus: "Filled" });
    const clearFilled = await clearPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order/rb-filled-1/clear", {
        method: "POST",
        body: JSON.stringify({ accountId: "PAPER-1", generation: GEN_1 }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-filled-1" }) },
    );
    expect(clearFilled.status).toBe(409);
    expect(filledRow.resultStatus).toBe("Filled");
  });

  it("actual order-log helpers: findUnconfirmedTradeZeroOrder (incl. stale sending promotion), reconcileTradeZeroOrderStatus, reconcileTradeZeroOpenOrders, and clearUnconfirmedTradeZeroOrder", async () => {
    const actualLog = await vi.importActual<typeof import("@/lib/tradeZeroOrderLog")>("@/lib/tradeZeroOrderLog");

    type FakeRow = Record<string, unknown>;
    function makeFakeDb(initialRows: FakeRow[]) {
      const rows = initialRows.map((r) => ({ ...r }));
      return {
        rows,
        from: () => {
          const applyFilters = (filters: Array<(r: FakeRow) => boolean>) =>
            rows.filter((r) => filters.every((fn) => fn(r)));

          const makeSelectBuilder = () => {
            const filters: Array<(r: FakeRow) => boolean> = [];
            let limitN: number | null = null;
            const builder = {
              eq: (col: string, val: unknown) => {
                filters.push((r) => r[col] === val);
                return builder;
              },
              in: (col: string, vals: unknown[]) => {
                filters.push((r) => vals.includes(r[col]));
                return builder;
              },
              order: () => builder,
              limit: (n: number) => {
                limitN = n;
                return builder;
              },
              then: (resolveFn: (v: { data: FakeRow[]; error: null }) => void) => {
                const matched = applyFilters(filters).sort((a, b) => {
                  const ta = Date.parse(String(a.created_at ?? ""));
                  const tb = Date.parse(String(b.created_at ?? ""));
                  return ta - tb;
                });
                resolveFn({ data: limitN !== null ? matched.slice(0, limitN) : matched, error: null });
              },
            };
            return builder;
          };

          const makeUpdateBuilder = (patch: Record<string, unknown>) => {
            const filters: Array<(r: FakeRow) => boolean> = [];
            const run = () => {
              const matched = applyFilters(filters);
              for (const row of matched) {
                Object.assign(row, patch);
              }
              return matched;
            };
            const builder = {
              eq: (col: string, val: unknown) => {
                filters.push((r) => r[col] === val);
                return builder;
              },
              in: (col: string, vals: unknown[]) => {
                filters.push((r) => vals.includes(r[col]));
                return builder;
              },
              select: () => Promise.resolve({ data: run(), error: null }),
              then: (resolveFn: (v: { error: null }) => void) => {
                run();
                resolveFn({ error: null });
              },
            };
            return builder;
          };

          return {
            select: () => makeSelectBuilder(),
            update: (patch: Record<string, unknown>) => makeUpdateBuilder(patch),
          };
        },
      };
    }

    const tNow = Date.parse("2026-12-08T15:10:00.000Z");
    const db = makeFakeDb([
      {
        id: 1,
        user_id: ROB,
        env: "paper",
        account_id: "PAPER-1",
        action: "place",
        client_order_id: "rb-stale-1",
        tz_client_order_id: null,
        request_hash: "h1",
        symbol: "AAPL",
        side: "Buy",
        open_close: "Open",
        order_type: "Limit",
        quantity: 100,
        limit_price: 185,
        stop_price: null,
        time_in_force: "Day",
        route: "PAPER",
        result_status: "sending",
        result_text: null,
        http_status: null,
        created_at: "2026-12-08T15:05:00.000Z", // 5 min old -> stale sending
      },
      {
        id: 2,
        user_id: ROB,
        env: "paper",
        account_id: "PAPER-1",
        action: "place",
        client_order_id: "rb-uncert-2",
        tz_client_order_id: null,
        request_hash: "h2",
        symbol: "NVDA",
        side: "Sell",
        open_close: "Open",
        order_type: "Limit",
        quantity: 50,
        limit_price: 140,
        stop_price: null,
        time_in_force: "Day",
        route: "PAPER",
        result_status: "uncertain",
        result_text: null,
        http_status: 0,
        created_at: "2026-12-08T15:09:00.000Z",
      },
    ]);

    // 1. findUnconfirmedTradeZeroOrder picks oldest (id=1) and promotes stale sending -> unresolved
    const found = await actualLog.findUnconfirmedTradeZeroOrder(ROB, { db: db as never, nowMs: tNow });
    expect(found.status).toBe("found");
    if (found.status === "found") {
      expect(found.staleSending).toBe(true);
      expect(found.row.clientOrderId).toBe("rb-stale-1");
      expect(found.row.resultStatus).toBe("unresolved");
    }
    expect(db.rows[0].result_status).toBe("unresolved");

    // 2a. Evidence from ANOTHER account (or the live side) never touches this account's row
    expect(
      await actualLog.reconcileTradeZeroOrderStatus(
        { userId: ROB, accountId: "PAPER-2", env: "paper", clientOrderId: "rb-stale-1", orderStatus: "Filled" },
        db as never,
      ),
    ).toBe("noop");
    expect(
      await actualLog.reconcileTradeZeroOrderStatus(
        { userId: ROB, accountId: "PAPER-1", env: "live", clientOrderId: "rb-stale-1", orderStatus: "Filled" },
        db as never,
      ),
    ).toBe("noop");
    expect(db.rows[0].result_status).toBe("unresolved");

    // 2. reconcileTradeZeroOrderStatus updates rb-stale-1 to Filled
    const rec = await actualLog.reconcileTradeZeroOrderStatus(
      { userId: ROB, accountId: "PAPER-1", env: "paper", clientOrderId: "rb-stale-1", orderStatus: "Filled", tzClientOrderId: "TZ-1", httpStatus: 200 },
      db as never,
    );
    expect(rec).toBe("updated");
    expect(db.rows[0].result_status).toBe("Filled");
    expect(db.rows[0].tz_client_order_id).toBe("TZ-1");

    // 3. Reconciling an already-Filled row is a noop
    expect(
      await actualLog.reconcileTradeZeroOrderStatus(
        { userId: ROB, accountId: "PAPER-1", env: "paper", clientOrderId: "rb-stale-1", orderStatus: "Canceled" },
        db as never,
      ),
    ).toBe("noop");
    expect(db.rows[0].result_status).toBe("Filled");

    // 4. clearUnconfirmedTradeZeroOrder clears rb-uncert-2 and logs structured event; refuses Filled row
    const logs: string[] = [];
    expect(
      (await actualLog.clearUnconfirmedTradeZeroOrder({ userId: ROB, clientOrderId: "rb-stale-1" }, db as never, (l) => logs.push(l))).status,
    ).toBe("not_unconfirmed");
    const clr = await actualLog.clearUnconfirmedTradeZeroOrder(
      { userId: ROB, clientOrderId: "rb-uncert-2", accountId: "PAPER-1" },
      db as never,
      (l) => logs.push(l),
    );
    expect(clr.status).toBe("cleared");
    expect(db.rows[1].result_status).toBe("cleared_by_user");
    expect(logs).toHaveLength(1);
    expect(JSON.parse(logs[0]).event).toBe("tradezero_unconfirmed_order_cleared");

    // 5. After both are resolved/cleared, findUnconfirmedTradeZeroOrder returns none
    expect(await actualLog.findUnconfirmedTradeZeroOrder(ROB, { db: db as never, nowMs: tNow })).toEqual({
      status: "none",
    });

    // 6. reconcileTradeZeroOpenOrders reconciles any unconfirmed row found in TradeZero /orders (even Filled/Rejected)
    db.rows[1].result_status = "unresolved";
    const extracted = extractTradeZeroOrderStatuses({
      orders: [{ clientOrderId: "rb-uncert-2", orderStatus: "Rejected", text: "Bad route" }],
    });
    // Orders read from a different account with a matching id must not reconcile this row
    expect(
      await actualLog.reconcileTradeZeroOpenOrders(ROB, extracted, { accountId: "PAPER-2", env: "paper" }, db as never),
    ).toBe(0);
    expect(db.rows[1].result_status).toBe("unresolved");
    const count = await actualLog.reconcileTradeZeroOpenOrders(ROB, extracted, { accountId: "PAPER-1", env: "paper" }, db as never);
    expect(count).toBe(1);
    expect(db.rows[1].result_status).toBe("Rejected");
  });
});

describe("#613 Round 3 Gap B: 2xx unparseable -> uncertain (server) and ambiguous outcomes -> unresolved (UI)", () => {
  it("server marks 2xx unparseable response as uncertain (never Working) and runs lookup flow", async () => {
    vi.useFakeTimers();
    seedConnection();
    seedPaperRoutes();

    // Case 1: 200 with {} (no parseable order) -> marks uncertain -> lookup finds Filled on try 1
    expect(parseTradeZeroOrderResult({})).toBeNull();
    expect(parseTradeZeroOrderResult({ clientOrderId: "rb-no-status" })).toBeNull();

    tradeRelayMock
      .mockResolvedValueOnce({ ok: true, status: 200, data: { message: "accepted" } })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { clientOrderId: "TZ-FOUND-2XX", orderStatus: "Filled", priceAvg: 185.4 },
      });

    const p1 = orderPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order", {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-2xx-unparse-1" }),
      }),
    );
    await vi.runAllTimersAsync();
    const r1 = await p1;
    expect(r1.status).toBe(200);
    const b1 = await r1.json();
    expect(b1.resolvedFromUncertain).toBe(true);
    expect(b1.outcome.headline).toBe("Filled at $185.40");
    expect(tradeRelayMock.mock.calls.map((c) => c[0].action)).toEqual(["place", "getOrder"]);

    // Case 2: 200 with {} -> marks uncertain -> 3 x 404 lookup -> 504 unresolved (NEVER Working)
    tradeRelayMock.mockReset();
    tradeRelayMock
      .mockResolvedValueOnce({ ok: true, status: 200, data: {} })
      .mockResolvedValueOnce({ ok: false, notFound: true, found: false, retry: false, status: 404, error: "not_found" })
      .mockResolvedValueOnce({ ok: false, notFound: true, found: false, retry: false, status: 404, error: "not_found" })
      .mockResolvedValueOnce({ ok: false, notFound: true, found: false, retry: false, status: 404, error: "not_found" });

    const p2 = orderPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/order", {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-2xx-unparse-2" }),
      }),
    );
    await vi.runAllTimersAsync();
    const r2 = await p2;
    expect(r2.status).toBe(504);
    const b2 = await r2.json();
    expect(b2.ok).toBe(false);
    expect(b2.outcome).toBe("unresolved");
    expect(b2.clientOrderId).toBe("rb-2xx-unparse-2");
    expect(tradeRelayMock.mock.calls.map((c) => c[0].action)).toEqual(["place", "getOrder", "getOrder", "getOrder"]);
    expect(orderLogState.rows.at(-1)?.resultStatus).toBe("unresolved");
  });

  it("UI classifyPlaceOrderResponse treats network error, non-JSON, HTTP 5xx/502/504, and unexpected 200 as unresolved (keeping reviewed id & review); only explicit pre-send refusals count as not sent", () => {
    const reviewedId = "rb-review-keep-1";

    // Network error -> unresolved
    expect(classifyPlaceOrderResponse({ networkError: true, reviewedClientOrderId: reviewedId })).toEqual({
      kind: "unresolved",
      clientOrderId: reviewedId,
      clearReview: false,
      refreshDesk: true,
    });

    // Non-JSON body (null) on 200 / 502 / 504 / 400 -> unresolved
    for (const status of [200, 400, 502, 504]) {
      expect(
        classifyPlaceOrderResponse({ httpStatus: status, body: null, reviewedClientOrderId: reviewedId }),
        `non-JSON ${status}`,
      ).toEqual({
        kind: "unresolved",
        clientOrderId: reviewedId,
        clearReview: false,
        refreshDesk: true,
      });
    }

    // HTTP 5xx (500, 502, 503, 504) with JSON body -> unresolved
    for (const status of [500, 502, 503, 504]) {
      expect(
        classifyPlaceOrderResponse({
          httpStatus: status,
          body: { error: "gateway_error", message: "Bad gateway" },
          reviewedClientOrderId: reviewedId,
        }),
        `HTTP ${status}`,
      ).toEqual({
        kind: "unresolved",
        clientOrderId: reviewedId,
        clearReview: false,
        refreshDesk: true,
      });
    }

    // 200 with unexpected body -> unresolved
    for (const bad200 of [{}, { ok: true }, { ok: true, clientOrderId: reviewedId }, { ok: false, message: "huh" }]) {
      expect(
        classifyPlaceOrderResponse({ httpStatus: 200, body: bad200, reviewedClientOrderId: reviewedId }),
      ).toEqual({
        kind: "unresolved",
        clientOrderId: reviewedId,
        clearReview: false,
        refreshDesk: true,
      });
    }

    // 401 reconnect during uncertain lookup (outcome: "unresolved") -> unresolved
    expect(
      classifyPlaceOrderResponse({
        httpStatus: 401,
        body: { error: "reconnect_required", outcome: "unresolved", clientOrderId: reviewedId },
        reviewedClientOrderId: reviewedId,
      }),
    ).toEqual({
      kind: "unresolved",
      clientOrderId: reviewedId,
      clearReview: false,
      refreshDesk: true,
    });

    // Explicit pre-send refusals -> not_sent
    for (const [status, error, extra] of [
      [400, "invalid_symbol", {}],
      [400, "max_value_exceeded", {}],
      [400, "route_not_allowed", {}],
      [403, "live_trading_off", {}],
      [409, "duplicate_client_order_id", {}],
      [409, "account_mismatch", {}],
      [
        409,
        "unconfirmed_order",
        { clientOrderId: "rb-old-9", symbol: "AAPL", side: "Buy", quantity: 100, createdAt: "2026-12-08T14:00:00Z" },
      ],
    ] as const) {
      const classified = classifyPlaceOrderResponse({
        httpStatus: status,
        body: { error, message: `Refused: ${error}`, ...extra },
        reviewedClientOrderId: reviewedId,
      });
      expect(classified.kind, error).toBe("not_sent");
      if (classified.kind === "not_sent" && error === "unconfirmed_order") {
        expect(classified.unconfirmedOrder?.id).toBe("rb-old-9");
        expect(classified.refreshDesk).toBe(true);
      }
    }

    // Well-formed 200 confirmed reply -> confirmed
    expect(
      classifyPlaceOrderResponse({
        httpStatus: 200,
        body: { ok: true, clientOrderId: "TZ-99", outcome: { kind: "ok", headline: "Working" } },
        reviewedClientOrderId: reviewedId,
      }),
    ).toEqual({
      kind: "confirmed",
      clientOrderId: "TZ-99",
      feedback: { kind: "ok", headline: "Working", detail: "Order ID TZ-99" },
    });

    // Server sync hydrates banner on reload and clears automatically when reconciled on server
    const t0 = 1_750_000_000_000;
    const fromReload = syncUnresolvedOrderWithServer(
      null,
      { id: "rb-server-1", accountId: "PAPER-1", env: "paper", symbol: "AAPL", side: "Buy", quantity: 100, createdAt: new Date(t0).toISOString() },
      { accountId: "PAPER-1", generation: GEN_1 },
      t0 + 10_000,
    );
    expect(fromReload?.clientOrderId).toBe("rb-server-1");
    expect(fromReload?.seenOnServer).toBe(true);
    expect(canPlaceNewOrder({ submitting: false, unresolved: fromReload })).toBe(false);

    // Server reconciled it -> auto-clears
    expect(
      syncUnresolvedOrderWithServer(fromReload, null, { accountId: "PAPER-1", generation: GEN_1 }, t0 + 20_000),
    ).toBeNull();

    // Local-only unresolved (never seen on server) stays active if server returns null
    const localOnly = createUnresolvedOrderState({
      clientOrderId: "rb-local-netdrop",
      accountId: "PAPER-1",
      generation: GEN_1,
      nowMs: t0,
    });
    expect(
      syncUnresolvedOrderWithServer(localOnly, null, { accountId: "PAPER-1", generation: GEN_1 }, t0 + 5_000),
    ).toBe(localOnly);
  });
});

describe("#613 Round 3 Gap C: Confirmation binding & invalidation on account/generation change", () => {
  it("invalidates Cancel-all, single-order Cancel, and Order Review confirmations when accountId or generation changes", () => {
    const cancelAll = { accountId: "PAPER-1", generation: GEN_1, count: 3 };
    expect(hasConnectionBindingChanged(cancelAll, { accountId: "PAPER-1", generation: GEN_1 })).toBe(false);
    expect(reconcileCancelAllConfirmation(cancelAll, { accountId: "PAPER-1", generation: GEN_1 })).toEqual({
      confirmation: cancelAll,
      notice: null,
    });
    // Account changed -> closes confirmation and shows exact notice
    expect(reconcileCancelAllConfirmation(cancelAll, { accountId: "PAPER-2", generation: GEN_1 })).toEqual({
      confirmation: null,
      notice: ACCOUNT_CHANGED_CONFIRMATION_MESSAGE,
    });
    // Generation changed -> closes confirmation and shows exact notice
    expect(reconcileCancelAllConfirmation(cancelAll, { accountId: "PAPER-1", generation: GEN_2 })).toEqual({
      confirmation: null,
      notice: ACCOUNT_CHANGED_CONFIRMATION_MESSAGE,
    });

    // Single-order Cancel confirmation
    const cancelOne = { orderId: "rb-ord-1", accountId: "PAPER-1", generation: GEN_1 };
    expect(reconcileCancelOrderConfirmation(cancelOne, { accountId: "PAPER-1", generation: GEN_1 })).toEqual({
      confirmation: cancelOne,
      notice: null,
    });
    expect(reconcileCancelOrderConfirmation(cancelOne, { accountId: "PAPER-2", generation: GEN_1 })).toEqual({
      confirmation: null,
      notice: ACCOUNT_CHANGED_CONFIRMATION_MESSAGE,
    });
    expect(reconcileCancelOrderConfirmation(cancelOne, { accountId: "PAPER-1", generation: GEN_2 })).toEqual({
      confirmation: null,
      notice: ACCOUNT_CHANGED_CONFIRMATION_MESSAGE,
    });

    // Order Review step
    const validated = validateTradeZeroOrder(makeOrder());
    expect(validated.ok).toBe(true);
    if (validated.ok) {
      const review = { order: validated.order, accountId: "PAPER-1", generation: GEN_1, env: "paper" as const };
      expect(reconcileOrderReview(review, { accountId: "PAPER-1", generation: GEN_1 })).toEqual({
        review,
        notice: null,
      });
      expect(reconcileOrderReview(review, { accountId: "PAPER-2", generation: GEN_1 })).toEqual({
        review: null,
        notice: ACCOUNT_CHANGED_CONFIRMATION_MESSAGE,
      });
      expect(reconcileOrderReview(review, { accountId: "PAPER-1", generation: GEN_2 })).toEqual({
        review: null,
        notice: ACCOUNT_CHANGED_CONFIRMATION_MESSAGE,
      });
    }
  });

  it("cancel-all route accepts captured count and logs it while rejecting invalid counts", async () => {
    seedConnection({ env: "paper", accountId: "PAPER-1", generation: GEN_1 });

    // Invalid count -> 400, 0 relay calls
    const badCount = await cancelAllPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/orders/cancel-all", {
        method: "POST",
        body: JSON.stringify({ accountId: "PAPER-1", generation: GEN_1, count: 0 }),
      }),
    );
    expect(badCount.status).toBe(400);
    expect((await badCount.json()).error).toBe("invalid_count");
    expect(tradeRelayMock).not.toHaveBeenCalled();

    // Valid captured { accountId, generation, count } -> 200 and logged with quantity=3
    tradeRelayMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: { message: "Cancel Request Submitted Successfully" },
    });
    const okCount = await cancelAllPOST(
      sameOriginReq("https://chat.robbooker.com/api/trading-desk/tradezero/orders/cancel-all", {
        method: "POST",
        body: JSON.stringify({ accountId: "PAPER-1", generation: GEN_1, count: 3 }),
      }),
    );
    expect(okCount.status).toBe(200);
    expect(orderLogState.rows.at(-1)).toMatchObject({
      action: "cancel_all",
      quantity: 3,
      resultStatus: "submitted",
    });
  });
});


describe("#613 review round 3 fixes", () => {
  it("a generic {status:'OK'} or an order without an id is never confirmed order evidence", () => {
    expect(parseTradeZeroOrderResult({ status: "OK" })).toBeNull();
    expect(parseTradeZeroOrderResult({ orderStatus: "New" })).toBeNull();
    expect(parseTradeZeroOrderResult({ clientOrderId: "rb-1", status: "New" })).toBeNull();
    expect(parseTradeZeroOrderResult({ clientOrderId: "rb-1", orderStatus: "OK" })).toBeNull();
    expect(parseTradeZeroOrderResult({ clientOrderId: "rb-1", orderStatus: "New" })?.orderStatus).toBe("New");
  });

  it("a malformed relay reply to place is uncertain (keeps the block), not a plain failure", async () => {
    const actualRelay = await vi.importActual<typeof import("@/lib/tradeZeroRelay")>("@/lib/tradeZeroRelay");
    const cfg = {
      relayUrl: RELAY_URL,
      sharedKey: SHARED_KEY,
      redirectUri: "https://chat.robbooker.com/api/trading-desk/tradezero/callback",
    };
    const order = {
      securityType: "Stock",
      symbol: "AAPL",
      side: "Buy",
      openClose: "Open",
      orderType: "Limit",
      orderQuantity: 1,
      timeInForce: "Day",
      limitPrice: 1,
      clientOrderId: "rb-odd-1",
      route: "PAPER",
    };
    for (const body of [{}, { status: "OK" }, { ok: true }]) {
      const res = await actualRelay.tradeTradeZeroRelay(
        { action: "place", sealed: "s", accountId: "PAPER-1", order } as never,
        {
          config: cfg,
          fetchImpl: vi.fn(async () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })) as never,
        },
      );
      expect(res.ok).toBe(false);
      expect((res as { uncertain?: boolean }).uncertain).toBe(true);
      expect((res as { clientOrderId?: string }).clientOrderId).toBe("rb-odd-1");
    }
  });

  it("reserve: a unique conflict that is not this order id means another order is unconfirmed (blocked)", async () => {
    const actualLog = await vi.importActual<typeof import("@/lib/tradeZeroOrderLog")>("@/lib/tradeZeroOrderLog");
    const db = {
      from: () => ({
        insert: () => ({
          select: () => ({
            single: async () => ({ data: null, error: { code: "23505", message: "duplicate key" } }),
          }),
        }),
        select: () => ({
          eq: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
        }),
      }),
    };
    const res = await actualLog.reserveTradeZeroPlaceOrder(
      {
        userId: ROB,
        env: "paper",
        accountId: "PAPER-1",
        clientOrderId: "rb-second",
        requestHash: "h",
        symbol: "AAPL",
        side: "Buy",
        openClose: "Open",
        orderType: "Limit",
        quantity: 1,
        limitPrice: 1,
        stopPrice: null,
        timeInForce: "Day",
        route: "PAPER",
      },
      db as never,
      () => {},
    );
    expect(res).toEqual({ status: "blocked" });
  });

  it("clear only touches the order logged for that account", async () => {
    const actualLog = await vi.importActual<typeof import("@/lib/tradeZeroOrderLog")>("@/lib/tradeZeroOrderLog");
    const filters: Array<[string, unknown]> = [];
    const chain: Record<string, unknown> = {};
    chain.eq = (col: string, val: unknown) => {
      filters.push([col, val]);
      return chain;
    };
    chain.in = () => chain;
    chain.select = async () => ({ data: [], error: null });
    const db = { from: () => ({ update: () => chain }) };
    const res = await actualLog.clearUnconfirmedTradeZeroOrder(
      { userId: ROB, clientOrderId: "rb-a", accountId: "PAPER-A" },
      db as never,
      () => {},
    );
    expect(res.status).toBe("not_unconfirmed");
    expect(filters).toContainEqual(["account_id", "PAPER-A"]);
    expect(filters.filter(([c]) => c === "account_id").every(([, v]) => v === "PAPER-A")).toBe(true);
    // No account -> nothing is cleared at all
    filters.length = 0;
    const none = await actualLog.clearUnconfirmedTradeZeroOrder({ userId: ROB, clientOrderId: "rb-a" }, db as never, () => {});
    expect(none.status).toBe("not_unconfirmed");
    expect(filters).toHaveLength(0);
  });
});

describe("#615 Day+ default outside regular hours", () => {
  const routeWithDayPlus: TradeZeroRouteInfo = {
    routeName: "SMART",
    orderTypes: ["Market", "Limit", "Stop", "StopLimit"],
    securityTypes: ["Stock"],
    timesInForce: ["Day", "Day_Plus", "GoodTillCancel", "GTC_Plus"],
  };
  const routeWithoutDayPlus: TradeZeroRouteInfo = {
    routeName: "NSDQ",
    orderTypes: ["Market", "Limit", "Stop", "StopLimit"],
    securityTypes: ["Stock"],
    timesInForce: ["Day", "GoodTillCancel"],
  };

  it("switches at exact 09:29:59 / 09:30:00 and 15:59:59 / 16:00:00 ET boundaries, weekends, and March/November DST dates", () => {
    // Winter (EST = UTC-5): Tuesday 2026-12-08
    expect(defaultTradeZeroTimeInForce(new Date("2026-12-08T14:29:59Z"), "Limit", routeWithDayPlus)).toBe("Day_Plus"); // 09:29:59 ET
    expect(defaultTradeZeroTimeInForce(new Date("2026-12-08T14:30:00Z"), "Limit", routeWithDayPlus)).toBe("Day"); // 09:30:00 ET
    expect(defaultTradeZeroTimeInForce(new Date("2026-12-08T20:59:59Z"), "Limit", routeWithDayPlus)).toBe("Day"); // 15:59:59 ET
    expect(defaultTradeZeroTimeInForce(new Date("2026-12-08T21:00:00Z"), "Limit", routeWithDayPlus)).toBe("Day_Plus"); // 16:00:00 ET

    // Saturday (even at 11:00 ET) -> Day_Plus
    expect(defaultTradeZeroTimeInForce(new Date("2026-12-12T16:00:00Z"), "Limit", routeWithDayPlus)).toBe("Day_Plus");
    // Sunday -> Day_Plus
    expect(defaultTradeZeroTimeInForce(new Date("2026-12-13T16:00:00Z"), "StopLimit", routeWithDayPlus)).toBe("Day_Plus");

    // DST Spring Forward: 2026-03-08 02:00 EST -> 03:00 EDT (UTC-4)
    // Friday before spring-forward (EST = UTC-5): 14:29:59Z = 09:29:59 ET, 14:30:00Z = 09:30:00 ET
    expect(defaultTradeZeroTimeInForce(new Date("2026-03-06T14:29:59Z"), "Limit", routeWithDayPlus)).toBe("Day_Plus");
    expect(defaultTradeZeroTimeInForce(new Date("2026-03-06T14:30:00Z"), "Limit", routeWithDayPlus)).toBe("Day");
    // Monday after spring-forward (EDT = UTC-4): 13:29:59Z = 09:29:59 ET, 13:30:00Z = 09:30:00 ET, 19:59:59Z = 15:59:59 ET, 20:00:00Z = 16:00:00 ET
    expect(defaultTradeZeroTimeInForce(new Date("2026-03-09T13:29:59Z"), "Limit", routeWithDayPlus)).toBe("Day_Plus");
    expect(defaultTradeZeroTimeInForce(new Date("2026-03-09T13:30:00Z"), "Limit", routeWithDayPlus)).toBe("Day");
    expect(defaultTradeZeroTimeInForce(new Date("2026-03-09T19:59:59Z"), "Limit", routeWithDayPlus)).toBe("Day");
    expect(defaultTradeZeroTimeInForce(new Date("2026-03-09T20:00:00Z"), "Limit", routeWithDayPlus)).toBe("Day_Plus");

    // DST Fall Back: 2026-11-01 02:00 EDT -> 01:00 EST (UTC-5)
    // Friday before fall-back (EDT = UTC-4): 13:30:00Z = 09:30:00 ET, 20:00:00Z = 16:00:00 ET
    expect(defaultTradeZeroTimeInForce(new Date("2026-10-30T13:30:00Z"), "Limit", routeWithDayPlus)).toBe("Day");
    expect(defaultTradeZeroTimeInForce(new Date("2026-10-30T20:00:00Z"), "Limit", routeWithDayPlus)).toBe("Day_Plus");
    // Monday after fall-back (EST = UTC-5): 14:29:59Z = 09:29:59 ET, 14:30:00Z = 09:30:00 ET, 20:59:59Z = 15:59:59 ET, 21:00:00Z = 16:00:00 ET
    expect(defaultTradeZeroTimeInForce(new Date("2026-11-02T14:29:59Z"), "Limit", routeWithDayPlus)).toBe("Day_Plus");
    expect(defaultTradeZeroTimeInForce(new Date("2026-11-02T14:30:00Z"), "Limit", routeWithDayPlus)).toBe("Day");
    expect(defaultTradeZeroTimeInForce(new Date("2026-11-02T20:59:59Z"), "Limit", routeWithDayPlus)).toBe("Day");
    expect(defaultTradeZeroTimeInForce(new Date("2026-11-02T21:00:00Z"), "Limit", routeWithDayPlus)).toBe("Day_Plus");
  });

  it("keeps Day for Market and Stop orders and for routes without Day_Plus", () => {
    const afterHours = new Date("2026-12-08T22:00:00Z"); // 17:00 ET
    expect(defaultTradeZeroTimeInForce(afterHours, "Market", routeWithDayPlus)).toBe("Day");
    expect(defaultTradeZeroTimeInForce(afterHours, "Stop", routeWithDayPlus)).toBe("Day");
    expect(defaultTradeZeroTimeInForce(afterHours, "Limit", routeWithDayPlus)).toBe("Day_Plus");
    expect(defaultTradeZeroTimeInForce(afterHours, "StopLimit", routeWithDayPlus)).toBe("Day_Plus");

    // Route without Day_Plus stays Day even outside regular hours
    expect(defaultTradeZeroTimeInForce(afterHours, "Limit", routeWithoutDayPlus)).toBe("Day");
    expect(defaultTradeZeroTimeInForce(afterHours, "StopLimit", routeWithoutDayPlus)).toBe("Day");

    // Helper validity checks for manual TIF preservation
    expect(isOrderTypeTifValid("Limit", "GoodTillCancel", routeWithDayPlus)).toBe(true);
    expect(isOrderTypeTifValid("Market", "GoodTillCancel", routeWithDayPlus)).toBe(false);
    expect(isOrderTypeTifValid("Market", "Day_Plus", routeWithDayPlus)).toBe(false);
    expect(isOrderTypeTifValid("Stop", "Day_Plus", routeWithDayPlus)).toBe(false);
    expect(isOrderTypeTifValid("Limit", "Day_Plus", routeWithoutDayPlus)).toBe(false);
  });
});

describe("#615 Position -> ticket and open order -> ticket pure mappings", () => {
  it("maps long positions to Sell and short positions to Cover with absolute share count", () => {
    expect(positionToTicketFill({ symbol: " aapl ", side: "Long", shares: 250 })).toEqual({
      symbol: "AAPL",
      action: "Sell",
      shares: "250",
    });
    expect(positionToTicketFill({ symbol: "nvda", side: "Short", shares: -400 })).toEqual({
      symbol: "NVDA",
      action: "Cover",
      shares: "400",
    });
  });

  it("maps open orders (both DeskOrder and raw side/openClose shapes) into ticket edit drafts using remaining/leaves quantity", () => {
    // DeskOrder: partially filled Stop Limit Cover order
    expect(
      openOrderToTicketDraft({
        id: "rb-open-1",
        symbol: "tsla",
        side: "Cover",
        type: "Stop Limit",
        tif: "GTC+",
        qty: 300,
        remaining: 120,
        limitPrice: 12.55,
        stopPrice: 12.4,
        price: "Stop 12.40 · Lmt 12.55",
        route: "SMART",
      }),
    ).toEqual({
      editingOrderId: "rb-open-1",
      seenExecuted: 180,
      action: "Cover",
      symbol: "TSLA",
      shares: "120",
      orderType: "StopLimit",
      limitPrice: "12.55",
      stopPrice: "12.40",
      timeInForce: "GTC_Plus",
      route: "SMART",
    });

    // Raw TradeZero side + openClose + leavesQuantity + sub-$1 limit price
    expect(
      openOrderToTicketDraft({
        clientOrderId: "TZ-77",
        symbol: "PENN",
        side: "Sell",
        openClose: "Open",
        orderType: "Limit",
        timeInForce: "Day_Plus",
        orderQuantity: 1000,
        leavesQuantity: 600,
        limitPrice: 0.7425,
        route: "ARCA",
      }),
    ).toEqual({
      editingOrderId: "TZ-77",
      seenExecuted: 400,
      action: "Short",
      symbol: "PENN",
      shares: "600",
      orderType: "Limit",
      limitPrice: "0.7425",
      stopPrice: "",
      timeInForce: "Day_Plus",
      route: "ARCA",
    });

    // Fallback parsing from formatted price label when numeric prices are omitted
    expect(
      openOrderToTicketDraft({
        id: "rb-open-3",
        symbol: "AAPL",
        side: "Buy",
        openClose: "Close",
        type: "Stop",
        tif: "Day",
        remaining: 50,
        price: "Stop 1,025.50",
        route: "PAPER",
      }),
    ).toEqual({
      editingOrderId: "rb-open-3",
      seenExecuted: 0,
      action: "Cover",
      symbol: "AAPL",
      shares: "50",
      orderType: "Stop",
      limitPrice: "",
      stopPrice: "1025.50",
      timeInForce: "Day",
      route: "PAPER",
    });

    // Replace review sentence starts with "Replace order <id> with: …"
    const validated = validateTradeZeroOrder(makeOrder({ symbol: "AAPL", limitPrice: 186.25, route: "SMART" }));
    expect(validated.ok).toBe(true);
    if (validated.ok) {
      expect(formatReplaceOrderReviewSentence("rb-old-1", validated.order, "paper", "PAPER-1")).toBe(
        "Replace order rb-old-1 with: Buy 100 AAPL at a limit of $186.25, good for the day, route SMART, paper account PAPER-1",
      );
    }
  });
});

describe("#615 Replace open order route (POST /api/trading-desk/tradezero/order/[clientOrderId]/replace)", () => {
  const replaceUrl = (id = "rb-old-1") =>
    `https://chat.robbooker.com/api/trading-desk/tradezero/order/${id}/replace`;

  it("enforces origin and owner gates and returns 409 on accountId/generation mismatch with 0 relay calls", async () => {
    seedConnection({ accountId: "PAPER-1", generation: GEN_1 });
    seedPaperRoutes();

    // Cross-origin -> 403, 0 relay calls
    const badOrigin = await replacePOST(
      new NextRequest(replaceUrl(), {
        method: "POST",
        headers: { host: "chat.robbooker.com", origin: "https://evil.example.test" },
        body: makePlaceBody({ clientOrderId: "rb-new-1" }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-old-1" }) },
    );
    expect(badOrigin.status).toBe(403);

    // Another admin browser sign-in passes the gate (409 not_connected on their own id, 0 relay calls)
    auth.mockResolvedValueOnce(otherAdmin);
    const otherAdminReplace = await replacePOST(
      sameOriginReq(replaceUrl(), {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-new-1" }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-old-1" }) },
    );
    expect(otherAdminReplace.status).toBe(409);
    expect((await otherAdminReplace.json()).error).toBe("not_connected");

    // Plain member, bot, personal API token, and agent token -> 404, 0 relay calls
    for (const refused of [
      plainMember,
      { ...rob, access: { ...adminAccess, botRooms: ["social"] } },
      { ...rob, apiToken: true },
      { ...rob, agent: { id: "agent-1" } },
    ]) {
      auth.mockResolvedValueOnce(refused);
      const denied = await replacePOST(
        sameOriginReq(replaceUrl(), {
          method: "POST",
          body: makePlaceBody({ clientOrderId: "rb-new-1" }),
        }),
        { params: Promise.resolve({ clientOrderId: "rb-old-1" }) },
      );
      expect(denied.status).toBe(404);
    }

    // Wrong generation -> 409, 0 relay calls
    const wrongGen = await replacePOST(
      sameOriginReq(replaceUrl(), {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-new-1" }, { accountId: "PAPER-1", generation: GEN_2 }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-old-1" }) },
    );
    expect(wrongGen.status).toBe(409);
    expect((await wrongGen.json()).message).toBe(ACCOUNT_MISMATCH_MESSAGE);

    // Wrong accountId -> 409, 0 relay calls
    const wrongAcct = await replacePOST(
      sameOriginReq(replaceUrl(), {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-new-1" }, { accountId: "PAPER-2", generation: GEN_1 }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-old-1" }) },
    );
    expect(wrongAcct.status).toBe(409);
    expect((await wrongAcct.json()).message).toBe(ACCOUNT_MISMATCH_MESSAGE);

    expect(tradeRelayMock).not.toHaveBeenCalled();
  });

  it("outcome 1 (replaced): cancels old order, places new order, logs both steps, and forwards rotated seal", async () => {
    seedConnection({ accountId: "PAPER-1", generation: GEN_1 });
    seedPaperRoutes();

    tradeRelayMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        sealed: "v1.rotated.after.cancel",
        accessExpiresAt: 1_750_000_900_000,
        data: { clientOrderId: "rb-old-1", orderStatus: "Canceled", symbol: "AAPL", orderQuantity: 100, executed: 0 },
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { clientOrderId: "TZ-NEW-1", orderStatus: "New", symbol: "AAPL", orderQuantity: 150, limitPrice: 186 },
      });

    const res = await replacePOST(
      sameOriginReq(replaceUrl("rb-old-1"), {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-new-1", orderQuantity: 150, limitPrice: 186 }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-old-1" }) },
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      ok: true,
      outcome: "replaced",
      message: "Order updated.",
      cancelledOrderId: "rb-old-1",
      clientOrderId: "TZ-NEW-1",
    });

    // Exactly one cancel and one place relay call; place receives the rotated seal from cancel
    expect(tradeRelayMock.mock.calls.map((c) => c[0].action)).toEqual(["cancel", "place"]);
    expect(tradeRelayMock.mock.calls[0][0].clientOrderId).toBe("rb-old-1");
    expect(tradeRelayMock.mock.calls[1][0].sealed).toBe("v1.rotated.after.cancel");
    expect(tradeRelayMock.mock.calls[1][0].order.clientOrderId).toBe("rb-new-1");

    // Claim row (action='cancel') was created first, then place row reserved, then claim marked 'replaced' and place 'New'
    expect(orderLogState.rows.map((r) => r.action)).toEqual(["cancel", "place"]);
    expect(orderLogState.rows[0]).toMatchObject({
      action: "cancel",
      clientOrderId: "rb-old-1",
      resultStatus: "replaced",
      httpStatus: 200,
    });
    expect(orderLogState.rows[1]).toMatchObject({
      action: "place",
      clientOrderId: "rb-new-1",
      tzClientOrderId: "TZ-NEW-1",
      resultStatus: "New",
      httpStatus: 200,
    });

    // UI classifier confirms replaced
    expect(
      classifyReplaceOrderResponse({
        httpStatus: 200,
        body,
        reviewedClientOrderId: "rb-new-1",
        oldOrderId: "rb-old-1",
      }),
    ).toEqual({
      kind: "replaced",
      clientOrderId: "TZ-NEW-1",
      feedback: { kind: "ok", headline: "Order updated.", detail: "Order ID TZ-NEW-1" },
    });
  });

  it("outcome 2 (cancel_failed): cancel 404 or non-2xx places nothing (1 cancel, 0 place) with exact messages", async () => {
    seedConnection({ accountId: "PAPER-1", generation: GEN_1 });
    seedPaperRoutes();

    // Cancel 404 -> nothing placed, exact 404 copy
    tradeRelayMock.mockResolvedValueOnce({
      ok: false,
      notFound: true,
      retry: false,
      status: 404,
      error: "not_found",
    });

    const r404 = await replacePOST(
      sameOriginReq(replaceUrl("rb-gone-1"), {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-new-404" }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-gone-1" }) },
    );
    expect(r404.status).toBe(404);
    const b404 = await r404.json();
    expect(b404).toMatchObject({
      ok: false,
      outcome: "cancel_failed",
      error: "order_not_found",
      message: "That order is already filled or finished.",
    });
    expect(tradeRelayMock.mock.calls.map((c) => c[0].action)).toEqual(["cancel"]);
    expect(orderLogState.rows.map((r) => r.action)).toEqual(["cancel", "place"]);
    expect(orderLogState.rows[0]).toMatchObject({
      action: "cancel",
      clientOrderId: "rb-gone-1",
      resultStatus: "replaced",
      httpStatus: 404,
    });
    expect(orderLogState.rows[1]).toMatchObject({
      action: "place",
      clientOrderId: "rb-new-404",
      resultStatus: "not_sent",
      resultText: "That order is already filled or finished.",
      httpStatus: 404,
    });

    // Cancel 403 -> nothing placed, "That order couldn't be changed: <reason>. It was left as it was."
    tradeRelayMock.mockReset();
    orderLogState.rows.length = 0;
    tradeRelayMock.mockResolvedValueOnce({
      ok: false,
      retry: false,
      status: 403,
      error: "tradezero_error",
      text: "Cancel rejected by venue",
    });

    const r403 = await replacePOST(
      sameOriginReq(replaceUrl("rb-locked-1"), {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-new-403" }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-locked-1" }) },
    );
    expect(r403.status).toBe(403);
    const b403 = await r403.json();
    expect(b403).toMatchObject({
      ok: false,
      outcome: "cancel_failed",
      message: "That order couldn't be changed: Cancel rejected by venue. It was left as it was.",
    });
    expect(tradeRelayMock.mock.calls.map((c) => c[0].action)).toEqual(["cancel"]);
    expect(orderLogState.rows.map((r) => r.action)).toEqual(["cancel", "place"]);
    expect(orderLogState.rows[0]).toMatchObject({
      action: "cancel",
      clientOrderId: "rb-locked-1",
      resultStatus: "replace_abandoned",
      httpStatus: 403,
    });
    expect(orderLogState.rows[1]).toMatchObject({
      action: "place",
      clientOrderId: "rb-new-403",
      resultStatus: "not_sent",
      httpStatus: 403,
    });
  });

  it("outcome 3 (cancelled_not_replaced): cancel ok then TradeZero rejects new order (200 Rejected or 400)", async () => {
    seedConnection({ accountId: "PAPER-1", generation: GEN_1 });
    seedPaperRoutes();

    // Case A: TradeZero answers 200 with orderStatus "Rejected"
    tradeRelayMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { clientOrderId: "rb-old-rej1", orderStatus: "Canceled", executed: 0 },
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { clientOrderId: "rb-new-rej1", orderStatus: "Rejected", text: "R23: Insufficient buying power" },
      });

    const r1 = await replacePOST(
      sameOriginReq(replaceUrl("rb-old-rej1"), {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-new-rej1" }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-old-rej1" }) },
    );
    expect(r1.status).toBe(200);
    const b1 = await r1.json();
    expect(b1).toMatchObject({
      ok: false,
      outcome: "cancelled_not_replaced",
      cancelledOrderId: "rb-old-rej1",
      clientOrderId: "rb-new-rej1",
      message:
        "The old order was cancelled, but TradeZero rejected the new one: R23: Insufficient buying power. No order is working now.",
    });
    expect(tradeRelayMock.mock.calls.map((c) => c[0].action)).toEqual(["cancel", "place"]);
    expect(orderLogState.rows.map((r) => r.action)).toEqual(["cancel", "place"]);
    expect(tradeRelayMock.mock.calls[0][0]).toMatchObject({ action: "cancel", forReplace: true });
    expect(orderLogState.rows[0].resultStatus).toBe("replaced");
    expect(orderLogState.rows[1].resultStatus).toBe("Rejected");

    // Case B: TradeZero answers HTTP 400 on place
    tradeRelayMock.mockReset();
    orderLogState.rows.length = 0;
    tradeRelayMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { clientOrderId: "rb-old-rej2", orderStatus: "Canceled", executed: 0 },
      })
      .mockResolvedValueOnce({
        ok: false,
        retry: false,
        status: 400,
        error: "tradezero_error",
        text: "Invalid limit price",
      });

    const r2 = await replacePOST(
      sameOriginReq(replaceUrl("rb-old-rej2"), {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-new-rej2" }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-old-rej2" }) },
    );
    expect(r2.status).toBe(400);
    const b2 = await r2.json();
    expect(b2).toMatchObject({
      ok: false,
      outcome: "cancelled_not_replaced",
      message:
        "The old order was cancelled, but TradeZero rejected the new one: Invalid limit price. No order is working now.",
    });
    expect(tradeRelayMock.mock.calls.map((c) => c[0].action)).toEqual(["cancel", "place"]);
    expect(orderLogState.rows.map((r) => r.action)).toEqual(["cancel", "place"]);
    expect(orderLogState.rows[0].resultStatus).toBe("replaced");
  });

  it("outcome 4 (cancelled_unconfirmed): cancel ok then new order uncertain/unresolved uses lookup flow and blocks subsequent placements", async () => {
    vi.useFakeTimers();
    seedConnection({ accountId: "PAPER-1", generation: GEN_1 });
    seedPaperRoutes();

    tradeRelayMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { clientOrderId: "rb-old-unc", orderStatus: "Canceled", executed: 0 },
      })
      .mockResolvedValueOnce({ ok: false, uncertain: true, status: 0, clientOrderId: "rb-new-unc" })
      .mockResolvedValueOnce({ ok: false, notFound: true, found: false, retry: false, status: 404, error: "not_found" })
      .mockResolvedValueOnce({ ok: false, notFound: true, found: false, retry: false, status: 404, error: "not_found" })
      .mockResolvedValueOnce({ ok: false, notFound: true, found: false, retry: false, status: 404, error: "not_found" });

    const p = replacePOST(
      sameOriginReq(replaceUrl("rb-old-unc"), {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-new-unc" }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-old-unc" }) },
    );
    await vi.runAllTimersAsync();
    const res = await p;

    expect(res.status).toBe(504);
    const body = await res.json();
    expect(body).toMatchObject({
      ok: false,
      outcome: "cancelled_unconfirmed",
      cancelledOrderId: "rb-old-unc",
      clientOrderId: "rb-new-unc",
      message: formatReplaceUnresolvedBannerMessage("rb-old-unc", "rb-new-unc"),
    });
    expect(body.message).toContain("old order");
    expect(body.message).toContain("cancelled");

    // Exactly 1 cancel, 1 place, and 3 getOrder lookups (never resends place)
    expect(tradeRelayMock.mock.calls.map((c) => c[0].action)).toEqual([
      "cancel",
      "place",
      "getOrder",
      "getOrder",
      "getOrder",
    ]);
    expect(orderLogState.rows.map((r) => r.action)).toEqual(["cancel", "place"]);
    expect(orderLogState.rows[0]).toMatchObject({
      action: "cancel",
      clientOrderId: "rb-old-unc",
      resultStatus: "replaced",
    });
    expect(orderLogState.rows[1]).toMatchObject({
      action: "place",
      clientOrderId: "rb-new-unc",
      resultStatus: "unresolved",
      httpStatus: 0,
    });

    // While unresolved, a subsequent replace is blocked BEFORE cancelling (0 relay calls)
    tradeRelayMock.mockReset();
    const blocked = await replacePOST(
      sameOriginReq(replaceUrl("rb-other-old"), {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-other-new" }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-other-old" }) },
    );
    expect(blocked.status).toBe(409);
    expect((await blocked.json()).error).toBe("unconfirmed_order");
    expect(tradeRelayMock).not.toHaveBeenCalled();

    // UI classifier maps cancelled_unconfirmed to unresolved state with cancelled copy
    expect(
      classifyReplaceOrderResponse({
        httpStatus: 504,
        body,
        reviewedClientOrderId: "rb-new-unc",
        oldOrderId: "rb-old-unc",
      }),
    ).toMatchObject({
      kind: "cancelled_unconfirmed",
      clientOrderId: "rb-new-unc",
      clearReview: false,
      refreshDesk: true,
    });
  });

  it("confirmTradeZeroOrderCancelled polls getOrder with injectable sleep up to 4 times (~500 ms) and classifies terminal statuses", async () => {
    seedConnection({ accountId: "PAPER-1", generation: GEN_1 });
    const conn = connStore.rows.get(ROB)! as never;

    // Case 1: PendingCancel -> getOrder returns PendingCancel, then Cancelled (case-insensitive)
    const sleep1 = vi.fn(async () => {});
    const relay1 = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { clientOrderId: "rb-old-p1", orderStatus: "PendingCancel" },
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { clientOrderId: "rb-old-p1", orderStatus: "cancelled" },
      });
    const res1 = await confirmTradeZeroOrderCancelled({
      accountId: "PAPER-1",
      clientOrderId: "rb-old-p1",
      initialOrder: parseTradeZeroOrderResult({ clientOrderId: "rb-old-p1", orderStatus: "PendingCancel" }),
      sealTracker: createTradeZeroSealTracker(conn),
      tradeRelay: relay1 as never,
      sleep: sleep1,
    });
    expect(res1.kind).toBe("cancelled");
    expect(res1.attempts).toBe(2);
    expect(sleep1.mock.calls).toEqual([[CANCEL_CONFIRM_DELAY_MS], [CANCEL_CONFIRM_DELAY_MS]]);
    expect(relay1).toHaveBeenCalledTimes(2);

    // Case 2: empty cancel reply (initialOrder = null) + all 4 lookups fail/stay pending -> unconfirmed
    const sleep2 = vi.fn(async () => {});
    const relay2 = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, status: 200, data: { clientOrderId: "rb-old-p2", orderStatus: "PendingCancel" } })
      .mockResolvedValueOnce({ ok: false, retry: true, status: 503, error: "tradezero_unavailable" })
      .mockResolvedValueOnce({ ok: true, status: 200, data: {} })
      .mockResolvedValueOnce({ ok: true, status: 200, data: { clientOrderId: "rb-old-p2", orderStatus: "PendingCancel" } });
    const res2 = await confirmTradeZeroOrderCancelled({
      accountId: "PAPER-1",
      clientOrderId: "rb-old-p2",
      initialOrder: null,
      sealTracker: createTradeZeroSealTracker(conn),
      tradeRelay: relay2 as never,
      sleep: sleep2,
    });
    expect(res2.kind).toBe("unconfirmed");
    expect(res2.attempts).toBe(CANCEL_CONFIRM_MAX_ATTEMPTS);
    expect(sleep2).toHaveBeenCalledTimes(4);
    expect(relay2).toHaveBeenCalledTimes(4);

    // Case 3: direct terminal status classification
    expect(
      classifyCancelOrderStatus(parseTradeZeroOrderResult({ clientOrderId: "rb-1", orderStatus: "Filled" })),
    ).toEqual({ kind: "finished", verb: "filled" });
    expect(
      classifyCancelOrderStatus(
        parseTradeZeroOrderResult({
          clientOrderId: "rb-1",
          orderStatus: "PartiallyFilled",
          orderQuantity: 100,
          executed: 60,
          leavesQuantity: 0,
        }),
      ),
    ).toEqual({ kind: "finished", verb: "finished" });
    expect(
      classifyCancelOrderStatus(parseTradeZeroOrderResult({ clientOrderId: "rb-1", orderStatus: "Rejected" })),
    ).toEqual({ kind: "finished", verb: "finished" });
    expect(
      classifyCancelOrderStatus(parseTradeZeroOrderResult({ clientOrderId: "rb-1", orderStatus: "Expired" })),
    ).toEqual({ kind: "finished", verb: "finished" });
  });

  it("cancel reply PendingCancel then getOrder -> Canceled places the new order exactly once", async () => {
    vi.useFakeTimers();
    seedConnection({ accountId: "PAPER-1", generation: GEN_1 });
    seedPaperRoutes();

    tradeRelayMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { clientOrderId: "rb-old-pend", orderStatus: "PendingCancel", symbol: "AAPL" },
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { clientOrderId: "rb-old-pend", orderStatus: "PendingCancel", symbol: "AAPL" },
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        sealed: "v1.rotated.from.getOrder",
        accessExpiresAt: 1_750_000_900_000,
        data: { clientOrderId: "rb-old-pend", orderStatus: "Canceled", symbol: "AAPL", orderQuantity: 100, executed: 0 },
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { clientOrderId: "TZ-NEW-PEND", orderStatus: "New", symbol: "AAPL", orderQuantity: 150, limitPrice: 186 },
      });

    const p = replacePOST(
      sameOriginReq(replaceUrl("rb-old-pend"), {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-new-pend", orderQuantity: 150, limitPrice: 186 }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-old-pend" }) },
    );
    await vi.runAllTimersAsync();
    const res = await p;

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      ok: true,
      outcome: "replaced",
      message: "Order updated.",
      cancelledOrderId: "rb-old-pend",
      clientOrderId: "TZ-NEW-PEND",
    });
    expect(tradeRelayMock.mock.calls.map((c) => c[0].action)).toEqual([
      "cancel",
      "getOrder",
      "getOrder",
      "place",
    ]);
    // Rotated seal from getOrder is forwarded to the single place call
    expect(tradeRelayMock.mock.calls[3][0].sealed).toBe("v1.rotated.from.getOrder");
    expect(tradeRelayMock.mock.calls.filter((c) => c[0].action === "place")).toHaveLength(1);
    expect(orderLogState.rows.map((r) => r.action)).toEqual(["cancel", "place"]);
    expect(orderLogState.rows[0].resultStatus).toBe("replaced");
  });

  it("cancel reply stays PendingCancel (or empty) across 4 getOrder tries -> cancel_unconfirmed, 0 place calls", async () => {
    vi.useFakeTimers();
    seedConnection({ accountId: "PAPER-1", generation: GEN_1 });
    seedPaperRoutes();

    tradeRelayMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { clientOrderId: "rb-old-stuck", orderStatus: "PendingCancel" },
      })
      .mockResolvedValueOnce({ ok: true, status: 200, data: { clientOrderId: "rb-old-stuck", orderStatus: "PendingCancel" } })
      .mockResolvedValueOnce({ ok: true, status: 200, data: { clientOrderId: "rb-old-stuck", orderStatus: "PendingCancel" } })
      .mockResolvedValueOnce({ ok: true, status: 200, data: { clientOrderId: "rb-old-stuck", orderStatus: "PendingCancel" } })
      .mockResolvedValueOnce({ ok: true, status: 200, data: { clientOrderId: "rb-old-stuck", orderStatus: "PendingCancel" } });

    const p = replacePOST(
      sameOriginReq(replaceUrl("rb-old-stuck"), {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-new-stuck" }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-old-stuck" }) },
    );
    await vi.runAllTimersAsync();
    const res = await p;

    expect(res.status).toBe(504);
    const body = await res.json();
    expect(body).toMatchObject({
      ok: false,
      outcome: "cancel_unconfirmed",
      error: "cancel_unconfirmed",
      cancelledOrderId: "rb-old-stuck",
      message:
        "The cancel was sent, but TradeZero hasn't confirmed it yet. No new order was placed. Check the order list and try again.",
    });
    expect(tradeRelayMock.mock.calls.map((c) => c[0].action)).toEqual([
      "cancel",
      "getOrder",
      "getOrder",
      "getOrder",
      "getOrder",
    ]);
    expect(tradeRelayMock.mock.calls.filter((c) => c[0].action === "place")).toHaveLength(0);
    expect(orderLogState.rows.map((r) => r.action)).toEqual(["cancel", "place"]);
    expect(orderLogState.rows[0]).toMatchObject({
      action: "cancel",
      clientOrderId: "rb-old-stuck",
      resultStatus: "replace_abandoned",
      httpStatus: 504,
    });
    expect(orderLogState.rows[1]).toMatchObject({
      action: "place",
      clientOrderId: "rb-new-stuck",
      resultStatus: "not_sent",
      httpStatus: 504,
    });

    expect(
      classifyReplaceOrderResponse({
        httpStatus: 504,
        body,
        reviewedClientOrderId: "rb-new-stuck",
        oldOrderId: "rb-old-stuck",
      }),
    ).toEqual({
      kind: "cancel_unconfirmed",
      error: "cancel_unconfirmed",
      message: body.message,
      exitEditing: true,
      refreshDesk: true,
    });
  });

  it("cancel reply or follow-up getOrder shows Filled/Expired -> old_order_finished, 0 place calls", async () => {
    vi.useFakeTimers();
    seedConnection({ accountId: "PAPER-1", generation: GEN_1 });
    seedPaperRoutes();

    // Case A: PendingCancel -> getOrder returns Filled
    tradeRelayMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { clientOrderId: "rb-old-fill", orderStatus: "PendingCancel" },
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { clientOrderId: "rb-old-fill", orderStatus: "Filled", symbol: "AAPL", orderQuantity: 100 },
      });

    const p1 = replacePOST(
      sameOriginReq(replaceUrl("rb-old-fill"), {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-new-fill" }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-old-fill" }) },
    );
    await vi.runAllTimersAsync();
    const r1 = await p1;

    expect(r1.status).toBe(409);
    const b1 = await r1.json();
    expect(b1).toMatchObject({
      ok: false,
      outcome: "old_order_finished",
      error: "old_order_finished",
      cancelledOrderId: "rb-old-fill",
      message: "That order already filled before it could be changed. No new order was placed.",
    });
    expect(tradeRelayMock.mock.calls.map((c) => c[0].action)).toEqual(["cancel", "getOrder"]);
    expect(tradeRelayMock.mock.calls.filter((c) => c[0].action === "place")).toHaveLength(0);
    expect(orderLogState.rows.map((r) => r.action)).toEqual(["cancel", "place"]);
    expect(orderLogState.rows[0]).toMatchObject({
      action: "cancel",
      clientOrderId: "rb-old-fill",
      resultStatus: "replaced",
      httpStatus: 409,
    });
    expect(orderLogState.rows[1]).toMatchObject({
      action: "place",
      clientOrderId: "rb-new-fill",
      resultStatus: "not_sent",
      httpStatus: 409,
    });

    expect(
      classifyReplaceOrderResponse({
        httpStatus: 409,
        body: b1,
        reviewedClientOrderId: "rb-new-fill",
        oldOrderId: "rb-old-fill",
      }),
    ).toEqual({
      kind: "old_order_finished",
      message: "That order already filled before it could be changed. No new order was placed.",
      exitEditing: true,
      refreshDesk: true,
    });

    // Case B: cancel reply directly shows Expired -> immediate old_order_finished (0 getOrder, 0 place)
    tradeRelayMock.mockReset();
    orderLogState.rows.length = 0;
    tradeRelayMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: { clientOrderId: "rb-old-exp", orderStatus: "Expired", symbol: "AAPL" },
    });

    const r2 = await replacePOST(
      sameOriginReq(replaceUrl("rb-old-exp"), {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-new-exp" }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-old-exp" }) },
    );
    expect(r2.status).toBe(409);
    const b2 = await r2.json();
    expect(b2).toMatchObject({
      ok: false,
      outcome: "old_order_finished",
      message: "That order already finished before it could be changed. No new order was placed.",
    });
    expect(tradeRelayMock.mock.calls.map((c) => c[0].action)).toEqual(["cancel"]);
  });

  it("cancel network error / timeout / 5xx -> cancel_unknown with honest wording and 0 place calls", async () => {
    seedConnection({ accountId: "PAPER-1", generation: GEN_1 });
    seedPaperRoutes();

    const uncertainCancelReplies = [
      { ok: false as const, retry: true, error: "relay_unreachable" },
      { ok: false as const, retry: true, status: 503, error: "tradezero_unavailable" },
      { ok: false as const, retry: true, status: 504, error: "tz_http_504" },
      { ok: false as const, retry: false, status: 500, error: "tz_http_500" },
    ];

    for (const [idx, reply] of uncertainCancelReplies.entries()) {
      tradeRelayMock.mockReset();
      orderLogState.rows.length = 0;
      tradeRelayMock.mockResolvedValueOnce(reply);

      const res = await replacePOST(
        sameOriginReq(replaceUrl(`rb-old-unk-${idx}`), {
          method: "POST",
          body: makePlaceBody({ clientOrderId: `rb-new-unk-${idx}` }),
        }),
        { params: Promise.resolve({ clientOrderId: `rb-old-unk-${idx}` }) },
      );

      expect(res.status).toBeGreaterThanOrEqual(500);
      const body = await res.json();
      expect(body).toMatchObject({
        ok: false,
        outcome: "cancel_unknown",
        cancelledOrderId: `rb-old-unk-${idx}`,
        message: "We couldn't confirm whether the old order was cancelled. No new order was placed. Check the order list.",
      });
      expect(body.message).not.toContain("left as it was");
      expect(tradeRelayMock.mock.calls.map((c) => c[0].action)).toEqual(["cancel"]);
      expect(orderLogState.rows.map((r) => r.action)).toEqual(["cancel", "place"]);
      expect(orderLogState.rows[0]).toMatchObject({
        action: "cancel",
        clientOrderId: `rb-old-unk-${idx}`,
        resultStatus: "replace_abandoned",
      });
      expect(orderLogState.rows[1]).toMatchObject({
        action: "place",
        clientOrderId: `rb-new-unk-${idx}`,
        resultStatus: "not_sent",
      });

      expect(
        classifyReplaceOrderResponse({
          httpStatus: res.status,
          body,
          reviewedClientOrderId: `rb-new-unk-${idx}`,
          oldOrderId: `rb-old-unk-${idx}`,
        }),
      ).toEqual({
        kind: "cancel_unknown",
        error: reply.error,
        message: body.message,
        exitEditing: true,
        refreshDesk: true,
      });
    }
  });

  it("browser replace classifier returns honest unknown wording for network error, non-JSON, and generic 5xx (never says old order was cancelled)", () => {
    const net = classifyReplaceOrderResponse({
      networkError: true,
      reviewedClientOrderId: "rb-new-net",
      oldOrderId: "rb-old-net",
    });
    expect(net).toEqual({
      kind: "unknown",
      clientOrderId: "rb-new-net",
      message: REPLACE_UNKNOWN_MESSAGE,
      clearReview: false,
      refreshDesk: true,
    });
    if (net.kind === "unknown") {
      expect(net.message).toBe(
        "We couldn't confirm what happened to this change. Check the order list before trying again.",
      );
      expect(net.message.toLowerCase()).not.toContain("cancelled");
    }

    const nonJson = classifyReplaceOrderResponse({
      httpStatus: 502,
      body: null,
      reviewedClientOrderId: "rb-new-502",
      oldOrderId: "rb-old-502",
    });
    expect(nonJson).toEqual({
      kind: "unknown",
      clientOrderId: "rb-new-502",
      message: REPLACE_UNKNOWN_MESSAGE,
      clearReview: false,
      refreshDesk: true,
    });

    const server500 = classifyReplaceOrderResponse({
      httpStatus: 500,
      body: { error: "internal_error" },
      reviewedClientOrderId: "rb-new-500",
      oldOrderId: "rb-old-500",
    });
    expect(server500).toEqual({
      kind: "unknown",
      clientOrderId: "rb-new-500",
      message: REPLACE_UNKNOWN_MESSAGE,
      clearReview: false,
      refreshDesk: true,
    });

    // Any replace outcome (including 403 cancel_failed and pre-send 400 refusal) refreshes the desk
    expect(
      classifyReplaceOrderResponse({
        httpStatus: 403,
        body: { ok: false, outcome: "cancel_failed", error: "tradezero_error", message: "Rejected." },
        reviewedClientOrderId: "rb-new-403",
        oldOrderId: "rb-old-403",
      }),
    ).toMatchObject({ kind: "cancel_failed", refreshDesk: true });

    expect(
      classifyReplaceOrderResponse({
        httpStatus: 400,
        body: { ok: false, error: "invalid_quantity", message: "Bad qty." },
        reviewedClientOrderId: "rb-new-400",
        oldOrderId: "rb-old-400",
      }),
    ).toMatchObject({ kind: "not_sent", refreshDesk: true });
  });
});

describe("#615 Round 2: Session-change Day+ default re-evaluation (pure)", () => {
  const routeWithDayPlus: TradeZeroRouteInfo = {
    routeName: "SMART",
    orderTypes: ["Market", "Limit", "Stop", "StopLimit"],
    securityTypes: ["Stock"],
    timesInForce: ["Day", "Day_Plus", "GoodTillCancel", "GTC_Plus"],
  };
  const routeWithoutDayPlus: TradeZeroRouteInfo = {
    routeName: "NSDQ",
    orderTypes: ["Market", "Limit", "Stop", "StopLimit"],
    securityTypes: ["Stock"],
    timesInForce: ["Day", "GoodTillCancel"],
  };

  it("tradeZeroMarketSession flips cleanly at 09:30 and 16:00 Eastern boundaries (EST & EDT)", () => {
    // Winter (EST = UTC-5)
    expect(tradeZeroMarketSession(new Date("2026-12-08T14:29:59Z"))).toBe("extended"); // 09:29:59 ET
    expect(tradeZeroMarketSession(new Date("2026-12-08T14:30:00Z"))).toBe("regular"); // 09:30:00 ET
    expect(tradeZeroMarketSession(new Date("2026-12-08T20:59:59Z"))).toBe("regular"); // 15:59:59 ET
    expect(tradeZeroMarketSession(new Date("2026-12-08T21:00:00Z"))).toBe("extended"); // 16:00:00 ET
    // Summer (EDT = UTC-4)
    expect(tradeZeroMarketSession(new Date("2026-07-08T13:29:59Z"))).toBe("extended"); // 09:29:59 ET
    expect(tradeZeroMarketSession(new Date("2026-07-08T13:30:00Z"))).toBe("regular"); // 09:30:00 ET
    expect(tradeZeroMarketSession(new Date("2026-07-08T19:59:59Z"))).toBe("regular"); // 15:59:59 ET
    expect(tradeZeroMarketSession(new Date("2026-07-08T20:00:00Z"))).toBe("extended"); // 16:00:00 ET
    // Weekend -> extended
    expect(tradeZeroMarketSession(new Date("2026-12-12T16:00:00Z"))).toBe("extended");
  });

  it("re-defaults across 09:30 and 16:00 ET only when TIF was not manually picked, not editing, and no review is open", () => {
    const atOpen = new Date("2026-12-08T14:30:00Z"); // 09:30:00 ET (regular)
    const atClose = new Date("2026-12-08T21:00:00Z"); // 16:00:00 ET (extended)

    // Pre-market -> 09:30 ET flips Day_Plus to Day
    expect(
      resolveSessionTimeInForce({
        now: atOpen,
        currentTif: "Day_Plus",
        orderType: "Limit",
        route: routeWithDayPlus,
        tifManuallyPicked: false,
        isEditing: false,
        hasReviewOpen: false,
      }),
    ).toBe("Day");

    // Regular -> 16:00 ET flips Day to Day_Plus for Limit/StopLimit on routes supporting Day_Plus
    expect(
      resolveSessionTimeInForce({
        now: atClose,
        currentTif: "Day",
        orderType: "Limit",
        route: routeWithDayPlus,
        tifManuallyPicked: false,
        isEditing: false,
        hasReviewOpen: false,
      }),
    ).toBe("Day_Plus");

    // Market/Stop or route without Day_Plus stays Day at 16:00 ET
    expect(
      resolveSessionTimeInForce({
        now: atClose,
        currentTif: "Day",
        orderType: "Market",
        route: routeWithDayPlus,
        tifManuallyPicked: false,
        isEditing: false,
        hasReviewOpen: false,
      }),
    ).toBe("Day");
    expect(
      resolveSessionTimeInForce({
        now: atClose,
        currentTif: "Day",
        orderType: "Limit",
        route: routeWithoutDayPlus,
        tifManuallyPicked: false,
        isEditing: false,
        hasReviewOpen: false,
      }),
    ).toBe("Day");

    // Manual pick is never overwritten across session boundaries
    expect(
      resolveSessionTimeInForce({
        now: atOpen,
        currentTif: "Day_Plus",
        orderType: "Limit",
        route: routeWithDayPlus,
        tifManuallyPicked: true,
        isEditing: false,
        hasReviewOpen: false,
      }),
    ).toBe("Day_Plus");
    expect(
      resolveSessionTimeInForce({
        now: atClose,
        currentTif: "GoodTillCancel",
        orderType: "Limit",
        route: routeWithDayPlus,
        tifManuallyPicked: true,
        isEditing: false,
        hasReviewOpen: false,
      }),
    ).toBe("GoodTillCancel");

    // Editing an open order is never overwritten across session boundaries
    expect(
      resolveSessionTimeInForce({
        now: atClose,
        currentTif: "Day",
        orderType: "Limit",
        route: routeWithDayPlus,
        tifManuallyPicked: false,
        isEditing: true,
        hasReviewOpen: false,
      }),
    ).toBe("Day");

    // Open review step is never overwritten across session boundaries
    expect(
      resolveSessionTimeInForce({
        now: atOpen,
        currentTif: "Day_Plus",
        orderType: "Limit",
        route: routeWithDayPlus,
        tifManuallyPicked: false,
        isEditing: false,
        hasReviewOpen: true,
      }),
    ).toBe("Day_Plus");
  });
});

describe("#615 Round 3: Replace reserve-before-cancel lock & in-flight fill reduction", () => {
  const replaceUrl = (id = "rb-old-r3") =>
    `https://chat.robbooker.com/api/trading-desk/tradezero/order/${id}/replace`;

  it("reserves BEFORE cancel with 'Replacing <oldId>', and a concurrent second replace getting 'blocked' returns 409 with 0 cancel and 0 place calls", async () => {
    seedConnection({ accountId: "PAPER-1", generation: GEN_1 });
    seedPaperRoutes();

    // Pause request 1's cancel relay call so we can inspect the in-flight reserved row and run request 2 concurrently.
    let releaseCancel1!: (val: unknown) => void;
    const cancel1Gate = new Promise((resolve) => {
      releaseCancel1 = resolve;
    });
    const reserveMock = vi.mocked(reserveTradeZeroPlaceOrder);
    const defaultReserveImpl = reserveMock.getMockImplementation()!;
    reserveMock.mockClear();

    let seenReservedBeforeCancel = false;
    tradeRelayMock
      .mockImplementationOnce(async () => {
        // At the moment cancel is called, the place row MUST already be reserved as 'sending' with 'Replacing <oldId>'.
        const row = orderLogState.rows.find((r) => r.clientOrderId === "rb-new-race-1");
        seenReservedBeforeCancel =
          Boolean(row) && row?.resultStatus === "sending" && row?.resultText === "Replacing rb-old-race";
        return cancel1Gate;
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { clientOrderId: "rb-new-race-1", orderStatus: "New", symbol: "AAPL", orderQuantity: 100, limitPrice: 186 },
      });

    // Request 1 starts, reserves rb-new-race-1, and pauses inside cancel.
    const req1Promise = replacePOST(
      sameOriginReq(replaceUrl("rb-old-race"), {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-new-race-1", orderQuantity: 100, limitPrice: 186 }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-old-race" }) },
    );

    // Wait a microtask so request 1 has reserved and reached tradeTradeZeroRelay(cancel).
    await new Promise((r) => setTimeout(r, 0));
    expect(seenReservedBeforeCancel).toBe(true);
    expect(tradeRelayMock).toHaveBeenCalledTimes(1);
    expect(tradeRelayMock.mock.calls[0][0].action).toBe("cancel");

    // Request 2 for a different old order with a different new clientOrderId arrives while request 1 is in flight.
    // Simulate both requests passing the initial findUnconfirmed check and request 2 hitting the DB unique index ('blocked').
    const actualOrderLog = await import("@/lib/tradeZeroOrderLog");
    const findUnconfirmedMock = vi.mocked(actualOrderLog.findUnconfirmedTradeZeroOrder);
    findUnconfirmedMock.mockResolvedValueOnce({ status: "none" });
    reserveMock.mockResolvedValueOnce({ status: "blocked" });

    const req2Res = await replacePOST(
      sameOriginReq(replaceUrl("rb-old-race-2"), {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-new-race-2", orderQuantity: 100, limitPrice: 187 }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-old-race-2" }) },
    );

    expect(req2Res.status).toBe(409);
    const req2Body = await req2Res.json();
    expect(req2Body).toMatchObject({
      error: "unconfirmed_order",
      clientOrderId: "rb-new-race-1",
    });
    // Request 2's claim on rb-old-race-2 was abandoned when reservation was blocked.
    expect(
      orderLogState.rows.find((r) => r.action === "cancel" && r.clientOrderId === "rb-old-race-2")?.resultStatus,
    ).toBe("replace_abandoned");
    // Zero extra relay calls from request 2 (still only request 1's single cancel call).
    expect(tradeRelayMock).toHaveBeenCalledTimes(1);

    // Restore default mock impl and let request 1 finish cancel -> place on its already-reserved row.
    reserveMock.mockImplementation(defaultReserveImpl);
    releaseCancel1({
      ok: true,
      status: 200,
      data: { clientOrderId: "rb-old-race", orderStatus: "Canceled", symbol: "AAPL", orderQuantity: 100, executed: 0 },
    });

    const req1Res = await req1Promise;
    expect(req1Res.status).toBe(200);
    const req1Body = await req1Res.json();
    expect(req1Body).toMatchObject({
      ok: true,
      outcome: "replaced",
      message: "Order updated.",
      clientOrderId: "rb-new-race-1",
    });

    // Total relay calls across BOTH requests: 1 cancel + 1 place (both from request 1).
    expect(tradeRelayMock.mock.calls.map((c) => c[0].action)).toEqual(["cancel", "place"]);
    // Request 1 reserved once (never reserved a second time during executeTradeZeroOrderPlacement); request 2 attempted once and got blocked.
    expect(reserveMock).toHaveBeenCalledTimes(2);
    expect(orderLogState.rows.filter((r) => r.action === "place")).toHaveLength(1);
    expect(orderLogState.rows.find((r) => r.action === "place" && r.clientOrderId === "rb-new-race-1")).toMatchObject({
      action: "place",
      clientOrderId: "rb-new-race-1",
      resultStatus: "New",
      httpStatus: 200,
    });
  });

  it("duplicate clientOrderId with different payload on replace returns 409 with 0 cancel and 0 place calls", async () => {
    seedConnection({ accountId: "PAPER-1", generation: GEN_1 });
    seedPaperRoutes();

    // First replace succeeds with rb-dup-rep
    tradeRelayMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { clientOrderId: "rb-old-dup1", orderStatus: "Canceled", executed: 0 },
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { clientOrderId: "rb-dup-rep", orderStatus: "New", orderQuantity: 100 },
      });
    const first = await replacePOST(
      sameOriginReq(replaceUrl("rb-old-dup1"), {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-dup-rep", orderQuantity: 100 }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-old-dup1" }) },
    );
    expect(first.status).toBe(200);

    // Second replace reuses rb-dup-rep with different quantity -> 409 duplicate_client_order_id, 0 relay calls
    tradeRelayMock.mockReset();
    const second = await replacePOST(
      sameOriginReq(replaceUrl("rb-old-dup2"), {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-dup-rep", orderQuantity: 200 }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-old-dup2" }) },
    );
    expect(second.status).toBe(409);
    expect((await second.json()).error).toBe("duplicate_client_order_id");
    expect(tradeRelayMock).not.toHaveBeenCalled();
  });

  it("every non-placing replace outcome marks the reserved row 'not_sent' (never 'sending') and does not block subsequent placements", async () => {
    vi.useFakeTimers();
    seedConnection({ accountId: "PAPER-1", generation: GEN_1 });
    seedPaperRoutes();

    const scenarios: Array<{
      label: string;
      oldId: string;
      newId: string;
      requestedQty?: number;
      seenExecuted?: number;
      relayReplies: Array<Record<string, unknown>>;
      expectedOutcome: string;
      expectedStatus: number;
    }> = [
      {
        label: "cancel 404",
        oldId: "rb-np-404",
        newId: "rb-np-new-404",
        relayReplies: [{ ok: false, notFound: true, retry: false, status: 404, error: "not_found" }],
        expectedOutcome: "cancel_failed",
        expectedStatus: 404,
      },
      {
        label: "cancel live_trading_off",
        oldId: "rb-np-lto",
        newId: "rb-np-new-lto",
        relayReplies: [{ ok: false, liveTradingOff: true, retry: false, status: 403, error: "live_trading_off" }],
        expectedOutcome: "cancel_failed",
        expectedStatus: 403,
      },
      {
        label: "cancel reconnect",
        oldId: "rb-np-rec",
        newId: "rb-np-new-rec",
        relayReplies: [{ ok: false, reconnect: true, retry: false, status: 401, error: "reconnect_required" }],
        expectedOutcome: "cancel_failed",
        expectedStatus: 401,
      },
      {
        label: "cancel 400 refused",
        oldId: "rb-np-400",
        newId: "rb-np-new-400",
        relayReplies: [{ ok: false, retry: false, status: 400, error: "tradezero_error", text: "Cannot cancel" }],
        expectedOutcome: "cancel_failed",
        expectedStatus: 400,
      },
      {
        label: "cancel_unknown 503",
        oldId: "rb-np-unk",
        newId: "rb-np-new-unk",
        relayReplies: [{ ok: false, retry: true, status: 503, error: "tradezero_unavailable" }],
        expectedOutcome: "cancel_unknown",
        expectedStatus: 503,
      },
      {
        label: "cancel_unconfirmed (4x PendingCancel)",
        oldId: "rb-np-unc",
        newId: "rb-np-new-unc",
        relayReplies: [
          { ok: true, status: 200, data: { clientOrderId: "rb-np-unc", orderStatus: "PendingCancel" } },
          { ok: true, status: 200, data: { clientOrderId: "rb-np-unc", orderStatus: "PendingCancel" } },
          { ok: true, status: 200, data: { clientOrderId: "rb-np-unc", orderStatus: "PendingCancel" } },
          { ok: true, status: 200, data: { clientOrderId: "rb-np-unc", orderStatus: "PendingCancel" } },
          { ok: true, status: 200, data: { clientOrderId: "rb-np-unc", orderStatus: "PendingCancel" } },
        ],
        expectedOutcome: "cancel_unconfirmed",
        expectedStatus: 504,
      },
      {
        label: "old_order_finished (Filled)",
        oldId: "rb-np-fin",
        newId: "rb-np-new-fin",
        relayReplies: [{ ok: true, status: 200, data: { clientOrderId: "rb-np-fin", orderStatus: "Filled" } }],
        expectedOutcome: "old_order_finished",
        expectedStatus: 409,
      },
      {
        label: "executed unreadable",
        oldId: "rb-np-unr",
        newId: "rb-np-new-unr",
        relayReplies: [{ ok: true, status: 200, data: { clientOrderId: "rb-np-unr", orderStatus: "Canceled" } }],
        expectedOutcome: "cancel_unconfirmed",
        expectedStatus: 502,
      },
      {
        label: "quantity reduced to zero",
        oldId: "rb-np-zero",
        newId: "rb-np-new-zero",
        requestedQty: 100,
        seenExecuted: 0,
        relayReplies: [
          { ok: true, status: 200, data: { clientOrderId: "rb-np-zero", orderStatus: "Canceled", executed: 100 } },
        ],
        expectedOutcome: "old_order_finished",
        expectedStatus: 409,
      },
    ];

    for (const s of scenarios) {
      // Re-seed connected status and routes cache in case the reconnect scenario invalidated them
      seedConnection({ accountId: "PAPER-1", generation: GEN_1 });
      seedPaperRoutes();
      tradeRelayMock.mockReset();
      for (const reply of s.relayReplies) {
        tradeRelayMock.mockResolvedValueOnce(reply);
      }

      const p = replacePOST(
        sameOriginReq(replaceUrl(s.oldId), {
          method: "POST",
          body: makePlaceBody(
            { clientOrderId: s.newId, orderQuantity: s.requestedQty ?? 100 },
            s.seenExecuted !== undefined ? { seenExecuted: s.seenExecuted } : {},
          ),
        }),
        { params: Promise.resolve({ clientOrderId: s.oldId }) },
      );
      await vi.runAllTimersAsync();
      const res = await p;

      expect(res.status, s.label).toBe(s.expectedStatus);
      const body = await res.json();
      expect(body.outcome, s.label).toBe(s.expectedOutcome);
      expect(tradeRelayMock.mock.calls.filter((c) => c[0].action === "place"), s.label).toHaveLength(0);

      const reservedRow = orderLogState.rows.find((r) => r.action === "place" && r.clientOrderId === s.newId);
      expect(reservedRow, s.label).toBeDefined();
      expect(reservedRow?.resultStatus, s.label).toBe("not_sent");
      expect(typeof reservedRow?.resultText === "string" && reservedRow.resultText.length > 0, s.label).toBe(true);
    }

    // None of the rows should be left in 'sending', 'uncertain', or 'unresolved'
    expect(
      orderLogState.rows.filter(
        (r) => r.action === "place" && ["sending", "uncertain", "unresolved"].includes(String(r.resultStatus)),
      ),
    ).toHaveLength(0);
  });

  it("reduces new order quantity by fills that happened during the edit, updates log row quantity, and formats exact message", async () => {
    seedConnection({ accountId: "PAPER-1", generation: GEN_1 });
    seedPaperRoutes();

    // Case 1: seenExecuted 0, final executed 40, requested 100 -> places 60
    const requestedOrder1 = makeOrder({ clientOrderId: "rb-new-fill40", orderQuantity: 100, limitPrice: 186 });
    const expectedHash1 = computeTradeZeroPlaceRequestHash({
      order: requestedOrder1,
      accountId: "PAPER-1",
      generation: GEN_1,
      replaceContext: { oldClientOrderId: "rb-old-fill40", seenExecuted: 0 },
    });

    tradeRelayMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { clientOrderId: "rb-old-fill40", orderStatus: "Canceled", symbol: "AAPL", orderQuantity: 100, executed: 40 },
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { clientOrderId: "TZ-FILL-60", orderStatus: "New", symbol: "AAPL", orderQuantity: 60, limitPrice: 186 },
      });

    const r1 = await replacePOST(
      sameOriginReq(replaceUrl("rb-old-fill40"), {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-new-fill40", orderQuantity: 100, limitPrice: 186 }, { seenExecuted: 0 }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-old-fill40" }) },
    );

    expect(r1.status).toBe(200);
    const b1 = await r1.json();
    expect(b1).toMatchObject({
      ok: true,
      outcome: "replaced",
      message: "Order updated. 40 shares filled first, so the new order is for 60.",
      cancelledOrderId: "rb-old-fill40",
      clientOrderId: "TZ-FILL-60",
    });

    // Relay received orderQuantity 60
    expect(tradeRelayMock.mock.calls.map((c) => c[0].action)).toEqual(["cancel", "place"]);
    expect(tradeRelayMock.mock.calls[1][0].order.orderQuantity).toBe(60);

    // Log row preserves requestHash of the requested order (100), and quantity is updated to actually placed (60)
    const placeRow1 = orderLogState.rows.find((r) => r.action === "place" && r.clientOrderId === "rb-new-fill40");
    expect(placeRow1).toMatchObject({
      requestHash: expectedHash1,
      quantity: 60,
      resultStatus: "New",
      tzClientOrderId: "TZ-FILL-60",
    });

    // Case 2: seenExecuted 20, final executed 50, requested 80 -> extraFilled 30, places 50
    tradeRelayMock.mockReset();
    tradeRelayMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { clientOrderId: "rb-old-fill50", orderStatus: "Canceled", symbol: "AAPL", orderQuantity: 100, executed: 50 },
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { clientOrderId: "rb-new-fill50", orderStatus: "New", symbol: "AAPL", orderQuantity: 50, limitPrice: 186 },
      });

    const r2 = await replacePOST(
      sameOriginReq(replaceUrl("rb-old-fill50"), {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-new-fill50", orderQuantity: 80, limitPrice: 186 }, { seenExecuted: 20 }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-old-fill50" }) },
    );

    expect(r2.status).toBe(200);
    const b2 = await r2.json();
    expect(b2).toMatchObject({
      ok: true,
      outcome: "replaced",
      message: "Order updated. 30 shares filled first, so the new order is for 50.",
    });
    expect(tradeRelayMock.mock.calls[1][0].order.orderQuantity).toBe(50);
    const placeRow2 = orderLogState.rows.find((r) => r.action === "place" && r.clientOrderId === "rb-new-fill50");
    expect(placeRow2?.quantity).toBe(50);
  });

  it("does not place when extraFilled >= requestedQty (old_order_finished) or when final executed is unreadable (cancel_unconfirmed)", async () => {
    seedConnection({ accountId: "PAPER-1", generation: GEN_1 });
    seedPaperRoutes();

    // Case 1: final executed === requested (100 >= 100) -> no place, old_order_finished
    tradeRelayMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: { clientOrderId: "rb-old-allfill", orderStatus: "Canceled", symbol: "AAPL", orderQuantity: 100, executed: 100 },
    });
    const rEq = await replacePOST(
      sameOriginReq(replaceUrl("rb-old-allfill"), {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-new-allfill", orderQuantity: 100 }, { seenExecuted: 0 }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-old-allfill" }) },
    );
    expect(rEq.status).toBe(409);
    expect(await rEq.json()).toMatchObject({
      ok: false,
      outcome: "old_order_finished",
      error: "old_order_finished",
      message: "That order filled before it could be changed. No new order was placed.",
    });
    expect(tradeRelayMock.mock.calls.map((c) => c[0].action)).toEqual(["cancel"]);
    expect(orderLogState.rows.find((r) => r.clientOrderId === "rb-new-allfill")?.resultStatus).toBe("not_sent");

    // Case 2: final executed > requested (120 > 100) -> no place, old_order_finished
    tradeRelayMock.mockReset();
    tradeRelayMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: { clientOrderId: "rb-old-overfill", orderStatus: "Canceled", symbol: "AAPL", orderQuantity: 200, executed: 120 },
    });
    const rOver = await replacePOST(
      sameOriginReq(replaceUrl("rb-old-overfill"), {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-new-overfill", orderQuantity: 100 }, { seenExecuted: 0 }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-old-overfill" }) },
    );
    expect(rOver.status).toBe(409);
    expect(await rOver.json()).toMatchObject({
      ok: false,
      outcome: "old_order_finished",
      message: "That order filled before it could be changed. No new order was placed.",
    });
    expect(tradeRelayMock.mock.calls.map((c) => c[0].action)).toEqual(["cancel"]);
    expect(orderLogState.rows.find((r) => r.clientOrderId === "rb-new-overfill")?.resultStatus).toBe("not_sent");

    // Case 3: final executed unreadable (omitted / null / negative) -> no place, cancel_unconfirmed wording variant
    for (const [idx, badExec] of [undefined, null, -5, 12.5].entries()) {
      tradeRelayMock.mockReset();
      tradeRelayMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: {
          clientOrderId: `rb-old-unr-${idx}`,
          orderStatus: "Canceled",
          symbol: "AAPL",
          orderQuantity: 100,
          ...(badExec !== undefined ? { executed: badExec } : {}),
        },
      });
      const rUnr = await replacePOST(
        sameOriginReq(replaceUrl(`rb-old-unr-${idx}`), {
          method: "POST",
          body: makePlaceBody({ clientOrderId: `rb-new-unr-${idx}`, orderQuantity: 100 }, { seenExecuted: 0 }),
        }),
        { params: Promise.resolve({ clientOrderId: `rb-old-unr-${idx}` }) },
      );
      expect(rUnr.status).toBe(502);
      const bUnr = await rUnr.json();
      expect(bUnr).toMatchObject({
        ok: false,
        outcome: "cancel_unconfirmed",
        error: "cancel_unconfirmed",
        cancelledOrderId: `rb-old-unr-${idx}`,
        message:
          "The old order was cancelled, but we couldn't read how much of it filled. No new order was placed. Check your positions.",
      });
      expect(tradeRelayMock.mock.calls.map((c) => c[0].action)).toEqual(["cancel"]);
      expect(orderLogState.rows.find((r) => r.clientOrderId === `rb-new-unr-${idx}`)?.resultStatus).toBe("not_sent");
    }

    // Case 4: invalid seenExecuted -> 400 pre-send refusal, 0 relay calls
    tradeRelayMock.mockReset();
    for (const badSeen of [-1, 1.5, "10", null]) {
      const rBad = await replacePOST(
        sameOriginReq(replaceUrl("rb-old-badseen"), {
          method: "POST",
          body: makePlaceBody({ clientOrderId: "rb-new-badseen", orderQuantity: 100 }, { seenExecuted: badSeen }),
        }),
        { params: Promise.resolve({ clientOrderId: "rb-old-badseen" }) },
      );
      expect(rBad.status).toBe(400);
      expect((await rBad.json()).error).toBe("invalid_seen_executed");
    }
    expect(tradeRelayMock).not.toHaveBeenCalled();
  });

  it("actual reserveTradeZeroPlaceOrder persists optional resultText and updateTradeZeroPlaceOrderLog updates optional quantity", async () => {
    const actualLog = await vi.importActual<typeof import("@/lib/tradeZeroOrderLog")>("@/lib/tradeZeroOrderLog");
    const inserted: Array<Record<string, unknown>> = [];
    const updated: Array<Record<string, unknown>> = [];
    const db = {
      from: () => ({
        insert: (row: Record<string, unknown>) => {
          inserted.push(row);
          return {
            select: () => ({
              single: async () => ({ data: { id: 99 }, error: null }),
            }),
          };
        },
        update: (patch: Record<string, unknown>) => ({
          eq: async (_col: string, id: number) => {
            updated.push({ id, ...patch });
            return { error: null };
          },
        }),
      }),
    };

    const res = await actualLog.reserveTradeZeroPlaceOrder(
      {
        userId: ROB,
        env: "paper",
        accountId: "PAPER-1",
        clientOrderId: "rb-new-99",
        requestHash: "hash-99",
        symbol: "AAPL",
        side: "Buy",
        openClose: "Open",
        orderType: "Limit",
        quantity: 100,
        limitPrice: 185.5,
        stopPrice: null,
        timeInForce: "Day",
        route: "PAPER",
        resultText: "Replacing rb-old-99",
      },
      db as never,
    );
    expect(res).toEqual({ status: "reserved", id: 99 });
    expect(inserted[0]).toMatchObject({
      result_status: "sending",
      result_text: "Replacing rb-old-99",
      quantity: 100,
    });

    const upd = await actualLog.updateTradeZeroPlaceOrderLog(
      99,
      { resultStatus: "New", resultText: "Working", httpStatus: 200, quantity: 60 },
      db as never,
    );
    expect(upd).toBe("saved");
    expect(updated[0]).toMatchObject({
      id: 99,
      result_status: "New",
      quantity: 60,
    });
  });
});

describe("#615 Round 4: Durable old-order replace claim, try/finally cleanup retries, and full-edit request hash", () => {
  const replaceUrl = (id = "rb-old-r4") =>
    `https://chat.robbooker.com/api/trading-desk/tradezero/order/${id}/replace`;

  it("A completes and its new order is confirmed; late B (same old order, different new id) gets 409 already_replacing with zero relay calls", async () => {
    seedConnection({ accountId: "PAPER-1", generation: GEN_1 });
    seedPaperRoutes();

    // Request A replaces rb-old-r4-a with rb-new-r4-a
    tradeRelayMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { clientOrderId: "rb-old-r4-a", orderStatus: "Canceled", symbol: "AAPL", orderQuantity: 100, executed: 0 },
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { clientOrderId: "rb-new-r4-a", orderStatus: "New", symbol: "AAPL", orderQuantity: 100, limitPrice: 186 },
      });

    const resA = await replacePOST(
      sameOriginReq(replaceUrl("rb-old-r4-a"), {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-new-r4-a", limitPrice: 186 }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-old-r4-a" }) },
    );
    expect(resA.status).toBe(200);
    expect(await resA.json()).toMatchObject({ ok: true, outcome: "replaced" });
    // Claim row is now permanently 'replaced' (single cancel row, no second cancel row)
    const claimRows = orderLogState.rows.filter((r) => r.action === "cancel" && r.clientOrderId === "rb-old-r4-a");
    expect(claimRows).toHaveLength(1);
    expect(claimRows[0].resultStatus).toBe("replaced");

    // Late request B arrives for the SAME old order with a DIFFERENT new id (even with cold routes cache!)
    tradeRelayMock.mockReset();
    invalidateTradeZeroDeskCache();
    const resB = await replacePOST(
      sameOriginReq(replaceUrl("rb-old-r4-a"), {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-new-r4-b", limitPrice: 187 }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-old-r4-a" }) },
    );
    expect(resB.status).toBe(409);
    const bodyB = await resB.json();
    expect(bodyB).toMatchObject({
      ok: false,
      error: "already_replacing",
      cancelledOrderId: "rb-old-r4-a",
      message: "That order is already being changed (or was already replaced).",
    });
    expect(tradeRelayMock).not.toHaveBeenCalled();

    // Concurrent request C for the SAME old order while an earlier request is in-flight ('replacing') -> 409 already_replacing, 0 relay calls
    seedPaperRoutes();
    let releaseInflight!: (val: unknown) => void;
    const inflightGate = new Promise((resolve) => {
      releaseInflight = resolve;
    });
    tradeRelayMock
      .mockImplementationOnce(() => inflightGate)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { clientOrderId: "rb-new-inf-1", orderStatus: "New", symbol: "AAPL", orderQuantity: 100 },
      });
    const infP = replacePOST(
      sameOriginReq(replaceUrl("rb-old-inf"), {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-new-inf-1" }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-old-inf" }) },
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(tradeRelayMock).toHaveBeenCalledTimes(1);

    const resC = await replacePOST(
      sameOriginReq(replaceUrl("rb-old-inf"), {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-new-inf-2" }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-old-inf" }) },
    );
    expect(resC.status).toBe(409);
    expect(await resC.json()).toMatchObject({
      ok: false,
      error: "already_replacing",
      cancelledOrderId: "rb-old-inf",
      message: "That order is already being changed (or was already replaced).",
    });
    expect(tradeRelayMock).toHaveBeenCalledTimes(1);

    releaseInflight({
      ok: true,
      status: 200,
      data: { clientOrderId: "rb-old-inf", orderStatus: "Canceled", symbol: "AAPL", orderQuantity: 100, executed: 0 },
    });
    expect((await infP).status).toBe(200);
    tradeRelayMock.mockReset();

    // Browser classifier recognizes already_replacing as a clean pre-send refusal with refreshDesk
    expect(
      classifyReplaceOrderResponse({
        httpStatus: 409,
        body: bodyB,
        reviewedClientOrderId: "rb-new-r4-b",
        oldOrderId: "rb-old-r4-a",
      }),
    ).toMatchObject({
      kind: "not_sent",
      error: "already_replacing",
      message: "That order is already being changed (or was already replaced).",
      refreshDesk: true,
    });

    // If the order log table is unavailable when claiming, refuse 503 with zero relay calls
    orderLogState.unavailable = true;
    const resUnavail = await replacePOST(
      sameOriginReq(replaceUrl("rb-old-r4-unavail"), {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-new-r4-unavail" }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-old-r4-unavail" }) },
    );
    expect(resUnavail.status).toBe(503);
    expect((await resUnavail.json()).error).toBe("order_log_unavailable");
    expect(tradeRelayMock).not.toHaveBeenCalled();
  });

  it("claim ends 'replaced' after confirmed cancel (placed or not) and 'replace_abandoned' after definite cancel refusal; abandoned claim can be claimed again", async () => {
    seedConnection({ accountId: "PAPER-1", generation: GEN_1 });
    seedPaperRoutes();

    // 1. Confirmed cancel where new order is REJECTED -> claim still ends 'replaced' and blocks future replaces
    tradeRelayMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { clientOrderId: "rb-old-clm-rej", orderStatus: "Canceled", symbol: "AAPL", orderQuantity: 100, executed: 0 },
      })
      .mockResolvedValueOnce({
        ok: false,
        retry: false,
        status: 400,
        error: "tradezero_error",
        text: "Insufficient buying power",
      });

    const rejRes = await replacePOST(
      sameOriginReq(replaceUrl("rb-old-clm-rej"), {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-new-clm-rej1" }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-old-clm-rej" }) },
    );
    expect(rejRes.status).toBe(400);
    expect((await rejRes.json()).outcome).toBe("cancelled_not_replaced");
    expect(
      orderLogState.rows.find((r) => r.action === "cancel" && r.clientOrderId === "rb-old-clm-rej")?.resultStatus,
    ).toBe("replaced");

    tradeRelayMock.mockReset();
    const retryAfterCancel = await replacePOST(
      sameOriginReq(replaceUrl("rb-old-clm-rej"), {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-new-clm-rej2" }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-old-clm-rej" }) },
    );
    expect(retryAfterCancel.status).toBe(409);
    expect((await retryAfterCancel.json()).error).toBe("already_replacing");
    expect(tradeRelayMock).not.toHaveBeenCalled();

    // 2. Definite cancel refusal (403) -> claim ends 'replace_abandoned'; a new attempt CAN claim again and succeed
    tradeRelayMock.mockReset();
    tradeRelayMock.mockResolvedValueOnce({
      ok: false,
      retry: false,
      status: 403,
      error: "tradezero_error",
      text: "Cancel refused",
    });

    const refusedRes = await replacePOST(
      sameOriginReq(replaceUrl("rb-old-clm-retry"), {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-new-clm-try1" }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-old-clm-retry" }) },
    );
    expect(refusedRes.status).toBe(403);
    expect((await refusedRes.json()).outcome).toBe("cancel_failed");
    const firstClaim = orderLogState.rows.find((r) => r.action === "cancel" && r.clientOrderId === "rb-old-clm-retry");
    expect(firstClaim?.resultStatus).toBe("replace_abandoned");

    // Second attempt for the SAME old order succeeds because the first claim was abandoned
    tradeRelayMock.mockReset();
    tradeRelayMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { clientOrderId: "rb-old-clm-retry", orderStatus: "Canceled", symbol: "AAPL", orderQuantity: 100, executed: 0 },
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { clientOrderId: "rb-new-clm-try2", orderStatus: "New", symbol: "AAPL", orderQuantity: 100, limitPrice: 185.5 },
      });

    const secondRes = await replacePOST(
      sameOriginReq(replaceUrl("rb-old-clm-retry"), {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-new-clm-try2" }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-old-clm-retry" }) },
    );
    expect(secondRes.status).toBe(200);
    expect((await secondRes.json()).outcome).toBe("replaced");
    const retryClaims = orderLogState.rows.filter(
      (r) => r.action === "cancel" && r.clientOrderId === "rb-old-clm-retry",
    );
    expect(retryClaims.map((r) => r.resultStatus)).toEqual(["replace_abandoned", "replaced"]);
  });

  it("try/finally marks reserved row 'not_sent' on exception before placing and 'uncertain' on exception after place starts (plus claim cleanup)", async () => {
    seedConnection({ accountId: "PAPER-1", generation: GEN_1 });
    seedPaperRoutes();

    // Case 1: Exception thrown after reservation but BEFORE placing (during cancel relay call)
    tradeRelayMock.mockRejectedValueOnce(new Error("boom before place"));
    await expect(
      replacePOST(
        sameOriginReq(replaceUrl("rb-old-exc1"), {
          method: "POST",
          body: makePlaceBody({ clientOrderId: "rb-new-exc1" }),
        }),
        { params: Promise.resolve({ clientOrderId: "rb-old-exc1" }) },
      ),
    ).rejects.toThrow("boom before place");

    const placeRow1 = orderLogState.rows.find((r) => r.action === "place" && r.clientOrderId === "rb-new-exc1");
    const claimRow1 = orderLogState.rows.find((r) => r.action === "cancel" && r.clientOrderId === "rb-old-exc1");
    expect(placeRow1?.resultStatus).toBe("not_sent");
    expect(claimRow1?.resultStatus).toBe("replace_abandoned");

    // Case 2: Exception thrown AFTER the place call started (place relay throws)
    tradeRelayMock.mockReset();
    tradeRelayMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { clientOrderId: "rb-old-exc2", orderStatus: "Canceled", symbol: "AAPL", orderQuantity: 100, executed: 0 },
      })
      .mockRejectedValueOnce(new Error("boom during place"));

    await expect(
      replacePOST(
        sameOriginReq(replaceUrl("rb-old-exc2"), {
          method: "POST",
          body: makePlaceBody({ clientOrderId: "rb-new-exc2" }),
        }),
        { params: Promise.resolve({ clientOrderId: "rb-old-exc2" }) },
      ),
    ).rejects.toThrow("boom during place");

    const placeRow2 = orderLogState.rows.find((r) => r.action === "place" && r.clientOrderId === "rb-new-exc2");
    const claimRow2 = orderLogState.rows.find((r) => r.action === "cancel" && r.clientOrderId === "rb-old-exc2");
    expect(placeRow2?.resultStatus).toBe("uncertain");
    expect(claimRow2?.resultStatus).toBe("replaced");
  });

  it("cleanup write retries up to 3 times: 'unavailable' twice then ok updates row; 3 failures logs tradezero_replace_cleanup_failed with rowId", async () => {
    // Part 1: Direct unit test of runTradeZeroReplaceCleanupWrite with injectable sleep & log
    const sleepOk = vi.fn(async () => {});
    const logOk = vi.fn();
    const writeOk = vi
      .fn<() => Promise<"saved" | "unavailable">>()
      .mockResolvedValueOnce("unavailable")
      .mockResolvedValueOnce("unavailable")
      .mockResolvedValueOnce("saved");

    const resOk = await runTradeZeroReplaceCleanupWrite({
      rowId: 42,
      write: writeOk,
      sleep: sleepOk,
      delayMs: 25,
      log: logOk,
    });
    expect(resOk).toBe("saved");
    expect(writeOk).toHaveBeenCalledTimes(3);
    expect(sleepOk.mock.calls).toEqual([[25], [25]]);
    expect(logOk).not.toHaveBeenCalled();

    const sleepFail = vi.fn(async () => {});
    const logFail = vi.fn();
    const writeFail = vi.fn<() => Promise<"saved" | "unavailable">>().mockResolvedValue("unavailable");

    const resFail = await runTradeZeroReplaceCleanupWrite({
      rowId: 77,
      write: writeFail,
      sleep: sleepFail,
      delayMs: 25,
      log: logFail,
    });
    expect(resFail).toBe("unavailable");
    expect(writeFail).toHaveBeenCalledTimes(3);
    expect(sleepFail.mock.calls).toEqual([[25], [25]]);
    expect(logFail).toHaveBeenCalledTimes(1);
    const parsedWarn = JSON.parse(logFail.mock.calls[0][0] as string);
    expect(parsedWarn).toMatchObject({
      event: "tradezero_replace_cleanup_failed",
      rowId: 77,
    });

    // Part 2: End-to-end through replacePOST (fake timers + mocked updateTradeZeroPlaceOrderLog)
    vi.useFakeTimers();
    seedConnection({ accountId: "PAPER-1", generation: GEN_1 });
    seedPaperRoutes();

    const updatePlaceMock = vi.mocked(updateTradeZeroPlaceOrderLog);
    const defaultUpdatePlaceImpl = updatePlaceMock.getMockImplementation()!;
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    try {
      // 2a: updateTradeZeroPlaceOrderLog returns 'unavailable' twice then delegates to default ('saved')
      let attemptsA = 0;
      updatePlaceMock.mockImplementation(async (id, patch) => {
        attemptsA += 1;
        if (attemptsA <= 2) return "unavailable";
        return defaultUpdatePlaceImpl(id, patch);
      });
      tradeRelayMock.mockResolvedValueOnce({
        ok: false,
        retry: false,
        status: 400,
        error: "tradezero_error",
        text: "Rejected",
      });

      const pA = replacePOST(
        sameOriginReq(replaceUrl("rb-old-ret-ok"), {
          method: "POST",
          body: makePlaceBody({ clientOrderId: "rb-new-ret-ok" }),
        }),
        { params: Promise.resolve({ clientOrderId: "rb-old-ret-ok" }) },
      );
      await vi.runAllTimersAsync();
      const rA = await pA;
      expect(rA.status).toBe(400);
      expect(attemptsA).toBe(3);
      expect(orderLogState.rows.find((r) => r.clientOrderId === "rb-new-ret-ok")?.resultStatus).toBe("not_sent");
      expect(
        warnSpy.mock.calls.filter((c) => String(c[0]).includes("tradezero_replace_cleanup_failed")),
      ).toHaveLength(0);

      // 2b: updateTradeZeroPlaceOrderLog returns 'unavailable' all 3 times -> logs warning with rowId
      updatePlaceMock.mockResolvedValue("unavailable");
      tradeRelayMock.mockReset();
      tradeRelayMock.mockResolvedValueOnce({
        ok: false,
        retry: false,
        status: 400,
        error: "tradezero_error",
        text: "Rejected",
      });

      const pB = replacePOST(
        sameOriginReq(replaceUrl("rb-old-ret-fail"), {
          method: "POST",
          body: makePlaceBody({ clientOrderId: "rb-new-ret-fail" }),
        }),
        { params: Promise.resolve({ clientOrderId: "rb-old-ret-fail" }) },
      );
      await vi.runAllTimersAsync();
      const rB = await pB;
      expect(rB.status).toBe(400);
      const placeRowFail = orderLogState.rows.find((r) => r.clientOrderId === "rb-new-ret-fail");
      const cleanupWarns = warnSpy.mock.calls
        .map((c) => String(c[0]))
        .filter((line) => line.includes("tradezero_replace_cleanup_failed"));
      expect(cleanupWarns).toHaveLength(1);
      expect(JSON.parse(cleanupWarns[0])).toMatchObject({
        event: "tradezero_replace_cleanup_failed",
        rowId: placeRowFail?.id,
      });
    } finally {
      updatePlaceMock.mockImplementation(defaultUpdatePlaceImpl);
      warnSpy.mockRestore();
    }
  });

  it("same new id + identical payload against a different old order returns 409 duplicate with zero relay calls (and releases second old order's claim)", async () => {
    seedConnection({ accountId: "PAPER-1", generation: GEN_1 });
    seedPaperRoutes();

    // Verify pure hash distinguishes oldClientOrderId and seenExecuted
    const baseOrder = makeOrder({ clientOrderId: "rb-same-new-id", orderQuantity: 100, limitPrice: 185.5 });
    const hPlain = computeTradeZeroPlaceRequestHash({ order: baseOrder, accountId: "PAPER-1", generation: GEN_1 });
    const hOld1Seen0 = computeTradeZeroPlaceRequestHash({
      order: baseOrder,
      accountId: "PAPER-1",
      generation: GEN_1,
      replaceContext: { oldClientOrderId: "rb-old-h1", seenExecuted: 0 },
    });
    const hOld2Seen0 = computeTradeZeroPlaceRequestHash({
      order: baseOrder,
      accountId: "PAPER-1",
      generation: GEN_1,
      replaceContext: { oldClientOrderId: "rb-old-h2", seenExecuted: 0 },
    });
    const hOld1Seen10 = computeTradeZeroPlaceRequestHash({
      order: baseOrder,
      accountId: "PAPER-1",
      generation: GEN_1,
      replaceContext: { oldClientOrderId: "rb-old-h1", seenExecuted: 10 },
    });
    expect(new Set([hPlain, hOld1Seen0, hOld2Seen0, hOld1Seen10]).size).toBe(4);

    // Replace rb-old-h1 with rb-same-new-id -> succeeds
    tradeRelayMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { clientOrderId: "rb-old-h1", orderStatus: "Canceled", executed: 0 },
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { clientOrderId: "rb-same-new-id", orderStatus: "New", orderQuantity: 100 },
      });

    const r1 = await replacePOST(
      sameOriginReq(replaceUrl("rb-old-h1"), {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-same-new-id", orderQuantity: 100, limitPrice: 185.5 }, { seenExecuted: 0 }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-old-h1" }) },
    );
    expect(r1.status).toBe(200);
    expect((await r1.json()).outcome).toBe("replaced");

    // Reuse the EXACT same new id + EXACT same order payload + same seenExecuted against a DIFFERENT old order -> 409 duplicate, 0 relay calls
    tradeRelayMock.mockReset();
    const r2 = await replacePOST(
      sameOriginReq(replaceUrl("rb-old-h2"), {
        method: "POST",
        body: makePlaceBody({ clientOrderId: "rb-same-new-id", orderQuantity: 100, limitPrice: 185.5 }, { seenExecuted: 0 }),
      }),
      { params: Promise.resolve({ clientOrderId: "rb-old-h2" }) },
    );
    expect(r2.status).toBe(409);
    const b2 = await r2.json();
    expect(b2.error).toBe("duplicate_client_order_id");
    expect(tradeRelayMock).not.toHaveBeenCalled();

    // rb-old-h2's claim was abandoned, so it can still be replaced later with a fresh new id
    expect(
      orderLogState.rows.find((r) => r.action === "cancel" && r.clientOrderId === "rb-old-h2")?.resultStatus,
    ).toBe("replace_abandoned");
  });

  it("actual claimTradeZeroReplaceOrder and updateTradeZeroReplaceClaimLog handle claimed, 23505 already_replacing, unavailable, and updates", async () => {
    const actualLog = await vi.importActual<typeof import("@/lib/tradeZeroOrderLog")>("@/lib/tradeZeroOrderLog");
    const inserted: Array<Record<string, unknown>> = [];
    const updated: Array<Record<string, unknown>> = [];

    const dbOk = {
      from: () => ({
        insert: (row: Record<string, unknown>) => {
          inserted.push(row);
          return {
            select: () => ({
              single: async () => ({ data: { id: 501 }, error: null }),
            }),
          };
        },
        update: (patch: Record<string, unknown>) => ({
          eq: async (_col: string, id: number) => {
            updated.push({ id, ...patch });
            return { error: null };
          },
        }),
      }),
    };

    const claimed = await actualLog.claimTradeZeroReplaceOrder(
      {
        userId: ROB,
        env: "paper",
        accountId: "PAPER-1",
        clientOrderId: "rb-old-501",
        resultText: "Replacing with rb-new-501",
      },
      dbOk as never,
    );
    expect(claimed).toEqual({ status: "claimed", id: 501 });
    expect(inserted[0]).toMatchObject({
      user_id: ROB,
      env: "paper",
      account_id: "PAPER-1",
      action: "cancel",
      client_order_id: "rb-old-501",
      result_status: "replacing",
    });

    const upd = await actualLog.updateTradeZeroReplaceClaimLog(
      501,
      {
        resultStatus: "replaced",
        resultText: "Canceled",
        httpStatus: 200,
        symbol: "AAPL",
        quantity: 100,
      },
      dbOk as never,
    );
    expect(upd).toBe("saved");
    expect(updated[0]).toMatchObject({
      id: 501,
      result_status: "replaced",
      result_text: "Canceled",
      http_status: 200,
      symbol: "AAPL",
      quantity: 100,
    });
    expect("client_order_id" in updated[0]).toBe(false);

    // 23505 unique violation -> already_replacing
    const dbConflict = {
      from: () => ({
        insert: () => ({
          select: () => ({
            single: async () => ({
              data: null,
              error: { code: "23505", message: "duplicate key value violates unique constraint" },
            }),
          }),
        }),
      }),
    };
    const conflictRes = await actualLog.claimTradeZeroReplaceOrder(
      { userId: ROB, env: "paper", accountId: "PAPER-1", clientOrderId: "rb-old-501" },
      dbConflict as never,
    );
    expect(conflictRes).toEqual({ status: "already_replacing" });

    // Missing DB / table error -> unavailable
    const warnLines: string[] = [];
    const unavailRes = await actualLog.claimTradeZeroReplaceOrder(
      { userId: ROB, env: "paper", accountId: "PAPER-1", clientOrderId: "rb-old-501" },
      null,
      (line) => warnLines.push(line),
    );
    expect(unavailRes).toEqual({ status: "unavailable" });
    expect(warnLines).toHaveLength(1);
    expect(JSON.parse(warnLines[0]).event).toBe("tradezero_replace_claim_failed");

    // Suppress unused import lint check if mocks are inspected via vi.mocked
    expect(vi.isMockFunction(claimTradeZeroReplaceOrder)).toBe(true);
    expect(vi.isMockFunction(updateTradeZeroReplaceClaimLog)).toBe(true);
  });
});


describe("#615 stale replace claim recovery", () => {
  it("reports a `replacing` claim as stale only when it is older than any request can run, and releases it by compare-and-set", async () => {
    const actualLog = await vi.importActual<typeof import("@/lib/tradeZeroOrderLog")>("@/lib/tradeZeroOrderLog");
    const makeDb = (row: Record<string, unknown> | null) => {
      const chain: Record<string, unknown> = {};
      chain.eq = () => chain;
      chain.in = () => chain;
      chain.limit = async () => ({ data: row ? [row] : [], error: null });
      return {
        from: () => ({
          insert: () => ({ select: () => ({ single: async () => ({ data: null, error: { code: "23505", message: "duplicate key" } }) }) }),
          select: () => chain,
        }),
      };
    };
    const entry = { userId: ROB, env: "paper" as const, accountId: "PAPER-1", clientOrderId: "rb-old-1", resultText: "Replacing with rb-new-1" };
    const old = new Date(Date.now() - actualLog.REPLACE_CLAIM_STALE_MS - 1_000).toISOString();
    const recent = new Date(Date.now() - 30_000).toISOString();
    expect(await actualLog.claimTradeZeroReplaceOrder(entry, makeDb({ id: 7, result_status: "replacing", created_at: old }) as never, () => {})).toEqual({
      status: "already_replacing",
      staleClaimId: 7,
    });
    // A live claim, and a finished one, are never offered for recovery.
    expect(await actualLog.claimTradeZeroReplaceOrder(entry, makeDb({ id: 7, result_status: "replacing", created_at: recent }) as never, () => {})).toEqual({
      status: "already_replacing",
    });
    expect(await actualLog.claimTradeZeroReplaceOrder(entry, makeDb({ id: 7, result_status: "replaced", created_at: old }) as never, () => {})).toEqual({
      status: "already_replacing",
    });

    const filters: Array<[string, unknown]> = [];
    const upd: Record<string, unknown> = {};
    upd.eq = (c: string, v: unknown) => {
      filters.push([c, v]);
      return upd;
    };
    upd.select = async () => ({ data: [{ id: 7 }], error: null });
    expect(await actualLog.resolveStaleTradeZeroReplaceClaim(7, "replace_abandoned", { from: () => ({ update: () => upd }) } as never)).toBe(true);
    expect(filters).toContainEqual(["result_status", "replacing"]);
    upd.select = async () => ({ data: [], error: null });
    expect(await actualLog.resolveStaleTradeZeroReplaceClaim(7, "replaced", { from: () => ({ update: () => upd }) } as never)).toBe(false);
  });
});


describe("#615 recovery releases a claim only on a recognised working status", () => {
  it("knows working words and treats anything else as not working", async () => {
    const actual = await vi.importActual<typeof import("@/lib/tradeZeroOrders")>("@/lib/tradeZeroOrders");
    for (const w of ["New", "PendingNew", "Partially Filled", "Accepted"]) expect(actual.isKnownWorkingOrderStatus(w)).toBe(true);
    for (const w of ["Unknown", "Canceled", "Filled", "PendingCancel", "", null, undefined, "Weird"]) {
      expect(actual.isKnownWorkingOrderStatus(w as string | null | undefined)).toBe(false);
    }
  });
});
