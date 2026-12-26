import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { canAccessChatRoom, type ChatEntitlements } from "@/lib/chatAccess";
import { classifyPlaceOrderResponse, formatOrderReviewSentence, parseTradeZeroOrderResult, type TradeZeroOrderResult, type TradeZeroRouteInfo } from "@/lib/tradeZeroOrders";
import { canTradeTradeZero } from "@/lib/tradingDeskAccess";
import { ALERT_TRADE_OWNER_ONLY, ALERT_TRADE_TEST_OPEN_ENV, alertTradeOwnerOnly, canSeeAlertTrade } from "@/lib/tradingDeskAlertAccess";
import {
  ALERT_TRADE_CONNECT_LABEL,
  ALERT_TRADE_UPGRADE_LINE,
  alertTradeStatus,
  parseAlertTradeStatus,
  tradeZeroConnectHref,
} from "@/lib/tradingDeskAlertState";
import {
  ALERT_TRADE_ACTIONS,
  ALERT_TRADE_CHOOSE_SIDE_MESSAGE,
  ALERT_TRADE_EARLIER_UNCONFIRMED_MESSAGE,
  ALERT_TRADE_UNCONFIRMED_MESSAGE,
  alertLookupStatus,
  alertOrderStatus,
  alertOrderValue,
  alertPlaceOutcome,
  alertPriceFill,
  alertPriceText,
  buildAlertOrder,
  shouldFollowAlertOrder,
} from "@/lib/tradingDeskAlertTrade";

// #662 Trade from a Booker Stock Club alert. Nothing here reaches a database, the relay or
// TradeZero: sign-in, the connection store, the upgrade question and Polygon are stand-ins.

const CLUB_ONLY: ChatEntitlements = { longboard: false, shortscout: false, admin: false, member: ["club-room", "gainers", "reader"] } as ChatEntitlements;
const INNER_CIRCLE: ChatEntitlements = { longboard: false, shortscout: false, admin: false, member: ["bsc-inner-circle", "club-room", "gainers", "reader"] } as ChatEntitlements;
const LONGBOARD: ChatEntitlements = { longboard: true, boardroom: true, shortscout: false, admin: false } as ChatEntitlements;
const MEMBERS = { TRADING_DESK_AUDIENCE: "members" };
const USER = "aaaaaaaa-0662-4000-8000-00000000000a";
const MESSAGE = "bbbbbbbb-0662-4000-8000-00000000000b";

const TODAY_ET = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const { state } = vi.hoisted(() => ({
  state: {
    auth: null as unknown,
    connection: null as unknown,
    canUpgrade: false,
    upgradeAsked: 0,
    connectionReads: 0,
    pick: null as unknown,
    pickDay: null as string | null,
    pickReads: [] as string[],
    polygon: null as unknown,
    polygonPaths: [] as string[],
  },
}));

vi.mock("@/lib/chatAuth", () => ({ requireChatUser: async () => state.auth }));
vi.mock("@/lib/chatAdmin", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/chatAdmin")>()),
  requestOriginAllowed: () => true,
  createChatAdminClient: () => ({
    from: (table: string) => ({
      select: () => ({
        eq: (_column: string, value: string) => ({
          maybeSingle: async () => {
            state.pickReads.push(`${table}:${value}`);
            return { data: state.pick ? { day: state.pickDay ?? TODAY_ET(), data: state.pick } : null, error: null };
          },
        }),
      }),
    }),
  }),
}));
vi.mock("@/lib/members/upgrade", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/members/upgrade")>()),
  canSeeUpgradeRow: async () => {
    state.upgradeAsked += 1;
    return state.canUpgrade;
  },
}));
vi.mock("@/lib/tradeZeroStore", () => ({
  readTradeZeroConnection: async () => {
    state.connectionReads += 1;
    return state.connection;
  },
  updateTradeZeroConnection: async () => "saved",
  upsertTradeZeroConnection: async () => "saved",
  deleteTradeZeroConnection: async () => "deleted",
}));
vi.mock("@/lib/polygon-api", () => ({
  polygonFetch: async (path: string) => {
    state.polygonPaths.push(path);
    if (!state.polygon) throw new Error("polygon down");
    return state.polygon;
  },
}));

const member = (access: ChatEntitlements, extra: Record<string, unknown> = {}) => ({ ok: true, user: { id: USER, email: "member@example.test", role: "user" }, access, serverSession: false, ...extra });
const order = (fields: Partial<TradeZeroOrderResult>): TradeZeroOrderResult => {
  const parsed = parseTradeZeroOrderResult({ clientOrderId: "rb-1", orderStatus: "New", ...fields });
  if (!parsed) throw new Error("bad test order");
  return parsed;
};
const SMART: TradeZeroRouteInfo = { routeName: "SMART", orderTypes: ["Market", "Limit"], securityTypes: ["Stock"], timesInForce: ["Day", "Day_Plus"] };
const draft = (fields: Partial<Parameters<typeof buildAlertOrder>[0]> = {}) => ({
  symbol: "CNAA",
  action: "Buy" as const,
  shares: "100",
  limitPrice: "2.50",
  timeInForce: "Day" as const,
  route: "SMART",
  routeInfo: SMART,
  clientOrderId: "rb-test-1",
  ...fields,
});

