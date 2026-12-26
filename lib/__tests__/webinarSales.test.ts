import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import {
  clubBuyersNote,
  computeWebinarSalesRates,
  formatSalesDollars,
  formatSalesPerDollars,
  formatSalesPercent,
  innerCircleSource,
  loadWebinarSales,
  summarizeWebinarSales,
  type WebinarSalePurchase,
  type WebinarSales,
} from "@/lib/webinar/sales";

const PREMIERE = "2026-12-18T17:00:00Z";

/** n Inner Circle purchases at $99. */
const part = (count: number) => ({ count, cents: count * 9900 });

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
      club: { count: 3, cents: 300, buyers: 3, repeatPayments: 0, alreadyMembers: 0, newMembers: 3 },
      innerCircle: { count: 3, cents: 29700, bySource: { checkout: part(2), email: part(0), app: part(0), other: part(1) } },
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
      bySource: { checkout: part(1), email: part(2), app: part(1), other: part(2) },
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
    expect(sales.club).toEqual({ count: 2, cents: 100, buyers: 2, repeatPayments: 0, alreadyMembers: 0, newMembers: 2 });
    expect(sales.innerCircle).toEqual({ count: 0, cents: 0, bySource: { checkout: part(0), email: part(0), app: part(0), other: part(0) } });
    expect(sales.totalCents).toBe(100);
  });
});

