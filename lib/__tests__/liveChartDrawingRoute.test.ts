import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { auth, admin, origin } = vi.hoisted(() => ({ auth: vi.fn(), admin: vi.fn(), origin: vi.fn() }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: auth }));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: admin, requestOriginAllowed: origin }));
import { GET, POST } from "@/app/api/chat/live-chart/drawings/route";

const me = "acct-1", url = "https://chat.test/api/chat/live-chart/drawings";
const get = (symbols = "dfli,SPY") => GET(new NextRequest(url + "?symbols=" + symbols));
const post = (changes: unknown, owner = me) => POST(new NextRequest(url, { method: "POST", body: JSON.stringify({ me: owner, changes }) }));
const id = crypto.randomUUID(), note = { id, kind: "text", x: 1, y: 2, w: 90, text: "Test" };
const add = { symbol: "dfli", id, drawing: note }, drop = { symbol: "DFLI", id, drawing: null };
const member = { ok: true, user: { id: me }, access: { member: ["bsc-inner-circle"] } };
function database(data: unknown[] = [], error = false) {
  const query = {
    data, error,
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), in: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(),
    upsert: vi.fn().mockReturnThis(), delete: vi.fn().mockReturnThis(),
  };
  admin.mockReturnValue({ from: vi.fn().mockReturnValue(query) });
  return query;
}

describe("live chart drawing route", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    auth.mockResolvedValue(member);
    origin.mockReturnValue(true);
  });

  it("reads only the signed-in member's stocks, oldest first, including empty lists", async () => {
    const db = database([{ symbol: "DFLI", drawing: note }]);
    const answer = await get();
    expect(answer.headers.get("cache-control")).toContain("no-store");
    expect(await answer.json()).toEqual({ me, drawings: { DFLI: [note], SPY: [] } });
    expect(db.eq).toHaveBeenCalledWith("account_id", me);
    expect(db.in).toHaveBeenCalledWith("symbol", ["DFLI", "SPY"]);
    expect(db.order.mock.calls).toEqual([["created_at"], ["id"]]);
  });

  it("scopes deletes and replaces one row without changing its creation time", async () => {
    const db = database(), gone = crypto.randomUUID();
    expect(await (await post([add, { ...drop, id: gone }])).json()).toEqual({ me });
    expect(db.upsert.mock.calls[0][0]).toEqual([{ account_id: me, symbol: "DFLI", id, drawing: note }]);
    expect(db.eq.mock.calls).toEqual([["account_id", me], ["symbol", "DFLI"], ["account_id", me], ["symbol", "DFLI"]]);
    expect(db.in).toHaveBeenCalledWith("id", [gone]);
  });

  it("checks the final count before writing, allowing edits or replacements at capacity", async () => {
    const rows = Array.from({ length: 500 }, () => ({ id: crypto.randomUUID() }));
    const db = database(rows);
    const answer = await post([add]);
    expect([answer.status, await answer.json()]).toEqual([409, { me, error: "full" }]);
    expect(db.upsert).not.toHaveBeenCalled();
    expect((await post([add, { ...drop, id: rows[0].id }])).status).toBe(200);
    expect((await post([{ ...add, id: rows[0].id, drawing: { ...note, id: rows[0].id } }])).status).toBe(200);
  });

  it("refuses other accounts, origins, and people without chart access", async () => {
    const answer = await post([add], "acct-2");
    expect([answer.status, await answer.json()]).toEqual([409, { me, error: "another_account" }]);
    for (const who of [{ ok: false }, { ...member, access: {} }, { ...member, apiToken: true }, { ...member, agent: {} }]) {
      auth.mockResolvedValue(who);
      expect([(await get()).status, (await post([add])).status]).toEqual([404, 404]);
    }
    auth.mockResolvedValue({ ok: false, status: 503 });
    expect([(await get()).status, (await post([add])).status]).toEqual([503, 503]);
    origin.mockReturnValue(false);
    expect((await post([add])).status).toBe(403);
    expect(admin).not.toHaveBeenCalled();
  });

  it("rejects invalid requests before any write", async () => {
    for (const symbols of ["", "A,B,C", "1"]) expect((await get(symbols)).status).toBe(400);
    for (const changes of [null, [null], Array(101).fill(add), [{ ...drop, id: "bad" }], [{ ...add, id: crypto.randomUUID() }],
      [{ ...add, symbol: "!" }], [{ ...add, extra: "x".repeat(410000) }], ...[{ x: -1 }, { y: null }, { of: { h: 0, w: 1 } }, { text: "a".repeat(501) }, { kind: "level" }].map((bad) => [add, { ...add, drawing: { ...note, ...bad } }])]) {
      expect((await post(changes)).status).toBe(400);
    }
    expect(admin).not.toHaveBeenCalled();
  });

  it("reports a failed read or second write so the device can retry", async () => {
    database([], true);
    expect([(await get()).status, (await post([add])).status]).toEqual([503, 503]);
    const db = database();
    db.in.mockReturnValue({ error: true });
    const answer = await post([add, { ...drop, id: crypto.randomUUID() }]);
    expect(db.upsert).toHaveBeenCalled();
    expect([answer.status, await answer.json()]).toEqual([503, { error: "unavailable", me }]);
  });
});
