import { describe, expect, it } from "vitest";
import {
  mapTradeZeroDoneOrders,
  mapTradeZeroOrders,
  tradeZeroFeedFromRelay,
} from "@/lib/tradeZeroMapper";
import { deskFromTradeZero, deskOrderTime } from "@/lib/tradingDesk";
import { parseTradingDeskSnapshot } from "@/lib/tradingDeskFeed";
import { sampleTradeZeroFeed } from "@/lib/tradingDeskSample";
import type { TradeZeroFeed } from "@/lib/tradeZeroFeed";

describe("#616 Today's orders: mapTradeZeroDoneOrders & deskFromTradeZero", () => {
  it("returns only finished orders while leaving mapTradeZeroOrders output unchanged for the same input", () => {
    const raw = {
      orders: [
        // Working / open orders (should stay in mapTradeZeroOrders only)
        {
          clientOrderId: "open-1",
          symbol: "AAPL",
          side: "Buy",
          orderQuantity: 200,
          leavesQuantity: 200,
          orderStatus: "New",
          orderType: "Limit",
          limitPrice: 185.5,
          timeInForce: "Day",
          route: "ARCA",
          createdDate: "2026-12-09T14:30:00Z",
        },
        {
          clientOrderId: "open-2",
          symbol: "MSFT",
          side: "Sell",
          openClose: "Open",
          orderQuantity: 500,
          leavesQuantity: 300,
          orderStatus: "PartiallyFilled",
          orderType: "Limit",
          limitPrice: 410,
          priceAvg: 410.1,
          timeInForce: "Day+",
          route: "NSDQ",
          createdDate: "2026-12-09T14:35:00Z",
        },
        {
          clientOrderId: "open-3",
          symbol: "NVDA",
          side: "Buy",
          orderQuantity: 100,
          leavesQuantity: 100,
          orderStatus: "PendingCancel",
          route: "SMART",
        },
        // Finished orders (should appear in mapTradeZeroDoneOrders only)
        {
          clientOrderId: "done-filled",
          symbol: "TSLA",
          side: "Buy",
          openClose: "Open",
          orderQuantity: 300,
          executed: 300,
          leavesQuantity: 0,
          priceAvg: 250.25,
          limitPrice: 250.5,
          orderType: "Limit",
          timeInForce: "Day",
          route: "SMART",
          orderStatus: "Filled",
          createdDate: "2026-12-09T14:31:00Z",
          lastUpdated: "2026-12-09T14:31:12Z",
        },
        {
          clientOrderId: "done-canceled",
          symbol: "AMD",
          side: "Sell",
          openClose: "Close",
          orderQuantity: 400,
          leavesQuantity: 400,
          priceAvg: 0,
          orderType: "Limit",
          limitPrice: 150,
          timeInForce: "GTC",
          route: "EDGX",
          orderStatus: "Canceled",
          createdDate: "2026-12-09T14:32:00Z",
        },
        {
          clientOrderId: "done-rejected",
          symbol: "META",
          side: "Buy",
          openClose: "Close",
          orderQuantity: 100,
          orderStatus: "Rejected",
          orderType: "Market",
          timeInForce: "Day",
          route: "SMART",
          createdDate: "2026-12-09T14:33:00Z",
        },
        {
          clientOrderId: "done-expired",
          symbol: "GOOG",
          side: "Short",
          orderQuantity: 50,
          leavesQuantity: 50,
          orderStatus: "Expired",
          orderType: "Stop",
          stopPrice: 175.2,
          timeInForce: "IOC",
          route: "ARCA",
          createdDate: "2026-12-09T14:34:00Z",
        },
        {
          clientOrderId: "done-replaced",
          symbol: "NFLX",
          side: "Buy",
          orderQuantity: 25,
          leavesQuantity: 25,
          orderStatus: "Replaced",
          createdDate: "2026-12-09T14:36:00Z",
        },
        {
          clientOrderId: "done-zero-leaves",
          symbol: "PLTR",
          side: "Buy",
          orderQuantity: 100,
          leavesQuantity: 0,
          priceAvg: 68.4,
          orderStatus: "Working",
          createdDate: "2026-12-09T14:37:00Z",
        },
        // Malformed / missing symbol rows (skipped by both)
        null,
        { clientOrderId: "bad-1", symbol: "", orderStatus: "Filled", orderQuantity: 10, leavesQuantity: 0 },
      ],
    };

    const open = mapTradeZeroOrders(raw);
    const done = mapTradeZeroDoneOrders(raw);

    expect(open.map((o) => o.clientOrderId)).toEqual(["open-1", "open-2", "open-3"]);
    expect(done.map((o) => o.clientOrderId)).toEqual([
      "done-filled",
      "done-canceled",
      "done-rejected",
      "done-expired",
      "done-replaced",
      "done-zero-leaves",
    ]);

    // Verify mapped fields on key done orders
    expect(done[0]).toEqual({
      clientOrderId: "done-filled",
      symbol: "TSLA",
      side: "Buy",
      orderQuantity: 300,
      executedQuantity: 300,
      priceAvg: 250.25,
      limitPrice: 250.5,
      stopPrice: null,
      orderType: "Limit",
      timeInForce: "Day",
      route: "SMART",
      orderStatus: "Filled",
      createdDate: "2026-12-09T14:31:00.000Z",
      lastUpdated: "2026-12-09T14:31:12.000Z",
    });
    expect(done[1]).toMatchObject({
      clientOrderId: "done-canceled",
      side: "Sell",
      executedQuantity: 0,
      priceAvg: null,
      orderStatus: "Canceled",
    });
    expect(done[2]).toMatchObject({
      clientOrderId: "done-rejected",
      side: "Cover",
      executedQuantity: 0,
      priceAvg: null,
      orderStatus: "Rejected",
    });
    expect(done[3]).toMatchObject({
      clientOrderId: "done-expired",
      side: "Short",
      stopPrice: 175.2,
      timeInForce: "ImmediateOrCancel",
      orderStatus: "Expired",
    });
    expect(done[4]).toMatchObject({
      clientOrderId: "done-replaced",
      orderStatus: "Done",
      route: "—",
    });
    expect(done[5]).toMatchObject({
      clientOrderId: "done-zero-leaves",
      orderStatus: "Done",
      executedQuantity: 100,
      priceAvg: 68.4,
    });
  });

  it("resolves executedQuantity fallbacks in priority order and normalizes priceAvg/timestamps", () => {
    const done = mapTradeZeroDoneOrders([
      // 1. Explicit executed (even when 0 with leavesQuantity 0)
      {
        clientOrderId: "ex-zero",
        symbol: "AAA",
        orderStatus: "Canceled",
        orderQuantity: 100,
        executed: 0,
        leavesQuantity: 0,
        priceAvg: "0",
      },
      // 2. executedQuantity
      {
        clientOrderId: "ex-qty",
        symbol: "BBB",
        orderStatus: "Filled",
        orderQuantity: 500,
        executedQuantity: "500",
        priceAvg: "1.2345",
        updatedDate: "2026-12-09T15:00:00Z",
      },
      // 3. filledQuantity
      {
        clientOrderId: "fill-qty",
        symbol: "CCC",
        orderStatus: "Filled",
        orderQuantity: 250,
        filledQuantity: 250,
        transactTime: "2026-12-09T15:01:00Z",
      },
      // 4. cumQty
      {
        clientOrderId: "cum-qty",
        symbol: "DDD",
        orderStatus: "Filled",
        orderQuantity: 400,
        cumQty: 400,
        executedDate: "2026-12-09T15:02:00Z",
      },
      // 5. orderQuantity - leavesQuantity when leaves is known
      {
        clientOrderId: "from-leaves",
        symbol: "EEE",
        orderStatus: "Canceled",
        orderQuantity: 600,
        leavesQuantity: 250,
        priceAvg: 4.5,
      },
      // 6. No executed and no leaves, status is Filled -> full orderQuantity
      {
        clientOrderId: "filled-no-leaves",
        symbol: "FFF",
        orderStatus: "Filled",
        orderQuantity: 750,
        priceAvg: 2.1,
      },
      // 7. No executed and no leaves, status is not Filled -> 0
      {
        clientOrderId: "rejected-no-leaves",
        symbol: "GGG",
        orderStatus: "Rejected",
        orderQuantity: 300,
      },
      // 8. Leaves > orderQuantity clamps to 0
      {
        clientOrderId: "leaves-over-qty",
        symbol: "HHH",
        orderStatus: "Expired",
        orderQuantity: 100,
        leavesQuantity: 150,
      },
    ]);

    expect(done.map((o) => [o.clientOrderId, o.executedQuantity, o.priceAvg, o.lastUpdated])).toEqual([
      ["ex-zero", 0, null, null],
      ["ex-qty", 500, 1.2345, "2026-12-09T15:00:00.000Z"],
      ["fill-qty", 250, null, "2026-12-09T15:01:00.000Z"],
      ["cum-qty", 400, null, "2026-12-09T15:02:00.000Z"],
      ["from-leaves", 350, 4.5, null],
      ["filled-no-leaves", 750, 2.1, null],
      ["rejected-no-leaves", 0, null, null],
      ["leaves-over-qty", 0, null, null],
    ]);
  });

  it("keeps Canceled status on partly filled cancelled orders and displays 'Cancelled (partly filled)' on the desk", () => {
    const raw = [
      {
        clientOrderId: "partial-cancel-1",
        symbol: "ZQXA",
        side: "Buy",
        orderQuantity: 1000,
        executed: 400,
        leavesQuantity: 600,
        priceAvg: 2.18,
        limitPrice: 2.2,
        orderType: "Limit",
        timeInForce: "Day",
        route: "ARCA",
        orderStatus: "Cancelled",
        createdDate: "2026-12-09T14:40:00Z",
        lastUpdated: "2026-12-09T14:42:30Z",
      },
      {
        clientOrderId: "full-cancel-1",
        symbol: "QJVK",
        side: "Sell",
        orderQuantity: 500,
        leavesQuantity: 500,
        priceAvg: 0,
        orderType: "Limit",
        limitPrice: 8.5,
        timeInForce: "Day+",
        route: "SMART",
        orderStatus: "Canceled",
        createdDate: "2026-12-09T14:41:00Z",
      },
    ];

    const mapped = mapTradeZeroDoneOrders(raw);
    expect(mapped[0]).toMatchObject({
      clientOrderId: "partial-cancel-1",
      orderStatus: "Canceled",
      orderQuantity: 1000,
      executedQuantity: 400,
      priceAvg: 2.18,
    });
    expect(mapped[1]).toMatchObject({
      clientOrderId: "full-cancel-1",
      orderStatus: "Canceled",
      orderQuantity: 500,
      executedQuantity: 0,
      priceAvg: null,
    });

    const feed = tradeZeroFeedFromRelay({
      accountRaw: null,
      positionsRaw: [],
      pnlRaw: null,
      ordersRaw: raw,
      env: "paper",
      updatedAt: "2026-12-09T15:00:00.000Z",
    });
    const desk = deskFromTradeZero(feed);

    expect(desk.doneOrders[0]).toMatchObject({
      id: "partial-cancel-1",
      symbol: "ZQXA",
      qty: 1000,
      filled: 400,
      avgPrice: 2.18,
      type: "Limit",
      tif: "Day",
      route: "ARCA",
      status: "Cancelled (partly filled)",
    });
    expect(desk.doneOrders[1]).toMatchObject({
      id: "full-cancel-1",
      symbol: "QJVK",
      qty: 500,
      filled: 0,
      avgPrice: null,
      tif: "Day+",
      status: "Cancelled",
    });
  });

  it("orders desk doneOrders newest first by last-update time, falling back to created time, with undated rows last", () => {
    const feed = tradeZeroFeedFromRelay({
      accountRaw: null,
      positionsRaw: [],
      pnlRaw: null,
      ordersRaw: [
        {
          clientOrderId: "undated",
          symbol: "UNDF",
          orderStatus: "Rejected",
          orderQuantity: 100,
        },
        {
          clientOrderId: "created-early-updated-latest",
          symbol: "NEW1",
          orderStatus: "Filled",
          orderQuantity: 100,
          leavesQuantity: 0,
          createdDate: "2026-12-09T14:30:00Z",
          lastUpdated: "2026-12-09T15:10:00Z",
        },
        {
          clientOrderId: "created-mid-no-update",
          symbol: "MID1",
          orderStatus: "Canceled",
          orderQuantity: 100,
          leavesQuantity: 100,
          createdDate: "2026-12-09T15:00:00Z",
        },
        {
          clientOrderId: "created-early-updated-early",
          symbol: "OLD1",
          orderStatus: "Expired",
          orderQuantity: 100,
          leavesQuantity: 100,
          createdDate: "2026-12-09T14:30:00Z",
          lastUpdated: "2026-12-09T14:45:00Z",
        },
      ],
      env: "paper",
      updatedAt: "2026-12-09T15:15:00.000Z",
    });

    const desk = deskFromTradeZero(feed);
    expect(desk.doneOrders.map((o) => o.id)).toEqual([
      "created-early-updated-latest",
      "created-mid-no-update",
      "created-early-updated-early",
      "undated",
    ]);
  });

  it("caps doneOrders at MAX_ORDERS (300)", () => {
    const raw = Array.from({ length: 350 }, (_, i) => ({
      clientOrderId: `ord-${i}`,
      symbol: "AAPL",
      orderStatus: "Filled",
      orderQuantity: 10,
      leavesQuantity: 0,
    }));
    expect(mapTradeZeroDoneOrders(raw)).toHaveLength(300);
  });

  it("tolerates missing doneOrders in feeds, sample desk, and home-computer snapshots", () => {
    const legacyFeed: TradeZeroFeed = {
      sample: false,
      account: {
        accountStatus: "Active",
        accountType: "Paper",
        availableCash: 1000,
        buyingPower: 4000,
        equity: 1000,
        leverage: 4,
        overnightBp: null,
        totalLocateCosts: null,
        sharesTraded: 0,
      },
      positions: [],
      pnl: { accountValue: 1000, exposure: 0, dayPnl: 0, dayUnrealized: 0, totalUnrealized: 0, pnl: [] },
      orders: [],
      // doneOrders intentionally omitted
      bridge: {
        updatedAt: "2026-12-09T15:00:00.000Z",
        source: "home computer",
        automation: "off",
        positions: {},
        activity: [],
      },
    };

    expect(deskFromTradeZero(legacyFeed).doneOrders).toEqual([]);

    const sample = sampleTradeZeroFeed(new Date("2026-12-09T15:00:00.000Z"));
    expect(sample.doneOrders).toEqual([]);
    expect(deskFromTradeZero(sample).doneOrders).toEqual([]);

    const parsed = parseTradingDeskSnapshot(legacyFeed, Date.parse("2026-12-09T15:00:00.000Z"));
    expect(parsed).not.toBeNull();
    expect(parsed?.doneOrders).toEqual([]);
    expect(deskFromTradeZero(parsed!).doneOrders).toEqual([]);
  });

  it("formats Today's orders timestamps in Eastern h:mm:ss AM/PM and returns em dash when missing", () => {
    // 2026-12-09 is EST (UTC-5)
    expect(deskOrderTime("2026-12-09T14:31:05Z")).toBe("9:31:05 AM");
    expect(deskOrderTime("2026-12-09T19:05:42Z")).toBe("2:05:42 PM");
    // 2026-07-15 is EDT (UTC-4)
    expect(deskOrderTime("2026-07-15T13:30:00Z")).toBe("9:30:00 AM");
    expect(deskOrderTime(null)).toBe("—");
    expect(deskOrderTime("not-a-date")).toBe("—");
  });
});


