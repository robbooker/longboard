import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import {
  formatSalesDollars,
  loadWebinarSales,
  summarizeWebinarSales,
  type WebinarSalePurchase,
} from "@/lib/webinar/sales";

const PREMIERE = "2026-12-18T17:00:00Z";

const row = (over: Partial<WebinarSalePurchase>): WebinarSalePurchase => ({
  product_key: "booker-stock-club",
  amount: 100,
  parent_purchase_id: null,
  created_at: "2026-12-18T18:00:00Z",
  livemode: true,
  refunded: false,
  status: "active",
  ...over,
});

describe("summarizeWebinarSales", () => {
  it("counts and adds up each product, and splits Inner Circle by how it was bought", () => {
    const sales = summarizeWebinarSales(
      [
        row({ id: "c1" }),
        row({ id: "c2", created_at: PREMIERE }),
        row({ id: "c3", amount: "100" }),
        row({ id: "i1", product_key: "bsc-inner-circle", amount: 9900, parent_purchase_id: "c1", status: "paid" }),
        row({ id: "i2", product_key: "bsc-inner-circle", amount: 9900, parent_purchase_id: "c2", status: "paid" }),
        row({ id: "i3", product_key: "bsc-inner-circle", amount: 9900, status: "paid", created_at: "2026-12-20T12:00:00Z" }),
      ],
      PREMIERE,
    );
    expect(sales).toEqual({
      sinceIso: PREMIERE,
      club: { count: 3, cents: 300 },
      innerCircle: { count: 3, cents: 29700, withClub: 2, later: 1 },
      totalCents: 30000,
    });
  });

  it("leaves out test-mode, refunded, unpaid, earlier, repeated and other-product rows", () => {
    const sales = summarizeWebinarSales(
      [
        row({ id: "ok" }),
        row({ id: "ok" }),
        row({ id: "test", livemode: false }),
        row({ id: "refunded", refunded: true }),
        row({ id: "open", status: "incomplete" }),
        row({ id: "early", created_at: "2026-12-18T16:59:59Z" }),
        row({ id: "bad-date", created_at: "nope" }),
        row({ id: "other", product_key: "rockwell" }),
        row({ id: "ic-test", product_key: "bsc-inner-circle", amount: 9900, parent_purchase_id: "test", livemode: false }),
        row({ id: "ic-refunded", product_key: "bsc-inner-circle", amount: 9900, refunded: true }),
        row({ id: "free", amount: null }),
      ],
      PREMIERE,
    );
    expect(sales.club).toEqual({ count: 2, cents: 100 });
    expect(sales.innerCircle).toEqual({ count: 0, cents: 0, withClub: 0, later: 0 });
    expect(sales.totalCents).toBe(100);
  });
});

describe("loadWebinarSales", () => {
  function fakeDb(rows: WebinarSalePurchase[], fail = false) {
    const calls: [string, ...unknown[]][] = [];
    const builder = {
      select: (c: string) => (calls.push(["select", c]), builder),
      in: (c: string, v: unknown) => (calls.push(["in", c, v]), builder),
      eq: (c: string, v: unknown) => (calls.push(["eq", c, v]), builder),
      gte: (c: string, v: unknown) => (calls.push(["gte", c, v]), builder),
      order: () => builder,
      range: (from: number, to: number) =>
        Promise.resolve(fail ? { data: null, error: { message: "boom" } } : { data: rows.slice(from, to + 1), error: null }),
    };
    const db = { from: (t: string) => (calls.push(["from", t]), builder) } as unknown as SupabaseClient;
    return { db, calls };
  }

  it("asks only for paid, real, unrefunded purchases of the two products since the premiere", async () => {
    const many = Array.from({ length: 1001 }, (_, i) => row({ id: `c${i}` }));
    const { db, calls } = fakeDb([...many, row({ id: "i1", product_key: "bsc-inner-circle", amount: 9900, parent_purchase_id: "c0" })]);
    const sales = await loadWebinarSales(db, PREMIERE);
    expect(sales?.club.count).toBe(1001);
    expect(sales?.innerCircle).toEqual({ count: 1, cents: 9900, withClub: 1, later: 0 });
    expect(sales?.totalCents).toBe(110000);
    expect(calls).toContainEqual(["from", "member_purchases"]);
    expect(calls).toContainEqual(["in", "product_key", ["booker-stock-club", "bsc-inner-circle"]]);
    expect(calls).toContainEqual(["eq", "livemode", true]);
    expect(calls).toContainEqual(["eq", "refunded", false]);
    expect(calls).toContainEqual(["gte", "created_at", PREMIERE]);
  });

  it("returns null without a premiere time and throws when the read fails", async () => {
    expect(await loadWebinarSales(fakeDb([]).db, null)).toBeNull();
    await expect(loadWebinarSales(fakeDb([], true).db, PREMIERE)).rejects.toThrow(/load_webinar_sales/);
  });
});

describe("formatSalesDollars", () => {
  it("shows whole dollars without cents", () => {
    expect(formatSalesDollars(0)).toBe("$0");
    expect(formatSalesDollars(100)).toBe("$1");
    expect(formatSalesDollars(128700)).toBe("$1,287");
    expect(formatSalesDollars(1250)).toBe("$12.50");
  });
});
