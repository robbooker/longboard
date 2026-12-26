import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OrderReviewSnapshot } from "@/lib/tradeZeroOrders";
import {
  ALERT_ORDERS_PER_ALERT,
  ALERT_ORDERS_STORAGE_KEY,
  alertOrdersFor,
  isAlertOrderInFlight,
  noteAlertOrderStatus,
  noteAlertOrderUnknown,
  parseAlertOrderRecords,
  placeAlertOrder,
  readAlertOrders,
  rememberAlertOrder,
  resetAlertOrdersForTest,
  sessionAlertOrder,
  subscribeAlertOrders,
  takeAlertNotSent,
  type AlertOrderRecord,
} from "@/lib/tradingDeskAlertOrders";
import { alertOrderStatus } from "@/lib/tradingDeskAlertTrade";
import { parseTradeZeroOrderResult } from "@/lib/tradeZeroOrders";

// #662: the orders placed from each alert, remembered on the device, and the one send. Nothing here
// reaches a server: fetch and the device's storage are stand-ins.

const ALERT = "bbbbbbbb-0662-4000-8000-00000000000b", OTHER_ALERT = "cccccccc-0662-4000-8000-00000000000c";
const review = (id: string, accountId = "TZP-1"): OrderReviewSnapshot => ({
  order: { securityType: "Stock", symbol: "CNAA", side: "Buy", openClose: "Open", orderType: "Limit", orderQuantity: 100, timeInForce: "Day", limitPrice: 2.5, clientOrderId: id, route: "PAPER" },
  accountId,
  generation: "gen-1",
  env: "paper",
} as OrderReviewSnapshot);
const record = (fields: Partial<AlertOrderRecord>): AlertOrderRecord => ({ messageId: ALERT, accountId: "TZP-1", clientOrderId: "rb-1", symbol: "CNAA", summary: "Buy 100 CNAA", phase: "sending", status: null, placedAtMs: 1000, ...fields });
const view = (orderStatus: string) => alertOrderStatus(parseTradeZeroOrderResult({ clientOrderId: "rb-1", orderStatus })!);
const accepted = (id: string) => new Response(JSON.stringify({ ok: true, clientOrderId: id, order: { clientOrderId: id, orderStatus: "New" }, outcome: { kind: "ok", headline: "Working" } }), { status: 200 });

let stored: Map<string, string>;
let sends: { url: string; method: string; body: { order: { clientOrderId: string } } }[];
let answer: () => Promise<Response>;
const place = (id: string, messageId = ALERT) => placeAlertOrder({ messageId, symbol: "CNAA", summary: "Buy 100 CNAA at a limit of $2.50", review: review(id) });
const onDevice = () => parseAlertOrderRecords(stored.get(ALERT_ORDERS_STORAGE_KEY));
/** A new page on the same device: the store starts again, the storage stays. */
const reload = () => resetAlertOrdersForTest();

