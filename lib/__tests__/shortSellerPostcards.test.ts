import { afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { GET } from "@/app/api/cron/short-seller-postcards/route";
import { GET as readCards } from "@/app/api/chat/short-seller-postcards/route";
import { requireChatUser } from "@/lib/chatAuth";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { gainersSnapshots } from "@/lib/marketQuotes";
import { marketBudget, regularClose } from "@/lib/postcards/market";
import { polygonAggsAll, polygonGet } from "@/lib/polygon/client";
import { postcardBody } from "@/lib/postcards/card";
import { nextPostcard, type Sent } from "@/lib/postcards/schedule";
import { buildCard, menu, type Kind, type Stock } from "@/lib/shortSellerPostcards/cards";
import { session, runPostcards } from "@/lib/shortSellerPostcards/server";
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: vi.fn() }));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: vi.fn() }));
vi.mock("@/lib/chatRealtimePublish", () => ({ publishRoomEventAfterResponse: vi.fn() }));
vi.mock("@/lib/marketQuotes", () => ({ gainersSnapshots: vi.fn() }));
vi.mock("@/lib/polygon/client", async (original) => ({
  ...(await original<object>()),
  polygonGet: vi.fn(),
  polygonAggsAll: vi.fn(),
}));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});
const day = "2027-01-04";
const { firstAt, close } = session(day);
const minute = 60000;
it("starts at 8 Eastern, rotates every seven minutes, reserves the closing gap and respects holidays", () => {
  const due = (now: number, sent: Sent[] = [], date = day) =>
    nextPostcard<Kind>({ ...session(date), now, sent, kinds: menu });
  expect(firstAt).toBe(Date.parse(day + "T13:00Z"));
  expect(session("2027-06-01").firstAt).toBe(Date.parse("2027-06-01T12:00Z"));
  expect(due(firstAt - 1)).toBeNull();
  const sent: Sent[] = [];
  for (let i = 0; i < 12; i++) {
    const at = firstAt + i * 7 * minute;
    expect(due(at - 30001, sent)).toBeNull();
    const next = due(at, sent)!;
    expect(next.kind).toBe(menu[i].kind);
    sent.push({ ...next, at });
  }
  // A card that went out late in its minute doesn't push the next one back.
  const late = [{ ...sent[0], at: firstAt + 59000 }];
  expect(due(firstAt + 7 * minute - 1, late)).toBeNull();
  expect(due(firstAt + 7 * minute, late)?.kind).toBe("top");
  expect(due(close - minute, sent)).toBeNull();
  expect(due(close + 5 * minute - 1, sent)).toBeNull();
  expect(due(close + 5 * minute, sent)?.kind).toBe("close");
  expect(due(close + 40 * minute, [{ kind: "close", ticker: null, at: close + 5 * minute }])).toBeNull();
  const early = "2027-11-26";
  expect(due(Date.parse(early + "T18:05Z"), [], early)?.kind).toBe("close");
  expect(due(Date.parse(early + "T18:04Z"), [], early)).toBeNull();
  for (const date of ["2027-01-01", "2027-01-02"]) expect(due(session(date).firstAt, [], date)).toBeNull();
  const history = [
    { kind: "score", ticker: null, at: firstAt },
    { kind: "gave-back", ticker: null, at: firstAt + 60 * minute },
  ];
  expect(due(firstAt + 89 * minute, history)?.kind).toBe("top");
  expect(due(firstAt + 90 * minute, history)?.kind).toBe("score");
});
const stocks: Stock[] = ["QZZQ", "QXZX", "QYYQ", "XQZX", "ZXQZ", "ZZQX", "XXQZ"].map((ticker, i) => ({
  ticker,
  price: 10,
  now: [15, 14, 13, 9, 8, 6, 10][i],
  close: [9, 10, 13, 8, 11, 14, 12][i],
  previous: 10,
  at: firstAt - minute,
  joined: firstAt + i * minute,
  ago: 10,
  own: i,
  high: { price: 20, at: firstAt },
  company: {
    name: "QZZQ Labs",
    description: "It makes tools.",
    address: { city: "Oak Grove" },
    total_employees: 10,
    list_date: "2020-02-01",
  },
  alerts: i + 1,
  country: i < 4 ? "Canada" : "France",
  months: i,
  float: (i + 1) * 1000000,
  checked: day,
  splits: [{ execution_date: "2026-07-01", split_from: 10, split_to: 1 }],
  volume: 6000000,
}));
const expected: Record<Kind, string[]> = {
  "stock-move": ["First alert at $10.00", "Price now · $15.00", "Move · +50.0%", "6,000,000", "6 times"],
  "stock-company": [
    "Meet QZZQ Labs",
    "Oak Grove",
    "It makes tools.",
    "Employees · 10",
    "Trading since · 2020",
  ],
  "stock-high": ["High · $20.00", "Price now · $15.00", "From the high · −25.0%"],
  "stock-splits": ["Reverse splits", "QZZQ · Jul 1, 2026 · 1-for-10"],
  newest: ["XXQZ · 8:06 AM ET · $10.00", "ZXQZ · 8:04 AM ET"],
  volume: ["XXQZ · 6,000,000"],
  movers: ["QZZQ · $10.00 to $15.00 · +50.0%", "ZZQX · $10.00 to $6.00 · −40.0%"],
  "off-high": ["ZZQX · $20.00 to $6.00 · −70.0%"],
  "under-dollar": ["QZZQ · $0.9876"],
  "inst-own": ["Average · 3%", "QZZQ · 0%", "QYYQ · 2%"],
  "gave-back": ["ZZQX · $10.00 to $6.00 · −40.0%"],
  score: ["Higher · 3", "Lower · 3", "Unchanged · 1"],
  top: [
    "QZZQ · $10.00 to $15.00 · +50.0%\nQXZX · $10.00 to $14.00 · +40.0%\nQYYQ · $10.00 to $13.00 · +30.0%",
  ],
  average: ["Average · +7.1%", "Middle · 0.0%", "counts every move equally"],
  fade: ["ZZQX · $10.00 to $6.00 · −40.0%\nZXQZ · $10.00 to $8.00 · −20.0%\nXQZX · $10.00 to $9.00 · −10.0%"],
  "most-alerts": ["XXQZ · 7\nZZQX · 6\nZXQZ · 5"],
  "small-floats": ["QZZQ · 1,000,000", "ZXQZ · 5,000,000"],
  "float-traded": ["QZZQ · 6 times", "QXZX · 3 times", "QYYQ · 2 times"],
  country: ["Canada · 4", "France · 3"],
  cash: ["6 of 7 stocks", "QXZX · 1 month", "QYYQ · 2 months"],
  "below-yesterday": ["ZZQX · $10.00 to $6.00 · −40.0%", "XQZX · $10.00 to $9.00 · −10.0%"],
  close: [
    "4:00 PM ET",
    "Higher · 4",
    "Lower · 2",
    "Unchanged · 1",
    "Average · +10.0%",
    "Biggest rise · ZZQX · +40.0%",
    "Biggest fall · XQZX · −20.0%",
  ],
};
for (const { kind } of menu)
  it(kind, () => {
    const sample = kind === "under-dollar" ? [{ ...stocks[0], now: 0.9876 }, ...stocks.slice(1)] : stocks;
    const card = buildCard(kind, sample, close)!;
    const body = postcardBody(card);
    for (const part of expected[kind]) expect(body).toContain(part);
    expect(body).not.toMatch(/[!—@]|NaN|Polygon/);
    if (!kind.startsWith("stock-")) expect(buildCard(kind, sample.slice(0, 2), close)).toBeNull();
    else expect(buildCard(kind, [{ ticker: "QZZQ", price: null, alerts: 1 }], close)).toBeNull();
    if (kind === "cash") expect(card.rows).toHaveLength(2);
    if (kind === "small-floats") expect(card.rows).toHaveLength(5);
  });
