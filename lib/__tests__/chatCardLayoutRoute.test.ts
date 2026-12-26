import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
const { auth, inbox, admin } = vi.hoisted(() => ({ auth: vi.fn(), inbox: vi.fn(), admin: vi.fn() }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: auth }));
vi.mock("@/lib/chatReads/inbox", () => ({ readInbox: inbox }));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: admin, requestOriginAllowed: () => true }));
import { GET, POST } from "@/app/api/chat/card-layout/route";

const dmId = "22222222-2222-4222-8222-222222222220";
const conversations = [
  { id: dmId, otherId: "friend", otherName: "Friend", status: "accepted", blockedByMe: false, unavailable: false },
];
// A ShortScout-only member: no LB room, but Social and Gainers.
const ssMember = { ok: true, user: { id: "acct-1" }, access: { longboard: false, shortscout: true, admin: false } };
const botNoGainers = { ok: true, user: { id: "bot" }, access: { longboard: false, shortscout: false, admin: false, botRooms: ["social"] } };

/**
 * A stand-in for chat_card_layouts. `widths` is the saved column widths; `noWidthsColumn` acts as the
 * database before the #470 migration, which refuses anything naming that column.
 */
function fakeDb(saved: unknown = null, { widths = null as unknown, noWidthsColumn = false } = {}) {
  const missing = { data: null, error: { code: "42703", message: "column chat_card_layouts.widths does not exist" } };
  const upsert = vi.fn(async (row: Record<string, unknown>) =>
    noWidthsColumn && "widths" in row ? missing : { error: null },
  );
  const selected: string[] = [];
  const query = {
    select: (columns: string) => {
      selected.push(columns);
      return {
        eq: () => ({
          eq: () => ({
            maybeSingle: async () =>
              noWidthsColumn && columns.includes("widths")
                ? missing
                : {
                    data: saved === null ? null : { slots: saved, ...(columns.includes("widths") ? { widths } : {}) },
                    error: null,
                  },
          }),
        }),
      };
    },
  };
  return { db: { from: vi.fn(() => ({ ...query, upsert })) }, upsert, selected };
}
/**
 * chat_card_layouts as a real one-row table, for the two-device checks: it keeps what is written,
 * refuses a second row for the account (the table's key), and an update changes the row only when
 * every filter matches it, as one step.
 */
function tableDb(start: Record<string, unknown> | null = null) {
  let row = start;
  const writes: string[] = [];
  const table = {
    select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }) }),
    upsert: async (values: Record<string, unknown>) => {
      writes.push("upsert");
      row = { ...row, ...values };
      return { error: null };
    },
    insert: async (values: Record<string, unknown>) => {
      writes.push("insert");
      if (row) return { error: { code: "23505", message: "duplicate key value violates unique constraint" } };
      row = { widths: null, ...values };
      return { error: null };
    },
    update: (values: Record<string, unknown>) => {
      const filters: Array<[string, unknown]> = [];
      const chain = {
        eq: (column: string, value: unknown) => {
          filters.push([column, value]);
          return chain;
        },
        select: async () => {
          writes.push("update");
          // Timestamps are compared as moments, as the database does, not as text.
          const same = (a: unknown, b: unknown, column: string) => (column === "updated_at" ? Date.parse(String(a)) === Date.parse(String(b)) : a === b);
          if (!row || !filters.every(([column, value]) => same(row![column], value, column))) return { data: [], error: null };
          row = { ...row, ...values };
          return { data: [{ updated_at: row.updated_at }], error: null };
        },
      };
      return chain;
    },
  };
  return { db: { from: () => table }, writes, row: () => row };
}
const post = (body: unknown) =>
  POST(new NextRequest("https://chat.test/api/chat/card-layout", { method: "POST", body: JSON.stringify(body) }));
const get = () => GET(new NextRequest("https://chat.test/api/chat/card-layout?view=six"));

