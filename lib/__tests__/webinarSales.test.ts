import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import {
  computeWebinarSalesRates,
  formatSalesDollars,
  formatSalesPerDollars,
  formatSalesPercent,
  loadWebinarSales,
  summarizeWebinarSales,
  type WebinarSalePurchase,
  type WebinarSales,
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
      innerCircle: { count: 3, cents: 29700, withClub: 2, later: 1, laterFrom: { email: 0, app: 0, other: 1 } },
      totalCents: 30000,
    });
  });

  it("splits the later Inner Circle purchases into welcome email, app and other", () => {
    const ic = (over: Partial<WebinarSalePurchase>) => row({ product_key: "bsc-inner-circle", amount: 9900, status: "paid", ...over });
    const sales = summarizeWebinarSales(
      [
        row({ id: "c1" }),
        ic({ id: "i1", parent_purchase_id: "c1", source: "checkout" }),
        ic({ id: "i2", source: "email" }),
        ic({ id: "i3", source: "email" }),
        ic({ id: "i4", source: "app" }),
        ic({ id: "i5", source: null }),
        ic({ id: "i6", source: "checkout" }),
        ic({ id: "i7", source: "email", refunded: true }),
      ],
      PREMIERE,
    );
    expect(sales.innerCircle).toEqual({
      count: 6,
      cents: 59400,
      withClub: 1,
      later: 5,
      laterFrom: { email: 2, app: 1, other: 2 },
    });
    expect(sales.totalCents).toBe(59500);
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
    expect(sales.innerCircle).toEqual({ count: 0, cents: 0, withClub: 0, later: 0, laterFrom: { email: 0, app: 0, other: 0 } });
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
    expect(sales?.innerCircle).toEqual({ count: 1, cents: 9900, withClub: 1, later: 0, laterFrom: { email: 0, app: 0, other: 0 } });
    expect(calls).toContainEqual(["select", "id,product_key,amount,parent_purchase_id,created_at,livemode,refunded,status,source"]);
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

describe("computeWebinarSalesRates", () => {
  const sales = (clubCount: number, icCount: number): WebinarSales => ({
    sinceIso: PREMIERE,
    club: { count: clubCount, cents: clubCount * 100 },
    innerCircle: { count: icCount, cents: icCount * 9900, withClub: icCount, later: 0, laterFrom: { email: 0, app: 0, other: 0 } },
    totalCents: clubCount * 100 + icCount * 9900,
  });

  it("works out each step of the funnel and the revenue-per figures", () => {
    const rates = computeWebinarSalesRates(sales(10, 4), {
      registered: 1000,
      watched: 400,
      reachedOffer: 200,
      clickedOffer: 50,
      bought: 8,
      emailsSent: 5000,
    });
    expect(rates.watchedOfRegistered).toBeCloseTo(0.4);
    expect(rates.reachedOfWatched).toBeCloseTo(0.5);
    expect(rates.clickedOfReached).toBeCloseTo(0.25);
    expect(rates.boughtOfClicked).toBeCloseTo(0.16);
    expect(rates.boughtOfRegistered).toBeCloseTo(0.008);
    expect(rates.boughtOfWatched).toBeCloseTo(0.02);
    expect(rates.innerCircleOfClub).toBeCloseTo(0.4);
    // $10 club + $396 Inner Circle = $406.
    expect(rates.centsPerRegistrant).toBeCloseTo(40.6);
    expect(rates.centsPerViewer).toBeCloseTo(101.5);
    expect(rates.centsPerReachedOffer).toBeCloseTo(203);
    expect(rates.centsPerBuyer).toBeCloseTo(4060);
    expect(rates.centsPerEmailSent).toBeCloseTo(8.12);
    expect(rates.buyersNotRegistered).toBe(2);
  });

  it("gives null, never a division by zero, when a count is zero or unknown", () => {
    const rates = computeWebinarSalesRates(sales(0, 0), {
      registered: 0,
      watched: 0,
      reachedOffer: null,
      clickedOffer: 0,
      bought: 0,
      emailsSent: null,
    });
    expect(rates).toEqual({
      watchedOfRegistered: null,
      reachedOfWatched: null,
      clickedOfReached: null,
      boughtOfClicked: null,
      boughtOfRegistered: null,
      boughtOfWatched: null,
      innerCircleOfClub: null,
      centsPerRegistrant: null,
      centsPerViewer: null,
      centsPerReachedOffer: null,
      centsPerBuyer: null,
      centsPerEmailSent: null,
      buyersNotRegistered: 0,
    });
    const zeroEmails = computeWebinarSalesRates(sales(2, 1), { registered: 5, watched: 0, reachedOffer: 0, clickedOffer: 0, bought: 3, emailsSent: 0 });
    expect(zeroEmails.centsPerEmailSent).toBeNull();
    expect(zeroEmails.centsPerViewer).toBeNull();
    expect(zeroEmails.reachedOfWatched).toBeNull();
    expect(zeroEmails.clickedOfReached).toBeNull();
    expect(zeroEmails.centsPerRegistrant).toBeCloseTo(2020);
    // More registrants matched than club purchases since the premiere: never a negative count.
    expect(zeroEmails.buyersNotRegistered).toBe(0);
  });

  it("keeps a share at 100% when buyers outnumber the step before them", () => {
    const rates = computeWebinarSalesRates(sales(3, 0), { registered: 10, watched: 2, reachedOffer: 1, clickedOffer: 1, bought: 3, emailsSent: 4 });
    expect(rates.boughtOfClicked).toBe(1);
    expect(rates.boughtOfWatched).toBe(1);
  });
});

describe("Sales box rate formatting", () => {
  it("shows percentages to one decimal and a dash for nothing", () => {
    expect(formatSalesPercent(1 / 3)).toBe("33.3%");
    expect(formatSalesPercent(0)).toBe("0.0%");
    expect(formatSalesPercent(1)).toBe("100.0%");
    expect(formatSalesPercent(null)).toBe("-");
    expect(formatSalesPercent(Number.NaN)).toBe("-");
  });

  it("shows cents under $10 and whole dollars from $10 up", () => {
    expect(formatSalesPerDollars(8.12)).toBe("$0.08");
    expect(formatSalesPerDollars(43)).toBe("$0.43");
    expect(formatSalesPerDollars(999.4)).toBe("$9.99");
    expect(formatSalesPerDollars(999.6)).toBe("$10");
    expect(formatSalesPerDollars(4060)).toBe("$41");
    expect(formatSalesPerDollars(123456)).toBe("$1,235");
    expect(formatSalesPerDollars(0)).toBe("$0.00");
    expect(formatSalesPerDollars(null)).toBe("-");
  });
});