it("excludes unknown and same-day split counts and reports partial coverage", () => {
  const partial = [
    ...stocks.slice(0, 3),
    { ...stocks[3], splits: [{ execution_date: day, split_from: 2, split_to: 1 }] },
    { ...stocks[4], splits: undefined },
  ];
  for (const k of ["small-floats", "float-traded"] as const) {
    expect(buildCard(k, partial, close)?.sub).toContain("3 of 5 stocks");
    expect(buildCard(k, partial.slice(1), close)).toBeNull();
  }
  expect(buildCard("average", stocks.slice(0, 4), close)?.rows[1].value).toBe("+35.0%");
});
it("requires the cron secret and defaults off without opening the database", async () => {
  vi.stubEnv("CRON_SECRET", "fixture");
  vi.stubEnv("SHORT_SELLER_POSTCARDS", undefined);
  expect((await GET(new NextRequest("http://localhost/"))).status).toBe(401);
  expect(
    await (
      await GET(new NextRequest("http://localhost/", { headers: { authorization: "Bearer fixture" } }))
    ).json(),
  ).toEqual({ status: "skipped" });
  expect(createChatAdminClient).not.toHaveBeenCalled();
});
function fixture(kind: string) {
  const items = stocks.slice(0, 4).map((s, i) => ({
    ...s,
    price: "10",
    last_price: 25,
    float_shares: s.float,
    float_seen_at: new Date(firstAt).toISOString(),
    any_not_after_hours: i !== 3,
    after_hours_high: 9,
  }));
  const rpc = vi.fn(async (name: string, _args: unknown) => ({
    data: name === "short_seller_postcard_stocks" ? items : { posted: true },
  }));
  const db = {
    rpc,
    from: () => ({
      select: () => ({
        eq: () => ({
          data: [
            { kind, created_at: new Date(firstAt).toISOString() },
            { kind: "stock-move", ticker: "QZZQ", created_at: new Date(firstAt + 7 * minute).toISOString() },
          ],
        }),
      }),
    }),
  } as unknown as SupabaseClient;
  vi.mocked(gainersSnapshots).mockResolvedValue(
    new Map(
      items.map((s) => [s.ticker, { quote: { price: 9, volume: 500000, changePct: null }, prevClose: 10 }]),
    ),
  );
  return { db, rpc };
}
it("does no market work in the gap, skips top, uses first price and leaves off after-hours bounces", async () => {
  const { db, rpc } = fixture("score");
  expect(await runPostcards(db, new Date(firstAt + minute))).toBe(false);
  expect(gainersSnapshots).not.toHaveBeenCalled();
  expect(await runPostcards(db, new Date(firstAt + 30 * minute))).toBe(true);
  expect(gainersSnapshots).toHaveBeenCalledTimes(1);
  expect(rpc).toHaveBeenLastCalledWith(
    "post_chat_short_seller_postcard",
    expect.objectContaining({
      p_kind: "average",
      p_body: expect.stringContaining("3 stocks\nAverage · −10.0%"),
    }),
  );
});
it("cuts alerts off at the bell and uses one dated bulk close instead of live prices", async () => {
  const { db, rpc } = fixture("average");
  vi.mocked(polygonGet).mockResolvedValue({
    results: stocks.map((s) => ({ T: s.ticker, c: 12, t: firstAt })),
  });
  expect(await runPostcards(db, new Date(close + 5 * minute))).toBe(true);
  expect(rpc).toHaveBeenCalledWith("short_seller_postcard_stocks", {
    p_day: day,
    p_until: new Date(close).toISOString(),
  });
  expect(polygonGet).toHaveBeenCalledTimes(1);
  expect(rpc).toHaveBeenLastCalledWith(
    "post_chat_short_seller_postcard",
    expect.objectContaining({ p_kind: "close", p_body: expect.stringContaining("Higher · 3") }),
  );
});
it("checks the short sellers room before serving even a cached card", async () => {
  const id = "00000000-0000-4000-8000-000000000012";
  const request = new NextRequest("http://localhost/?messages=" + id);
  const auth = (shortscout: boolean) =>
    vi.mocked(requireChatUser).mockResolvedValueOnce({
      ok: true,
      user: { id: "fixture", role: "user", email: "member@example.test" },
      serverSession: true,
      access: { admin: false, longboard: true, shortscout, member: ["club-room"] },
    });
  const data = buildCard("score", stocks, close);
  const db = {
    from: () => ({ select: () => ({ in: () => ({ data: [{ message_id: id, data }] }) }) }),
  } as unknown as SupabaseClient;
  vi.mocked(createChatAdminClient).mockReturnValueOnce(db);
  auth(true);
  expect(await (await readCards(request)).json()).toEqual({ postcards: { [id]: data } });
  auth(false);
  expect((await readCards(request)).status).toBe(403);
  expect(createChatAdminClient).toHaveBeenCalledTimes(1);
});
it("checks all pages of splits once for both float cards before moving to country", async () => {
  const { db, rpc } = fixture("most-alerts");
  vi.mocked(polygonGet)
    .mockResolvedValueOnce({ results: [], next_url: "/v3/reference/splits?cursor=second" })
    .mockResolvedValueOnce({ results: [{ ticker: stocks[0].ticker, execution_date: day }] });
  expect(await runPostcards(db, new Date(firstAt + 30 * minute))).toBe(true);
  expect(polygonGet).toHaveBeenCalledTimes(2);
  expect(rpc).toHaveBeenLastCalledWith(
    "post_chat_short_seller_postcard",
    expect.objectContaining({ p_kind: "country" }),
  );
});

