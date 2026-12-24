// The Booker Stock Club card's shared reads (lib/stockClubCards.ts) and the page's one-request
// loader (lib/stockClubCardLoader.ts). No real service.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ClubPick } from "@/lib/stockClub";

const server = vi.hoisted(() => ({ readFacts: vi.fn() }));
vi.mock("@/lib/stockClubServer", () => server);
import { CARD_FRESH_SHARE_MS, CARD_PICK_KEEP_MS, forgetClubCardsForTests, readClubCards, sharedReads } from "@/lib/stockClubCards";
import { forgetClubPicksForTests, loadClubPick } from "@/lib/stockClubCardLoader";

const found = (keys: string[], tag = "") => new Map(keys.map((key) => [key, `${key}${tag}`]));

describe("sharedReads", () => {
  it("reuses a value until it is too old, then reads again", async () => {
    const shared = sharedReads<string>(1000);
    const load = vi.fn(async (keys: string[]) => found(keys, `@${load.mock.calls.length}`));
    expect(await shared.read(["a"], load, 0)).toEqual(new Map([["a", "a@1"]]));
    expect(await shared.read(["a"], load, 999)).toEqual(new Map([["a", "a@1"]]));
    expect(load).toHaveBeenCalledTimes(1);
    expect(await shared.read(["a"], load, 1000)).toEqual(new Map([["a", "a@2"]]));
    expect(load).toHaveBeenCalledTimes(2);
  });
  it("reads only the keys it doesn't have, in one call", async () => {
    const shared = sharedReads<string>(1000);
    const load = vi.fn(async (keys: string[]) => found(keys));
    await shared.read(["a"], load, 0);
    expect([...(await shared.read(["a", "b", "c", "b"], load, 1)).keys()].sort()).toEqual(["a", "b", "c"]);
    expect(load.mock.calls).toEqual([[["a"]], [["b", "c"]]]);
  });
  it("a burst is one read: keys being read are waited for", async () => {
    const shared = sharedReads<string>(1000);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const load = vi.fn(async (keys: string[]) => (await gate, found(keys)));
    const burst = [shared.read(["a", "b"], load, 0), shared.read(["a"], load, 0), shared.read(["b", "c"], load, 0)];
    await Promise.resolve();
    await Promise.resolve();
    release();
    const [first, second, third] = await Promise.all(burst);
    expect(load.mock.calls).toEqual([[["a", "b"]], [["c"]]]);
    expect([first.get("a"), second.get("a"), third.get("b"), third.get("c")]).toEqual(["a", "a", "b", "c"]);
  });
  it("a failed read fails for everyone waiting and is not kept", async () => {
    const shared = sharedReads<string>(1000);
    const load = vi.fn(async (keys: string[]) => found(keys));
    load.mockRejectedValueOnce(new Error("down"));
    const burst = [shared.read(["a"], load, 0), shared.read(["a"], load, 0)];
    await expect(burst[0]).rejects.toThrow("down");
    await expect(burst[1]).rejects.toThrow("down");
    expect(await shared.read(["a"], load, 1)).toEqual(new Map([["a", "a"]]));
    expect(load).toHaveBeenCalledTimes(2);
  });
  it("a key that wasn't found is left out and read again next time", async () => {
    const shared = sharedReads<string>(1000);
    const load = vi.fn(async (keys: string[]) => found(keys.filter((key) => key !== "gone" || load.mock.calls.length > 1)));
    expect(await shared.read(["a", "gone"], load, 0)).toEqual(new Map([["a", "a"]]));
    expect(await shared.read(["a", "gone"], load, 1)).toEqual(new Map([["a", "a"], ["gone", "gone"]]));
    expect(load.mock.calls[1]).toEqual([["gone"]]);
  });
  it("keeps at most `max` values, dropping the oldest", async () => {
    const shared = sharedReads<string>(1000, 2);
    const load = vi.fn(async (keys: string[]) => found(keys));
    await shared.read(["a"], load, 0);
    await shared.read(["b"], load, 0);
    await shared.read(["c"], load, 0);
    await shared.read(["b", "c"], load, 1);
    expect(load).toHaveBeenCalledTimes(3);
    await shared.read(["a"], load, 1);
    expect(load).toHaveBeenCalledTimes(4);
  });
});

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const pick = (ticker: string, day: string): ClubPick => ({ ticker, name: "", day, at: `${day}T14:00:00Z`, source: "auto", price: 2, changePct: 50, volume: 1, marketCap: null, country: "Saved", instOwnPct: 1, borrow: null, levels: [], chart: null });
const rows: Record<string, ClubPick> = { [ID(1)]: pick("AAAA", "2026-11-06"), [ID(2)]: pick("BBBB", "2026-11-06"), [ID(3)]: pick("CCCC", "2026-11-05") };
function fakeDb() {
  const calls = { picks: [] as string[][], borrow: [] as string[] };
  const state = { picksDown: false, borrowDown: false, price: 0.04 };
  const db = {
    from: () => ({
      select: () => ({
        in: async (_column: string, ids: string[]) => {
          calls.picks.push(ids);
          return state.picksDown ? { data: null, error: { message: "down" } } : { data: ids.filter((id) => rows[id]).map((id) => ({ message_id: id, data: rows[id] })), error: null };
        },
      }),
    }),
    rpc: async (_name: string, args: { p_day: string }) => {
      calls.borrow.push(args.p_day);
      if (state.borrowDown) return { data: null, error: { message: "down" } };
      return { data: args.p_day === "2026-11-06" ? [{ ticker: "AAAA", status: "offered", etb: false, price_per_share: state.price, locate_type: "Locate", checked_at: "2026-11-06T14:05:00Z", attempted_at: "2026-11-06T14:05:00Z" }] : [], error: null };
    },
  };
  return { db: db as unknown as SupabaseClient, calls, state };
}

