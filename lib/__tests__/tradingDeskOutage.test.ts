import { beforeEach, expect, it } from "vitest";
import { splitDeskAges } from "@/lib/tradingDesk";
import { invalidateTradeZeroOrdersCache, invalidateTradeZeroDeskCache, loadTradeZeroDesk, TRADEZERO_UNAVAILABLE_NOTE } from "@/lib/tradeZeroDesk";

const connection = {
  userId: "test", accountId: "ACC-1", generation: "one", status: "connected" as const,
  env: "live" as const, sealed: "fake", accessExpiresAt: null, createdAt: "", updatedAt: "",
};
let time: number;
beforeEach(() => {
  invalidateTradeZeroDeskCache();
  time = 1750000000000;
});

type Options = {
  data?: Record<string, unknown>;
  log?: (line: string) => void;
  beforeReply?: (endpoint: string) => Promise<void>;
};

async function read(fail: string[], shares = 10, accountId = connection.accountId, options: Options = {}) {
  const result = await loadTradeZeroDesk({ ...connection, accountId }, {
    now: () => time,
    log: options.log ?? (() => {}),
    reconcileOrders: async () => 0,
    readRelay: async ({ path }) => {
      const key = path.split("/").pop()!;
      await options.beforeReply?.(key);
      if (fail.includes("404-" + key)) return { ok: true, status: 404, data: null };
      if (fail.includes(key)) return { ok: true, status: 503, data: null };
      if (fail.includes("empty-" + key)) return { ok: true, status: 200, data: [] };
      const data: Record<string, unknown> = {
        accounts: [{ account: accountId, accountType: "Live" }],
        [accountId]: { equity: 100, buyingPower: 0 },
        positions: { positions: [{ symbol: "ABC", shares, priceAvg: 10 }] },
        orders: [{ symbol: "ABC", clientOrderId: "rb-1", orderStatus: "New", orderQuantity: shares }],
        pnl: { dayPnl: 15, totalUnrealized: 5, pnl: [{ symbol: "ABC", unrealizedPnL: 5 }] },
        ...options.data,
      };
      return { ok: true, status: 200, data: fail.includes("bad-" + key) ? {} : data[key] };
    },
  });
  if (result.kind !== "ok") throw new Error("Unexpected reconnect");
  return result.desk;
}

it("never timestamps an unread desk or reports a made-up account P&L", async () => {
  const desk = await read(["accounts"]);
  expect(desk.updatedAt).toBeNull();
  expect(desk.readAt).toEqual({ account: null, positions: null, pnl: null, orders: null });
  expect(desk.account).toMatchObject({ equity: null, buyingPower: null, dayPnl: null, openPnl: null });
});

it("retains a positions-only read through backoff and then recovers", async () => {
  const at = new Date(time).toISOString();
  const first = await read(["orders", "pnl", "ACC-1"]);
  expect(first.readAt).toEqual({ positions: at, orders: null, account: null, pnl: null });
  expect(first.positions[0]).toMatchObject({ shares: 10, missingPnl: true });
  expect(first.account.openPnl).toBeNull();
  time += 40000;
  const stale = await read(["accounts"]);
  expect(stale.updatedAt).toBe(at);
  expect(stale.positions).toEqual(first.positions);
  expect(stale.feedErrors).toContain(TRADEZERO_UNAVAILABLE_NOTE);
  time += 11000;
  const recovered = await read([]);
  expect(recovered.readAt?.orders).toBe(new Date(time).toISOString());
  expect(recovered.orders[0].id).toBe("rb-1");
  expect(recovered.account).toMatchObject({ buyingPower: 0, openPnl: 5 });
  expect(recovered.feedErrors).toEqual([]);
});

