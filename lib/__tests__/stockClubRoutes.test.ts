// #386 Booker Stock Club routes: the cron's CRON_SECRET, the card route's room check, the admin
// route's admin check, and the lookup route listing the club's extra tickers. No real service.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { ChatAuthResult } from "@/lib/chatAuth";

const server = vi.hoisted(() => ({
  inClubWindow: vi.fn(() => true),
  runStockClubTick: vi.fn(async () => ({ status: "posted", day: "2026-11-06", top: "AAAA" })),
  readFacts: vi.fn(async () => new Map([["AAAA", { ticker: "AAAA", country: "China", inst_own_pct: "7.5" }]])),
  readDayState: vi.fn(async () => ({ locked: false, candidates: [{ ticker: "AAAA" }], candidatesAt: null, picks: [], posted: [] })),
  postAdminPick: vi.fn(async () => ({ posted: true, messageId: "m1" })),
  resumeAutomatic: vi.fn(async () => ({ day: "2026-11-06", locked: false })),
  clubLookupNeeds: vi.fn(async () => ({ needs: [{ ticker: "CLUB", fields: ["country", "cash", "instOwn"] }], borrow: [{ ticker: "CLUB" }] })),
}));
vi.mock("@/lib/stockClubServer", () => server);
const publish = vi.fn();
vi.mock("@/lib/chatRealtimePublish", () => ({ publishRoomEventAfterResponse: (...a: unknown[]) => publish(...a) }));
const kickPush = vi.fn();
vi.mock("@/lib/chatPush", () => ({ kickChatPushAfterResponse: (...a: unknown[]) => kickPush(...a) }));
const MESSAGE = "abcdef00-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
const pickRow = { message_id: MESSAGE, data: { ticker: "AAAA", day: "2026-11-06", country: null, instOwnPct: null, borrow: null, levels: [], chart: null, source: "auto" } };
const rpc = vi.fn(async (name: string) => (name === "chat_gainers_table" ? { data: [], error: null } : { data: [], error: null }));
const mailId = "00000000-0000-4000-8000-000000000003";
const mail = { kind: "update", stamp: "QZZQ", rows: [{label: "Price now", value: "$2.00"}] };
const pickReads = vi.fn();
const db = {
  rpc,
  from: (table: string) => ({ select: () => ({ in: async (_column: string, ids: string[]) => table === "chat_club_postcards" ? { data: ids.includes(mailId) ? [{message_id:mailId,data:mail}] : [], error:null } : (pickReads(ids), { data: ids.includes(MESSAGE) ? [pickRow] : [], error: null }) }) }),
};
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: () => db, requestOriginAllowed: () => true }));
let auth: ChatAuthResult = { ok: false, status: 401, error: "unauthenticated" };
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: async () => auth }));

const person = (access: Record<string, unknown>, role: "user" | "admin" = "user", extra: Record<string, unknown> = {}) =>
  ({ ok: true, user: { id: "u1", role }, access: { longboard: false, shortscout: false, admin: role === "admin", ...access }, ...extra }) as unknown as ChatAuthResult;
beforeEach(async () => {
  vi.clearAllMocks();
  (await import("@/lib/stockClubCards")).forgetClubCardsForTests();
  process.env.CRON_SECRET = "c".repeat(40);
  process.env.CHAT_GAINERS_LOOKUP_TOKEN = "l".repeat(40);
});
afterEach(() => {
  delete process.env.CRON_SECRET;
  delete process.env.CHAT_GAINERS_LOOKUP_TOKEN;
});