describe("readClubCards", () => {
  beforeEach(() => {
    forgetClubCardsForTests();
    server.readFacts.mockReset();
    server.readFacts.mockImplementation(async (_db: unknown, tickers: string[]) => new Map(tickers.filter((t) => t !== "CCCC").map((t) => [t, { ticker: t, country: `${t} land`, inst_own_pct: t === "AAAA" ? "7.5" : null }])));
  });
  it("every card in three reads: the picks, then the facts and each day's borrow together", async () => {
    const { db, calls } = fakeDb();
    const cards = await readClubCards(db, [ID(1), ID(2), ID(3), ID(9)], undefined, 0);
    expect([...cards.keys()]).toEqual([ID(1), ID(2), ID(3)]);
    expect(cards.get(ID(1))).toMatchObject({ ticker: "AAAA", country: "AAAA land", instOwnPct: 7.5, borrow: { status: "offered", pricePerShare: 0.04 } });
    expect(cards.get(ID(2))).toMatchObject({ country: "BBBB land", instOwnPct: 1, borrow: null });
    expect(cards.get(ID(3))).toEqual(rows[ID(3)]);
    expect(calls.picks).toEqual([[ID(1), ID(2), ID(3), ID(9)]]);
    expect(server.readFacts.mock.calls.map((call) => call[1])).toEqual([["AAAA", "BBBB", "CCCC"]]);
    expect(calls.borrow.sort()).toEqual(["2026-11-05", "2026-11-06"]);
  });
  it("a saved pick is kept; country, inst own and borrow are read again after a few seconds", async () => {
    const { db, calls, state } = fakeDb();
    await readClubCards(db, [ID(1)], undefined, 0);
    state.price = 0.09;
    const soon = await readClubCards(db, [ID(1)], undefined, CARD_FRESH_SHARE_MS - 1);
    expect(soon.get(ID(1))?.borrow).toMatchObject({ pricePerShare: 0.04 });
    expect([calls.picks.length, calls.borrow.length, server.readFacts.mock.calls.length]).toEqual([1, 1, 1]);
    const later = await readClubCards(db, [ID(1)], undefined, CARD_FRESH_SHARE_MS);
    expect(later.get(ID(1))?.borrow).toMatchObject({ pricePerShare: 0.09 });
    expect([calls.picks.length, calls.borrow.length, server.readFacts.mock.calls.length]).toEqual([1, 2, 2]);
    await readClubCards(db, [ID(1)], undefined, CARD_PICK_KEEP_MS);
    expect(calls.picks.length).toBe(2);
  });
  it("members opening the room at the same moment share one set of reads", async () => {
    const { db, calls } = fakeDb();
    const all = await Promise.all(Array.from({ length: 20 }, () => readClubCards(db, [ID(1), ID(2)], undefined, 0)));
    expect(all.every((cards) => cards.get(ID(1))?.country === "AAAA land" && cards.size === 2)).toBe(true);
    expect([calls.picks.length, calls.borrow.length, server.readFacts.mock.calls.length]).toEqual([1, 1, 1]);
  });
  it("facts or borrow that can't be read: the saved values, and the failure is not kept", async () => {
    const { db, calls, state } = fakeDb();
    state.borrowDown = true;
    server.readFacts.mockRejectedValueOnce(new Error("facts_unavailable"));
    expect((await readClubCards(db, [ID(1)], undefined, 0)).get(ID(1))).toEqual(rows[ID(1)]);
    state.borrowDown = false;
    expect((await readClubCards(db, [ID(1)], undefined, 1)).get(ID(1))).toMatchObject({ country: "AAAA land", borrow: { pricePerShare: 0.04 } });
    expect(calls.borrow.length).toBe(2);
  });
  it("picks that can't be read: it throws, and the next request reads again", async () => {
    const { db, calls, state } = fakeDb();
    state.picksDown = true;
    await expect(readClubCards(db, [ID(1)], undefined, 0)).rejects.toThrow("club_unavailable");
    state.picksDown = false;
    expect((await readClubCards(db, [ID(1)], undefined, 1)).size).toBe(1);
    expect(calls.picks.length).toBe(2);
  });
});