beforeEach(() => {
  stored = new Map();
  sends = [];
  answer = async () => accepted(sends[sends.length - 1].body.order.clientOrderId);
  resetAlertOrdersForTest();
  vi.stubGlobal("window", { localStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value) } });
  vi.stubGlobal("fetch", async (url: string, init: { method: string; body: string }) => {
    sends.push({ url, method: init.method, body: JSON.parse(init.body) });
    return answer();
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("#662 what the device remembers", () => {
  it("drops anything malformed in storage", () => {
    expect(parseAlertOrderRecords(null)).toEqual([]);
    expect(parseAlertOrderRecords("not json")).toEqual([]);
    expect(parseAlertOrderRecords('{"a":1}')).toEqual([]);
    const good = record({ phase: "status", status: view("New") });
    expect(parseAlertOrderRecords(JSON.stringify([good, { ...good, clientOrderId: 7 }, { ...good, phase: "sent" }, null, "x", { ...good, placedAtMs: "soon" }]))).toEqual([good]);
    // A "status" entry whose status cannot be read is an order this device knows nothing about.
    expect(parseAlertOrderRecords(JSON.stringify([{ ...good, status: { headline: 1 } }]))[0]).toMatchObject({ phase: "unknown", status: null });
  });

  it("keeps the newest few per alert and account, newest first, and never mixes accounts or alerts", () => {
    let list: AlertOrderRecord[] = [];
    for (let i = 1; i <= ALERT_ORDERS_PER_ALERT + 3; i++) list = rememberAlertOrder(list, record({ clientOrderId: `rb-${i}`, placedAtMs: i }));
    list = rememberAlertOrder(list, record({ clientOrderId: "other-account", accountId: "TZL-9", placedAtMs: 1 }));
    list = rememberAlertOrder(list, record({ clientOrderId: "other-alert", messageId: OTHER_ALERT, placedAtMs: 2 }));
    const mine = alertOrdersFor(list, ALERT, "TZP-1");
    expect(mine.map((item) => item.clientOrderId)).toEqual(["rb-8", "rb-7", "rb-6", "rb-5", "rb-4"]);
    expect(alertOrdersFor(list, ALERT, "TZL-9").map((item) => item.clientOrderId)).toEqual(["other-account"]);
    expect(alertOrdersFor(list, OTHER_ALERT, "TZP-1").map((item) => item.clientOrderId)).toEqual(["other-alert"]);
    // The same order again replaces its entry.
    expect(rememberAlertOrder(list, record({ clientOrderId: "rb-8", placedAtMs: 8, phase: "unknown" })).filter((item) => item.clientOrderId === "rb-8")).toHaveLength(1);
  });
});

describe("#662 the one send, kept outside the ticket", () => {
  it("writes the order's id to the device before the request leaves, and records the answer with no ticket showing", async () => {
    let release!: (response: Response) => void;
    answer = () => new Promise<Response>((resolve) => (release = resolve));
    const pending = place("rb-1");
    // The request is on its way: already remembered, on the device too.
    expect(sends).toHaveLength(1);
    expect(sends[0]).toMatchObject({ url: "/api/trading-desk/tradezero/order", method: "POST" });
    expect(onDevice()).toMatchObject([{ clientOrderId: "rb-1", messageId: ALERT, accountId: "TZP-1", phase: "sending" }]);
    expect(isAlertOrderInFlight("rb-1")).toBe(true);
    // No listener (the ticket was closed): the answer is still recorded.
    release(accepted("rb-1"));
    const result = await pending;
    expect(result?.outcome).toMatchObject({ kind: "status", status: { state: "accepted" } });
    expect(isAlertOrderInFlight("rb-1")).toBe(false);
    expect(alertOrdersFor(readAlertOrders(), ALERT, "TZP-1")).toMatchObject([{ clientOrderId: "rb-1", phase: "status", status: { state: "accepted", headline: "Accepted by TradeZero. Working, not filled yet." } }]);
    expect(onDevice()).toMatchObject([{ clientOrderId: "rb-1", phase: "status" }]);
    expect(sends).toHaveLength(1);
  });

  it("sends nothing for a second click while one is on its way, or for an order already sent", async () => {
    let release!: (response: Response) => void;
    answer = () => new Promise<Response>((resolve) => (release = resolve));
    const first = place("rb-1");
    expect(await place("rb-1")).toBeNull();
    expect(await place("rb-2")).toBeNull();
    expect(sends).toHaveLength(1);
    release(accepted("rb-1"));
    await first;
    // The same reviewed order is never sent twice, even later.
    expect(await place("rb-1")).toBeNull();
    expect(sends).toHaveLength(1);
    // Another order from the same alert, once the first has its answer: allowed. Memory is not a gate.
    answer = async () => accepted("rb-2");
    expect((await place("rb-2"))?.outcome.kind).toBe("status");
    expect(sends).toHaveLength(2);
    expect(alertOrdersFor(readAlertOrders(), ALERT, "TZP-1").map((item) => item.clientOrderId).sort()).toEqual(["rb-1", "rb-2"]);
  });

  it("tells its listeners when an order starts and when its answer comes", async () => {
    let told = 0;
    const stop = subscribeAlertOrders(() => (told += 1));
    await place("rb-1");
    expect(told).toBe(2);
    stop();
    noteAlertOrderStatus("rb-1", view("Filled"));
    expect(told).toBe(2);
  });

  it("after a reload in the middle of a request, the order is still known and is looked up, never sent again", async () => {
    answer = () => new Promise<Response>(() => undefined); // the page goes away before the answer
    void place("rb-1");
    expect(onDevice()).toMatchObject([{ clientOrderId: "rb-1", phase: "sending" }]);
    reload();
    const [remembered] = alertOrdersFor(readAlertOrders(), ALERT, "TZP-1");
    expect(remembered).toMatchObject({ clientOrderId: "rb-1", phase: "sending" });
    expect(isAlertOrderInFlight("rb-1")).toBe(false);
    // Not placed by this page, so not shown before the account is read.
    expect(sessionAlertOrder(ALERT)).toBeNull();
    // TradeZero reports it (a look-up by id): the status is remembered.
    noteAlertOrderStatus("rb-1", view("New"));
    expect(onDevice()).toMatchObject([{ clientOrderId: "rb-1", phase: "status", status: { state: "accepted" } }]);
    expect(sends).toHaveLength(1);
  });

  it("marks a reloaded order unknown when the look-up cannot find it, and only then", async () => {
    answer = () => new Promise<Response>(() => undefined);
    void place("rb-1");
    // Still on its way in this page: not unknown.
    noteAlertOrderUnknown("rb-1");
    expect(readAlertOrders()[0].phase).toBe("sending");
    reload();
    noteAlertOrderUnknown("rb-1");
    expect(onDevice()).toMatchObject([{ clientOrderId: "rb-1", phase: "unknown" }]);
    // A status is never turned back into "unknown".
    noteAlertOrderStatus("rb-1", view("Filled"));
    noteAlertOrderUnknown("rb-1");
    expect(onDevice()).toMatchObject([{ phase: "status", status: { state: "filled" } }]);
    expect(sends).toHaveLength(1);
  });

  it("an unknown result is remembered as unknown and is not sent again", async () => {
    answer = async () => {
      throw new TypeError("network down");
    };
    expect((await place("rb-1"))?.outcome).toEqual({ kind: "unconfirmed", message: "We could not confirm this order. Check the Trading Desk before trying again." });
    answer = async () => new Response(JSON.stringify({ error: "boom" }), { status: 500 });
    expect((await place("rb-2", OTHER_ALERT))?.outcome.kind).toBe("unconfirmed");
    expect(onDevice().map((item) => [item.clientOrderId, item.phase]).sort()).toEqual([["rb-1", "unknown"], ["rb-2", "unknown"]]);
    expect(sends).toHaveLength(2);
    expect(sessionAlertOrder(ALERT)).toMatchObject({ clientOrderId: "rb-1", phase: "unknown" });
  });

  it("an order the server refused before sending is not remembered; the reason is kept for the next ticket", async () => {
    answer = async () => new Response(JSON.stringify({ error: "invalid_limit_price", message: "Limit price must be above 0." }), { status: 400 });
    expect((await place("rb-1"))?.outcome.kind).toBe("not_sent");
    expect(onDevice()).toEqual([]);
    expect(sessionAlertOrder(ALERT)).toBeNull();
    expect(takeAlertNotSent(ALERT)).toBe("Limit price must be above 0.");
    expect(takeAlertNotSent(ALERT)).toBeNull();
    // Refused because an earlier order is unconfirmed: this one was not sent either.
    answer = async () => new Response(JSON.stringify({ error: "unconfirmed_order", clientOrderId: "rb-0", message: "..." }), { status: 409 });
    expect((await place("rb-2"))?.outcome).toMatchObject({ kind: "earlier_unconfirmed" });
    expect(onDevice()).toEqual([]);
    expect(takeAlertNotSent(ALERT)).toBe("An earlier order has not been confirmed yet. Check the Trading Desk.");
  });

  it("still works when the device's storage is switched off", async () => {
    vi.stubGlobal("window", { get localStorage(): Storage { throw new Error("denied"); } });
    expect((await place("rb-1"))?.outcome.kind).toBe("status");
    expect(alertOrdersFor(readAlertOrders(), ALERT, "TZP-1")).toHaveLength(1);
  });

  it("a reload breaking the request off is not an answer: the order stays 'sending'; a cancelled leave prompt does not stick", async () => {
    vi.useFakeTimers();
    try {
      const handlers = new Map<string, () => void>();
      vi.stubGlobal("window", { localStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value) }, addEventListener: (name: string, handler: () => void) => void handlers.set(name, handler) });
      vi.resetModules();
      const page = await import("@/lib/tradingDeskAlertOrders");
      expect([...handlers.keys()].sort()).toEqual(["beforeunload", "keydown", "pagehide", "pageshow", "pointerdown"]);
      const send = (id: string) => page.placeAlertOrder({ messageId: ALERT, symbol: "CNAA", summary: "Buy 100 CNAA", review: review(id) });
      const phase = (id: string) => onDevice().find((item) => item.clientOrderId === id)?.phase;
      answer = async (): Promise<Response> => {
        throw new TypeError("Failed to fetch");
      };
      // The page is going: the broken request leaves the order as it was, for the next page to look up.
      handlers.get("beforeunload")!();
      await send("rb-1");
      expect(phase("rb-1")).toBe("sending");
      expect(page.isAlertOrderInFlight("rb-1")).toBe(false);
      // The leave prompt was cancelled and the page stayed. Each of these takes the mark back, so a
      // request that fails afterwards is an unknown result again: a few seconds passing,
      vi.advanceTimersByTime(page.ALERT_LEAVING_RESET_MS);
      await send("rb-2");
      expect(phase("rb-2")).toBe("unknown");
      // the member's next click or key,
      for (const [index, event] of ["pointerdown", "keydown", "pageshow"].entries()) {
        handlers.get("beforeunload")!();
        handlers.get(event)!();
        await send(`rb-stay-${index}`);
        expect(phase(`rb-stay-${index}`), event).toBe("unknown");
      }
      // and the page coming back from the back/forward cache after it was hidden.
      handlers.get("pagehide")!();
      await send("rb-3");
      expect(phase("rb-3")).toBe("sending");
      handlers.get("pageshow")!();
      await send("rb-4");
      expect(phase("rb-4")).toBe("unknown");
      expect(sends).toHaveLength(7);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("#662 two tabs on one device", () => {
  type Tab = typeof import("@/lib/tradingDeskAlertOrders");
  const openTab = async (): Promise<Tab> => {
    vi.resetModules();
    return import("@/lib/tradingDeskAlertOrders");
  };
  const send = (tab: Tab, id: string, messageId = ALERT) => tab.placeAlertOrder({ messageId, symbol: "CNAA", summary: `Buy 100 CNAA (${id})`, review: review(id) });

  it("interleaved writers keep each other's orders", async () => {
    const a = await openTab(), b = await openTab();
    // Both tabs have read the (empty) list before either writes.
    expect(a.readAlertOrders()).toEqual([]);
    expect(b.readAlertOrders()).toEqual([]);
    let releaseA!: (response: Response) => void;
    answer = () => new Promise<Response>((resolve) => (releaseA = resolve));
    const first = send(a, "rb-a");
    // Tab B places from another alert while A's request is on its way, and gets its answer first.
    answer = async () => accepted("rb-b");
    await send(b, "rb-b", OTHER_ALERT);
    expect(onDevice().map((item) => [item.clientOrderId, item.phase]).sort()).toEqual([["rb-a", "sending"], ["rb-b", "status"]]);
    releaseA(accepted("rb-a"));
    await first;
    expect(onDevice().map((item) => [item.clientOrderId, item.phase]).sort()).toEqual([["rb-a", "status"], ["rb-b", "status"]]);
    // A status noted in one tab does not wipe what the other wrote since.
    answer = async () => accepted("rb-b2");
    await send(b, "rb-b2", OTHER_ALERT);
    a.noteAlertOrderStatus("rb-a", view("Filled"));
    expect(onDevice().map((item) => [item.clientOrderId, item.status?.state]).sort()).toEqual([["rb-a", "filled"], ["rb-b", "accepted"], ["rb-b2", "accepted"]]);
    expect(sends).toHaveLength(3);
  });

  it("a stale tab never turns a status TradeZero confirmed back into 'unknown' or 'sending'", async () => {
    // An order whose request left an earlier page: both tabs load it as "sending".
    stored.set(ALERT_ORDERS_STORAGE_KEY, JSON.stringify([record({ clientOrderId: "rb-1", phase: "sending" })]));
    const a = await openTab(), b = await openTab();
    expect(a.readAlertOrders()[0].phase).toBe("sending");
    expect(b.readAlertOrders()[0].phase).toBe("sending");
    // Tab A's look-up finds it at TradeZero. Tab B's (older) look-up did not.
    a.noteAlertOrderStatus("rb-1", view("New"));
    b.noteAlertOrderUnknown("rb-1");
    expect(onDevice()).toMatchObject([{ clientOrderId: "rb-1", phase: "status", status: { state: "accepted" } }]);
    expect(b.readAlertOrders()).toMatchObject([{ phase: "status" }]);
    // The other way round: unknown first, then the status. The status stands.
    stored.set(ALERT_ORDERS_STORAGE_KEY, JSON.stringify([record({ clientOrderId: "rb-2", phase: "sending" })]));
    const c = await openTab(), d = await openTab();
    c.readAlertOrders();
    d.readAlertOrders();
    c.noteAlertOrderUnknown("rb-2");
    d.noteAlertOrderStatus("rb-2", view("Filled"));
    c.noteAlertOrderUnknown("rb-2");
    expect(onDevice()).toMatchObject([{ clientOrderId: "rb-2", phase: "status", status: { state: "filled" } }]);
  });

  it("a placing tab's unknown result does not overwrite the answer another tab already read from TradeZero", async () => {
    const a = await openTab(), b = await openTab();
    let fail!: (reason: Error) => void;
    answer = () => new Promise<Response>((_resolve, reject) => (fail = reject));
    const pending = send(a, "rb-1");
    // Tab B sees the order as left behind, looks it up and TradeZero has it.
    b.noteAlertOrderStatus("rb-1", view("New"));
    fail(new TypeError("connection dropped"));
    expect((await pending)?.outcome.kind).toBe("unconfirmed");
    expect(onDevice()).toMatchObject([{ clientOrderId: "rb-1", phase: "status", status: { state: "accepted" } }]);
    expect(sends).toHaveLength(1);
  });

  it("an order one tab dropped because it was not sent does not come back from another tab's copy", async () => {
    const a = await openTab(), b = await openTab();
    let release!: (response: Response) => void;
    answer = () => new Promise<Response>((resolve) => (release = resolve));
    const pending = send(a, "rb-1");
    expect(b.readAlertOrders()).toMatchObject([{ clientOrderId: "rb-1", phase: "sending" }]);
    release(new Response(JSON.stringify({ error: "invalid_limit_price", message: "Limit price must be above 0." }), { status: 400 }));
    await pending;
    expect(onDevice()).toEqual([]);
    // Tab B still holds its old copy; its next write must not bring the order back.
    answer = async () => accepted("rb-2");
    await send(b, "rb-2", OTHER_ALERT);
    expect(onDevice().map((item) => item.clientOrderId)).toEqual(["rb-2"]);
  });
});