it("keeps orders usable without positions, and rejects malformed lists", async () => {
  const first = await read(["positions", "pnl", "ACC-1"]);
  expect(first.readAt).toMatchObject({ positions: null, orders: new Date(time).toISOString() });
  expect(first.orders[0].id).toBe("rb-1");
  time += 11000;
  const next = await read(["bad-positions", "bad-orders"]);
  expect(next.readAt?.positions).toBeNull();
  expect(next.readAt?.orders).toBe(first.readAt?.orders);
  expect(next.orders).toEqual(first.orders);
});

it("ages only failed sections and never borrows another account's rows", async () => {
  const first = await read([]);
  time += 40000;
  const second = await read(["orders"], 20);
  expect(second.positions[0].shares).toBe(20);
  expect(second.readAt?.orders).toBe(first.updatedAt);
  expect(second.readAt?.positions).toBe(new Date(time).toISOString());
  expect(second.updatedAt).toBe(first.updatedAt);
  time += 40000;
  const third = await read(["positions", "pnl", "ACC-1"], 30);
  expect(third.positions).toEqual(second.positions);
  expect(third.account.dayPnl).toBe(15);
  expect(third.account.equity).toBe(100);
  expect(third.readAt?.orders).toBe(new Date(time).toISOString());
  expect(third.readAt?.positions).toBe(second.readAt?.positions);
  expect(third.feedErrors).toContain(TRADEZERO_UNAVAILABLE_NOTE);
  const other = await read(["accounts"], 40, "ACC-2");
  expect(other.updatedAt).toBeNull();
  expect(other.positions).toEqual([]);
  expect(other.orders).toEqual([]);
});

it("distinguishes confirmed empty lists from never-read lists and keeps real zeroes", async () => {
  const desk = await read(["empty-positions", "empty-orders", "pnl"]);
  const at = new Date(time).toISOString();
  expect(desk.readAt).toEqual({ account: at, positions: at, orders: at, pnl: null });
  expect(desk.positions).toEqual([]);
  expect(desk.orders).toEqual([]);
  expect(desk.account.openPnl).toBeNull();
  expect(desk.account.buyingPower).toBe(0);
});

it.each(["success", "retry"])("prevents a late %s from reviving a closed position", async (mode) => {
  await read([]);
  time += 4000;
  let release!: () => void;
  let started!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  const pending = new Promise<void>((resolve) => { started = resolve; });
  const old = read(mode === "retry" ? ["orders"] : [], 10, connection.accountId, {
    beforeReply: async (key) => {
      if (key === "orders") {
        started();
        await blocked;
      }
    },
  });
  await pending;
  invalidateTradeZeroOrdersCache(connection.userId);
  time += 100;
  const flat = await read(["empty-positions"]);
  expect(flat.positions).toEqual([]);
  release();
  await old;
  expect((await read([])).positions).toEqual([]);
  time += 11000;
  const fallback = await read(["accounts"]);
  expect(fallback.positions).toEqual([]);
  expect(fallback.readAt?.positions).toBe(flat.readAt?.positions);
});

it("keeps a single age through five seconds of skew and splits on missing or older data", () => {
  const iso = (offset: number) => new Date(time + offset).toISOString();
  const reads = { account: iso(0), positions: iso(200), orders: iso(450), pnl: iso(600) };
  expect(splitDeskAges(reads)).toBe(false);
  expect(splitDeskAges({ ...reads, orders: iso(5000) })).toBe(false);
  expect(splitDeskAges({ ...reads, orders: iso(5001) })).toBe(true);
  expect(splitDeskAges({ ...reads, orders: null })).toBe(true);
});

it("uses position exposure for a zero report and keeps confirmed flat figures at zero", async () => {
  const open = await read([], 10, connection.accountId, {
    data: { pnl: { exposure: 0, pnl: [{ symbol: "ABC", unrealizedPnL: 5 }] } },
  });
  expect(open.account.exposure).toEqual({ gross: 105, long: 105, short: 0 });
  expect(open.account.reportedExposure).toBeNull();
  time += 4000;
  const flat = await read(["empty-positions"], 0, connection.accountId, { data: { pnl: { dayPnl: 30, exposure: 0 } } });
  expect(flat.account.openPnl).toBe(0);
  expect(flat.account.exposure).toEqual({ gross: 0, long: 0, short: 0 });
});

