import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { TradeZeroConnection } from "@/lib/tradeZeroStore";
import type { TradeZeroLocateLogRow } from "@/lib/tradeZeroLocateLog";

// Rob 12-15: the Trading Desk opens to members behind TRADING_DESK_AUDIENCE=members.
// Rob 12-21: of the members, only BSC Inner Circle, IC Short Sellers, SS Mastermind and Longboard.
// These tests cover the switch itself, the routes' 404 with the default and their answer with
// "members", and that one member can never read or act on another member's connection, orders or
// locates. Nothing here reaches a database, the relay or TradeZero: the store, the relay and the
// logs are in-memory stand-ins that record who asked for what.

const ROB = "aaaaaaaa-0000-4000-8000-000000000001";
const ADMIN = "aaaaaaaa-0000-4000-8000-000000000002";
const ALICE = "aaaaaaaa-0000-4000-8000-00000000000a";
const BEN = "aaaaaaaa-0000-4000-8000-00000000000b";

type RelayCall = { fn: string; sealed: string; accountId?: string; path?: string; action?: string; clientOrderId?: string };

const { state } = vi.hoisted(() => ({
  state: {
    auth: null as unknown,
    connections: new Map<string, unknown>(),
    connectionReads: [] as string[],
    connectionWrites: [] as Array<{ userId: string; patch: Record<string, unknown> }>,
    relayCalls: [] as Array<Record<string, unknown>>,
    placeRows: [] as Array<{ userId: string; clientOrderId: string; accountId: string; env: string }>,
    placeLookups: [] as Array<{ userId: string; clientOrderId: string }>,
    quoteRows: [] as Array<Record<string, unknown>>,
    quoteLookups: [] as Array<Record<string, unknown>>,
    logWrites: [] as Array<Record<string, unknown>>,
    openOrders: new Map<string, unknown[]>(),
  },
}));

vi.mock("@/lib/chatAuth", () => ({ requireChatUser: async () => state.auth }));

vi.mock("@/lib/chatAdmin", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/chatAdmin")>()),
  requestOriginAllowed: () => true,
  createChatAdminClient: () => null,
}));

vi.mock("@/lib/tradingDeskStore", () => ({ readDeskSnapshot: async () => null, saveDeskSnapshot: async () => "saved" }));

vi.mock("@/lib/tradeZeroStore", () => ({
  readTradeZeroConnection: async (userId: string) => {
    state.connectionReads.push(userId);
    return state.connections.get(userId) ?? null;
  },
  updateTradeZeroConnection: async (userId: string, _generation: string, patch: Record<string, unknown>) => {
    state.connectionWrites.push({ userId, patch });
    return "saved";
  },
  upsertTradeZeroConnection: async () => "saved",
  deleteTradeZeroConnection: async (userId: string) => {
    state.connectionWrites.push({ userId, patch: { deleted: true } });
    state.connections.delete(userId);
    return "deleted";
  },
}));

// The stand-in relay answers from the sealed blob it is handed, as the real one does: a member's
// blob only ever opens that member's own TradeZero sign-in.
vi.mock("@/lib/tradeZeroRelay", async (importOriginal) => {
  const accountOf = (sealed: string) =>
    sealed === "sealed-alice" ? "ALICE-1" : sealed === "sealed-ben" ? "BEN-1" : sealed === "sealed-rob" ? "ROB-1" : "NOBODY";
  const symbolOf = (sealed: string) => (sealed === "sealed-alice" ? "AAAA" : "BBBB");
  const note = (fn: string, params: Record<string, unknown>) => state.relayCalls.push({ fn, ...params });
  return {
    ...(await importOriginal<typeof import("@/lib/tradeZeroRelay")>()),
    exchangeTradeZeroCode: async () => ({ ok: false, error: "not_in_this_test" }),
    readTradeZeroRelay: async (params: { sealed: string; path: string }) => {
      note("read", params);
      const account = accountOf(params.sealed);
      if (params.path === "/v1/api/accounts") {
        return { ok: true, status: 200, data: [{ account, accountType: "Paper", accountStatus: "Active" }] };
      }
      // TradeZero refuses a path for an account the sign-in does not own.
      if (!params.path.includes(`/${account}`)) return { ok: true, status: 403, data: null };
      if (params.path.endsWith("/positions")) {
        return { ok: true, status: 200, data: [{ positionId: symbolOf(params.sealed), symbol: symbolOf(params.sealed), shares: 100, side: "Long", priceAvg: 2 }] };
      }
      if (params.path.endsWith("/pnl")) return { ok: true, status: 200, data: { pnl: [] } };
      if (params.path.endsWith("/orders")) return { ok: true, status: 200, data: state.openOrders.get(params.sealed) ?? [] };
      return { ok: true, status: 200, data: { account, accountType: "Paper" } };
    },
    tradeTradeZeroRelay: async (params: Record<string, unknown>) => {
      note("trade", params);
      return { ok: false, notFound: true, retry: false, status: 404, error: "not_found" };
    },
    readTradeZeroAccountDetail: async (params: Record<string, unknown>) => {
      note("accountDetail", params);
      return { ok: true, status: 200, data: { account: params.accountId, accountType: "Live" } };
    },
    readTradeZeroEasyToBorrow: async (params: Record<string, unknown>) => {
      note("etb", params);
      return { ok: true, status: 200, data: { isEasyToBorrow: false } };
    },
    readTradeZeroLocateHistory: async (params: { sealed: string; accountId: string }) => {
      note("locateHistory", params);
      const mine = params.sealed === "sealed-alice" ? "q-alice" : "q-ben";
      return { ok: true, status: 200, data: [{ quoteReqID: mine, locateStatus: 65, locatePrice: 0.03, locateType: 1, quantity: 100 }] };
    },
    readTradeZeroLocateInventory: async (params: Record<string, unknown>) => {
      note("locateInventory", params);
      return { ok: true, status: 200, data: [] };
    },
    requestTradeZeroLocateQuote: async (params: Record<string, unknown>) => {
      note("locateQuote", params);
      return { ok: true, status: 200, data: { locateQuoteSent: "true" } };
    },
    acceptTradeZeroLocateOffer: async (params: Record<string, unknown>) => {
      note("locateAccept", params);
      return { ok: true, status: 200, data: { locateAcceptSent: "true" } };
    },
    cancelTradeZeroLocateOffer: async (params: Record<string, unknown>) => {
      note("locateCancel", params);
      return { ok: true, status: 200, data: {} };
    },
  };
});

vi.mock("@/lib/tradeZeroOrderLog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tradeZeroOrderLog")>()),
  writeTradeZeroOrderLog: async (entry: Record<string, unknown>) => {
    state.logWrites.push(entry);
    return "saved";
  },
  findTradeZeroAppPlacedOrderIds: async (userId: string, scope: { accountId: string }, ids: string[]) =>
    new Set(ids.filter((id) => state.placeRows.some((r) => r.userId === userId && r.accountId === scope.accountId && r.clientOrderId === id))),
  findUnconfirmedTradeZeroOrder: async () => ({ status: "none" }),
  reconcileTradeZeroOpenOrders: async () => undefined,
  reconcileTradeZeroOrderStatus: async () => "none",
  findTradeZeroPlaceLogRow: async (userId: string, clientOrderId: string) => {
    state.placeLookups.push({ userId, clientOrderId });
    const row = state.placeRows.find((r) => r.userId === userId && r.clientOrderId === clientOrderId);
    return row ? { status: "found", row } : { status: "none" };
  },
}));