it("uses the newest extended minute, cumulative volume and prior regular close at 8 ET", async () => {
  const { quoteFromSnapshot, prevCloseFromSnapshot } =
    await vi.importActual<typeof import("@/lib/marketQuotes")>("@/lib/marketQuotes");
  const snap = {
    lastTrade: { p: 2, t: (firstAt - 16 * 60 * minute) * 1e6 },
    min: { c: 2.5, v: 600, av: 175000, t: firstAt - minute },
    prevDay: { c: 2 },
    day: { v: 0, c: 0 },
  };
  expect(quoteFromSnapshot(snap)).toEqual({ price: 2.5, volume: 175000, changePct: 25 });
  expect(prevCloseFromSnapshot(snap)).toBe(2);
});

it("uses only a regular minute after the full close grace period, even on early closes", async () => {
  for (const date of [day, "2027-11-26"]) {
    const { close: end, firstAt: start } = session(date);
    const bars = vi.fn(async () => [
      { t: end, c: 90, h: 90 },
      { t: end - minute, c: 7, h: 8 },
      { t: end - 2 * minute, c: 6, h: 7 },
      { t: start, c: 50, h: 50 },
    ]);
    expect(await regularClose(date, end + 20 * minute, 8, bars)).toBe(8);
    expect(await regularClose(date, end + 20 * minute - 1, undefined, bars)).toBeUndefined();
    expect(bars).not.toHaveBeenCalled();
    expect(await regularClose(date, end + 20 * minute, undefined, bars)).toBe(7);
    expect(
      await regularClose(date, end + 20 * minute, 0, async () =>
        [...(await bars())].filter((b) => b.t === end || b.t === start),
      ),
    ).toBeUndefined();
  }
});