describe("loadClubPick", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.useFakeTimers();
    forgetClubPicksForTests();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const answer = (picks: Record<string, unknown>, ok = true) => ({ ok, json: async () => ({ picks }) });
  it("cards that mount together are one request, and a loaded card is not asked for again", async () => {
    fetchMock.mockResolvedValueOnce(answer({ [ID(1)]: rows[ID(1)], [ID(2)]: rows[ID(2)] }));
    const loads = [loadClubPick(ID(1)), loadClubPick(ID(2)), loadClubPick(ID(1))];
    expect(fetchMock).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();
    expect(await Promise.all(loads)).toEqual([rows[ID(1)], rows[ID(2)], rows[ID(1)]]);
    expect(fetchMock.mock.calls).toEqual([[`/api/chat/club/pick?messages=${ID(1)},${ID(2)}`, { cache: "no-store" }]]);
    expect(await loadClubPick(ID(2))).toEqual(rows[ID(2)]);
    await vi.runAllTimersAsync();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("more cards than one request takes are sent in parts", async () => {
    fetchMock.mockResolvedValue(answer({}));
    const loads = Array.from({ length: 31 }, (_, i) => loadClubPick(ID(i + 1)));
    await vi.runAllTimersAsync();
    await Promise.all(loads);
    expect(fetchMock.mock.calls.map(([url]) => String(url).split("=")[1].split(",").length)).toEqual([30, 1]);
  });
  it("a card that couldn't be read is null and asked for again on its next mount", async () => {
    fetchMock.mockResolvedValueOnce(answer({}, false)).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(answer({ [ID(1)]: rows[ID(1)] }));
    for (const expected of [null, null, rows[ID(1)]]) {
      const load = loadClubPick(ID(1));
      await vi.runAllTimersAsync();
      expect(await load).toEqual(expected);
    }
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