describe("payments, unique buyers and new members", () => {
  const ic = (over: Partial<WebinarSalePurchase>) => row({ product_key: "bsc-inner-circle", amount: 9900, status: "paid", ...over });
  // Six people. Ann and Bea each paid once; Cal paid the $1 twice; Dot was a member before the
  // launch and paid again; Eli's only payment was refunded; Fay's was a test-mode payment.
  const launch: WebinarSalePurchase[] = [
    row({ id: "ann-club", person_id: "ann" }),
    ic({ id: "ann-ic", person_id: "ann", parent_purchase_id: "ann-club", source: null }),
    row({ id: "bea-club", person_id: "bea" }),
    ic({ id: "bea-ic", person_id: "bea", source: "email", created_at: "2026-12-20T15:00:00Z" }),
    row({ id: "cal-club-1", person_id: "cal" }),
    row({ id: "cal-club-2", person_id: "cal", created_at: "2026-12-19T12:00:00Z" }),
    ic({ id: "cal-ic", person_id: "cal", parent_purchase_id: "cal-club-1", source: "checkout" }),
    row({ id: "dot-club-2025", person_id: "dot", created_at: "2025-03-01T12:00:00Z" }),
    row({ id: "dot-club", person_id: "dot" }),
    ic({ id: "dot-ic", person_id: "dot", source: "app", created_at: "2026-12-21T12:00:00Z" }),
    row({ id: "eli-club", person_id: "eli", refunded: true }),
    ic({ id: "eli-ic", person_id: "eli", parent_purchase_id: "eli-club", refunded: true }),
    row({ id: "fay-club", person_id: "fay", livemode: false }),
    ic({ id: "fay-ic", person_id: "fay", parent_purchase_id: "fay-club", livemode: false }),
  ];

  it("tells total payments, unique buyers and new members apart", () => {
    const sales = summarizeWebinarSales(launch, PREMIERE);
    expect(sales.club).toEqual({ count: 5, cents: 500, buyers: 4, repeatPayments: 1, alreadyMembers: 1, newMembers: 3 });
    // The pre-launch payment tells us Dot was a member; it is not a launch sale.
    expect(sales.totalCents).toBe(500 + 4 * 9900);
  });

  it("does not count an earlier purchase that was refunded, test-mode or never paid as membership", () => {
    const before = "2026-11-01T12:00:00Z";
    const sales = summarizeWebinarSales(
      [
        row({ id: "a", person_id: "ann" }),
        row({ id: "a-old", person_id: "ann", created_at: before, refunded: true }),
        row({ id: "b", person_id: "bea" }),
        row({ id: "b-old", person_id: "bea", created_at: before, livemode: false }),
        row({ id: "c", person_id: "cal" }),
        row({ id: "c-old", person_id: "cal", created_at: before, status: "incomplete" }),
        row({ id: "d", person_id: "dot" }),
        row({ id: "d-old", person_id: "dot", created_at: before, product_key: "bsc-inner-circle" }),
        // A member from before who bought nothing at the launch is not a launch buyer at all.
        row({ id: "g-old", person_id: "gus", created_at: before }),
      ],
      PREMIERE,
    );
    expect(sales.club).toEqual({ count: 4, cents: 400, buyers: 4, repeatPayments: 0, alreadyMembers: 0, newMembers: 4 });
  });

  it("groups Inner Circle revenue by source, with a parent meaning checkout even when the source is empty", () => {
    const sales = summarizeWebinarSales(launch, PREMIERE);
    expect(sales.innerCircle).toEqual({
      count: 4,
      cents: 39600,
      bySource: { checkout: part(2), email: part(1), app: part(1), other: part(0) },
    });
    expect(innerCircleSource({ parent_purchase_id: "club", source: null })).toBe("checkout");
    expect(innerCircleSource({ parent_purchase_id: "club", source: "email" })).toBe("checkout");
    expect(innerCircleSource({ parent_purchase_id: null, source: "email" })).toBe("email");
    expect(innerCircleSource({ parent_purchase_id: null, source: "app" })).toBe("app");
    expect(innerCircleSource({ parent_purchase_id: null, source: null })).toBe("other");
    expect(innerCircleSource({ parent_purchase_id: null, source: "checkout" })).toBe("other");
  });

  it("divides the per-buyer figure and the Inner Circle share by unique buyers, not payments", () => {
    const sales = summarizeWebinarSales(launch, PREMIERE);
    const rates = computeWebinarSalesRates(sales, { registered: 10, watched: 8, reachedOffer: 6, clickedOffer: 5, bought: 3, emailsSent: 20 });
    // 4 Inner Circle purchases over 4 buyers (5 payments would give 80%).
    expect(rates.innerCircleOfClub).toBe(1);
    expect(rates.centsPerBuyer).toBeCloseTo(40100 / 4);
    // 4 buyers, 3 registrants counted as bought.
    expect(rates.buyersNotRegistered).toBe(1);
  });

  it("writes the note in plain words", () => {
    const sales = summarizeWebinarSales(launch, PREMIERE);
    expect(clubBuyersNote(sales.club)).toEqual([
      "5 club payments came from 4 people. 1 was a repeat payment by a person who had already paid.",
      "1 of the 4 buyers was already a club member before the launch, so the launch brought in 3 new members.",
    ]);
    expect(clubBuyersNote({ count: 173, cents: 17300, buyers: 167, repeatPayments: 6, alreadyMembers: 8, newMembers: 159 })).toEqual([
      "173 club payments came from 167 people. 6 were repeat payments by a person who had already paid.",
      "8 of the 167 buyers were already club members before the launch, so the launch brought in 159 new members.",
    ]);
    expect(clubBuyersNote({ count: 2, cents: 200, buyers: 2, repeatPayments: 0, alreadyMembers: 0, newMembers: 2 })).toEqual([]);
    expect(clubBuyersNote({ count: 2, cents: 200, buyers: 2, repeatPayments: 0, alreadyMembers: 0, newMembers: 2 }, 1)).toEqual([
      "1 buyer is not matched to a briefing registration. Sales and revenue include them; the bought percentages count registrants only.",
    ]);
    expect(clubBuyersNote(sales.club, 2).join(" ")).not.toContain("\u2014");
  });
});