describe("/api/cron/stock-club", () => {
  const call = async (header?: string) => {
    const { GET } = await import("@/app/api/cron/stock-club/route");
    return GET(new NextRequest("http://x/api/cron/stock-club", { headers: header ? { authorization: header } : {} }));
  };
  it("needs CRON_SECRET, like the morning report tick", async () => {
    delete process.env.CRON_SECRET;
    expect((await call(`Bearer ${"c".repeat(40)}`)).status).toBe(500);
    process.env.CRON_SECRET = "c".repeat(40);
    expect((await call()).status).toBe(401);
    expect((await call("Bearer wrong")).status).toBe(401);
    expect(server.runStockClubTick).not.toHaveBeenCalled();
  });
  it("runs, and tells open rooms when it posted", async () => {
    const response = await call(`Bearer ${"c".repeat(40)}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "posted", top: "AAAA" });
    expect(publish).toHaveBeenCalledWith("club", { kind: "changed", topics: ["history"] });
    expect(kickPush).toHaveBeenCalledTimes(1);
  });
  it("does nothing outside market hours", async () => {
    server.inClubWindow.mockReturnValueOnce(false);
    expect(await (await call(`Bearer ${"c".repeat(40)}`)).json()).toMatchObject({ status: "skipped" });
    expect(server.runStockClubTick).not.toHaveBeenCalled();
    expect(kickPush).not.toHaveBeenCalled();
  });
  it("a failure names no detail", async () => {
    server.runStockClubTick.mockRejectedValueOnce(new Error("Polygon /v2/snapshot returned 500: secret stuff"));
    const response = await call(`Bearer ${"c".repeat(40)}`);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ status: "failed", error: "scan_failed" });
  });
});

describe("/api/chat/club/pick", () => {
  const call = async (message = MESSAGE) => {
    const { GET } = await import("@/app/api/chat/club/pick/route");
    return GET(new NextRequest(`http://x/api/chat/club/pick?message=${message}`));
  };
  it("signed out and members without the room are refused", async () => {
    auth = { ok: false, status: 401, error: "unauthenticated" };
    expect((await call()).status).toBe(401);
    auth = person({});
    expect((await call()).status).toBe(403);
  });
  it("a Gainers member gets the card with fresh facts", async () => {
    auth = person({ longboard: true });
    expect((await call("nope")).status).toBe(400);
    const body = await (await call()).json();
    expect(body.pick).toMatchObject({ ticker: "AAAA", country: "China", instOwnPct: 7.5 });
    expect((await call(OTHER)).status).toBe(404);
  });
  it("an id in capitals finds the same card", async () => {
    auth = person({ longboard: true });
    const response = await call(MESSAGE.toUpperCase());
    expect(response.status).toBe(200);
    expect((await response.json()).pick).toMatchObject({ ticker: "AAAA" });
    expect(pickReads).toHaveBeenLastCalledWith([MESSAGE]);
    const { GET } = await import("@/app/api/chat/club/pick/route");
    const both = await GET(new NextRequest(`http://x/api/chat/club/pick?messages=${MESSAGE.toUpperCase()},${MESSAGE}`));
    expect(Object.keys((await both.json()).picks)).toEqual([MESSAGE]);
  });
  const many = async (list: string) => {
    const { GET } = await import("@/app/api/chat/club/pick/route");
    return GET(new NextRequest(`http://x/api/chat/club/pick?messages=${list}`));
  };
  it("keeps saved postcards separate from live picks behind the same gate", async () => {
    auth = person({ longboard: true });
    const response = await (await many([MESSAGE, mailId].join(","))).json();
    expect(response.postcards).toEqual({ [mailId]: mail });
    expect(Object.keys(response.picks)).toEqual([MESSAGE]);
    expect(await (await call(mailId)).json()).toEqual({ postcard: mail });
    auth = person({});
    expect((await many(mailId)).status).toBe(403);
  });
  it("every card on the page in one request, the same card as asked for alone", async () => {
    auth = person({ longboard: true });
    const alone = (await (await call()).json()).pick;
    const response = await many(`${MESSAGE},${OTHER}`);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ picks: { [MESSAGE]: alone } });
    expect((await many("")).status).toBe(400);
    expect((await many(`${MESSAGE},nope`)).status).toBe(400);
    const tooMany = Array.from({ length: 31 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`).join(",");
    expect((await many(tooMany)).status).toBe(400);
  });
  it("a card another member just read is still refused to someone without the room", async () => {
    auth = person({ longboard: true });
    expect((await many(MESSAGE)).status).toBe(200);
    pickReads.mockClear();
    server.readFacts.mockClear();
    for (const refused of [{ ok: false, status: 401, error: "unauthenticated" } as ChatAuthResult, person({})]) {
      auth = refused;
      for (const response of [await call(), await many(MESSAGE)]) {
        expect(response.status).toBe(refused.ok ? 403 : 401);
        expect(Object.keys(await response.json())).toEqual(["error"]);
      }
    }
    expect(pickReads).not.toHaveBeenCalled();
    expect(server.readFacts).not.toHaveBeenCalled();
  });
});

describe("/api/chat/club/admin", () => {
  const post = async (body: unknown) => {
    const { POST } = await import("@/app/api/chat/club/admin/route");
    return POST(new NextRequest("http://x/api/chat/club/admin", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
  };
  it("only admins, and never an API token", async () => {
    auth = person({ longboard: true });
    expect((await post({ ticker: "AAAA" })).status).toBe(403);
    auth = person({ longboard: true }, "admin", { apiToken: true });
    expect((await post({ ticker: "AAAA" })).status).toBe(403);
    const { GET } = await import("@/app/api/chat/club/admin/route");
    auth = person({ longboard: true });
    expect((await GET(new NextRequest("http://x/api/chat/club/admin"))).status).toBe(403);
    expect(server.postAdminPick).not.toHaveBeenCalled();
  });
  it("an admin sets the pick, or turns automatic picks back on", async () => {
    auth = person({ longboard: true }, "admin");
    expect((await post({ ticker: "bad ticker" })).status).toBe(400);
    const response = await post({ ticker: " aaaa " });
    expect(await response.json()).toEqual({ posted: true, ticker: "AAAA", messageId: "m1" });
    expect(server.postAdminPick).toHaveBeenCalledWith(db, "AAAA");
    expect(publish).toHaveBeenCalledWith("club", { kind: "changed", topics: ["history"] });
    expect(kickPush).toHaveBeenCalledTimes(1);
    expect(await (await post({ action: "resume" })).json()).toEqual({ day: "2026-11-06", locked: false });
    expect(kickPush).toHaveBeenCalledTimes(1);
  });
});

describe("/api/chat/gainers/facts also lists the club's tickers", () => {
  it("after Gainers' own", async () => {
    const { GET } = await import("@/app/api/chat/gainers/facts/route");
    const body = await (await GET(new NextRequest("http://x/api/chat/gainers/facts", { headers: { authorization: `Bearer ${"l".repeat(40)}` } }))).json();
    expect(body.needs).toEqual([{ ticker: "CLUB", fields: ["country", "cash", "instOwn"] }]);
    expect(body.borrow).toEqual([{ ticker: "CLUB" }]);
    expect(server.clubLookupNeeds).toHaveBeenCalledWith(db, expect.any(String), new Set(), expect.anything(), expect.any(Number), false);
  });
});