it("keeps the club on its fifth minute when the previous post ran late", () => {
  const args = {
    marketDay: true,
    close,
    alerts: [{ ticker: "QZZQ", at: firstAt }],
    sent: [{ kind: "company", at: firstAt + 5 * minute + 21000, ticker: "QZZQ" }],
    kinds: [{ kind: "high", perStock: true }],
  };
  expect(nextPostcard({ ...args, now: firstAt + 10 * minute + 1000 })?.kind).toBe("high");
});

it("falls back across pools, waits for a different list and stops after two slow cards", () => {
  const past = { kind: "cash", ticker: null, roster: ["QZZQ"], at: firstAt };
  const due = (symbols: string[], sent: Sent[]) =>
    nextPostcard({
      ...session(day),
      now: firstAt + 200 * minute,
      kinds: menu.filter((k) => k.kind === "cash"),
      alerts: symbols.map((ticker) => ({ ticker, at: firstAt })),
      sent,
    });
  expect(due(["QZZQ"], [past])).toBeNull();
  expect(due(["QXZX"], [past])?.kind).toBe("cash");
  expect(due(["QYYY"], [past, { ...past, at: firstAt + 90 * minute, roster: ["QXZX"] }])).toBeNull();
  expect(buildCard("stock-splits", [{ ...stocks[0], splits: [] }], close)).toBeNull();
  expect(
    buildCard(
      "gave-back",
      stocks.map((s) => ({ ...s, high: { price: 10, at: firstAt } })),
      close,
    ),
  ).toBeNull();
});

