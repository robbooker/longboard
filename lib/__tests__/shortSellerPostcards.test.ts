import { afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { GET } from "@/app/api/cron/short-seller-postcards/route";
import { GET as readCards } from "@/app/api/chat/short-seller-postcards/route";
import { requireChatUser } from "@/lib/chatAuth";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { gainersSnapshots } from "@/lib/marketQuotes";
import { polygonGet } from "@/lib/polygon/client";
import { postcardBody } from "@/lib/postcards/card";
import { nextPostcard, type Sent } from "@/lib/postcards/schedule";
import { buildCard, menu, type Kind, type Stock } from "@/lib/shortSellerPostcards/cards";
import { session, runPostcards } from "@/lib/shortSellerPostcards/server";
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: vi.fn() }));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: vi.fn() }));
vi.mock("@/lib/chatRealtimePublish", () => ({ publishRoomEventAfterResponse: vi.fn() }));
vi.mock("@/lib/marketQuotes", () => ({ gainersSnapshots: vi.fn() }));
vi.mock("@/lib/polygon/client", async (original) => ({ ...(await original<object>()), polygonGet: vi.fn() }));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});
const day = "2027-01-04";
const { firstAt, close } = session(day);
const minute = 60000;
it("starts at 9:45 Eastern, rotates every half hour, reserves the closing gap and respects holidays", () => {
  const due = (now: number, sent: Sent[] = [], date = day) =>
    nextPostcard<Kind>({ ...session(date), now, sent, kinds: menu });
  expect(firstAt).toBe(Date.parse(day + "T14:45Z"));
  expect(session("2027-06-01").firstAt).toBe(Date.parse("2027-06-01T13:45Z"));
  expect(due(firstAt - 1)).toBeNull();
  const sent: Sent[] = [];
  for (let i = 0; i < 12; i++) {
    const at = firstAt + i * 30 * minute;
    expect(due(at - 1, sent)).toBeNull();
    const next = due(at, sent)!;
    expect(next.kind).toBe(menu[i % 10].kind);
    sent.push({ ...next, at });
  }
  expect(due(close - 15 * minute, sent)).toBeNull();
  expect(due(close + 5 * minute - 1, sent)).toBeNull();
  expect(due(close + 5 * minute, sent)?.kind).toBe("close");
  expect(due(close + 40 * minute, [{ kind: "close", ticker: null, at: close + 5 * minute }])).toBeNull();
  const early = "2027-11-26";
  expect(due(Date.parse(early + "T18:05Z"), [], early)?.kind).toBe("close");
  expect(due(Date.parse(early + "T18:04Z"), [], early)).toBeNull();
  for (const date of ["2027-01-01", "2027-01-02"]) expect(due(session(date).firstAt, [], date)).toBeNull();
  const history = [
    { kind: "score", ticker: null, at: firstAt },
    { kind: "below-yesterday", ticker: null, at: firstAt + 60 * minute },
  ];
  expect(due(firstAt + 119 * minute, history)?.kind).toBe("top");
  expect(due(firstAt + 120 * minute, history)?.kind).toBe("score");
});
const stocks: Stock[] = ["QZZQ", "QXZX", "QYYQ", "XQZX", "ZXQZ", "ZZQX", "XXQZ"].map((ticker, i) => ({
  ticker,
  price: 10,
  now: [15, 14, 13, 9, 8, 6, 10][i],
  close: [9, 10, 13, 8, 11, 14, 12][i],
  previous: 10,
  alerts: i + 1,
  country: i < 4 ? "Canada" : "France",
  months: i,
  float: (i + 1) * 1000000,
  checked: day,
  splits: [],
  volume: 6000000,
}));
const expected: Record<Kind, string[]> = {
  score: ["Higher · 3", "Lower · 3", "Unchanged · 1"],
  top: ["QZZQ · $10.00 to $15.00 · +50.0%\nQXZX · $10.00 to $14.00 · +40.0%\nQYYQ · $10.00 to $13.00 · +30.0%"],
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
    const card = buildCard(kind, stocks, close)!;
    const body = postcardBody(card);
    for (const part of expected[kind]) expect(body).toContain(part);
    expect(body).not.toMatch(/[!—@]|NaN|Polygon/);
    expect(buildCard(kind, stocks.slice(0, 2), close)).toBeNull();
    if (kind === "cash") expect(card.rows).toHaveLength(2);
    if (kind === "small-floats") expect(card.rows).toHaveLength(5);
  });
it("excludes unknown and same-day split counts and reports partial coverage", () => {
  const partial = [
    ...stocks.slice(0, 3),
    { ...stocks[3], splits: [{ execution_date: day }] },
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
  const items = stocks
    .slice(0, 4)
    .map((s, i) => ({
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
      select: () => ({ eq: () => ({ data: [{ kind, created_at: new Date(firstAt).toISOString() }] }) }),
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