describe("#616 review fixes", () => {
  it("never invents fills from zero leaves, ignores a negative executed count, and keeps the newest when capped", async () => {
    const { mapTradeZeroDoneOrders } = await import("@/lib/tradeZeroMapper");
    const base = { symbol: "ABCD", side: "Buy", orderQuantity: 100, leavesQuantity: 0 };
    const [cancelled] = mapTradeZeroDoneOrders({ orders: [{ ...base, clientOrderId: "c1", orderStatus: "Canceled" }] });
    expect(cancelled.executedQuantity).toBe(0);
    const [rejected] = mapTradeZeroDoneOrders({ orders: [{ ...base, clientOrderId: "r1", orderStatus: "Rejected", executed: -1 }] });
    expect(rejected.executedQuantity).toBe(0);
    const [partly] = mapTradeZeroDoneOrders({ orders: [{ ...base, clientOrderId: "p1", orderStatus: "Canceled", leavesQuantity: 60, priceAvg: 2.5 }] });
    expect(partly.executedQuantity).toBe(40);
    const [filled] = mapTradeZeroDoneOrders({ orders: [{ ...base, clientOrderId: "f1", orderStatus: "Filled" }] });
    expect(filled.executedQuantity).toBe(100);

    const many = Array.from({ length: 305 }, (_, i) => ({
      ...base,
      clientOrderId: `o${i}`,
      orderStatus: "Filled",
      createdDate: new Date(Date.UTC(2026, 11, 9, 14, 0, i)).toISOString(),
    }));
    const mapped = mapTradeZeroDoneOrders({ orders: many });
    expect(mapped).toHaveLength(300);
    expect(mapped[0].clientOrderId).toBe("o304");
    expect(mapped.some((o) => o.clientOrderId === "o0")).toBe(false);
  });
});