it("runs a jittered market day through both pools and the close", async () => {
  const symbols = [
    "QZZQ",
    "QXZX",
    "QYYQ",
    "XQZX",
    "ZXQZ",
    "ZZQX",
    "XXQZ",
    "ZXZX",
    "QQZX",
    "QQXZ",
    "XZQZ",
    "XZZX",
    "ZXQQ",
    "ZYQX",
    "ZYZX",
    "QQZY",
    "ZYZY",
    "YYQX",
    "XYQX",
    "YYZX",
  ];
  let elapsed = 0,
    now = firstAt;
  const history: {
    kind: Kind;
    ticker: string | null;
    created_at: string;
    roster: string[];
    rows: unknown[];
  }[] = [];
  const source = () =>
    symbols.slice(0, 7 + Math.floor(elapsed / 35)).map((ticker, i) => {
      const joined = firstAt + (i < 7 ? i - 10 : (i - 6) * 35 - 2) * minute;
      return {
        ticker,
        first_at: new Date(joined - minute).toISOString(),
        joined_at: new Date(joined).toISOString(),
        alerts: i + 1 + Math.floor(elapsed / 45),
        price: i === 0 ? 1 : 10,
        any_not_after_hours: true,
        inst_own_pct: 25 - i,
        country: i % 2 ? "Canada" : "France",
        float_shares: 1000000 - i * 10000,
        float_seen_at: new Date(firstAt - minute).toISOString(),
        cash_months_left: (i % 4) + 1,
      };
    });
  const db = {
    from: () => ({ select: () => ({ eq: () => ({ data: history }) }) }),
    rpc: (name: string, args: Record<string, unknown>) => {
      if (name === "short_seller_postcard_stocks") return { data: source() };
      const {
        p_kind: kind,
        p_ticker: ticker,
        p_roster: roster,
        p_data: data,
      } = args as { p_kind: Kind; p_ticker: string | null; p_roster: string[]; p_data: { rows: unknown[] } };
      const past = history.filter((x) => x.kind === kind);
      if (past.length) {
        expect(data.rows).not.toEqual(past.at(-1)!.rows);
        if (ticker) expect(past.some((x) => x.ticker === ticker)).toBe(false);
        else expect(now - Date.parse(past.at(-1)!.created_at)).toBeGreaterThanOrEqual(90 * minute);
        if (roster) {
          expect(past).toHaveLength(1);
          expect(past[0].roster).not.toEqual(roster);
        }
      }
      history.push({ kind, ticker, created_at: new Date(now).toISOString(), roster, rows: data.rows });
      return { data: { posted: true } };
    },
  } as unknown as SupabaseClient;
  vi.mocked(gainersSnapshots).mockImplementation(
    async (tickers) =>
      new Map(
        tickers.map((ticker) => {
          const i = symbols.indexOf(ticker);
          return [
            ticker,
            {
              quote: {
                price: i === 0 ? 0.75 + elapsed / 10000 : (i % 2 ? 12 : 7) + elapsed / 500,
                volume: 300000 + i * 10000 + elapsed * 2000,
                changePct: null,
              },
              prevClose: 10,
            },
          ];
        }),
      ),
  );
  vi.mocked(polygonGet).mockImplementation(async (path) => {
    if (path.includes("grouped")) return { results: symbols.map((T) => ({ T, c: 11, t: firstAt })) };
    if (path.includes("tickers/"))
      return {
        results: { ...stocks[0].company, total_employees: 100 + symbols.indexOf(path.split("/").at(-1)!) },
      };
    return {
      results: path.includes("2026-01-04")
        ? symbols
            .filter((_, i) => i % 2 === 0)
            .map((ticker) => ({ ticker, execution_date: "2026-10-05", split_from: 10, split_to: 1 }))
        : [],
    };
  });
  vi.mocked(polygonAggsAll).mockImplementation(async () =>
    [31, 1].map((n) => ({ t: firstAt + (elapsed - n) * minute, o: 10, h: 15, l: 6, c: 10, v: 1000 })),
  );
  const calls = () =>
    vi.mocked(polygonGet).mock.calls.length +
    vi.mocked(polygonAggsAll).mock.calls.length +
    vi.mocked(gainersSnapshots).mock.calls.length;
  for (; elapsed <= 510; elapsed++) {
    now = firstAt + elapsed * minute + ((elapsed * 17 + 23) % 29) * 1000;
    const before = calls();
    const posted = await runPostcards(db, new Date(now));
    expect(calls() - before).toBeLessThanOrEqual(30);
    expect(posted, "minute " + elapsed).toBe(elapsed === 485 || (elapsed < 480 && elapsed % 7 === 0));
  }
  expect(history).toHaveLength(70);
  expect(history[1].ticker).toBe(symbols[6]);
  expect(history.at(-1)?.kind).toBe("close");
  expect(new Set(history.map((x) => x.kind)).size).toBe(menu.length);
  for (const [i, card] of history.slice(0, -1).entries()) expect(Boolean(card.ticker)).toBe(i % 2 === 1);
});

