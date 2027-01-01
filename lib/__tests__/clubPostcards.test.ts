import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  buildCard,
  companyName,
  menu,
  postcardBody,
  firstSentence,
  type Stock,
  type Kind,
} from "@/lib/club/postcards/cards";
import { nextPostcard, type Sent } from "@/lib/postcards/schedule";
import { closingTime, highSince, runPostcards } from "@/lib/club/postcards/server";
import { isClubDay } from "@/lib/stockClubServer";
import { gainersQuotes } from "@/lib/marketQuotes";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { publishRoomEventAfterResponse } from "@/lib/chatRealtimePublish";
import { GET } from "@/app/api/cron/club-postcards/route";
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: vi.fn() }));
vi.mock("@/lib/marketQuotes", () => ({ gainersQuotes: vi.fn() }));
vi.mock("@/lib/chatRealtimePublish", () => ({ publishRoomEventAfterResponse: vi.fn() }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});
const day = "2027-01-04",
  at = Date.parse(day + "T15:00Z"),
  close = closingTime(day),
  minute = 60000;
const a: Stock = {
  ticker: "QZZQ",
  at,
  price: 2,
  now: 1.5,
  volume: 8000000,
  float: 2000000,
  checked: day,
  own: 5,
  country: "Canada",
  months: 3,
  previous: "2026-12-29",
  high: { price: 3, at: at + minute },
  close: 2.5,
  company: {
    name: "Cloud Oaks",
    description: "It grows trees. Another sentence.",
    address: { city: "Oak", state: "WA" },
    total_employees: 42,
    list_date: "2021-01-01",
  },
  splits: [{ execution_date: "2026-12-30", split_from: 20, split_to: 1 }],
};
const b: Stock = { ...a, ticker: "QXZX", at: at + minute, now: 3, own: 1, float: 4000000, close: 1 };
describe("postcard timing", () => {
  const due = (now: number, sent: Sent[] = [], alerts = [a, b]) =>
    nextPostcard({
      now,
      close,
      sent,
      alerts,
      kinds: menu.filter((k) => k.kind !== "week"),
      marketDay: isClubDay(new Date(now)),
    });
  it("resets the gap for the newest alert, then returns to the earlier one", () => {
    expect(due(at + 5 * minute)).toBeNull();
    const now = at + 6 * minute;
    expect(due(now)).toEqual({ kind: "update", ticker: b.ticker, gapSeconds: 300 });
    const sent = [{ kind: "update", ticker: b.ticker, at: now }];
    expect(due(now + 299999, sent)).toBeNull();
    expect(due(now + 300000, sent)?.ticker).toBe(a.ticker);
    expect(due(at + 31 * minute, sent)).toBeNull();
    expect(due(now + 30 * minute, sent)?.gapSeconds).toBe(1800);
  });
  it("requires an alert and a market day", () => {
    expect(due(at + 20 * minute, [], [])).toBeNull();
    expect(due(at - 1)).toBeNull();
    const holiday = Date.parse("2027-01-01T15:00Z");
    expect(due(holiday, [], [{ ...a, at: holiday - 300000 }])).toBeNull();
  });
  it("closes once, five minutes after the session, including short sessions", () => {
    expect(close).toBe(Date.parse(day + "T21:00Z"));
    expect(closingTime("2027-11-26")).toBe(Date.parse("2027-11-26T18:00Z"));
    expect(due(close)).toBeNull();
    expect(due(close + 299999)).toBeNull();
    expect(due(close + 300000)?.kind).toBe("close");
    expect(due(close + 600000, [{ kind: "close", ticker: null, at: close + 300000 }])).toBeNull();
  });
  it("waits two hours for a repeating card", () => {
    const ask = (minutes: number) =>
      nextPostcard({
        now: at + minutes * minute,
        marketDay: true,
        close,
        alerts: [a],
        kinds: [{ kind: "today", repeat: true }],
        sent: [{ kind: "today", ticker: null, at: at + 5 * minute }],
      });
    expect(ask(124)).toBeNull();
    expect(ask(125)?.kind).toBe("today");
  });
  it("sends a comparison card again once a newer alert joined, a stock's own card never", () => {
    const ask = (alerts: Stock[]) =>
      nextPostcard({
        now: at + 20 * minute,
        marketDay: true,
        close,
        alerts,
        kinds: [{ kind: "company", perStock: true }, { kind: "float" }],
        sent: [
          { kind: "company", ticker: a.ticker, at: at + 5 * minute },
          { kind: "company", ticker: b.ticker, at: at + 6 * minute },
          { kind: "float", ticker: null, at: at + 10 * minute },
        ],
      });
    expect(ask([a, b])).toBeNull();
    expect(ask([a, { ...b, at: at + 12 * minute }])).toMatchObject({ kind: "float", ticker: null });
  });
});
describe("saved words", () => {
  const expected: Record<Kind, string[]> = {
    update: ["$1.50", "−25.0%", "8M", "about 4 times the float"],
    today: ["QZZQ · $2.00 to $1.50 · −25.0%", "QXZX · $2.00 to $3.00 · +50.0%"],
    company: ["Meet Cloud Oaks", "Oak, WA", "It grows trees.", "Employees · 42", "Trading since · 2021"],
    float: ["QZZQ · 2M", "QXZX · 4M", "Average: 3M shares"],
    splits: ["Dec 30, 2026", "1-for-20"],
    "float-traded": ["QZZQ · 4 times", "QXZX · 2 times"],
    "inst-own": ["5%", "1%", "Average: 3%"],
    cash: ["3 months"],
    country: ["QZZQ · Canada"],
    "seen-before": ["Dec 29, 2026"],
    high: ["10:01 AM ET", "$3.00", "+50.0%"],
    close: ["4:00 PM ET", "$2.00 to $2.50", "−50.0%", "QZZQ reached $3.00"],
    week: ["Above · 1", "Below · 1", "Unchanged · 0"],
  };
  for (const { kind } of menu)
    it(kind, () => {
      const words = postcardBody(buildCard(kind, [a, b], day, close)!);
      for (const part of expected[kind]) expect(words).toContain(part);
      expect(words).not.toMatch(/Another sentence|!|—|NaN/);
    });
  it("excludes a pre-split float and unknown split history", () => {
    for (const old of [
      { ...a, checked: "2026-12-29" },
      { ...a, checked: "2026-12-30" },
      { ...a, splits: undefined },
    ]) {
      expect(buildCard("float", [old], day, close)).toBeNull();
      expect(buildCard("float-traded", [old], day, close)).toBeNull();
      expect(buildCard("update", [old], day, close)?.note).toBeUndefined();
      expect(buildCard("float", [old, b], day, close)).toBeNull();
    }
    expect(buildCard("float", [a], day, close)?.note).toBeUndefined();
    expect(buildCard("inst-own", [{ ...a, own: 0 }, b], day, close)?.rows[0].value).toBe("0%");
    // One stock's ownership and country are already on its alert.
    expect(buildCard("inst-own", [a], day, close)).toBeNull();
    expect(buildCard("country", [a], day, close)).toBeNull();
    expect(buildCard("cash", [{ ...a, months: 0 }], day, close)).toBeNull();
    const partial = buildCard("inst-own", [a, b, { ...b, ticker: "XQQX", own: null }], day, close)!;
    expect(partial.sub).toContain("2 of 3");
    expect(partial.note).toBe("Average: 3%");
    expect(firstSentence("Trees ".repeat(80))).toMatch(/Trees…$/);
    expect(firstSentence("Trees ".repeat(80))!.length).toBeLessThanOrEqual(220);
  });
  it("gives each stock one line on the splits card, with its latest split", () => {
    const splits = [
      { execution_date: "2026-03-02", split_from: 10, split_to: 1 },
      { execution_date: "2026-12-30", split_from: 20, split_to: 1 },
      { execution_date: "2025-12-30", split_from: 5, split_to: 1 },
    ];
    expect(buildCard("splits", [{ ...a, splits }], day, close)?.rows).toEqual([
      { label: "QZZQ", detail: "2 splits, latest Dec 30, 2026", value: "1-for-20" },
    ]);
  });
  it("does not stop a description at an abbreviation", () => {
    for (const text of ["U.S. Gold Corp. is a gold explorer.", "Dr. Oaks Laboratories is a maker.", "Acme, Inc. (Nasdaq: X) is a firm."])
      expect(firstSentence(text + " It has offices.")).toBe(text);
  });
  it("closes the day for the other stocks when an alert came at or after the bell", () => {
    const late = { ...b, at: close + 2 * minute, high: undefined };
    expect(buildCard("close", [a, late], day, close)?.rows.map((r) => r.label)).toEqual(["QZZQ"]);
    expect(buildCard("close", [late], day, close)).toBeNull();
    const last = { ...b, at: close - 20000, high: undefined };
    const both = buildCard("close", [a, last], day, close);
    expect(both?.rows).toHaveLength(2);
    expect(both?.note).toContain("QZZQ reached $3.00");
  });
  it("holds the splits card when one stock could not be read", () => {
    expect(buildCard("splits", [a, { ...b, splits: undefined }], day, close)).toBeNull();
  });
  it("introduces a company with no address or head count, without its share class", () => {
    const company = { name: "Cloud Oaks Holdings Limited Class A Ordinary Shares", description: "It grows trees." };
    expect(postcardBody(buildCard("company", [{ ...a, company }], day, close)!)).toBe(
      "Meet Cloud Oaks Holdings Limited\nQZZQ\nIt grows trees.",
    );
    expect(companyName("Cloud Oaks, Inc. Common Stock")).toBe("Cloud Oaks, Inc.");
    expect(companyName("Cloud Oaks Inc")).toBe("Cloud Oaks Inc");
    const shouted = { ...a.company, address: { city: "OAK GROVE", state: "WA" } };
    expect(buildCard("company", [{ ...a, company: shouted }], day, close)?.sub).toBe("QZZQ · Oak Grove, WA");
  });
  it("ignores highs before the alert and after hours", () => {
    expect(
      highSince(
        [
          { t: at - 1, h: 5 },
          { t: at + minute, h: 3 },
          { t: close, h: 7 },
        ],
        at,
        close,
      ),
    ).toEqual(a.high);
  });
});
it("does two small reads before a quote, skips a missing volume and saves today", async () => {
  const rpc = vi.fn(async () => ({ data: { posted: true } }));
  const from = vi.fn((name: string) => ({
    select: () => ({
      eq: () =>
        name === "chat_club_picks"
          ? {
              order: () => ({
                data: alerted.map((ticker) => ({ day, ticker, created_at: new Date(at).toISOString(), price: 2 })),
              }),
            }
          : { data: [] },
      in: () => ({ data: [] }),
    }),
  }));
  let alerted = [a.ticker, b.ticker];
  const db = { from, rpc } as unknown as SupabaseClient;
  expect(await runPostcards(db, new Date(at + minute))).toBe(false);
  expect(from).toHaveBeenCalledTimes(2);
  expect(gainersQuotes).not.toHaveBeenCalled();
  vi.mocked(gainersQuotes).mockResolvedValueOnce(
    new Map(alerted.map((ticker) => [ticker, { price: 3, volume: null, changePct: 0 }])),
  );
  expect(await runPostcards(db, new Date(at + 5 * minute))).toBe(true);
  expect(rpc).toHaveBeenCalledWith(
    "post_chat_club_postcard",
    expect.objectContaining({
      p_kind: "today",
      p_ticker: null,
      p_gap_seconds: 300,
      p_body: expect.stringContaining("+50.0%"),
    }),
  );
  // One alert: "today so far" waits an hour, since the stock's own update just said the same.
  alerted = [a.ticker];
  rpc.mockClear();
  const quote = new Map([[a.ticker, { price: 3, volume: 9, changePct: 0 }]]);
  vi.mocked(gainersQuotes).mockResolvedValueOnce(quote);
  expect(await runPostcards(db, new Date(at + 5 * minute))).toBe(true);
  expect(rpc).toHaveBeenCalledWith("post_chat_club_postcard", expect.objectContaining({ p_kind: "update" }));
});
it("authenticates and makes no reads with the switch off", async () => {
  vi.stubEnv("CRON_SECRET", "fixture");
  vi.stubEnv("CLUB_POSTCARDS", "off");
  expect((await GET(new NextRequest("http://localhost/"))).status).toBe(401);
  const r = await GET(new NextRequest("http://localhost/", { headers: { authorization: "Bearer fixture" } }));
  expect(await r.json()).toEqual({ status: "skipped" });
  expect(createChatAdminClient).not.toHaveBeenCalled();
});