describe("#662 who sees what under an alert", () => {
  it("uses the desk's own rule to separate the $1 club from members who may trade", () => {
    // The $1 club opens the alert room but not the desk; the three desk memberships open both.
    for (const access of [CLUB_ONLY, INNER_CIRCLE, LONGBOARD]) expect(canAccessChatRoom(access, "club")).toBe(true);
    const auth = (access: ChatEntitlements) => ({ user: { id: USER }, access });
    expect(canTradeTradeZero(auth(CLUB_ONLY), MEMBERS)).toBe(false);
    expect(canTradeTradeZero(auth(INNER_CIRCLE), MEMBERS)).toBe(true);
    expect(canTradeTradeZero(auth(LONGBOARD), MEMBERS)).toBe(true);
    // With the audience switch off nobody but the owner and admins trades, alerts included.
    expect(canTradeTradeZero(auth(LONGBOARD), {})).toBe(false);
  });

  it("answers trade, connect, reconnect, upgrade or nothing", () => {
    const base = { canSeeAlert: true, canTrade: true, configured: true, deskOpenToMembers: true, connection: { status: "connected" as const, env: "live" as const }, canUpgrade: false, upgradePath: "/chat/upgrade" };
    expect(alertTradeStatus(base)).toEqual({ state: "trade" });
    expect(alertTradeStatus({ ...base, connection: null })).toEqual({ state: "connect", connectHref: "/api/trading-desk/tradezero/connect?env=paper" });
    expect(alertTradeStatus({ ...base, connection: { status: "reconnect", env: "live" } })).toEqual({ state: "reconnect", connectHref: "/api/trading-desk/tradezero/connect?env=live" });
    expect(alertTradeStatus({ ...base, configured: false })).toEqual({ state: "none" });
    expect(alertTradeStatus({ ...base, canSeeAlert: false })).toEqual({ state: "none" });
    // No trade access: the upgrade line, linked only when the upgrade page would offer it to them.
    expect(alertTradeStatus({ ...base, canTrade: false, canUpgrade: true })).toEqual({ state: "upgrade", upgradeHref: "/chat/upgrade" });
    expect(alertTradeStatus({ ...base, canTrade: false, canUpgrade: false })).toEqual({ state: "upgrade", upgradeHref: null });
    // A connection never turns "no trade access" into a button.
    expect(alertTradeStatus({ ...base, canTrade: false }).state).toBe("upgrade");
    // Where the desk is not open to members, or not set up, an upgrade would open nothing: no line.
    expect(alertTradeStatus({ ...base, canTrade: false, canUpgrade: true, deskOpenToMembers: false })).toEqual({ state: "none" });
    expect(alertTradeStatus({ ...base, canTrade: false, canUpgrade: true, configured: false })).toEqual({ state: "none" });
  });

  it("words the lines as decided, with no dash and no advice", () => {
    expect(ALERT_TRADE_UPGRADE_LINE).toBe("Upgrade to trade this directly from the alert.");
    expect(ALERT_TRADE_UNCONFIRMED_MESSAGE).toBe("We could not confirm this order. Check the Trading Desk before trying again.");
    for (const text of [ALERT_TRADE_UPGRADE_LINE, ALERT_TRADE_UNCONFIRMED_MESSAGE, ALERT_TRADE_CONNECT_LABEL, ALERT_TRADE_CHOOSE_SIDE_MESSAGE]) expect(text).not.toMatch(/[—–]/);
    expect(tradeZeroConnectHref(null)).toBe("/api/trading-desk/tradezero/connect?env=paper");
  });

  it("reads the route's answer defensively in the browser", () => {
    expect(parseAlertTradeStatus({ state: "trade" })).toEqual({ state: "trade" });
    expect(parseAlertTradeStatus({ state: "upgrade", upgradeHref: "/chat/upgrade" })).toEqual({ state: "upgrade", upgradeHref: "/chat/upgrade" });
    expect(parseAlertTradeStatus({ state: "upgrade", upgradeHref: "https://evil.example/x" })).toEqual({ state: "upgrade", upgradeHref: null });
    expect(parseAlertTradeStatus({ state: "upgrade", upgradeHref: "//evil.example" })).toEqual({ state: "upgrade", upgradeHref: null });
    expect(parseAlertTradeStatus({ state: "connect", connectHref: "/api/trading-desk/tradezero/connect?env=paper" }).state).toBe("connect");
    expect(parseAlertTradeStatus({ state: "connect", connectHref: "/somewhere/else" })).toEqual({ state: "none" });
    for (const bad of [null, "trade", {}, { state: "buy" }, { error: "not_found" }]) expect(parseAlertTradeStatus(bad)).toEqual({ state: "none" });
  });
});