it("bounds minute fallback calls on a large list and retries a missing close", async () => {
  const symbols = Array.from(
    { length: 60 },
    (_, i) => "QZ" + String.fromCharCode(65 + Math.floor(i / 26), 65 + (i % 26)),
  );
  const rpc = vi.fn(async (name: string, _args: unknown) => ({
    data:
      name === "short_seller_postcard_stocks"
        ? symbols.map((ticker) => ({
            ticker,
            price: 10,
            alerts: 1,
            any_not_after_hours: true,
            first_at: new Date(firstAt).toISOString(),
            joined_at: new Date(firstAt).toISOString(),
          }))
        : { posted: true },
  }));
  const db = {
    from: () => ({ select: () => ({ eq: () => ({ data: [] }) }) }),
    rpc,
  } as unknown as SupabaseClient;
  vi.mocked(gainersSnapshots).mockResolvedValue(new Map());
  vi.mocked(polygonGet).mockRejectedValue(new Error("late"));
  vi.mocked(polygonAggsAll).mockResolvedValue(
    [close - minute, close].map((t) => ({ t, c: t === close ? 90 : 8, o: 10, h: 90, l: 7, v: 50 })),
  );
  expect(await runPostcards(db, new Date(close + 19 * minute))).toBe(false);
  expect(polygonAggsAll).not.toHaveBeenCalled();
  expect(await runPostcards(db, new Date(close + 20 * minute))).toBe(true);
  expect(polygonAggsAll).toHaveBeenCalledTimes(28);
  expect(rpc).toHaveBeenLastCalledWith(
    "post_chat_short_seller_postcard",
    expect.objectContaining({
      p_kind: "close",
      p_body: expect.stringContaining("28 of 60 stocks\nHigher · 0\nLower · 28"),
    }),
  );
});

it("reads well with the figures the market really sends", () => {
  const company = {
    name: "Example Ltd Ordinary Shares",
    description: "Example makes small parts.",
    total_employees: 12,
    list_date: "2024-01-02",
  };
  const meet = (address: object) =>
    buildCard("stock-company", [{ ...stocks[0], company: { ...company, address } }], close)?.sub;
  expect(meet({ city: "RAMAT GAN", state: "L3" })).toBe("QZZQ · Ramat Gan");
  expect(meet({ city: "RENO,", state: "NV" })).toBe("QZZQ · Reno, NV");
  expect(buildCard("stock-company", [{ ...stocks[0], company }], close)?.sub).toBe("QZZQ");
  const move = buildCard("stock-move", [{ ...stocks[0], volume: 451631.445, float: 9e9 }], close)!;
  expect(move.rows.at(-1)).toEqual({ label: "Shares traded", value: "451,631" });
  expect(move.note).toBeUndefined();
  const cheap = buildCard("under-dollar", stocks.map((s) => ({ ...s, now: 0.5 })), close)!;
  expect([cheap.rows.length, cheap.note]).toEqual([5, "And 2 more."]);
});