vi.mock("@/lib/tradeZeroLocateLog", () => ({
  defaultTradeZeroLocateLogStore: {
    reserveQuote: async () => ({ status: "reserved", id: 1 }),
    findQuote: async (params: { userId: string; accountId: string; quoteReqId: string }) => {
      state.quoteLookups.push(params);
      const row = state.quoteRows.find(
        (r) => r.userId === params.userId && r.accountId === params.accountId && r.quoteReqId === params.quoteReqId,
      );
      return row ? { status: "found", row } : { status: "none" };
    },
    reserveAccept: async () => ({ status: "reserved", id: 2 }),
    releaseAccept: async () => "saved",
    reserveCancel: async () => ({ status: "unavailable" }),
    updateLog: async () => "saved",
  },
}));

import { GET as deskGET } from "@/app/api/chat/trading-desk/route";
import { POST as accountPOST } from "@/app/api/trading-desk/tradezero/account/route";
import { GET as connectGET } from "@/app/api/trading-desk/tradezero/connect/route";
import { POST as disconnectPOST } from "@/app/api/trading-desk/tradezero/disconnect/route";
import { POST as orderPOST } from "@/app/api/trading-desk/tradezero/order/route";
import { GET as orderGET, DELETE as orderDELETE } from "@/app/api/trading-desk/tradezero/order/[clientOrderId]/route";
import { POST as clearPOST } from "@/app/api/trading-desk/tradezero/order/[clientOrderId]/clear/route";
import { POST as replacePOST } from "@/app/api/trading-desk/tradezero/order/[clientOrderId]/replace/route";
import { POST as cancelAllPOST } from "@/app/api/trading-desk/tradezero/orders/cancel-all/route";
import { GET as routesGET } from "@/app/api/trading-desk/tradezero/routes/route";
import { POST as quotePOST } from "@/app/api/trading-desk/tradezero/locates/quote/route";
import { POST as offersPOST } from "@/app/api/trading-desk/tradezero/locates/offers/route";
import { POST as acceptPOST } from "@/app/api/trading-desk/tradezero/locates/accept/route";
import { POST as locateCancelPOST } from "@/app/api/trading-desk/tradezero/locates/cancel/route";
import { POST as inventoryPOST } from "@/app/api/trading-desk/tradezero/locates/inventory/route";
import { chatAppsFor } from "@/lib/chatApps.server";
import { CHAT_OWNER_ENV } from "@/lib/chatOwner";
import {
  TRADEZERO_RELAY_SHARED_KEY_ENV,
  TRADEZERO_RELAY_URL_ENV,
  TRADING_DESK_AUDIENCE_ENV,
  canConnectTradeZero,
  canTradeTradeZero,
  canUseTradeZeroLocates,
  canWindDownTradeZero,
  holdsTradingDeskMembership,
  isTradingDeskMemberBrowser,
  tradingDeskAudience,
} from "@/lib/tradeZeroConnect";
import { invalidateTradeZeroDeskCache } from "@/lib/tradeZeroDesk";
import { TRADING_DESK_SLOW_DOWN_MESSAGE, classifyPlaceOrderResponse, classifyReplaceOrderResponse } from "@/lib/tradeZeroOrders";
import { classifyLocateAcceptReply, classifyLocateOffersReply, classifyLocateQuoteReply } from "@/lib/tradingDeskLocates";
import { TRADING_DESK_RATE_BURST, TRADING_DESK_RATE_PER_SECOND, resetTradingDeskRateGuard, takeTradingDeskRequest, tradingDeskSlowDown } from "@/lib/tradeZeroRateGuard";
import { clearLocateHistoryCache } from "@/lib/tradeZeroLocates";

const adminAccess = { longboard: true, boardroom: true, shortscout: false, admin: true };
const who = (id: string, access: Record<string, unknown>, more: Record<string, unknown> = {}) => ({
  ok: true as const,
  user: { id, email: `${id.slice(-4)}@example.test`, role: access.admin ? ("admin" as const) : ("user" as const) },
  access: access as never,
  serverSession: false,
  ...more,
});
const rob = who(ROB, adminAccess);
const otherAdmin = who(ADMIN, adminAccess);
// Every kind of real member the Reader and the Crossword take.
const longboardMember = who(ALICE, { longboard: true, boardroom: true, shortscout: false, admin: false });
const shortscoutMember = who(BEN, { longboard: false, shortscout: true, admin: false });
const paidTierMember = who(BEN, { longboard: false, shortscout: false, shortscoutMember: true, admin: false });
const clubMember = who(BEN, { longboard: false, shortscout: false, admin: false, member: ["gainers"] });
// Rob 12-21: the memberships that open the desk when the audience is members.
const longboardOutsideBoardroom = who(ALICE, { longboard: true, boardroom: false, shortscout: false, admin: false });
const mastermindByHand = who(BEN, { longboard: false, shortscout: true, shortscoutMember: true, admin: false, member: ["ss-mastermind"] });
const bscInnerCircle = who(BEN, { longboard: false, shortscout: false, admin: false, member: ["bsc-inner-circle", "club-room", "gainers", "reader"] });
const bscInnerCircleOnly = who(BEN, { longboard: false, shortscout: false, admin: false, member: ["bsc-inner-circle"] });
const icShortSeller = who(BEN, { longboard: false, shortscout: false, admin: false, member: ["ic"] });
const deskMembers = [longboardMember, longboardOutsideBoardroom, shortscoutMember, mastermindByHand, bscInnerCircle, bscInnerCircleOnly, icShortSeller];
// Real members who do not hold one of them: the $1 club on its own, another paid ShortScout tier, Rockwell.
const clubOnlyMember = who(BEN, { longboard: false, shortscout: false, admin: false, member: ["club-room", "gainers", "reader"] });
const rockwellMember = who(BEN, { longboard: false, shortscout: false, admin: false, member: ["rockwell"] });
const otherMembers = [paidTierMember, clubMember, clubOnlyMember, rockwellMember];
const realMembers = [...deskMembers, ...otherMembers];
// Everyone who is never let in, whatever the switch says.
const bot = who(ALICE, { longboard: false, shortscout: false, admin: false, botRooms: ["social"] }, { apiToken: true });
const botRoomAccount = who(ALICE, { longboard: true, shortscout: false, admin: false, botRooms: ["social"] });
const memberToken = { ...longboardMember, apiToken: true };
const memberAgent = { ...longboardMember, apiToken: true, agent: { id: "agent-1" } };
const webinarGuest = who(ALICE, { longboard: false, shortscout: false, admin: false, member: ["public-webinar"] });
const noAccess = who(ALICE, { longboard: false, shortscout: false, admin: false });
const neverAllowed = [bot, botRoomAccount, memberToken, memberAgent, webinarGuest, noAccess];
const adminToken = { ...otherAdmin, apiToken: true };
const ownerAgent = { ...rob, agent: { id: "agent-1" } };

const OWNER_ONLY = { [CHAT_OWNER_ENV]: ROB };
const MEMBERS = { [CHAT_OWNER_ENV]: ROB, [TRADING_DESK_AUDIENCE_ENV]: "members" };
const gates = [canConnectTradeZero, canTradeTradeZero, canUseTradeZeroLocates];