it("keeps prior marks and totals only for unchanged holdings, with the old P&L time", async () => {
  const first = await read([]);
  time += 40000;
  const same = await read(["pnl"]);
  expect(same.positions).toEqual(first.positions);
  expect(same.totals).toEqual(first.totals);
  expect(same.account.exposure).toEqual(first.account.exposure);
  expect(same.account.openPnl).toBe(5);
  expect(same.readAt?.positions).toBe(new Date(time).toISOString());
  expect(same.readAt?.pnl).toBe(first.readAt?.pnl);
  expect(same.updatedAt).toBe(first.updatedAt);
  time += 11000;
  const changed = await read(["pnl"], 11);
  expect(changed.positions[0]).toMatchObject({ shares: 11, missingPnl: true });
  expect(changed.account.openPnl).toBeNull();
  expect(changed.account.reportedExposure).toBeNull();
});

it.each([{ side: "Short" }, { priceAvg: 11 }, { positionId: "new" }])("never reuses a mark after a position changes %o", async (change) => {
  await read([]);
  time += 4000;
  const desk = await read(["pnl"], 10, connection.accountId, {
    data: { positions: [{ symbol: "ABC", shares: 10, priceAvg: 10, ...change }] },
  });
  expect(desk.positions[0].missingPnl).toBe(true);
  expect(desk.account.openPnl).toBeNull();
});

it("does not warn on repeated detail 404s with fresh figures in the accounts list", async () => {
  const data = { accounts: [{ account: connection.accountId, accountType: "Live", buyingPower: 1000, equity: 50 }] };
  await read(["404-ACC-1"], 10, connection.accountId, { data });
  time += 4000;
  const fresh = await read(["404-ACC-1"], 10, connection.accountId, { data });
  expect(fresh.account.buyingPower).toBe(1000);
  expect(fresh.feedErrors).toEqual([]);
  time += 4000;
  const stale = await read(["404-ACC-1"]);
  expect(stale.account.buyingPower).toBe(1000);
  expect(stale.readAt?.account).toBe(fresh.readAt?.account);
  expect(stale.feedErrors).toContain(TRADEZERO_UNAVAILABLE_NOTE);
});

it("logs only shape, once per connection per hour across both endpoints", async () => {
  const lines: string[] = [];
  const log = (line: string) => lines.push(line);
  const desk = await read([], 10, connection.accountId, {
    log, data: { positions: { results: "sensitive", "123456": 1, "ACC-1": "secret" }, orders: null },
  });
  expect(desk.readAt).toMatchObject({ positions: null, orders: null });
  expect(lines.map((line) => JSON.parse(line))).toEqual([{ endpoint: "positions", type: "object", keys: ["results"] }]);
  time += 3596000;
  await read([], 10, connection.accountId, { log, data: { orders: {} } });
  expect(lines).toHaveLength(1);
  time += 4000;
  await read([], 10, connection.accountId, { log, data: { orders: null } });
  expect(lines).toHaveLength(2);
  expect(JSON.parse(lines[1])).toEqual({ endpoint: "orders", type: "null", keys: [] });
});

it("does not total a subset of position day P&L", async () => {
  const desk = await read([], 10, connection.accountId, { data: {
    positions: ["ABC", "DEF"].map((symbol) => ({ symbol, shares: 10, priceAvg: 10 })),
    pnl: { pnl: [{ symbol: "ABC", dayPnl: 8, unrealizedPnL: 10 }, { symbol: "DEF", unrealizedPnL: 2 }] },
  } });
  expect(desk.positions[0].dayPnl).toBe(8);
  expect(desk.totals.dayPnl).toBeNull();
});