it("remembers incomplete company records, so they never use up every run", async () => {
  const symbols = Array.from({ length: 25 }, (_, i) => "ZQ" + String.fromCharCode(65 + i));
  const posted: { p_kind: string; p_ticker: string }[] = [];
  const db = {
    from: () => ({
      select: () => ({
        eq: () => ({
          data: [
            { kind: "stock-move", ticker: "ZQA", created_at: new Date(firstAt).toISOString(), rows: [] },
            { kind: "score", ticker: null, created_at: new Date(firstAt + 7 * minute).toISOString(), rows: [] },
          ],
        }),
      }),
    }),
    rpc: async (name: string, args: { p_kind: string; p_ticker: string }) => {
      if (name !== "short_seller_postcard_stocks") posted.push(args);
      return {
        data:
          name === "short_seller_postcard_stocks"
            ? symbols.map((ticker, i) => ({
                ticker,
                price: 10,
                alerts: 1,
                any_not_after_hours: true,
                first_at: new Date(firstAt - minute).toISOString(),
                joined_at: new Date(firstAt - i * minute).toISOString(),
              }))
            : { posted: true },
      };
    },
  } as unknown as SupabaseClient;
  vi.mocked(gainersSnapshots).mockResolvedValue(new Map());
  vi.mocked(polygonAggsAll).mockResolvedValue([]);
  // Only the oldest stock has a full record.
  vi.mocked(polygonGet).mockImplementation(async (path) =>
    path.includes("tickers/") ? { results: path.endsWith("ZQY") ? stocks[0].company : { name: "Part" } } : { results: [] },
  );
  const reads = () => vi.mocked(polygonGet).mock.calls.filter(([path]) => path.includes("tickers/")).length;
  const counts: number[] = [];
  for (let run = 14; run < 17; run++) {
    const before = reads();
    await runPostcards(db, new Date(firstAt + run * minute));
    counts.push(reads() - before);
  }
  expect(counts).toEqual([10, 10, 5]);
  expect(posted.at(-1)).toMatchObject({ p_kind: "stock-company", p_ticker: "ZQY" });
});

it("keeps the early closing slot clear and skips unchanged group rows", async () => {
  const early = session("2027-11-26");
  expect(nextPostcard({ ...early, now: early.close - 89000, sent: [], kinds: menu })).toBeNull();
  expect(nextPostcard({ ...early, now: early.close - 90000, sent: [], kinds: menu })?.kind).toBe("score");
  const { db, rpc } = fixture("score");
  const sent = [
    {
      kind: "score",
      ticker: null,
      created_at: new Date(firstAt).toISOString(),
      rows: buildCard(
        "score",
        stocks.slice(0, 3).map((s) => ({ ...s, now: 9 })),
        close,
      )!.rows,
    },
    { kind: "gave-back", ticker: null, created_at: new Date(firstAt + 10 * minute).toISOString() },
    { kind: "stock-splits", ticker: "QZZQ", created_at: new Date(firstAt + 20 * minute).toISOString() },
  ];
  db.from = (() => ({ select: () => ({ eq: () => ({ data: sent }) }) })) as unknown as typeof db.from;
  vi.mocked(polygonGet).mockResolvedValue({ results: [] });
  expect(await runPostcards(db, new Date(firstAt + 100 * minute))).toBe(true);
  expect(rpc).toHaveBeenLastCalledWith(
    "post_chat_short_seller_postcard",
    expect.objectContaining({ p_kind: "average" }),
  );
});

it("reserves time for the last request and save inside the 120 second route", () => {
  const clock = vi.spyOn(Date, "now");
  try {
    clock.mockReturnValue(firstAt);
    const allow = marketBudget(firstAt);
    expect(allow(29)).toBe(true);
    expect(allow(2)).toBe(false);
    clock.mockReturnValue(firstAt + 80000);
    expect(allow()).toBe(false);
  } finally {
    clock.mockRestore();
  }
});

it("uses a single qualified stock when no group is possible and stops once exhausted", () => {
  const alerts = [{ ticker: "QZZQ", at: firstAt }];
  const kinds = menu.filter((k) => k.kind === "stock-move" || k.kind === "score");
  const skipped = [{ kind: "score", ticker: null }];
  const args = { ...session(day), now: firstAt + 30 * minute, alerts, kinds, skipped };
  expect(nextPostcard({ ...args, sent: [] })).toMatchObject({ kind: "stock-move", ticker: "QZZQ" });
  expect(nextPostcard({ ...args, sent: [{ kind: "stock-move", ticker: "QZZQ", at: firstAt }] })).toBeNull();
});