describe("TRADING_DESK_AUDIENCE switch", () => {
  it("is admins unless it says members (any letter case, spaces or a newline around it ignored)", () => {
    expect(tradingDeskAudience({})).toBe("admins");
    for (const value of ["", "   ", "admins", "member", "memberss", "mem bers", "members,admins", "all", "on", "true", "1", "everyone"]) {
      expect(tradingDeskAudience({ [TRADING_DESK_AUDIENCE_ENV]: value })).toBe("admins");
    }
    for (const value of ["members", "Members", "MEMBERS", " members ", "members\n", "\tMembers\r\n"]) {
      expect(tradingDeskAudience({ [TRADING_DESK_AUDIENCE_ENV]: value })).toBe("members");
      expect(canConnectTradeZero(longboardMember, { [TRADING_DESK_AUDIENCE_ENV]: value })).toBe(true);
    }
  });

  it("by default allows the owner and admins only, on all three gates", () => {
    for (const env of [OWNER_ONLY, { ...OWNER_ONLY, [TRADING_DESK_AUDIENCE_ENV]: "admins" }, { ...OWNER_ONLY, [TRADING_DESK_AUDIENCE_ENV]: "everyone" }, {}]) {
      for (const gate of gates) {
        expect(gate(rob, env)).toBe(true);
        expect(gate(otherAdmin, env)).toBe(true);
        for (const member of realMembers) expect(gate(member, env)).toBe(false);
        for (const refused of [...neverAllowed, adminToken, ownerAgent]) expect(gate(refused, env)).toBe(false);
      }
    }
  });

  it("with members allows Longboard, SS Mastermind, BSC Inner Circle and IC Short Sellers, and still the owner and admins", () => {
    for (const gate of gates) {
      expect(gate(rob, MEMBERS)).toBe(true);
      expect(gate(otherAdmin, MEMBERS)).toBe(true);
      for (const member of deskMembers) expect(gate(member, MEMBERS)).toBe(true);
      // The switch does not depend on the owner being configured.
      expect(gate(longboardMember, { [TRADING_DESK_AUDIENCE_ENV]: "members" })).toBe(true);
    }
  });

  it("with members refuses the $1 club on its own, another paid ShortScout tier and Rockwell, on all three gates", () => {
    for (const gate of gates) {
      for (const member of otherMembers) expect(gate(member, MEMBERS)).toBe(false);
    }
  });

  it("decides each membership on its own (holdsTradingDeskMembership)", () => {
    const holds = (access: Record<string, unknown>) => holdsTradingDeskMembership({ longboard: false, shortscout: false, admin: false, ...access } as never);
    // Allowed, one at a time.
    expect(holds({ member: ["bsc-inner-circle"] })).toBe(true);
    expect(holds({ member: ["ic"] })).toBe(true);
    expect(holds({ shortscout: true })).toBe(true);
    expect(holds({ longboard: true })).toBe(true);
    expect(holds({ longboard: true, boardroom: true })).toBe(true);
    // The $1 club with the Inner Circle on top.
    expect(holds({ member: ["bsc-inner-circle", "club-room", "gainers", "reader"] })).toBe(true);
    // Refused, one at a time.
    expect(holds({})).toBe(false);
    expect(holds({ member: ["gainers"] })).toBe(false);
    expect(holds({ member: ["club-room"] })).toBe(false);
    expect(holds({ member: ["club-room", "gainers", "reader"] })).toBe(false);
    expect(holds({ shortscoutMember: true })).toBe(false);
    expect(holds({ member: ["rockwell"] })).toBe(false);
    expect(holds({ member: ["reader"] })).toBe(false);
    expect(holds({ member: ["public-webinar"] })).toBe(false);
    expect(holds({ member: ["mgmt-team"] })).toBe(false);
    expect(holds({ boardroom: true })).toBe(false);
    // A near-miss key is not the Inner Circle.
    expect(holds({ member: ["bsc-inner-circle-x", "inner-circle", "bsc"] })).toBe(false);
    // A bot account never holds one, whatever else is set; nor does a missing access.
    expect(holds({ longboard: true, shortscout: true, member: ["bsc-inner-circle", "ic"], botRooms: ["social"] })).toBe(false);
    expect(holdsTradingDeskMembership(undefined)).toBe(false);
    expect(holdsTradingDeskMembership(null)).toBe(false);
  });

  it("never allows bots, bot-room accounts, personal API tokens, agents or webinar-only guests", () => {
    for (const gate of gates) {
      for (const refused of [...neverAllowed, adminToken, ownerAgent]) expect(gate(refused, MEMBERS)).toBe(false);
    }
    for (const refused of neverAllowed) expect(isTradingDeskMemberBrowser(refused)).toBe(false);
    for (const member of realMembers) expect(isTradingDeskMemberBrowser(member)).toBe(true);
    expect(isTradingDeskMemberBrowser({ user: { id: ALICE }, access: undefined as never })).toBe(false);
  });
});