describe("card layout route", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    inbox.mockImplementation(async () => Response.json({ conversations }));
  });
  it("rejects signed-out callers before reading anything", async () => {
    auth.mockResolvedValue({ ok: false, status: 401, error: "unauthorized" });
    expect((await get()).status).toBe(401);
    expect(inbox).not.toHaveBeenCalled();
  });
  it("saves only cards the member can reach, keyed by the signed-in account", async () => {
    auth.mockResolvedValue(ssMember);
    const { db, upsert } = fakeDb();
    admin.mockReturnValue(db);
    const response = await post({
      view: "six",
      layout: [
        { type: "room", source: "main" }, // LB room: not theirs
        { type: "room", source: "shortscout" },
        { type: "dm", source: dmId },
        { type: "dm", source: "33333333-3333-4333-8333-333333333333" }, // someone else's DM
        { type: "gainers-table", source: "" },
        { type: "chart", source: "AAPL" }, // not a type yet
      ],
    });
    expect(response.status).toBe(200);
    const expected = [null, { type: "room", source: "shortscout" }, { type: "dm", source: dmId }, null, { type: "gainers-table", source: "" }, null];
    expect((await response.json()).layout).toEqual(expected);
    expect(upsert.mock.calls[0][0]).toMatchObject({ account_id: "acct-1", view: "six", slots: expected });
  });
  it("card stacks: saves a spot's whole stack, checked card by card, and reads it back", async () => {
    auth.mockResolvedValue(ssMember);
    const { db, upsert } = fakeDb();
    admin.mockReturnValue(db);
    const ss = { type: "room", source: "shortscout" }, table = { type: "gainers-table", source: "" }, social = { type: "room", source: "social" };
    const response = await post({
      view: "six",
      layout: [
        // LB is not theirs: it leaves the stack, and the card that was showing still shows.
        { ...table, stack: [{ type: "room", source: "main" }, ss, table, social], at: 2 },
        // The same card as in the first spot's stack, and the same stack-less card twice: allowed.
        ss,
        ss,
        // Only one card of this stack is theirs: a plain card again.
        { type: "room", source: "main", stack: [{ type: "room", source: "main" }, social], at: 0 },
      ],
    });
    expect(response.status).toBe(200);
    const expected = [{ ...table, stack: [ss, table, social], at: 1 }, ss, ss, social, null, null];
    expect((await response.json()).layout).toEqual(expected);
    expect(upsert.mock.calls[0][0]).toMatchObject({ account_id: "acct-1", view: "six", slots: expected });
    // Read back as saved; and a row saved before stacks (plain cards) reads as it always did.
    admin.mockReturnValue(fakeDb(expected).db);
    expect((await (await get()).json()).layout).toEqual(expected);
    admin.mockReturnValue(fakeDb([ss, null, table]).db);
    expect((await (await get()).json()).layout).toEqual([ss, null, table, null, null, null]);
    // A stack that is not well formed is refused whole, before anything is read or saved.
    const bad = fakeDb();
    admin.mockReturnValue(bad.db);
    for (const layout of [[{ ...ss, stack: [ss, social], at: 5 }], [{ ...ss, stack: Array(9).fill(ss), at: 0 }], [{ ...ss, stack: [ss, { ...social, more: 1 }], at: 0 }]])
      expect((await post({ view: "six", layout })).status).toBe(400);
    expect(bad.upsert).not.toHaveBeenCalled();
  });
  it("#383: saves the News Feed card for Gainers members and empties it for everyone else", async () => {
    auth.mockResolvedValue(ssMember);
    admin.mockReturnValue(fakeDb().db);
    const ok = await post({ view: "six", layout: [{ type: "news", source: "" }] });
    expect((await ok.json()).layout[0]).toEqual({ type: "news", source: "" });
    auth.mockResolvedValue(botNoGainers);
    admin.mockReturnValue(fakeDb().db);
    const refused = await post({ view: "six", layout: [{ type: "news", source: "" }, { type: "room", source: "social" }] });
    expect((await refused.json()).layout.slice(0, 2)).toEqual([null, { type: "room", source: "social" }]);
  });
  it("does not give the Gainers Table to members without Gainers", async () => {
    auth.mockResolvedValue(botNoGainers);
    const { db, upsert } = fakeDb();
    admin.mockReturnValue(db);
    const response = await post({ view: "six", layout: [{ type: "gainers-table", source: "" }, { type: "room", source: "social" }] });
    expect((await response.json()).layout.slice(0, 2)).toEqual([null, { type: "room", source: "social" }]);
    // A bot account has no DMs: the inbox isn't read for it at all.
    expect(inbox).not.toHaveBeenCalled();
    expect(upsert).toHaveBeenCalledOnce();
  });
  it("saves nothing when the member's DMs can't be read", async () => {
    auth.mockResolvedValue(ssMember);
    inbox.mockResolvedValue(Response.json({ error: "inbox_unavailable" }, { status: 503 }));
    const { db, upsert } = fakeDb();
    admin.mockReturnValue(db);
    expect((await post({ view: "six", layout: [] })).status).toBe(503);
    expect(upsert).not.toHaveBeenCalled();
  });
  it("rejects malformed bodies and unknown views with 400", async () => {
    auth.mockResolvedValue(ssMember);
    admin.mockReturnValue(fakeDb().db);
    for (const body of [null, { view: "six", layout: "x" }, { view: "nine", layout: [] }, { view: "six", layout: Array(7).fill(null) }])
      expect((await post(body)).status).toBe(400);
  });
  it("re-checks a saved layout on every read", async () => {
    auth.mockResolvedValue({ ...ssMember, access: { longboard: false, shortscout: false, shortscoutMember: true, admin: false } });
    admin.mockReturnValue(fakeDb([{ type: "room", source: "shortscout" }, { type: "room", source: "social" }]).db);
    const body = await (await get()).json();
    expect(body.saved).toBe(true);
    expect(body.layout).toEqual([null, { type: "room", source: "social" }, null, null, null, null]);
  });
  it("says nothing is saved yet, and answers 503 when storage is down", async () => {
    auth.mockResolvedValue(ssMember);
    admin.mockReturnValue(fakeDb().db);
    expect(await (await get()).json()).toEqual({ layout: null, saved: false, widths: null, version: null });
    admin.mockReturnValue(null);
    expect((await get()).status).toBe(503);
  });

  describe("#470/#474 card widths", () => {
    const layout = [{ type: "room", source: "social" }];
    const third = 0.3333;
    it("saves each card's width (two rows of three) with the cards, for the signed-in account only", async () => {
      auth.mockResolvedValue(ssMember);
      const { db, upsert } = fakeDb();
      admin.mockReturnValue(db);
      const widths = [2, 1, 1, 1, 1, 1];
      const response = await post({ view: "six", layout, widths, account_id: "someone-else" });
      expect(response.status).toBe(200);
      const saved = [0.5, 0.25, 0.25, third, third, third];
      expect(await response.json()).toMatchObject({ saved: true, widths: saved, widthsSaved: true });
      expect(upsert).toHaveBeenCalledOnce();
      expect(upsert.mock.calls[0][0]).toMatchObject({ account_id: "acct-1", view: "six", widths: saved });
    });
    it("takes three column widths from a page still on the old version, as both rows", async () => {
      auth.mockResolvedValue(ssMember);
      const { db, upsert } = fakeDb();
      admin.mockReturnValue(db);
      const response = await post({ view: "six", layout, widths: [2, 1, 1] });
      expect((await response.json()).widths).toEqual([0.5, 0.25, 0.25, 0.5, 0.25, 0.25]);
      expect(upsert.mock.calls[0][0]).toHaveProperty("widths", [0.5, 0.25, 0.25, 0.5, 0.25, 0.25]);
    });
    it("saves Reset widths (and even widths) as none", async () => {
      auth.mockResolvedValue(ssMember);
      for (const widths of [null, [1, 1, 1], [1, 1, 1, 2, 2, 2]]) {
        const { db, upsert } = fakeDb();
        admin.mockReturnValue(db);
        expect((await (await post({ view: "six", layout, widths })).json()).widths).toBeNull();
        expect(upsert.mock.calls[0][0]).toHaveProperty("widths", null);
      }
    });
    it("leaves the widths alone when only the cards change", async () => {
      auth.mockResolvedValue(ssMember);
      const { db, upsert } = fakeDb();
      admin.mockReturnValue(db);
      expect(await (await post({ view: "six", layout })).json()).not.toHaveProperty("widths");
      expect(upsert.mock.calls[0][0]).not.toHaveProperty("widths");
    });
    it("rejects widths that aren't six (or three) numbers, and drops ones outside the limits", async () => {
      auth.mockResolvedValue(ssMember);
      admin.mockReturnValue(fakeDb().db);
      for (const widths of ["wide", [0.5, 0.5], [1, 1, 1, 1], [0.5, "0.25", 0.25], [1, 1, 1, 1, 1, "1"], { a: 1 }])
        expect((await post({ view: "six", layout, widths })).status).toBe(400);
      const { db, upsert } = fakeDb();
      admin.mockReturnValue(db);
      expect(
        (await (await post({ view: "six", layout, widths: [0.5, 0.25, 0.25, 0.98, 0.01, 0.01] })).json()).widths,
      ).toBeNull();
      expect(upsert.mock.calls[0][0]).toHaveProperty("widths", null);
    });
    it("returns the account's saved widths, re-checked; an old three-column save comes back as both rows", async () => {
      auth.mockResolvedValue(ssMember);
      const widths = [0.5, 0.25, 0.25, 0.2, 0.4, 0.4];
      admin.mockReturnValue(fakeDb(layout, { widths }).db);
      expect(await (await get()).json()).toMatchObject({ saved: true, widths });
      admin.mockReturnValue(fakeDb(layout, { widths: [0.5, 0.25, 0.25] }).db);
      expect((await (await get()).json()).widths).toEqual([0.5, 0.25, 0.25, 0.5, 0.25, 0.25]);
      admin.mockReturnValue(fakeDb(layout, { widths: ["x"] }).db);
      expect((await (await get()).json()).widths).toBeNull();
    });
    it("before the migration: reads leave widths out, saves keep the cards and say the widths weren't saved", async () => {
      auth.mockResolvedValue(ssMember);
      const before = fakeDb(layout, { noWidthsColumn: true });
      admin.mockReturnValue(before.db);
      const body = await (await get()).json();
      expect(body).toMatchObject({ saved: true });
      expect(body).not.toHaveProperty("widths");
      expect(before.selected).toEqual(["slots,widths,updated_at", "slots,updated_at"]);
      const response = await post({ view: "six", layout, widths: [0.5, 0.25, 0.25] });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ saved: true, widthsSaved: false });
      expect(before.upsert).toHaveBeenCalledTimes(2);
      expect(before.upsert.mock.calls[1][0]).not.toHaveProperty("widths");
    });
  });

  describe("card stacks: the member's two devices", () => {
    const ss = { type: "room", source: "shortscout" }, social = { type: "room", source: "social" }, table = { type: "gainers-table", source: "" };
    const six = (...cards: unknown[]) => [...cards, ...Array(6 - cards.length).fill(null)];
    beforeEach(() => auth.mockResolvedValue(ssMember));

    it("says which save each answer is, and saves over the row that was read", async () => {
      const store = tableDb({ account_id: "acct-1", view: "six", slots: six(ss), widths: null, updated_at: "2026-12-26T10:00:00.123456+00:00" });
      admin.mockReturnValue(store.db);
      const read = await (await get()).json();
      expect(read.version).toBe("2026-12-26T10:00:00.123456+00:00");
      const saved = await post({ view: "six", layout: six(ss, social), base: read.version });
      expect(saved.status).toBe(200);
      const body = await saved.json();
      expect(body.layout).toEqual(six(ss, social));
      expect(body.version).toBe(store.row()!.updated_at);
      expect(body.version).not.toBe(read.version);
      // The next save follows on from that one.
      expect((await post({ view: "six", layout: six(ss, social, table), base: body.version })).status).toBe(200);
      expect(store.row()!.slots).toEqual(six(ss, social, table));
      expect(store.writes).toEqual(["update", "update"]);
    });

    it("refuses a save from a page that has not seen the other device's cards, writes nothing, and hands back the cards as they are now", async () => {
      const store = tableDb({ account_id: "acct-1", view: "six", slots: six(ss), widths: [0.5, 0.25, 0.25, 0.5, 0.25, 0.25], updated_at: "2026-12-26T10:00:00.000Z" });
      admin.mockReturnValue(store.db);
      const stale = (await (await get()).json()).version;
      // The other device adds a stack of two to the second spot.
      const stacked = { ...table, stack: [social, table], at: 1 };
      expect((await post({ view: "six", layout: six(ss, stacked), base: stale })).status).toBe(200);
      const theirs = store.row()!;
      // This page, still on what it read, removes its first card: the whole layout it knows about.
      const clash = await post({ view: "six", layout: six(null), base: stale });
      expect(clash.status).toBe(409);
      const body = await clash.json();
      expect(body).toMatchObject({ error: "layout_changed", saved: true, layout: six(ss, stacked), version: theirs.updated_at, widths: [0.5, 0.25, 0.25, 0.5, 0.25, 0.25] });
      expect(store.row()).toEqual(theirs);
      // Done again on top of what came back, it saves, and the other device's stack is still there.
      expect((await post({ view: "six", layout: six(null, stacked), base: body.version })).status).toBe(200);
      expect(store.row()!.slots).toEqual(six(null, stacked));
    });

    it("refuses a stale save of card widths the same way", async () => {
      const store = tableDb({ account_id: "acct-1", view: "six", slots: six(ss, social), widths: null, updated_at: "2026-12-26T10:00:00.000Z" });
      admin.mockReturnValue(store.db);
      const clash = await post({ view: "six", layout: six(ss), widths: [2, 1, 1, 1, 1, 1], base: "2026-12-26T09:00:00.000Z" });
      expect(clash.status).toBe(409);
      expect(store.row()).toMatchObject({ slots: six(ss, social), widths: null });
    });

    it("a first save expects no row: two devices starting at once cannot both win", async () => {
      const store = tableDb();
      admin.mockReturnValue(store.db);
      expect((await (await get()).json()).version).toBeNull();
      const first = await post({ view: "six", layout: six(ss), base: null });
      expect(first.status).toBe(200);
      const second = await post({ view: "six", layout: six(social), base: null });
      expect(second.status).toBe(409);
      expect((await second.json()).layout).toEqual(six(ss));
      expect(store.row()!.slots).toEqual(six(ss));
      expect(store.writes).toEqual(["insert", "insert"]);
    });

    it("the row was deleted meanwhile: a save over it is refused, and the answer says there is none", async () => {
      const store = tableDb();
      admin.mockReturnValue(store.db);
      const clash = await post({ view: "six", layout: six(ss), base: "2026-12-26T10:00:00.000Z" });
      expect(clash.status).toBe(409);
      expect(await clash.json()).toMatchObject({ saved: false, layout: null, version: null });
    });

    it("a page from before this (no base) saves as it always did", async () => {
      const store = tableDb({ account_id: "acct-1", view: "six", slots: six(ss, social), widths: null, updated_at: "2026-12-26T10:00:00.000Z" });
      admin.mockReturnValue(store.db);
      expect((await post({ view: "six", layout: six(table) })).status).toBe(200);
      expect(store.writes).toEqual(["upsert"]);
      expect(store.row()!.slots).toEqual(six(table));
    });

    it("refuses a base that is not a time", async () => {
      const store = tableDb();
      admin.mockReturnValue(store.db);
      for (const base of ["", "yesterday", 5, {}, "x".repeat(80)]) expect((await post({ view: "six", layout: six(ss), base })).status).toBe(400);
      expect(store.writes).toEqual([]);
    });
  });
});