describe("#662 prices and the tap that fills the limit box", () => {
  it("formats a price the way the desk's price rule accepts it", () => {
    expect(alertPriceFill(2.5)).toBe("2.50");
    expect(alertPriceFill(2.456)).toBe("2.46");
    expect(alertPriceFill(0.4567)).toBe("0.4567");
    expect(alertPriceFill(0.45678)).toBe("0.4568");
    expect(alertPriceFill(0.99996)).toBe("1.00");
    expect(alertPriceFill(1234.5)).toBe("1234.50");
    for (const none of [null, undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) expect(alertPriceFill(none)).toBeNull();
    expect(alertPriceText(2.5)).toBe("$2.50");
    expect(alertPriceText(null)).toBe("—");
  });

  it("a tapped price always passes the limit-price check", () => {
    for (const price of [2.5, 2.456, 0.4567, 0.45678, 0.99996, 13.999, 0.0001]) {
      const fill = alertPriceFill(price);
      expect(fill).not.toBeNull();
      const built = buildAlertOrder(draft({ limitPrice: fill as string }));
      expect(built.ok, `${price} -> ${fill}`).toBe(true);
    }
  });

  it("works out the order's value only from what the member typed", () => {
    expect(alertOrderValue("100", "2.50")).toBe(250);
    expect(alertOrderValue("", "2.50")).toBeNull();
    expect(alertOrderValue("100", "")).toBeNull();
    expect(alertOrderValue("1.5", "2.50")).toBeNull();
    expect(alertOrderValue("abc", "2.50")).toBeNull();
  });
});

describe("#662 the order the review step shows", () => {
  it("offers Buy and Short only, and neither until one is chosen", () => {
    expect([...ALERT_TRADE_ACTIONS]).toEqual(["Buy", "Short"]);
    expect(buildAlertOrder(draft({ action: null }))).toEqual({ ok: false, code: "no_side", message: "Choose Buy or Short." });
    expect(buildAlertOrder(draft({ action: "Sell" as never })).ok).toBe(false);
    const buy = buildAlertOrder(draft({ action: "Buy" }));
    const short = buildAlertOrder(draft({ action: "Short" }));
    expect(buy.ok && [buy.order.side, buy.order.openClose]).toEqual(["Buy", "Open"]);
    expect(short.ok && [short.order.side, short.order.openClose]).toEqual(["Sell", "Open"]);
  });

  it("is always a limit order for the alert's stock", () => {
    const built = buildAlertOrder(draft());
    expect(built.ok && built.order).toEqual({
      securityType: "Stock",
      symbol: "CNAA",
      side: "Buy",
      openClose: "Open",
      orderType: "Limit",
      orderQuantity: 100,
      timeInForce: "Day",
      limitPrice: 2.5,
      clientOrderId: "rb-test-1",
      route: "SMART",
    });
    // The same sentence the desk's review step shows.
    expect(built.ok && formatOrderReviewSentence(built.order, "paper", "PAPER-1")).toBe("Buy 100 CNAA at a limit of $2.50, good for the day, route SMART, paper account PAPER-1");
    // No limit price, or one that is not a price: refused by the desk's own rule.
    for (const limitPrice of ["", "abc", "0", "-2", "2.555"]) {
      const bad = buildAlertOrder(draft({ limitPrice }));
      expect(bad.ok === false && bad.code, limitPrice).toBe("invalid_limit_price");
    }
  });

  it("needs shares typed by the member: blank, a fraction or a word is refused", () => {
    for (const shares of ["", " ", "0", "1.5", "abc", "-5", "1e3"]) {
      const bad = buildAlertOrder(draft({ shares }));
      expect(bad.ok === false && bad.code, JSON.stringify(shares)).toBe("invalid_quantity");
    }
  });

  it("adds no size limit of its own", () => {
    const big = buildAlertOrder(draft({ shares: "750000", limitPrice: "400" }));
    expect(big.ok && big.order.orderQuantity).toBe(750_000);
  });

  it("checks the time in force against the route, as the desk does", () => {
    const gtc = buildAlertOrder(draft({ timeInForce: "GoodTillCancel" }));
    expect(gtc.ok === false && gtc.code).toBe("tif_not_on_route");
    expect(buildAlertOrder(draft({ timeInForce: "Day_Plus" })).ok).toBe(true);
    const noLimit = buildAlertOrder(draft({ routeInfo: { ...SMART, orderTypes: ["Market"] } }));
    expect(noLimit.ok === false && noLimit.code).toBe("order_type_not_on_route");
  });
});

describe("#662 status: exactly what TradeZero returned", () => {
  it("never calls an accepted order filled", () => {
    for (const orderStatus of ["New", "NEW", "Accepted", "Open", "Working"]) {
      const view = alertOrderStatus(order({ orderStatus }));
      expect([view.state, view.final, view.tradeZeroStatus], orderStatus).toEqual(["accepted", false, orderStatus]);
      expect(view.headline).toBe("Accepted by TradeZero. Working, not filled yet.");
      expect(view.headline).not.toMatch(/^Filled/);
    }
  });

  it("does not call a pending order accepted", () => {
    for (const orderStatus of ["PendingNew", "Pending_New", "pending new", "Pending"]) {
      const view = alertOrderStatus(order({ orderStatus }));
      expect([view.state, view.tone, view.final, view.tradeZeroStatus], orderStatus).toEqual(["pending_new", "pending", false, orderStatus]);
      expect(view.headline).toBe("Pending at TradeZero. Not filled yet.");
      expect(view.headline).not.toMatch(/accepted/i);
    }
  });

  it("reads a partial fill however TradeZero spells it, and never as 'not filled yet'", () => {
    for (const orderStatus of ["PartiallyFilled", "PartialFill", "Partial", "Partially Filled", "PARTIALLY_FILLED", "PartFilled"]) {
      const view = alertOrderStatus(order({ orderStatus, priceAvg: 2.5, executed: 40, orderQuantity: 100, leavesQuantity: 60 }));
      expect([view.state, view.final, view.tradeZeroStatus], orderStatus).toEqual(["partial", false, orderStatus]);
      expect(view.headline, orderStatus).toBe("Partially filled at $2.50 (40 of 100 shares)");
    }
    // TradeZero still calls it open, but its own numbers show shares filled: that is a partial fill.
    for (const orderStatus of ["New", "Accepted", "Working", "PendingNew"]) {
      const view = alertOrderStatus(order({ orderStatus, priceAvg: 2.5, executed: 10, orderQuantity: 100, leavesQuantity: 90 }));
      expect(view.state, orderStatus).toBe("partial");
      expect(view.headline, orderStatus).toBe("Partially filled at $2.50 (10 of 100 shares)");
      expect(view.headline).not.toMatch(/not filled yet/);
      expect(view.tradeZeroStatus).toBe(orderStatus);
    }
    // No status ever reads "not filled yet" once shares have executed.
    for (const orderStatus of ["New", "PendingNew", "Accepted", "PartialFill", "Canceled", "Cancelled", "Expired", "PendingCancel", "Replaced", "Suspended", "Filled"]) {
      expect(alertOrderStatus(order({ orderStatus, executed: 5, orderQuantity: 100, leavesQuantity: 95 })).headline, orderStatus).not.toMatch(/not filled yet/);
    }
  });

  it("says when a canceled or expired order was partly filled", () => {
    expect(alertOrderStatus(order({ orderStatus: "Canceled", executed: 40, orderQuantity: 100 }))).toMatchObject({ state: "canceled", final: true, headline: "Canceled, partly filled (40 of 100 shares)" });
    expect(alertOrderStatus(order({ orderStatus: "Cancelled" }))).toMatchObject({ state: "canceled", final: true, headline: "Canceled" });
    expect(alertOrderStatus(order({ orderStatus: "Expired", executed: 1, orderQuantity: 100 })).headline).toBe("Expired, partly filled (1 of 100 shares)");
  });

  it("says filled only on TradeZero's Filled, with its average price", () => {
    expect(alertOrderStatus(order({ orderStatus: "Filled", priceAvg: 2.5 }))).toEqual({ state: "filled", tone: "ok", headline: "Filled at $2.50", tradeZeroStatus: "Filled", final: true });
    expect(alertOrderStatus(order({ orderStatus: "Filled" })).headline).toBe("Filled");
  });

  it("shows a partial fill as partial, with how much", () => {
    const part = alertOrderStatus(order({ orderStatus: "PartiallyFilled", priceAvg: 2.5, executed: 40, orderQuantity: 100, leavesQuantity: 60 }));
    expect(part).toEqual({ state: "partial", tone: "ok", headline: "Partially filled at $2.50 (40 of 100 shares)", tradeZeroStatus: "PartiallyFilled", final: false });
    expect(alertOrderStatus(order({ orderStatus: "PartiallyFilled", leavesQuantity: 0 })).final).toBe(true);
  });

  it("shows a rejection with TradeZero's own reason", () => {
    expect(alertOrderStatus(order({ orderStatus: "Rejected", text: "Insufficient buying power" }))).toEqual({ state: "rejected", tone: "rejected", headline: "Rejected: Insufficient buying power", tradeZeroStatus: "Rejected", final: true });
    expect(alertOrderStatus(order({ orderStatus: "Rejected" })).headline).toBe("Rejected");
  });

  it("names canceled, expired and done for day, and shows an unknown word as TradeZero sent it", () => {
    expect(alertOrderStatus(order({ orderStatus: "Canceled" })).state).toBe("canceled");
    expect(alertOrderStatus(order({ orderStatus: "Expired" })).state).toBe("expired");
    expect(alertOrderStatus(order({ orderStatus: "DoneForDay" })).state).toBe("done");
    expect(alertOrderStatus(order({ orderStatus: "PendingCancel" }))).toMatchObject({ state: "pending_cancel", final: false });
    expect(alertOrderStatus(order({ orderStatus: "Suspended" }))).toEqual({ state: "other", tone: "pending", headline: "Status from TradeZero: Suspended", tradeZeroStatus: "Suspended", final: false });
    // Words the desk knows as "still working" but that are not plain acceptance: shown as sent.
    expect(alertOrderStatus(order({ orderStatus: "Replaced" }))).toMatchObject({ state: "other", headline: "Status from TradeZero: Replaced", final: false });
    expect(alertOrderStatus(order({ orderStatus: "Done" }))).toMatchObject({ state: "done", final: true });
  });

  const reply = (httpStatus: number, body: unknown) => {
    const classified = classifyPlaceOrderResponse({ httpStatus, body, reviewedClientOrderId: "rb-1" });
    return alertPlaceOutcome(classified, body);
  };
  const confirmed = (fields: Record<string, unknown>, outcome: Record<string, unknown>) => ({ ok: true, clientOrderId: "rb-1", order: { clientOrderId: "rb-1", ...fields }, outcome });

  it("maps each confirmed reply of the order route to its status", () => {
    expect(reply(200, confirmed({ orderStatus: "New" }, { kind: "ok", headline: "Working" }))).toMatchObject({ kind: "status", clientOrderId: "rb-1", status: { state: "accepted", final: false } });
    expect(reply(200, confirmed({ orderStatus: "Filled", priceAvg: 2.5 }, { kind: "ok", headline: "Filled at $2.50" }))).toMatchObject({ kind: "status", status: { state: "filled", headline: "Filled at $2.50" } });
    expect(reply(200, confirmed({ orderStatus: "PartiallyFilled", priceAvg: 2.5 }, { kind: "ok", headline: "Partially filled at $2.50" }))).toMatchObject({ kind: "status", status: { state: "partial" } });
    expect(reply(200, confirmed({ orderStatus: "Rejected", text: "Symbol not shortable" }, { kind: "rejected", headline: "Rejected: Symbol not shortable" }))).toMatchObject({ kind: "status", status: { state: "rejected", headline: "Rejected: Symbol not shortable", final: true } });
    // A confirmed reply without the order: only the server's own headline, never "filled".
    const bare = reply(200, { ok: true, clientOrderId: "rb-1", outcome: { kind: "ok", headline: "Working" } });
    expect(bare).toMatchObject({ kind: "status", status: { state: "other", headline: "Working", final: false } });
  });

  it("shows the server's reason when it refused before sending", () => {
    expect(reply(400, { error: "invalid_limit_price", message: "Limit price must be above 0." })).toEqual({ kind: "not_sent", message: "Limit price must be above 0.", reconnect: false });
    expect(reply(401, { error: "reconnect_required", message: "TradeZero session expired. Reconnect your account and try again." })).toMatchObject({ kind: "not_sent", reconnect: true });
    expect(reply(409, { error: "not_connected", message: "Connect a TradeZero account first." })).toMatchObject({ kind: "not_sent", reconnect: true });
    expect(reply(429, { error: "slow_down", message: "Too many requests at once. Try again in a moment." })).toMatchObject({ kind: "not_sent", reconnect: false });
    expect(reply(403, { error: "live_trading_off", message: "Live trading is switched off on the order server." })).toMatchObject({ kind: "not_sent" });
  });

  it("an unknown result is the check-the-desk message, whatever shape it comes in", () => {
    const unknown = { kind: "unconfirmed", message: "We could not confirm this order. Check the Trading Desk before trying again." };
    expect(reply(504, { ok: false, outcome: "unresolved", clientOrderId: "rb-1", message: "..." })).toEqual(unknown);
    expect(reply(401, { error: "reconnect_required", outcome: "unresolved", clientOrderId: "rb-1" })).toEqual(unknown);
    expect(reply(500, { error: "boom" })).toEqual(unknown);
    expect(reply(502, null)).toEqual(unknown);
    expect(reply(200, { ok: true })).toEqual(unknown);
    expect(reply(200, "<html>gateway</html>")).toEqual(unknown);
    expect(reply(400, { error: "tz_http_400", message: "Some reason" })).toEqual(unknown);
    expect(alertPlaceOutcome(classifyPlaceOrderResponse({ networkError: true, reviewedClientOrderId: "rb-1" }), null)).toEqual(unknown);
  });

  it("says an EARLIER order is unconfirmed when that is why the server refused, not this one", () => {
    const refused = reply(409, { error: "unconfirmed_order", clientOrderId: "rb-0", message: "..." });
    expect(refused.kind).toBe("earlier_unconfirmed");
    expect(refused).toMatchObject({ message: "An earlier order has not been confirmed yet. Check the Trading Desk." });
    expect(ALERT_TRADE_EARLIER_UNCONFIRMED_MESSAGE).not.toBe(ALERT_TRADE_UNCONFIRMED_MESSAGE);
  });

  it("reads a status check, and keeps the last status when the check has no order", () => {
    expect(alertLookupStatus(200, { ok: true, found: true, order: { clientOrderId: "rb-1", orderStatus: "Filled", priceAvg: 2.5 } })).toMatchObject({ state: "filled", final: true });
    expect(alertLookupStatus(404, { ok: false, found: false })).toBeNull();
    expect(alertLookupStatus(200, { ok: true })).toBeNull();
    expect(alertLookupStatus(200, { ok: false, order: { clientOrderId: "rb-1", orderStatus: "Filled" } })).toBeNull();
    expect(alertLookupStatus(503, null)).toBeNull();
  });

  it("follows an open order for two minutes and never a finished or unknown one", () => {
    const open = alertOrderStatus(order({ orderStatus: "New" }));
    const done = alertOrderStatus(order({ orderStatus: "Filled" }));
    expect(shouldFollowAlertOrder(open, 0, 119_999)).toBe(true);
    expect(shouldFollowAlertOrder(open, 0, 120_000)).toBe(false);
    expect(shouldFollowAlertOrder(done, 0, 1)).toBe(false);
    expect(shouldFollowAlertOrder(null, 0, 1)).toBe(false);
  });
});

describe("#662 the ticket's source: one send, no resend, no suggested size", () => {
  const ticket = readFileSync(join(process.cwd(), "components/chat/tradingDesk/AlertTradeTicket.tsx"), "utf8");
  const button = readFileSync(join(process.cwd(), "components/chat/tradingDesk/AlertTradeButton.tsx"), "utf8");
  const store = readFileSync(join(process.cwd(), "lib/tradingDeskAlertOrders.ts"), "utf8");

  it("sends an order from exactly one place, through the desk's order route", () => {
    // The one send is in the store (so it outlives the ticket); the ticket and the button send nothing.
    expect(store.match(/method:\s*"(POST|PUT|PATCH|DELETE)"/g)).toEqual(['method: "POST"']);
    expect(store.match(/\/api\/trading-desk\/tradezero\/order"/g)).toHaveLength(1);
    expect(store.match(/\bfetch\(/g)).toHaveLength(1);
    expect(ticket).not.toMatch(/method:/);
    expect(button).not.toMatch(/method:/);
    // Every request the ticket makes itself is a read of an existing address.
    expect(ticket).not.toMatch(/\/(replace|clear|cancel-all|locates)\b/);
    expect(store).not.toMatch(/\/(replace|clear|cancel-all|locates)\b/);
    // The send is not inside a timer or a retry loop, and is called from one place: Place order.
    const place = store.slice(store.indexOf("export async function placeAlertOrder"), store.indexOf("/** For tests"));
    expect(place).not.toMatch(/setInterval|setTimeout|while\s*\(|for\s*\(|retry/i);
    expect(ticket.match(/placeAlertOrder\(/g)).toHaveLength(1);
    expect(ticket.match(/handlePlace\(\)/g)).toHaveLength(1);
    const handle = ticket.slice(ticket.indexOf("const handlePlace"), ticket.indexOf("// A status check"));
    expect(handle).not.toMatch(/setInterval|setTimeout|while\s*\(|for\s*\(|retry/i);
  });

  it("reads typed numbers with the desk's own parsers", () => {
    const rules = readFileSync(join(process.cwd(), "lib/tradingDeskAlertTrade.ts"), "utf8");
    const desk = readFileSync(join(process.cwd(), "components/chat/tradingDesk/TradingDesk.tsx"), "utf8");
    for (const source of [rules, desk]) {
      expect(source).toMatch(/parseIntegerInput/);
      expect(source).toMatch(/parsePositiveNumberInput/);
      expect(source).not.toMatch(/function parse(Integer|PositiveNumber)Input/);
    }
  });

  it("never fills in or suggests a share count", () => {
    expect(ticket).toContain('const [shares, setShares] = useState("");');
    expect(ticket.match(/setShares\([^)]*\)/g)?.sort()).toEqual(['setShares("")', "setShares(event.target.value)"]);
    const sharesInput = ticket.slice(ticket.indexOf("<span className={styles.label}>Shares</span>"), ticket.indexOf("data-alert-ticket-shares"));
    expect(sharesInput).not.toMatch(/placeholder|defaultValue/);
  });

  it("uses the desk's rules and wording, and keeps the order code out of the card's bundle", () => {
    expect(store).toContain("classifyPlaceOrderResponse");
    for (const name of ["formatOrderReviewSentence", "hasConnectionBindingChanged", "pickDefaultTradeZeroRoute", "resolveSessionTimeInForce", "deskAccountTypeLabel"]) expect(ticket, name).toContain(name);
    expect(button).toContain('dynamic(() => import("./AlertTradeTicket")');
    expect(button).not.toMatch(/tradeZeroOrders|tradingDeskAlertTrade"/);
    const card = readFileSync(join(process.cwd(), "components/chat/StockClubCard.tsx"), "utf8");
    expect(card).not.toMatch(/AlertTradeTicket|tradeZeroOrders/);
  });

  it("has no em dash in what members read, and no advice wording", () => {
    const strings = [...ticket.matchAll(/>([^<>{}]*[A-Za-z][^<>{}]*)</g)].map((m) => m[1]).join("\n");
    expect(strings).not.toMatch(/[—–]/);
    expect(`${ticket}\n${button}`).not.toMatch(/Buy this|Short this|recommend|should buy|suggested size/i);
    expect(button).toContain("`Trade ${symbol}`");
  });
});

describe("#662 the status and price route, once open to members (GET /api/trading-desk/tradezero/alert)", () => {
  const call = async (query = "") => {
    const { GET } = await import("@/app/api/trading-desk/tradezero/alert/route");
    const response = await GET(new NextRequest(`https://chat.example.test/api/trading-desk/tradezero/alert${query}`));
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  const connected = { userId: USER, env: "paper", sealed: "sealed", accessExpiresAt: null, accountId: "PAPER-1", status: "connected", generation: "gen-1", createdAt: "", updatedAt: "" };

  beforeEach(async () => {
    const { resetTradingDeskRateGuard } = await import("@/lib/tradeZeroRateGuard");
    resetTradingDeskRateGuard();
    Object.assign(state, { auth: member(INNER_CIRCLE), connection: connected, canUpgrade: false, upgradeAsked: 0, connectionReads: 0, pick: null, pickDay: null, pickReads: [], polygon: null, polygonPaths: [] });
    vi.stubEnv("TRADING_DESK_AUDIENCE", "members");
    // The member rules, as they apply once the release switch is set to false (the switch is below).
    vi.stubEnv(ALERT_TRADE_TEST_OPEN_ENV, "1");
    vi.stubEnv("TRADEZERO_RELAY_URL", "http://127.0.0.1:9/never-called");
    vi.stubEnv("TRADEZERO_RELAY_SHARED_KEY", "synthetic-relay-key-never-a-production-secret");
  });

  it("refuses the signed out and anyone who cannot open the club room", async () => {
    state.auth = { ok: false, error: "unauthorized", status: 401 };
    expect((await call()).status).toBe(404);
    state.auth = member({ longboard: false, shortscout: false, admin: false, member: ["rockwell"] } as ChatEntitlements);
    expect(await call()).toEqual({ status: 404, body: { error: "not_found" } });
    expect(state.connectionReads).toBe(0);
  });

  it("a $1 club member gets the upgrade line, linked when the upgrade page would offer it", async () => {
    state.auth = member(CLUB_ONLY);
    state.canUpgrade = true;
    expect(await call()).toEqual({ status: 200, body: { state: "upgrade", upgradeHref: "/chat/upgrade" } });
    state.canUpgrade = false;
    expect(await call()).toEqual({ status: 200, body: { state: "upgrade", upgradeHref: null } });
    // Nothing of the desk is read for them, and a price is never given.
    state.pick = { ticker: "CNAA", price: 2.5, at: "2026-12-23T12:45:00.000Z" };
    expect((await call(`?message=${MESSAGE}`)).body).toEqual({ state: "upgrade", upgradeHref: null });
    expect([state.connectionReads, state.pickReads.length, state.polygonPaths.length]).toEqual([0, 0, 0]);
  });

  it("a token or an agent is not a member's browser", async () => {
    state.auth = member(CLUB_ONLY, { apiToken: true });
    expect((await call()).status).toBe(404);
    state.auth = member(INNER_CIRCLE, { apiToken: true });
    expect((await call()).status).toBe(404);
    expect(state.upgradeAsked).toBe(0);
  });

  it("a member who may trade gets trade, connect or reconnect from their own stored connection", async () => {
    expect(await call()).toEqual({ status: 200, body: { state: "trade" } });
    state.connection = null;
    expect(await call()).toEqual({ status: 200, body: { state: "connect", connectHref: "/api/trading-desk/tradezero/connect?env=paper" } });
    state.connection = { ...connected, status: "reconnect", env: "live" };
    expect(await call()).toEqual({ status: 200, body: { state: "reconnect", connectHref: "/api/trading-desk/tradezero/connect?env=live" } });
    expect(state.upgradeAsked).toBe(0);
  });

  it("with the audience switch off, members see nothing: no button and no upgrade line", async () => {
    vi.stubEnv("TRADING_DESK_AUDIENCE", "");
    expect(await call()).toEqual({ status: 200, body: { state: "none" } });
    state.auth = member(CLUB_ONLY);
    state.canUpgrade = true;
    expect(await call()).toEqual({ status: 200, body: { state: "none" } });
    expect(state.upgradeAsked).toBe(0);
  });

  it("shows nothing when the TradeZero connection is not set up on this server", async () => {
    vi.stubEnv("TRADEZERO_RELAY_URL", "");
    expect(await call()).toEqual({ status: 200, body: { state: "none" } });
    state.auth = member(CLUB_ONLY);
    expect(await call()).toEqual({ status: 200, body: { state: "none" } });
  });

  it("reads the prices for the alert's own stock, never a ticker from the address", async () => {
    const at = Date.now();
    state.pick = { ticker: "CNAA", price: 2.5, at: "2026-12-23T12:45:00.000Z" };
    state.polygon = { tickers: [{ ticker: "CNAA", lastTrade: { p: 2.61, t: (at - 20_000) * 1e6 }, lastQuote: { P: 2.63, p: 2.6, t: (at - 1_000) * 1e6 } }] };
    const got = await call(`?message=${MESSAGE}&ticker=AAPL&symbol=AAPL`);
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({ state: "trade", price: { ticker: "CNAA", alertPrice: 2.5, alertAt: "2026-12-23T12:45:00.000Z", now: { buy: 2.63, short: 2.6 } } });
    expect(state.pickReads).toEqual([`chat_club_picks:${MESSAGE}`]);
    expect(state.polygonPaths).toEqual(["/v2/snapshot/locale/us/markets/stocks/tickers?tickers=CNAA"]);
  });

  it("gives a dash-able null when the price is stale or Polygon is down, and no price now without the Gainers room", async () => {
    state.pick = { ticker: "CNAA", price: 2.5, at: "2026-12-23T12:45:00.000Z" };
    const old = (Date.now() - 3_600_000) * 1e6;
    state.polygon = { tickers: [{ ticker: "CNAA", lastTrade: { p: 2.61, t: old }, lastQuote: { P: 2.63, p: 2.6, t: old } }] };
    expect((await call(`?message=${MESSAGE}`)).body.price).toMatchObject({ alertPrice: 2.5, now: { buy: null, short: null } });
    state.polygon = null;
    expect((await call(`?message=${MESSAGE}`)).body.price).toMatchObject({ now: { buy: null, short: null } });
    // An alert from an earlier day: the price at alert only, and Polygon is not asked.
    state.polygonPaths = [];
    state.pickDay = "2026-01-02";
    expect((await call(`?message=${MESSAGE}`)).body.price).toMatchObject({ alertPrice: 2.5, now: null });
    expect(state.polygonPaths).toEqual([]);
    state.pickDay = null;
    // Inner Circle without the Gainers room: the price at alert only.
    state.auth = member({ longboard: false, shortscout: false, admin: false, member: ["bsc-inner-circle", "club-room"] } as ChatEntitlements);
    state.polygonPaths = [];
    expect((await call(`?message=${MESSAGE}`)).body.price).toMatchObject({ alertPrice: 2.5, now: null });
    expect(state.polygonPaths).toEqual([]);
  });

  it("refuses a bad or unknown alert id, and gives no prices to a member who still has to connect", async () => {
    expect((await call("?message=not-a-uuid")).status).toBe(400);
    expect((await call(`?message=${MESSAGE}`)).status).toBe(404);
    state.pick = { ticker: "CNAA", price: 2.5, at: "2026-12-23T12:45:00.000Z" };
    state.connection = null;
    expect((await call(`?message=${MESSAGE}`)).body).toEqual({ state: "connect", connectHref: "/api/trading-desk/tradezero/connect?env=paper" });
  });

  it("is flood-guarded like every desk route", async () => {
    const { TRADING_DESK_RATE_BURST } = await import("@/lib/tradeZeroRateGuard");
    for (let i = 0; i < TRADING_DESK_RATE_BURST; i += 1) await call();
    expect((await call()).status).toBe(429);
  });

  it("the order route itself refuses a $1 club member, whatever the page shows", async () => {
    state.auth = member(CLUB_ONLY);
    const { POST } = await import("@/app/api/trading-desk/tradezero/order/route");
    const response = await POST(
      new NextRequest("https://chat.example.test/api/trading-desk/tradezero/order", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ accountId: "PAPER-1", generation: "gen-1", order: { symbol: "CNAA", side: "Buy", openClose: "Open", orderType: "Limit", orderQuantity: 1, timeInForce: "Day", limitPrice: 2.5, route: "SMART" } }),
      }),
    );
    expect(response.status).toBe(404);
    expect(state.connectionReads).toBe(0);
  });
});

describe("#662 the release switch: first release is the owner's alone", () => {
  const OWNER_ENV = { CHAT_OWNER_ACCOUNT_ID: USER, NODE_ENV: "production", VERCEL: "1" };
  const ownerAccess = { ...LONGBOARD, admin: true } as ChatEntitlements;
  const owner = (extra: Record<string, unknown> = {}) => member(ownerAccess, extra);
  const call = async (query = "") => {
    const { GET } = await import("@/app/api/trading-desk/tradezero/alert/route");
    const response = await GET(new NextRequest(`https://chat.example.test/api/trading-desk/tradezero/alert${query}`));
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };

  beforeEach(async () => {
    const { resetTradingDeskRateGuard } = await import("@/lib/tradeZeroRateGuard");
    resetTradingDeskRateGuard();
    Object.assign(state, { auth: owner(), connection: { userId: USER, env: "live", sealed: "sealed", accessExpiresAt: null, accountId: "LIVE-1", status: "connected", generation: "gen-1", createdAt: "", updatedAt: "" }, canUpgrade: true, upgradeAsked: 0, connectionReads: 0, pick: null, pickDay: null, pickReads: [], polygon: null, polygonPaths: [] });
    vi.stubEnv("TRADING_DESK_AUDIENCE", "members");
    vi.stubEnv("TRADEZERO_RELAY_URL", "http://127.0.0.1:9/never-called");
    vi.stubEnv("TRADEZERO_RELAY_SHARED_KEY", "synthetic-relay-key-never-a-production-secret");
    vi.stubEnv("CHAT_OWNER_ACCOUNT_ID", USER);
    vi.stubEnv(ALERT_TRADE_TEST_OPEN_ENV, "");
  });

  it("ships switched on", () => {
    expect(ALERT_TRADE_OWNER_ONLY).toBe(true);
    expect(alertTradeOwnerOnly(OWNER_ENV)).toBe(true);
  });

  it("while on, only the owner's own signed-in browser sees the feature", () => {
    expect(canSeeAlertTrade(owner(), OWNER_ENV)).toBe(true);
    // Never his API token or an agent signed in as him.
    expect(canSeeAlertTrade(owner({ apiToken: true }), OWNER_ENV)).toBe(false);
    expect(canSeeAlertTrade(owner({ agent: { id: "a" } }), OWNER_ENV)).toBe(false);
    // Not another admin, not a member who may trade, not the $1 club.
    expect(canSeeAlertTrade({ ...owner(), user: { id: "cccccccc-0662-4000-8000-00000000000c" } }, OWNER_ENV)).toBe(false);
    for (const access of [LONGBOARD, INNER_CIRCLE, CLUB_ONLY]) expect(canSeeAlertTrade(member(access), OWNER_ENV)).toBe(false);
    // With no owner configured, nobody.
    expect(canSeeAlertTrade(owner(), { NODE_ENV: "production" })).toBe(false);
  });

  it("when set to false, everyone gets the existing rules", () => {
    expect(alertTradeOwnerOnly(OWNER_ENV, false)).toBe(false);
    for (const access of [ownerAccess, LONGBOARD, INNER_CIRCLE, CLUB_ONLY]) expect(canSeeAlertTrade(member(access), OWNER_ENV, false)).toBe(true);
  });

  it("no setting on the live site or a preview can open it: the test override is read only by a local test run", () => {
    const open = { [ALERT_TRADE_TEST_OPEN_ENV]: "1" };
    expect(alertTradeOwnerOnly({ ...open, NODE_ENV: "test" })).toBe(false);
    expect(alertTradeOwnerOnly({ ...open, NODE_ENV: "development" })).toBe(false);
    expect(alertTradeOwnerOnly({ ...open, NODE_ENV: "production" })).toBe(true);
    expect(alertTradeOwnerOnly({ ...open, NODE_ENV: "development", VERCEL: "1" })).toBe(true);
    expect(alertTradeOwnerOnly({ ...open, NODE_ENV: "test", VERCEL_ENV: "preview" })).toBe(true);
    for (const value of ["", "0", "true", "yes"]) expect(alertTradeOwnerOnly({ [ALERT_TRADE_TEST_OPEN_ENV]: value, NODE_ENV: "test" }), value).toBe(true);
    expect(canSeeAlertTrade(member(INNER_CIRCLE), { ...open, NODE_ENV: "production", VERCEL: "1", CHAT_OWNER_ACCOUNT_ID: USER })).toBe(false);
  });

  it("the route answers the owner, with prices", async () => {
    expect(await call()).toEqual({ status: 200, body: { state: "trade" } });
    const at = Date.now();
    state.pick = { ticker: "CNAA", price: 2.5, at: "2026-12-23T12:45:00.000Z" };
    state.polygon = { tickers: [{ ticker: "CNAA", lastTrade: { p: 2.61, t: (at - 1_000) * 1e6 }, lastQuote: { P: 2.63, p: 2.6, t: (at - 1_000) * 1e6 } }] };
    expect((await call(`?message=${MESSAGE}`)).body).toMatchObject({ state: "trade", price: { ticker: "CNAA", alertPrice: 2.5, now: { buy: 2.63, short: 2.6 } } });
  });

  it("the route is not there for anyone else: 404, no upgrade line, no prices, nothing read", async () => {
    const others: [string, unknown][] = [
      ["a member who may trade", member(INNER_CIRCLE)],
      ["a Longboard member", member(LONGBOARD)],
      ["the $1 club", member(CLUB_ONLY)],
      ["another admin", { ...owner(), user: { id: "cccccccc-0662-4000-8000-00000000000c", email: "admin@example.test", role: "user" } }],
      ["the owner's API token", owner({ apiToken: true })],
      ["an agent signed in as the owner", owner({ agent: { id: "a" } })],
    ];
    state.pick = { ticker: "CNAA", price: 2.5, at: "2026-12-23T12:45:00.000Z" };
    for (const [who, auth] of others) {
      state.auth = auth;
      expect(await call(), who).toEqual({ status: 404, body: { error: "not_found" } });
      expect(await call(`?message=${MESSAGE}`), who).toEqual({ status: 404, body: { error: "not_found" } });
    }
    expect([state.connectionReads, state.upgradeAsked, state.pickReads, state.polygonPaths]).toEqual([0, 0, [], []]);
  });

  it("is a release switch only: the order route and the desk's rules do not read it", () => {
    const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");
    for (const path of ["app/api/trading-desk/tradezero/order/route.ts", "app/api/trading-desk/tradezero/order/[clientOrderId]/route.ts", "lib/tradingDeskAccess.ts", "lib/tradeZeroPlaceOrder.ts", "app/api/chat/trading-desk/route.ts"]) {
      expect(read(path), path).not.toMatch(/tradingDeskAlertAccess|ALERT_TRADE_OWNER_ONLY|canSeeAlertTrade/);
    }
    // The card asks the route and shows nothing on its 404; it holds no rule of its own.
    expect(read("components/chat/tradingDesk/AlertTradeButton.tsx")).not.toMatch(/OWNER_ONLY|isChatOwner/);
  });
});