function post(path: string, body: unknown = {}) {
  return new NextRequest(`https://chat.example.test${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}
const get = (path: string) => new NextRequest(`https://chat.example.test${path}`);
const del = (path: string, body: unknown = {}) =>
  new NextRequest(`https://chat.example.test${path}`, { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const orderParams = (clientOrderId: string) => ({ params: Promise.resolve({ clientOrderId }) });

/** Every Trading Desk route, called with nothing useful: only the gate's answer is of interest. */
const ROUTES: Array<{ name: string; refusal: number; call: () => Promise<Response> }> = [
  { name: "desk", refusal: 404, call: () => deskGET() },
  { name: "connect", refusal: 404, call: () => connectGET(get("/api/trading-desk/tradezero/connect?env=paper")) },
  { name: "disconnect", refusal: 404, call: () => disconnectPOST(post("/api/trading-desk/tradezero/disconnect")) },
  { name: "account", refusal: 404, call: () => accountPOST(post("/api/trading-desk/tradezero/account", { accountId: "X-1" })) },
  { name: "place order", refusal: 404, call: () => orderPOST(post("/api/trading-desk/tradezero/order", {})) },
  { name: "order status", refusal: 404, call: () => orderGET(get("/api/trading-desk/tradezero/order/o-1"), orderParams("o-1")) },
  { name: "cancel order", refusal: 404, call: () => orderDELETE(del("/api/trading-desk/tradezero/order/o-1"), orderParams("o-1")) },
  { name: "clear order", refusal: 404, call: () => clearPOST(post("/api/trading-desk/tradezero/order/o-1/clear"), orderParams("o-1")) },
  { name: "replace order", refusal: 404, call: () => replacePOST(post("/api/trading-desk/tradezero/order/o-1/replace"), orderParams("o-1")) },
  { name: "cancel all", refusal: 404, call: () => cancelAllPOST(post("/api/trading-desk/tradezero/orders/cancel-all")) },
  { name: "routes", refusal: 404, call: () => routesGET(get("/api/trading-desk/tradezero/routes")) },
  // The locate routes have always answered a signed-in outsider with 403.
  { name: "locate quote", refusal: 403, call: () => quotePOST(post("/api/trading-desk/tradezero/locates/quote")) },
  { name: "locate offers", refusal: 403, call: () => offersPOST(post("/api/trading-desk/tradezero/locates/offers")) },
  { name: "locate accept", refusal: 403, call: () => acceptPOST(post("/api/trading-desk/tradezero/locates/accept")) },
  { name: "locate decline", refusal: 403, call: () => locateCancelPOST(post("/api/trading-desk/tradezero/locates/cancel")) },
  { name: "locate inventory", refusal: 403, call: () => inventoryPOST(post("/api/trading-desk/tradezero/locates/inventory")) },
];

/** The routes a member may still use to wind down after losing the desk (canWindDownTradeZero). */
const WIND_DOWN = ["disconnect", "cancel order", "cancel all"];

const connection = (userId: string, sealed: string, accountId: string, generation: string): TradeZeroConnection => ({
  userId,
  env: "paper",
  sealed,
  accessExpiresAt: "2026-12-15T22:00:00.000Z",
  accountId,
  status: "connected",
  generation,
  createdAt: "2026-12-15T14:00:00.000Z",
  updatedAt: "2026-12-15T14:00:00.000Z",
});

const quoteRow = (userId: string, accountId: string, generation: string, quoteReqId: string): TradeZeroLocateLogRow => ({
  id: 1,
  userId,
  accountId,
  generation,
  action: "quote",
  quoteReqId,
  acceptReqId: null,
  symbol: "ABCD",
  quantity: 100,
  shownPrice: null,
  locateType: null,
  resultStatus: "quoted",
  resultText: null,
  httpStatus: 200,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
});

/** A desk with nothing on it: no positions, orders, activity or figures. */
const EMPTY_DESK = {
  sample: false,
  accountType: null,
  positions: [],
  orders: [],
  doneOrders: [],
  activity: [],
  feedErrors: [],
  account: { equity: null, buyingPower: null, dayPnl: null, dayRealized: null, dayUnrealized: null, exposure: { gross: 0, long: 0, short: 0 } },
};

beforeEach(() => {
  vi.stubEnv(CHAT_OWNER_ENV, ROB);
  vi.stubEnv(TRADEZERO_RELAY_URL_ENV, "https://relay.example.test");
  vi.stubEnv(TRADEZERO_RELAY_SHARED_KEY_ENV, "synthetic-shared-key");
  vi.stubEnv(TRADING_DESK_AUDIENCE_ENV, "");
  state.auth = null;
  state.connections.clear();
  state.connectionReads.length = 0;
  state.connectionWrites.length = 0;
  state.relayCalls.length = 0;
  state.placeRows.length = 0;
  state.placeLookups.length = 0;
  state.quoteRows.length = 0;
  state.quoteLookups.length = 0;
  state.logWrites.length = 0;
  state.openOrders.clear();
  resetTradingDeskRateGuard();
  invalidateTradeZeroDeskCache();
  clearLocateHistoryCache();
});

afterEach(() => vi.unstubAllEnvs());

describe("Trading Desk routes follow the switch", () => {
  it("with the default, a member is refused on every route before anything is read", async () => {
    for (const member of realMembers) {
      state.auth = member;
      for (const route of ROUTES) {
        const response = await route.call();
        expect(response.status, route.name).toBe(route.refusal);
        if (route.refusal === 404) expect(await response.json(), route.name).toEqual({ error: "not_found" });
      }
    }
    expect(state.connectionReads).toEqual([]);
    expect(state.relayCalls).toEqual([]);
  });

  it("with members, a member who holds a desk membership gets past the gate on every route", async () => {
    vi.stubEnv(TRADING_DESK_AUDIENCE_ENV, "members");
    for (const member of deskMembers) {
      state.auth = member;
      resetTradingDeskRateGuard();
      for (const route of ROUTES) {
        const response = await route.call();
        expect([403, 404, 429], `${route.name} answered ${response.status}`).not.toContain(response.status);
      }
    }
    // Not connected: an empty desk with the Connect button, never the sample and never the owner's view.
    resetTradingDeskRateGuard();
    state.auth = longboardMember;
    const desk = await (await deskGET()).json();
    expect(desk.owner).toBe(false);
    expect(desk.desk).toMatchObject(EMPTY_DESK);
    expect(desk.tradezero).toMatchObject({ configured: true, connected: false, status: "disconnected", source: "none", canLocate: false });
    // Connect sends them to TradeZero's own sign-in with a state cookie bound to their account.
    const connect = await connectGET(get("/api/trading-desk/tradezero/connect?env=paper"));
    expect(connect.status).toBe(302);
    expect(connect.headers.get("location")).toMatch(/^https:\/\/partner\.tradezero\.com\//);
    // Order and locate routes ask for a connection first.
    const place = await orderPOST(post("/api/trading-desk/tradezero/order", {}));
    expect(place.status).toBe(409);
    expect((await place.json()).error).toBe("not_connected");
    const quote = await quotePOST(post("/api/trading-desk/tradezero/locates/quote", {}));
    expect(quote.status).toBe(409);
    expect((await quote.json()).error).toBe("not_connected");
    expect(state.relayCalls).toEqual([]);
  });

  it("with members, a $1 club member (and any member without a desk membership) is refused on every route but the wind-down ones before anything is read, even with a stored connection", async () => {
    vi.stubEnv(TRADING_DESK_AUDIENCE_ENV, "members");
    // An earlier TradeZero connection stays stored; nothing here reads or uses it.
    state.connections.set(BEN, connection(BEN, "sealed-ben", "BEN-1", "gen-ben"));
    for (const member of otherMembers) {
      state.auth = member;
      for (const route of ROUTES.filter((r) => !WIND_DOWN.includes(r.name))) {
        const response = await route.call();
        expect(response.status, route.name).toBe(route.refusal);
        if (route.refusal === 404) expect(await response.json(), route.name).toEqual({ error: "not_found" });
      }
    }
    expect(state.connectionReads).toEqual([]);
    expect(state.relayCalls).toEqual([]);
    expect(state.connections.has(BEN)).toBe(true);
  });

  it("winding down: a $1 club member with a stored connection can cancel one order, cancel all and disconnect, and nothing else", async () => {
    vi.stubEnv(TRADING_DESK_AUDIENCE_ENV, "members");
    const mine = { accountId: "BEN-1", generation: "gen-ben" };
    for (const member of otherMembers) {
      state.connections.set(BEN, connection(BEN, "sealed-ben", "BEN-1", "gen-ben"));
      state.relayCalls.length = 0;
      state.connectionWrites.length = 0;
      resetTradingDeskRateGuard();
      state.auth = member;
      const one = await orderDELETE(del("/api/trading-desk/tradezero/order/o-1", mine), orderParams("o-1"));
      // Past the gate and on to the relay (the stand-in relay answers "no such order").
      expect((await one.json()).error).toBe("order_not_found");
      const all = await cancelAllPOST(post("/api/trading-desk/tradezero/orders/cancel-all", mine));
      expect([403, 404, 409, 429], `cancel all answered ${all.status}`).not.toContain(all.status);
      expect(await all.json()).not.toEqual({ error: "not_found" });
      // Both went to the relay as cancels on their own account with their own sealed connection.
      expect((state.relayCalls as RelayCall[]).map((c) => [c.action, c.sealed, c.accountId])).toEqual([["cancel", "sealed-ben", "BEN-1"], ["cancelAll", "sealed-ben", "BEN-1"]]);
      // Everything else still refuses them, and sends nothing more.
      for (const route of ROUTES.filter((r) => !WIND_DOWN.includes(r.name))) expect((await route.call()).status, route.name).toBe(route.refusal);
      expect(state.relayCalls.length).toBe(2);
      expect(await chatAppsFor(member as never)).not.toContain("trading-desk");
      // Disconnect removes their own stored connection.
      const gone = await disconnectPOST(post("/api/trading-desk/tradezero/disconnect"));
      expect(gone.status).toBe(200);
      expect(await gone.json()).toEqual({ ok: true, disconnected: true });
      expect(state.connections.has(BEN)).toBe(false);
      expect(state.connectionWrites.filter((w) => w.patch.deleted)).toEqual([{ userId: BEN, patch: { deleted: true } }]);
    }
  });

  it("winding down opens only for real member browsers with members, and never widens the admins setting", () => {
    for (const member of realMembers) {
      expect(canWindDownTradeZero(member, MEMBERS)).toBe(true);
      for (const env of [OWNER_ONLY, {}, { [TRADING_DESK_AUDIENCE_ENV]: "admins" }]) expect(canWindDownTradeZero(member, env)).toBe(false);
    }
    for (const env of [OWNER_ONLY, MEMBERS]) {
      expect(canWindDownTradeZero(rob, env)).toBe(true);
      expect(canWindDownTradeZero(otherAdmin, env)).toBe(true);
      for (const refused of [...neverAllowed, adminToken, ownerAgent]) expect(canWindDownTradeZero(refused, env)).toBe(false);
    }
    // It never opens connecting, trading or locates.
    for (const member of otherMembers) for (const gate of gates) expect(gate(member, MEMBERS)).toBe(false);
  });

  it("with members, bots, tokens, agents and webinar-only guests are still refused everywhere", async () => {
    vi.stubEnv(TRADING_DESK_AUDIENCE_ENV, "members");
    for (const refused of [...neverAllowed, adminToken, ownerAgent]) {
      state.auth = refused;
      for (const route of ROUTES) expect((await route.call()).status, route.name).toBe(route.refusal);
    }
    state.auth = { ok: false, status: 401, error: "unauthenticated" };
    for (const route of ROUTES) expect([401, 404], route.name).toContain((await route.call()).status);
    expect(state.connectionReads).toEqual([]);
    expect(state.relayCalls).toEqual([]);
  });

  it("the owner and admins are allowed with either setting, and only the owner is told so", async () => {
    for (const audience of ["", "members"]) {
      vi.stubEnv(TRADING_DESK_AUDIENCE_ENV, audience);
      for (const [auth, owner] of [[rob, true], [otherAdmin, false]] as const) {
        state.auth = auth;
        const response = await deskGET();
        expect(response.status).toBe(200);
        expect((await response.json()).owner).toBe(owner);
      }
    }
  });

  it("lists the app for members only with members", async () => {
    const apps = async (auth: Parameters<typeof chatAppsFor>[0]) => (await chatAppsFor(auth)).includes("trading-desk");
    expect(await apps(longboardMember)).toBe(false);
    expect(await apps(rob)).toBe(true);
    expect(await apps(otherAdmin)).toBe(true);
    vi.stubEnv(TRADING_DESK_AUDIENCE_ENV, "members");
    for (const member of deskMembers) expect(await apps(member)).toBe(true);
    for (const member of otherMembers) expect(await apps(member)).toBe(false);
    expect(await chatAppsFor(clubOnlyMember)).toEqual(["reader", "balloons", "superstar", "crossword", "free-willy", "project-5k"]);
    expect(await chatAppsFor(longboardMember)).toEqual(["reader", "trading-desk", "live-chart", "balloons", "superstar", "crossword", "calendar", "free-willy", "project-5k", "big-trades"]);
    for (const refused of neverAllowed) expect(await apps(refused)).toBe(false);
    expect(await apps(rob)).toBe(true);
    expect(await apps(otherAdmin)).toBe(true);
  });
});

describe("one member never reaches another member's connection, orders or locates", () => {
  const alice = longboardMember;
  const ben = shortscoutMember;
  const calls = () => state.relayCalls as RelayCall[];

  beforeEach(() => {
    vi.stubEnv(TRADING_DESK_AUDIENCE_ENV, "members");
    state.connections.set(ALICE, connection(ALICE, "sealed-alice", "ALICE-1", "gen-alice"));
    state.connections.set(BEN, connection(BEN, "sealed-ben", "BEN-1", "gen-ben"));
    state.placeRows.push({ userId: BEN, clientOrderId: "ben-order-1", accountId: "BEN-1", env: "paper" });
    state.quoteRows.push(quoteRow(BEN, "BEN-1", "gen-ben", "q-ben"), quoteRow(ALICE, "ALICE-1", "gen-alice", "q-alice"));
  });

  /** After acting as Alice: Ben's row was never read or written and his sealed blob and account never left. */
  const expectOnlyAlice = () => {
    for (const userId of state.connectionReads) expect(userId).toBe(ALICE);
    for (const write of state.connectionWrites) expect(write.userId).toBe(ALICE);
    for (const call of calls()) {
      expect(call.sealed, call.fn).toBe("sealed-alice");
      if (call.accountId !== undefined) expect(call.accountId, call.fn).toBe("ALICE-1");
      if (call.path) expect(call.path, call.fn).not.toContain("BEN-1");
    }
    for (const lookup of state.placeLookups) expect(lookup.userId).toBe(ALICE);
    for (const lookup of state.quoteLookups) expect(lookup).toMatchObject({ userId: ALICE, accountId: "ALICE-1" });
  };

  it("each member's desk shows only their own account, even inside the 3 second cache", async () => {
    const read = async (auth: unknown) => {
      state.auth = auth;
      return (await deskGET()).json();
    };
    // Interleaved, so every answer after the first comes from the server's short cache.
    const seen = [await read(alice), await read(ben), await read(alice), await read(ben)];
    for (const [i, body] of seen.entries()) {
      const mine = i % 2 === 0 ? { account: "ALICE-1", symbol: "AAAA", generation: "gen-alice" } : { account: "BEN-1", symbol: "BBBB", generation: "gen-ben" };
      expect(body.owner).toBe(false);
      expect(body.tradezero).toMatchObject({ connected: true, source: "tradezero", accountId: mine.account, generation: mine.generation });
      expect(body.tradezero.accounts.map((a: { accountId: string }) => a.accountId)).toEqual([mine.account]);
      expect(body.desk.positions.map((p: { symbol: string }) => p.symbol)).toEqual([mine.symbol]);
      expect(JSON.stringify(body)).not.toContain(i % 2 === 0 ? "BEN-1" : "ALICE-1");
      expect(JSON.stringify(body)).not.toContain("sealed-");
    }
    // Two fetches (one each), not four: the cache worked, and it was keyed by member.
    expect(calls().filter((c) => c.path === "/v1/api/accounts").map((c) => c.sealed)).toEqual(["sealed-alice", "sealed-ben"]);
    for (const call of calls()) {
      if (call.sealed === "sealed-alice") expect(call.path).not.toContain("BEN-1");
      if (call.sealed === "sealed-ben") expect(call.path).not.toContain("ALICE-1");
    }
  });

  it("a member cannot pick another member's account", async () => {
    state.auth = alice;
    const response = await accountPOST(post("/api/trading-desk/tradezero/account", { accountId: "BEN-1" }));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe("account_not_found");
    expect(state.connectionWrites.some((w) => w.patch.accountId === "BEN-1")).toBe(false);
    expectOnlyAlice();
  });

  it("naming another member's account and connection on an order or cancel is refused before the relay", async () => {
    state.auth = alice;
    const claim = { accountId: "BEN-1", generation: "gen-ben" };
    const order = { symbol: "ABCD", side: "Buy", openClose: "Open", orderType: "Limit", orderQuantity: 100, limitPrice: 2, timeInForce: "Day" };
    const refusals = [
      await orderPOST(post("/api/trading-desk/tradezero/order", { ...claim, order })),
      await orderPOST(post("/api/trading-desk/tradezero/order?accountId=BEN-1&generation=gen-ben", { order })),
      await orderDELETE(del("/api/trading-desk/tradezero/order/ben-order-1", claim), orderParams("ben-order-1")),
      await clearPOST(post("/api/trading-desk/tradezero/order/ben-order-1/clear", claim), orderParams("ben-order-1")),
      await replacePOST(post("/api/trading-desk/tradezero/order/ben-order-1/replace", { ...claim, order }), orderParams("ben-order-1")),
      await cancelAllPOST(post("/api/trading-desk/tradezero/orders/cancel-all", claim)),
      await orderGET(get("/api/trading-desk/tradezero/order/ben-order-1?accountId=BEN-1&generation=gen-ben"), orderParams("ben-order-1")),
    ];
    for (const response of refusals) expect(response.status).toBe(409);
    expect(calls()).toEqual([]);
    expectOnlyAlice();
  });

  it("another member's order id, sent with a member's own binding, only ever goes to that member's own account", async () => {
    state.auth = alice;
    const mine = "accountId=ALICE-1&generation=gen-alice";
    const status = await orderGET(get(`/api/trading-desk/tradezero/order/ben-order-1?${mine}`), orderParams("ben-order-1"));
    expect(status.status).toBe(404);
    await orderDELETE(del("/api/trading-desk/tradezero/order/ben-order-1", { accountId: "ALICE-1", generation: "gen-alice" }), orderParams("ben-order-1"));
    const clear = await clearPOST(post("/api/trading-desk/tradezero/order/ben-order-1/clear", { accountId: "ALICE-1", generation: "gen-alice" }), orderParams("ben-order-1"));
    expect(clear.status).toBeGreaterThanOrEqual(400);
    await cancelAllPOST(post("/api/trading-desk/tradezero/orders/cancel-all", { accountId: "ALICE-1", generation: "gen-alice" }));
    await routesGET(get("/api/trading-desk/tradezero/routes"));
    // Ben's order log row was never found for Alice: every lookup was by her own id.
    expect(state.placeLookups.length).toBeGreaterThan(0);
    expect(calls().some((c) => c.fn === "trade")).toBe(true);
    expectOnlyAlice();
  });

  it("a member cannot quote, see, accept or list locates on another member's account or quote", async () => {
    state.auth = alice;
    const benClaim = { accountId: "BEN-1", generation: "gen-ben" };
    for (const response of [
      await quotePOST(post("/api/trading-desk/tradezero/locates/quote", { ...benClaim, symbol: "ABCD", quantity: 100 })),
      await offersPOST(post("/api/trading-desk/tradezero/locates/offers", { ...benClaim, quoteReqId: "q-ben" })),
      await acceptPOST(post("/api/trading-desk/tradezero/locates/accept", { ...benClaim, quoteReqId: "q-ben", acceptId: "q-ben", shownPrice: "0.03" })),
      await inventoryPOST(post("/api/trading-desk/tradezero/locates/inventory", benClaim)),
    ]) {
      expect(response.status).toBe(409);
      expect((await response.json()).error).toBe("account_mismatch");
    }
    expect(calls()).toEqual([]);

    // Ben's quote id with Alice's own binding: it is not hers, so nothing is read or sent for it.
    const aliceClaim = { accountId: "ALICE-1", generation: "gen-alice" };
    const offers = await offersPOST(post("/api/trading-desk/tradezero/locates/offers", { ...aliceClaim, quoteReqId: "q-ben" }));
    expect(offers.status).toBe(404);
    expect((await offers.json()).error).toBe("quote_not_found");
    const accept = await acceptPOST(post("/api/trading-desk/tradezero/locates/accept", { ...aliceClaim, quoteReqId: "q-ben", acceptId: "q-ben", shownPrice: "0.03" }));
    expect(accept.status).toBe(404);
    expect((await accept.json()).error).toBe("quote_not_found");
    const decline = await locateCancelPOST(post("/api/trading-desk/tradezero/locates/cancel", { ...aliceClaim, quoteReqId: "q-ben" }));
    expect(decline.status).toBe(404);
    expect((await decline.json()).error).toBe("quote_not_found");
    expect(calls().filter((c) => c.fn === "locateAccept" || c.fn === "locateCancel" || c.fn === "locateHistory")).toEqual([]);
    expectOnlyAlice();
  });

  it("locate offers polled by two members at the same moment are read and answered separately", async () => {
    const poll = async (auth: unknown, claim: Record<string, string>, quoteReqId: string) => {
      state.auth = auth;
      return offersPOST(post("/api/trading-desk/tradezero/locates/offers", { ...claim, quoteReqId }));
    };
    // Back to back, well inside the 750 ms window in which one member's history read is reused.
    const a1 = await poll(alice, { accountId: "ALICE-1", generation: "gen-alice" }, "q-alice");
    const b1 = await poll(ben, { accountId: "BEN-1", generation: "gen-ben" }, "q-ben");
    const a2 = await poll(alice, { accountId: "ALICE-1", generation: "gen-alice" }, "q-alice");
    const b2 = await poll(ben, { accountId: "BEN-1", generation: "gen-ben" }, "q-ben");
    for (const response of [a1, b1, a2, b2]) expect(response.status).toBe(200);
    expect(JSON.stringify([await a1.json(), await a2.json()])).not.toMatch(/q-ben|BEN-1/);
    expect(JSON.stringify([await b1.json(), await b2.json()])).not.toMatch(/q-alice|ALICE-1/);
    const history = calls().filter((c) => c.fn === "locateHistory");
    // One read each (the second poll reuses that member's own read), never the other member's.
    expect(history.map((c) => [c.sealed, c.accountId])).toEqual([["sealed-alice", "ALICE-1"], ["sealed-ben", "BEN-1"]]);
  });

  it("disconnecting removes only the member's own connection", async () => {
    state.auth = alice;
    expect((await disconnectPOST(post("/api/trading-desk/tradezero/disconnect"))).status).toBe(200);
    expect(state.connections.has(ALICE)).toBe(false);
    expect(state.connections.has(BEN)).toBe(true);
    expect(state.connectionWrites).toEqual([{ userId: ALICE, patch: { deleted: true } }]);
    expectOnlyAlice();
  });
});

describe("F1 flood guard (a request rate per person, not a trading limit)", () => {
  it("allows a burst, then refills at the stated rate, separately for each person", () => {
    const t0 = 1_000_000;
    for (let i = 0; i < TRADING_DESK_RATE_BURST; i += 1) expect(takeTradingDeskRequest(ALICE, t0)).toEqual({ ok: true });
    expect(takeTradingDeskRequest(ALICE, t0)).toEqual({ ok: false, retryAfterSeconds: 1 });
    // Someone else is not affected, and the id's letter case does not make a second bucket.
    expect(takeTradingDeskRequest(BEN, t0)).toEqual({ ok: true });
    expect(takeTradingDeskRequest(ALICE.toUpperCase(), t0)).toMatchObject({ ok: false });
    // One second later exactly the refill rate is available again, and no more.
    for (let i = 0; i < TRADING_DESK_RATE_PER_SECOND; i += 1) expect(takeTradingDeskRequest(ALICE, t0 + 1000)).toEqual({ ok: true });
    expect(takeTradingDeskRequest(ALICE, t0 + 1000).ok).toBe(false);
    // A long rest refills to the burst and never beyond it.
    for (let i = 0; i < TRADING_DESK_RATE_BURST; i += 1) expect(takeTradingDeskRequest(ALICE, t0 + 3_600_000).ok).toBe(true);
    expect(takeTradingDeskRequest(ALICE, t0 + 3_600_000).ok).toBe(false);
  });

  it("is far above the desk's own polling with six desks open", () => {
    // Per desk each second: the desk every 10 s, locate offers every 1.5 s, an unconfirmed order every 5 s.
    const perDesk = 1 / 10 + 1 / 1.5 + 1 / 5;
    expect(perDesk * 6).toBeLessThan(TRADING_DESK_RATE_PER_SECOND * 0.6);
    let now = 2_000_000;
    for (let tick = 0; tick < 600; tick += 1) {
      now += 100;
      // Six desks, every poll a full second's worth at once every tenth of a second scaled down: 6 requests/s.
      if (tick % 10 < 6) expect(takeTradingDeskRequest(ROB, now).ok).toBe(true);
    }
  });

  it("answers 429 slow_down with Retry-After and one plain line", async () => {
    for (let i = 0; i < TRADING_DESK_RATE_BURST; i += 1) expect(tradingDeskSlowDown(ALICE, 5_000)).toBeNull();
    const refused = tradingDeskSlowDown(ALICE, 5_000);
    expect(refused?.status).toBe(429);
    expect(refused?.headers.get("retry-after")).toBe("1");
    expect(refused?.headers.get("cache-control")).toBe("private, no-store");
    expect(await refused?.json()).toEqual({ ok: false, error: "slow_down", outcome: "not_sent", message: "Too many requests at once. Try again in a moment.", retryAfterSeconds: 1 });
    expect(TRADING_DESK_SLOW_DOWN_MESSAGE).not.toMatch(/\u2014/);
  });

  it("over the rate, every relay or log route refuses before the connection, the relay or the log (owner and admins too)", async () => {
    vi.stubEnv(TRADING_DESK_AUDIENCE_ENV, "members");
    state.connections.set(ALICE, connection(ALICE, "sealed-alice", "ALICE-1", "gen-alice"));
    state.connections.set(ROB, connection(ROB, "sealed-rob", "ROB-1", "gen-rob"));
    state.connections.set(ADMIN, connection(ADMIN, "sealed-alice", "ALICE-1", "gen-alice"));
    const guarded = ROUTES.filter((r) => r.name !== "connect" && r.name !== "disconnect");
    expect(guarded.length).toBe(14);
    for (const auth of [longboardMember, rob, otherAdmin]) {
      state.auth = auth;
      resetTradingDeskRateGuard();
      for (let i = 0; i < TRADING_DESK_RATE_BURST; i += 1) takeTradingDeskRequest(auth.user.id);
      state.connectionReads.length = 0;
      state.connectionWrites.length = 0;
      state.relayCalls.length = 0;
      state.logWrites.length = 0;
      state.placeLookups.length = 0;
      state.quoteLookups.length = 0;
      for (const route of guarded) {
        const response = await route.call();
        expect(response.status, route.name).toBe(429);
        expect(response.headers.get("retry-after"), route.name).toBe("1");
        expect((await response.json()).error, route.name).toBe("slow_down");
      }
      expect(state.connectionReads).toEqual([]);
      expect(state.connectionWrites).toEqual([]);
      expect(state.relayCalls).toEqual([]);
      expect(state.logWrites).toEqual([]);
      expect(state.placeLookups).toEqual([]);
      expect(state.quoteLookups).toEqual([]);
    }
    // One member being over the rate does not slow another.
    state.auth = shortscoutMember;
    expect((await deskGET()).status).toBe(200);
  });

  it("a looping order lookup stops reaching the relay once the burst is spent", async () => {
    vi.stubEnv(TRADING_DESK_AUDIENCE_ENV, "members");
    state.connections.set(ALICE, connection(ALICE, "sealed-alice", "ALICE-1", "gen-alice"));
    state.auth = longboardMember;
    const statuses: number[] = [];
    for (let i = 0; i < 200; i += 1) {
      statuses.push((await orderGET(get("/api/trading-desk/tradezero/order/o-1?accountId=ALICE-1&generation=gen-alice"), orderParams("o-1"))).status);
    }
    const sent = state.relayCalls.length;
    expect(sent).toBeGreaterThanOrEqual(TRADING_DESK_RATE_BURST);
    // The loop ran in well under a second: the burst, plus at most a second's refill.
    expect(sent).toBeLessThanOrEqual(TRADING_DESK_RATE_BURST + TRADING_DESK_RATE_PER_SECOND);
    expect(statuses.filter((s) => s === 429).length).toBe(200 - sent);
  });
});

describe("F1 what the desk does with a slow_down answer", () => {
  const body = { ok: false, error: "slow_down", outcome: "not_sent", message: TRADING_DESK_SLOW_DOWN_MESSAGE, retryAfterSeconds: 1 };

  it("an order or an edit: not sent, with the one plain line, and never an unconfirmed-order banner", () => {
    expect(classifyPlaceOrderResponse({ httpStatus: 429, body, reviewedClientOrderId: "o-1" })).toMatchObject({ kind: "not_sent", error: "slow_down", message: TRADING_DESK_SLOW_DOWN_MESSAGE });
    expect(classifyReplaceOrderResponse({ httpStatus: 429, body, reviewedClientOrderId: "o-2", oldOrderId: "o-1" })).toMatchObject({ kind: "not_sent", error: "slow_down", message: TRADING_DESK_SLOW_DOWN_MESSAGE });
  });

  it("a locate accept: not sent, the one allowed attempt is not used up; the offers poll just waits", () => {
    expect(classifyLocateAcceptReply({ httpStatus: 429, body, fallbackSymbol: "ABCD", fallbackQuantity: 100 })).toMatchObject({ kind: "error", outcome: "not_sent", message: TRADING_DESK_SLOW_DOWN_MESSAGE, attemptUsed: false });
    expect(classifyLocateOffersReply({ httpStatus: 429, body }).kind).toBe("rate_limited");
    expect(classifyLocateQuoteReply({ httpStatus: 429, body, fallbackSymbol: "ABCD", fallbackQuantity: 100 } as never)).toMatchObject({ message: TRADING_DESK_SLOW_DOWN_MESSAGE });
  });
});

describe("F2 refusals that never had a chance of reaching TradeZero leave no log row", () => {
  it("a wrong binding or an invalid order is answered without writing to the order log", async () => {
    vi.stubEnv(TRADING_DESK_AUDIENCE_ENV, "members");
    state.connections.set(ALICE, connection(ALICE, "sealed-alice", "ALICE-1", "gen-alice"));
    state.auth = longboardMember;
    const wrong = { accountId: "ALICE-1", generation: "an-old-generation" };
    const mine = { accountId: "ALICE-1", generation: "gen-alice" };
    const refusals = [
      await orderPOST(post("/api/trading-desk/tradezero/order", { ...wrong, order: {} })),
      await orderPOST(post("/api/trading-desk/tradezero/order", { ...mine, order: { symbol: "not a symbol" } })),
      await orderDELETE(del("/api/trading-desk/tradezero/order/o-1", wrong), orderParams("o-1")),
      await orderDELETE(del("/api/trading-desk/tradezero/order/bad_id!", mine), orderParams("bad_id!")),
      await clearPOST(post("/api/trading-desk/tradezero/order/o-1/clear", wrong), orderParams("o-1")),
      await replacePOST(post("/api/trading-desk/tradezero/order/o-1/replace", { ...wrong, order: {} }), orderParams("o-1")),
      await replacePOST(post("/api/trading-desk/tradezero/order/o-1/replace", { ...mine, order: { symbol: "not a symbol" } }), orderParams("o-1")),
      await cancelAllPOST(post("/api/trading-desk/tradezero/orders/cancel-all", wrong)),
      await cancelAllPOST(post("/api/trading-desk/tradezero/orders/cancel-all", { ...mine, count: -1 })),
      await cancelAllPOST(post("/api/trading-desk/tradezero/orders/cancel-all", { ...mine, symbol: "not a symbol" })),
    ];
    for (const response of refusals) expect([400, 409]).toContain(response.status);
    expect(state.logWrites).toEqual([]);
    expect(state.relayCalls).toEqual([]);
  });
});

describe("F3 only the owner is ever shown the sample book", () => {
  beforeEach(() => vi.stubEnv(TRADING_DESK_AUDIENCE_ENV, "members"));

  const expectEmpty = (body: { desk: unknown; owner: boolean }) => {
    expect(body.owner).toBe(false);
    expect(body.desk).toMatchObject(EMPTY_DESK);
    // Nothing from the made-up book: its equity, its tickers, its bot.
    expect(JSON.stringify(body)).not.toMatch(/52,?418|sample":true|"Bot"|"Rob"|home computer|bot-/);
  };

  it("never connected: an empty desk with the Connect state, for a member and for a non-owner admin", async () => {
    for (const auth of [longboardMember, bscInnerCircle, otherAdmin]) {
      state.auth = auth;
      const body = await (await deskGET()).json();
      expectEmpty(body);
      expect(body.tradezero).toMatchObject({ configured: true, connected: false, status: "disconnected", source: "none", accounts: [], canLocate: false });
    }
    expect(state.relayCalls).toEqual([]);
  });

  it("needs a reconnect (stored, or found out on this read): an empty desk with the Reconnect state", async () => {
    state.auth = longboardMember;
    state.connections.set(ALICE, { ...connection(ALICE, "sealed-alice", "ALICE-1", "gen-alice"), status: "reconnect" });
    const stored = await (await deskGET()).json();
    expectEmpty(stored);
    expect(stored.tradezero).toMatchObject({ connected: true, status: "reconnect", source: "none", accountId: "ALICE-1", accounts: [], canLocate: false });
    expect(state.relayCalls).toEqual([]);

    // Connected on paper, but TradeZero refuses the token on this very read.
    state.connections.set(ALICE, connection(ALICE, "sealed-expired", "ALICE-1", "gen-alice-2"));
    const relay = await import("@/lib/tradeZeroRelay");
    const spy = vi.spyOn(relay, "readTradeZeroRelay").mockResolvedValue({ ok: false, reconnect: true, status: 401 });
    try {
      const found = await (await deskGET()).json();
      expectEmpty(found);
      expect(found.tradezero).toMatchObject({ connected: true, status: "reconnect", source: "none", canLocate: false });
    } finally {
      spy.mockRestore();
    }
  });

  it("with the relay settings missing, a non-owner still gets an empty desk", async () => {
    vi.stubEnv(TRADEZERO_RELAY_URL_ENV, "");
    state.auth = longboardMember;
    const body = await (await deskGET()).json();
    expectEmpty(body);
    expect(body.tradezero).toMatchObject({ configured: false, status: "disconnected", source: "none" });
  });

  it("the owner keeps the sample book in every one of those states", async () => {
    state.auth = rob;
    const never = await (await deskGET()).json();
    expect(never.owner).toBe(true);
    expect(never.desk.sample).toBe(true);
    expect(never.desk.positions.length).toBeGreaterThan(0);
    expect(never.desk.activity.length).toBeGreaterThan(0);
    expect(never.tradezero).toMatchObject({ status: "disconnected", source: "sample" });
    state.connections.set(ROB, { ...connection(ROB, "sealed-rob", "ROB-1", "gen-rob"), status: "reconnect" });
    const reconnect = await (await deskGET()).json();
    expect(reconnect.desk.sample).toBe(true);
    expect(reconnect.desk.positions.length).toBeGreaterThan(0);
    expect(reconnect.tradezero).toMatchObject({ status: "reconnect", source: "sample" });
  });
});

describe("F4 who placed an open order", () => {
  const order = (clientOrderId: string) => ({ clientOrderId, symbol: "ABCD", side: "Buy", orderQuantity: 100, orderStatus: "New", limitPrice: 2, leavesQuantity: 100, orderType: "Limit", timeInForce: "Day" });
  const labels = async () => {
    const body = await (await deskGET()).json();
    return Object.fromEntries(body.desk.orders.map((o: { id: string; placedBy: string | null }) => [o.id, o.placedBy]));
  };

  it("for a member: You only for an order this app placed for them, a dash for anything else, never Bot or Rob", async () => {
    vi.stubEnv(TRADING_DESK_AUDIENCE_ENV, "members");
    state.connections.set(ALICE, connection(ALICE, "sealed-alice", "ALICE-1", "gen-alice"));
    state.openOrders.set("sealed-alice", [order("app-1"), order("placed-elsewhere"), order("bot-777"), order("ben-order-1")]);
    state.placeRows.push(
      { userId: ALICE, clientOrderId: "app-1", accountId: "ALICE-1", env: "paper" },
      // Another member's log row, and Alice's own row for a different account: neither counts.
      { userId: BEN, clientOrderId: "ben-order-1", accountId: "BEN-1", env: "paper" },
      { userId: ALICE, clientOrderId: "placed-elsewhere", accountId: "ALICE-OTHER", env: "paper" },
    );
    state.auth = longboardMember;
    expect(await labels()).toEqual({ "app-1": "You", "placed-elsewhere": null, "bot-777": null, "ben-order-1": null });
    // The same for an admin who is not the owner.
    state.connections.set(ADMIN, connection(ADMIN, "sealed-ben", "BEN-1", "gen-ben"));
    state.openOrders.set("sealed-ben", [order("bot-1"), order("ben-order-1")]);
    state.auth = otherAdmin;
    expect(await labels()).toEqual({ "bot-1": null, "ben-order-1": null });
  });

  it("for the owner: the labels his desk has always had", async () => {
    state.connections.set(ROB, connection(ROB, "sealed-rob", "ROB-1", "gen-rob"));
    state.openOrders.set("sealed-rob", [order("bot-777"), order("TZ-1")]);
    state.auth = rob;
    expect(await labels()).toEqual({ "bot-777": "Bot", "TZ-1": "Rob" });
  });

  it("the order log lookup asks only for the member's own rows on that account", async () => {
    const actual = await vi.importActual<typeof import("@/lib/tradeZeroOrderLog")>("@/lib/tradeZeroOrderLog");
    const filters: Array<[string, unknown]> = [];
    const query = {
      select: () => query,
      eq: (column: string, value: unknown) => (filters.push([column, value]), query),
      or: (value: string) => (filters.push(["or", value]), query),
      limit: async () => ({ data: [{ client_order_id: "app-1", tz_client_order_id: null }, { client_order_id: "ours-9", tz_client_order_id: "TZ-9" }, { client_order_id: "not-asked", tz_client_order_id: null }], error: null }),
    };
    const db = { from: () => query } as never;
    const found = await actual.findTradeZeroAppPlacedOrderIds(ALICE, { accountId: "ALICE-1", env: "paper" }, ["app-1", "TZ-9", "x); drop", "other"], db);
    expect([...found].sort()).toEqual(["TZ-9", "app-1"]);
    expect(filters).toEqual([
      ["user_id", ALICE],
      ["action", "place"],
      ["account_id", "ALICE-1"],
      ["env", "paper"],
      ["or", "client_order_id.in.(app-1,TZ-9,other),tz_client_order_id.in.(app-1,TZ-9,other)"],
    ]);
    // No database, or nothing to ask: an empty answer, so every order shows a dash.
    expect((await actual.findTradeZeroAppPlacedOrderIds(ALICE, { accountId: "ALICE-1", env: "paper" }, ["app-1"], null)).size).toBe(0);
    expect((await actual.findTradeZeroAppPlacedOrderIds(ALICE, { accountId: "ALICE-1", env: "paper" }, [], db)).size).toBe(0);
  });
});

describe("F6 the Connect address only starts a sign-in from this site", () => {
  const connect = (headers: Record<string, string>) =>
    connectGET(new NextRequest("https://chat.example.test/api/trading-desk/tradezero/connect?env=paper", { headers }));

  it("starts TradeZero's sign-in for the desk's own link, a typed address, and browsers that send no Sec-Fetch-Site", async () => {
    state.auth = rob;
    for (const headers of [{ "sec-fetch-site": "same-origin" }, { "sec-fetch-site": "none" }, {}] as Array<Record<string, string>>) {
      const response = await connect(headers);
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toMatch(/^https:\/\/partner\.tradezero\.com\//);
      expect(response.headers.get("set-cookie")).toContain("lb-tz-oauth-state=");
    }
  });

  it("sends a request that came from another site back to the desk, with no sign-in started and no cookie", async () => {
    state.auth = rob;
    for (const site of ["cross-site", "same-site"]) {
      const response = await connect({ "sec-fetch-site": site });
      expect(response.status).toBe(303);
      expect(response.headers.get("location")).toBe("/chat?page=trading-desk");
      expect(response.headers.get("set-cookie")).toBeNull();
    }
  });
});