describe("loadWebinarSales", () => {
  // Answers like the table would for the two date filters the loader uses; the other filters are recorded.
  function fakeDb(rows: WebinarSalePurchase[], fail = false) {
    const calls: [string, ...unknown[]][] = [];
    const query = () => {
      let keep = (_: WebinarSalePurchase) => true;
      const builder = {
        select: (c: string) => (calls.push(["select", c]), builder),
        in: (c: string, v: unknown) => {
          calls.push(["in", c, v]);
          const prev = keep;
          if (c === "product_key") keep = (r) => prev(r) && (v as string[]).includes(r.product_key);
          return builder;
        },
        eq: (c: string, v: unknown) => (calls.push(["eq", c, v]), builder),
        gte: (c: string, v: string) => {
          calls.push(["gte", c, v]);
          const prev = keep;
          keep = (r) => prev(r) && Date.parse(r.created_at) >= Date.parse(v);
          return builder;
        },
        lt: (c: string, v: string) => {
          calls.push(["lt", c, v]);
          const prev = keep;
          keep = (r) => prev(r) && Date.parse(r.created_at) < Date.parse(v);
          return builder;
        },
        order: () => builder,
        range: (from: number, to: number) =>
          Promise.resolve(fail ? { data: null, error: { message: "boom" } } : { data: rows.filter(keep).slice(from, to + 1), error: null }),
      };
      return builder;
    };
    const db = { from: (t: string) => (calls.push(["from", t]), query()) } as unknown as SupabaseClient;
    return { db, calls };
  }

  it("asks only for paid, real, unrefunded purchases of the two products since the premiere", async () => {
    const many = Array.from({ length: 1001 }, (_, i) => row({ id: `c${i}`, person_id: `p${i}` }));
    const { db, calls } = fakeDb([...many, row({ id: "i1", person_id: "p0", product_key: "bsc-inner-circle", amount: 9900, parent_purchase_id: "c0" })]);
    const sales = await loadWebinarSales(db, PREMIERE);
    expect(sales?.club.count).toBe(1001);
    expect(sales?.club.buyers).toBe(1001);
    expect(sales?.innerCircle).toEqual({ count: 1, cents: 9900, bySource: { checkout: part(1), email: part(0), app: part(0), other: part(0) } });
    expect(calls).toContainEqual(["select", "id,person_id,product_key,amount,parent_purchase_id,created_at,livemode,refunded,status,source"]);
    expect(sales?.totalCents).toBe(110000);
    expect(calls).toContainEqual(["from", "member_purchases"]);
    expect(calls).toContainEqual(["in", "product_key", ["booker-stock-club", "bsc-inner-circle"]]);
    expect(calls).toContainEqual(["eq", "livemode", true]);
    expect(calls).toContainEqual(["eq", "refunded", false]);
    expect(calls).toContainEqual(["gte", "created_at", PREMIERE]);
  });

  it("also reads the club purchases from before the premiere, to tell new members from earlier ones", async () => {
    const { db, calls } = fakeDb([
      row({ id: "old-1", person_id: "dot", created_at: "2025-03-01T12:00:00Z" }),
      row({ id: "old-ic", person_id: "bea", product_key: "bsc-inner-circle", amount: 9900, created_at: "2026-12-17T12:00:00Z" }),
      row({ id: "new-1", person_id: "dot" }),
      row({ id: "new-2", person_id: "bea" }),
      row({ id: "new-3", person_id: "bea", created_at: "2026-12-19T09:00:00Z" }),
    ]);
    const sales = await loadWebinarSales(db, PREMIERE, "2026-12-22T20:00:00Z");
    expect(sales?.club).toEqual({ count: 3, cents: 300, buyers: 2, repeatPayments: 1, alreadyMembers: 1, newMembers: 1 });
    expect(sales?.innerCircle.count).toBe(0);
    expect(sales?.totalCents).toBe(300);
    expect(calls).toContainEqual(["lt", "created_at", PREMIERE]);
    expect(calls).toContainEqual(["in", "product_key", ["booker-stock-club"]]);
    // The earlier read is held to the same rules: real, unrefunded, paid.
    expect(calls.filter((c) => c[0] === "eq" && c[1] === "livemode" && c[2] === true)).toHaveLength(2);
    expect(calls.filter((c) => c[0] === "eq" && c[1] === "refunded" && c[2] === false)).toHaveLength(2);
    expect(calls.filter((c) => c[0] === "in" && c[1] === "status")).toHaveLength(2);
    // The sales chart draws launch purchases only.
    expect(sales?.timeline?.buckets.reduce((sum, b) => sum + b.club + b.innerCircle, 0)).toBe(3);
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
    club: { count: clubCount, cents: clubCount * 100, buyers: clubCount, repeatPayments: 0, alreadyMembers: 0, newMembers: clubCount },
    innerCircle: { count: icCount, cents: icCount * 9900, bySource: { checkout: part(icCount), email: part(0), app: part(0), other: part(0) } },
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