it("publishes only room history after a saved Friday recap, using each day's regular close", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2027-01-08T21:10:00Z"));
  vi.stubEnv("CLUB_POSTCARDS", "on");
  vi.stubEnv("CRON_SECRET", "fixture");
  const friday = "2027-01-08";
  const today = { day: friday, ticker: b.ticker, created_at: friday + "T15:00Z", price: 2 };
  const late = { day, ticker: "QYYQ", created_at: day + "T21:02Z", price: 1 };
  const monday = { day, ticker: a.ticker, created_at: day + "T15:00Z", price: 2 };
  const rpc = vi.fn(async () => ({ data: { posted: true } }));
  const db = {
    rpc,
    from: (table: string) => ({
      select: () => ({
        eq: () =>
          table === "chat_club_picks"
            ? { order: () => ({ data: [today] }) }
            : { data: [{ kind: "close", ticker: null, created_at: friday + "T21:05Z" }] },
        gte: (_key: string, start: string) => ({
          lte: (_key: string, end: string) => ({
            data: start === day && end === friday ? [monday, late, today] : [],
          }),
        }),
      }),
    }),
  };
  vi.mocked(createChatAdminClient).mockReturnValueOnce(db as unknown as SupabaseClient);
  const get = vi.fn(async (path: string) => {
    const from = path.includes(friday) ? friday : day;
    return Response.json({ from, close: from === day ? 1 : 3 });
  });
  vi.stubEnv("POLYGON_API_KEY", "fixture");
  vi.stubGlobal("fetch", get);
  try {
    const r = await GET(
      new NextRequest("http://localhost/", { headers: { authorization: "Bearer fixture" } }),
    );
    expect(await r.json()).toEqual({ status: "posted" });
    expect(get).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith(
      "post_chat_club_postcard",
      expect.objectContaining({ p_kind: "week", p_body: expect.stringContaining("Above · 1\nBelow · 1") }),
    );
    expect(publishRoomEventAfterResponse).toHaveBeenCalledWith("club", {
      kind: "changed",
      topics: ["history"],
    });
  } finally {
    vi.unstubAllGlobals();
  }
});
