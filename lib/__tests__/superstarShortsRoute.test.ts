import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ChatAuthResult } from "@/lib/chatAuth";
import { CHAT_APPS, chatAppsIn, isChatAppId } from "@/lib/chatApps";
import { chatAppsFor } from "@/lib/chatApps.server";
import { canUseCrossword } from "@/lib/crosswordAccess";
import { canAccessSuperstarShorts } from "@/lib/superstarShortsAccess";
import {
  SUPERSTAR_CACHE_TTL_MS,
  handleSuperstarGet,
  loadSuperstarShortsCached,
  readClubPicksForDayOrLatest,
  resetSuperstarCache,
  SUPERSTAR_FAILURE_HOLD_MS,
  type SuperstarFreshLoader,
  type SuperstarPicksLoader,
  type SuperstarSnapshotLoader,
} from "@/lib/superstarShortsServer";
import type { ClubPickDbRow, SuperstarFreshFacts, SuperstarResponse } from "@/lib/superstarShorts";

const adminAccess = { longboard: true, boardroom: true, shortscout: false, admin: true };
const memberAccess = { longboard: true, boardroom: true, shortscout: false, admin: false };
const readerOnlyAccess = { longboard: false, shortscout: false, admin: false, member: ["reader"] };

const adminAuth: ChatAuthResult = {
  ok: true,
  user: { id: "acct-admin", email: "admin@example.test", role: "admin" },
  access: adminAccess,
  serverSession: false,
};

const memberAuth: ChatAuthResult = {
  ok: true,
  user: { id: "acct-member", email: "member@example.test", role: "user" },
  access: memberAccess,
  serverSession: false,
};

const readerOnlyAuth: ChatAuthResult = {
  ok: true,
  user: { id: "acct-reader", email: "reader@example.test", role: "user" },
  access: readerOnlyAccess,
  serverSession: false,
};

const roleMismatchAdminAuth: ChatAuthResult = {
  ok: true,
  user: { id: "acct-stale", email: "stale@example.test", role: "user" },
  access: adminAccess,
  serverSession: false,
};

const apiTokenAdminAuth: ChatAuthResult = {
  ...adminAuth,
  apiToken: true,
};

const agentAdminAuth: ChatAuthResult = {
  ...adminAuth,
  agent: {
    id: "agent-1",
    name: "Bot",
    ownerId: "acct-admin",
    readRooms: ["main"],
    postRooms: [],
    dm: false,
    react: false,
    thread: false,
    perMinute: 10,
    perDay: 100,
    maxTurns: 5,
  },
};

const publicOnlyAccess = { longboard: false, shortscout: false, admin: false, member: ["public-webinar"] };
const publicOnlyAuth: ChatAuthResult = {
  ok: true,
  user: { id: "acct-guest", email: "guest@example.test", role: "user" },
  access: publicOnlyAccess,
  serverSession: true,
};
const noAccessAuth: ChatAuthResult = {
  ok: true,
  user: { id: "acct-none", email: "none@example.test", role: "user" },
  access: { longboard: false, shortscout: false, admin: false },
  serverSession: true,
};

const botAdminAuth: ChatAuthResult = {
  ...adminAuth,
  access: { ...adminAccess, botRooms: ["social"] },
};

const req = () => new NextRequest("https://chat.test/api/chat/superstar");

const sampleResponse: SuperstarResponse = {
  ok: true,
  day: "2026-12-14",
  isToday: true,
  asOf: "2026-12-14T14:30:00.000Z",
  cards: [
    {
      ticker: "ABCD",
      name: "Alpha Beta Corp",
      alertAt: "2026-12-14T14:15:00.000Z",
      alertPrice: 5,
      upAtAlertPct: 240,
      tier: "superstar",
      priceNow: 5.62,
      priceAt: "2026-12-14T14:29:30.000Z",
      changeFromAlertPct: 12.4,
      stopPrice: 10,
      firstMissedPivotAbove: { price: 7.5, label: "Missed pivot · Aug 26" },
      borrow: { etb: false, status: "offered", pricePerShare: 0.04 },
      country: "China",
    },
  ],
};

/** Small fake Supabase client for testing readClubPicksForDayOrLatest without a database. */
function makeFakeClubDb(
  rows: ClubPickDbRow[],
  opts: { failOnCall?: number } = {},
): SupabaseClient {
  let callCount = 0;

  const buildQuery = () => {
    const filters: Array<(r: ClubPickDbRow) => boolean> = [];
    let orderCol: "created_at" | "day" | null = null;
    let orderAsc = true;
    let rowLimit: number | null = null;

    const execute = async (single: boolean) => {
      callCount += 1;
      if (opts.failOnCall === callCount) {
        return { data: null, error: { message: "db error" } };
      }
      let result = rows.filter((row) => filters.every((fn) => fn(row)));
      if (orderCol) {
        const col = orderCol;
        result = [...result].sort((a, b) => {
          const av = String(a[col] ?? "");
          const bv = String(b[col] ?? "");
          return orderAsc ? av.localeCompare(bv) : bv.localeCompare(av);
        });
      }
      if (rowLimit !== null) result = result.slice(0, rowLimit);
      return { data: single ? (result[0] ?? null) : result, error: null };
    };

    const chain = {
      select: () => chain,
      eq: (col: keyof ClubPickDbRow, value: unknown) => {
        filters.push((r) => r[col] === value);
        return chain;
      },
      lt: (col: keyof ClubPickDbRow, value: unknown) => {
        filters.push((r) => typeof r[col] === "string" && String(r[col]) < String(value));
        return chain;
      },
      not: (col: keyof ClubPickDbRow, op: string, value: unknown) => {
        if (op === "is" && value === null) {
          filters.push((r) => r[col] !== null && r[col] !== undefined);
        }
        return chain;
      },
      order: (col: "created_at" | "day", config?: { ascending?: boolean }) => {
        orderCol = col;
        orderAsc = config?.ascending !== false;
        return chain;
      },
      limit: (n: number) => {
        rowLimit = n;
        return chain;
      },
      maybeSingle: () => execute(true),
      then: (
        onFulfilled?: (val: { data: ClubPickDbRow[] | null; error: unknown }) => unknown,
        onRejected?: (err: unknown) => unknown,
      ) =>
        execute(false).then(
          onFulfilled as (val: { data: unknown; error: unknown }) => unknown,
          onRejected,
        ),
    };
    return chain;
  };

  return {
    from: (table: string) => {
      if (table !== "chat_club_picks") throw new Error(`unexpected table ${table}`);
      return buildQuery();
    },
  } as unknown as SupabaseClient;
}

beforeEach(() => {
  resetSuperstarCache();
});

afterEach(() => {
  resetSuperstarCache();
  vi.restoreAllMocks();
});

describe("Superstar Shorts route gate (handleSuperstarGet)", () => {
  it("rejects signed-out callers with 401 and public-only guests, accounts with no membership, and bots with 403", async () => {
    const load = vi.fn(async () => sampleResponse);

    const unauth = await handleSuperstarGet(req(), {
      requireUser: async () => ({ ok: false, status: 401, error: "unauthenticated" }),
      load,
    });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("cache-control")).toBe("private, no-store");

    for (const denied of [publicOnlyAuth, noAccessAuth, botAdminAuth]) {
      const res = await handleSuperstarGet(req(), {
        requireUser: async () => denied,
        load,
      });
      expect(res.status).toBe(403);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(await res.json()).toEqual({ ok: false, error: "members_only" });
    }

    expect(load).not.toHaveBeenCalled();
  });

  it("serves the same shared answer to every member: ordinary member, entitlement-only member, and admin", async () => {
    const load = vi.fn(async () => sampleResponse);
    for (const allowed of [memberAuth, readerOnlyAuth, roleMismatchAdminAuth, adminAuth]) {
      const res = await handleSuperstarGet(req(), { requireUser: async () => allowed, load });
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(await res.json()).toEqual(sampleResponse);
    }
    expect(load).toHaveBeenCalledTimes(4);
  });

  it("tells where an alert sits in the Stock Club room only to accounts that can open that room", async () => {
    const withMessage: SuperstarResponse = {
      ...sampleResponse,
      cards: sampleResponse.cards.map((card, index) => ({ ...card, messageId: `msg-${index}` })),
    };
    expect(withMessage.cards.length).toBeGreaterThan(0);
    const load = vi.fn(async () => withMessage);
    // A member with the Stock Club room gets the message ids (the pop-up opens the alert there).
    const club = await handleSuperstarGet(req(), { requireUser: async () => memberAuth, load });
    expect(await club.json()).toEqual(withMessage);
    // A member without it (Reader only) gets the same cards with no message id.
    const noClub = await handleSuperstarGet(req(), { requireUser: async () => readerOnlyAuth, load });
    const body = await noClub.json();
    expect(body).toEqual(sampleResponse);
    expect(JSON.stringify(body)).not.toContain("messageId");
  });

  it("serves 200 with private no-store cache headers to a signed-in admin browser", async () => {
    const load = vi.fn(async () => sampleResponse);
    const res = await handleSuperstarGet(req(), {
      requireUser: async () => adminAuth,
      load,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await res.json()).toEqual(sampleResponse);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("never throws when auth or loader rejects", async () => {
    const res1 = await handleSuperstarGet(req(), {
      requireUser: async () => {
        throw new Error("auth exploded");
      },
    });
    expect(res1.status).toBe(503);
    expect(res1.headers.get("cache-control")).toBe("private, no-store");
    expect(await res1.json()).toEqual({ ok: false, error: "superstar_unavailable" });

    const res2 = await handleSuperstarGet(req(), {
      requireUser: async () => adminAuth,
      load: async () => {
        throw new Error("db exploded");
      },
    });
    expect(res2.status).toBe(503);
    expect(res2.headers.get("cache-control")).toBe("private, no-store");
    expect(await res2.json()).toEqual({ ok: false, error: "superstar_unavailable" });
  });
});

describe("readClubPicksForDayOrLatest with fake DB", () => {
  it("returns only posted rows (non-null message_id) for today when present", async () => {
    const db = makeFakeClubDb([
      { id: "1", message_id: null, day: "2026-12-14", ticker: "DRAFT", created_at: "2026-12-14T14:20:00Z", data: {} },
      { id: "2", message_id: "m-1", day: "2026-12-14", ticker: "POSTA", created_at: "2026-12-14T14:10:00Z", data: {} },
      { id: "3", message_id: "m-2", day: "2026-12-14", ticker: "POSTB", created_at: "2026-12-14T14:15:00Z", data: {} },
      { id: "4", message_id: "m-old", day: "2026-12-11", ticker: "OLD", created_at: "2026-12-11T14:00:00Z", data: {} },
    ]);

    const result = await readClubPicksForDayOrLatest(db, "2026-12-14");
    expect(result.isToday).toBe(true);
    expect(result.day).toBe("2026-12-14");
    expect(result.rows.map((r) => r.ticker)).toEqual(["POSTB", "POSTA"]);
  });

  it("falls back to the most recent earlier day with posted rows when today has none", async () => {
    const db = makeFakeClubDb([
      // Today only has an unposted row
      { id: "1", message_id: null, day: "2026-12-14", ticker: "UNPOSTED", created_at: "2026-12-14T14:00:00Z", data: {} },
      { id: "2", message_id: "m-fri", day: "2026-12-11", ticker: "FRIA", created_at: "2026-12-11T14:00:00Z", data: {} },
      { id: "3", message_id: null, day: "2026-12-11", ticker: "FRIDRAFT", created_at: "2026-12-11T14:05:00Z", data: {} },
      { id: "4", message_id: "m-thu", day: "2026-12-10", ticker: "THUA", created_at: "2026-12-10T14:00:00Z", data: {} },
    ]);

    const result = await readClubPicksForDayOrLatest(db, "2026-12-14");
    expect(result.isToday).toBe(false);
    expect(result.day).toBe("2026-12-11");
    expect(result.rows.map((r) => r.ticker)).toEqual(["FRIA"]);
  });

  it("returns empty today state when no posted rows exist on any day", async () => {
    const db = makeFakeClubDb([
      { id: "1", message_id: null, day: "2026-12-11", ticker: "UNPOSTED", created_at: "2026-12-11T14:00:00Z", data: {} },
    ]);

    const result = await readClubPicksForDayOrLatest(db, "2026-12-14");
    expect(result).toEqual({ day: "2026-12-14", isToday: true, rows: [] });
  });

  it("throws superstar_picks_unavailable when any query errors", async () => {
    await expect(readClubPicksForDayOrLatest(makeFakeClubDb([], { failOnCall: 1 }), "2026-12-14")).rejects.toThrow(
      "superstar_picks_unavailable",
    );
    await expect(readClubPicksForDayOrLatest(makeFakeClubDb([], { failOnCall: 2 }), "2026-12-14")).rejects.toThrow(
      "superstar_picks_unavailable",
    );
    const dbFailThird = makeFakeClubDb(
      [{ id: "1", message_id: "m-1", day: "2026-12-11", ticker: "FRIA", created_at: "2026-12-11T14:00:00Z", data: {} }],
      { failOnCall: 3 },
    );
    await expect(readClubPicksForDayOrLatest(dbFailThird, "2026-12-14")).rejects.toThrow(
      "superstar_picks_unavailable",
    );
  });
});

describe("Superstar Shorts 15-second shared cache, fresh facts, and single-flight", () => {
  it("caches the shaped answer for 15 seconds, loads fresh borrow/country when isToday, and refreshes once expired", async () => {
    let clock = Date.parse("2026-12-14T14:30:00.000Z");
    const loadPicks = vi.fn<SuperstarPicksLoader>(async (today) => ({
      day: today,
      isToday: true,
      rows: [
        {
          message_id: "m1",
          day: today,
          ticker: "ABCD",
          data: {
            ticker: "ABCD",
            name: "Alpha Corp",
            at: "2026-12-14T14:15:00.000Z",
            price: 5,
            changePct: 250,
            levels: [],
            borrow: { status: "none", etb: false },
            country: null,
          },
        },
      ],
    }));
    const loadSnapshot = vi.fn<SuperstarSnapshotLoader>(async (ticker) => ({
      ticker,
      changePct: 260,
      dollarChange: 4,
      lastPrice: 5.5,
      volume: 1_000_000,
      providerUpdatedAt: "2026-12-14T14:29:45.000Z",
      dayHigh: 6.0,
      dayLow: 4.5,
    }));
    const loadFresh = vi.fn<SuperstarFreshLoader>(async () => {
      return new Map<string, SuperstarFreshFacts>([
        ["ABCD", { country: "China", borrow: { status: "offered", etb: false, pricePerShare: 0.05 } }],
      ]);
    });

    const first = await loadSuperstarShortsCached({ now: () => clock, loadPicks, loadSnapshot, loadFresh });
    expect(first.ok).toBe(true);
    expect(first.cards[0]).toMatchObject({
      changeFromAlertPct: 10,
      priceAt: "2026-12-14T14:29:45.000Z",
      highOfDay: 6,
      lowOfDay: 4.5,
      country: "China",
      borrow: { status: "offered", etb: false, pricePerShare: 0.05 },
    });

    // Within 15s: served from cache without calling loaders again
    clock += SUPERSTAR_CACHE_TTL_MS - 1;
    const second = await loadSuperstarShortsCached({ now: () => clock, loadPicks, loadSnapshot, loadFresh });
    expect(second).toBe(first);
    expect(loadPicks).toHaveBeenCalledTimes(1);
    expect(loadSnapshot).toHaveBeenCalledTimes(1);
    expect(loadFresh).toHaveBeenCalledTimes(1);

    // At 15s: cache expires and reloads
    clock += 1;
    const third = await loadSuperstarShortsCached({ now: () => clock, loadPicks, loadSnapshot, loadFresh });
    expect(third).not.toBe(first);
    expect(loadPicks).toHaveBeenCalledTimes(2);
    expect(loadSnapshot).toHaveBeenCalledTimes(2);
    expect(loadFresh).toHaveBeenCalledTimes(2);
  });

  it("holds a failed load for 5 seconds (no retry per request), never caches it as an answer, then retries", async () => {
    let clock = Date.parse("2026-12-14T14:30:00.000Z");
    const loadPicks = vi
      .fn<SuperstarPicksLoader>()
      .mockRejectedValueOnce(new Error("temporary db outage"))
      .mockResolvedValueOnce({
        day: "2026-12-14",
        isToday: true,
        rows: [
          {
            message_id: "m1",
            day: "2026-12-14",
            ticker: "RECV",
            data: { ticker: "RECV", name: "Recovered", at: "2026-12-14T14:15:00.000Z", price: 4, changePct: 210 },
          },
        ],
      });
    const loadSnapshot = vi.fn<SuperstarSnapshotLoader>(async () => null);
    const deps = { now: () => clock, loadPicks, loadSnapshot };

    await expect(loadSuperstarShortsCached(deps)).rejects.toThrow("temporary db outage");

    // Many members asking during the hold get the same failure without another database read.
    clock += SUPERSTAR_FAILURE_HOLD_MS - 1;
    for (let i = 0; i < 50; i++) {
      await expect(loadSuperstarShortsCached(deps)).rejects.toThrow("temporary db outage");
    }
    expect(loadPicks).toHaveBeenCalledTimes(1);

    clock += 1;
    const recovered = await loadSuperstarShortsCached(deps);
    expect(recovered.ok).toBe(true);
    expect(recovered.cards).toHaveLength(1);
    expect(recovered.cards[0].ticker).toBe("RECV");
    expect(loadPicks).toHaveBeenCalledTimes(2);
  });

  it("loads once per 15 seconds however many members ask", async () => {
    let clock = Date.parse("2026-12-14T15:00:00.000Z");
    const loadPicks = vi.fn<SuperstarPicksLoader>(async () => ({ day: "2026-12-14", isToday: true, rows: [] }));
    const loadSnapshot = vi.fn<SuperstarSnapshotLoader>(async () => null);
    const deps = { now: () => clock, loadPicks, loadSnapshot };
    for (let second = 0; second < 60; second++) {
      await Promise.all(Array.from({ length: 300 }, () => loadSuperstarShortsCached(deps)));
      clock += 1000;
    }
    expect(loadPicks).toHaveBeenCalledTimes(4);
  });

  it("deduplicates concurrent requests via single-flight", async () => {
    let resolvePicks!: (v: Awaited<ReturnType<SuperstarPicksLoader>>) => void;
    const loadPicks = vi.fn<SuperstarPicksLoader>(
      () =>
        new Promise((resolve) => {
          resolvePicks = resolve;
        }),
    );
    const loadSnapshot = vi.fn<SuperstarSnapshotLoader>(async () => null);
    const now = () => Date.parse("2026-12-14T15:00:00.000Z");

    const p1 = loadSuperstarShortsCached({ now, loadPicks, loadSnapshot });
    const p2 = loadSuperstarShortsCached({ now, loadPicks, loadSnapshot });
    const p3 = loadSuperstarShortsCached({ now, loadPicks, loadSnapshot });

    resolvePicks({
      day: "2026-12-14",
      isToday: true,
      rows: [
        {
          message_id: "m1",
          day: "2026-12-14",
          ticker: "XYZ",
          data: { ticker: "XYZ", name: "XYZ Inc", at: "2026-12-14T14:00:00Z", price: 4, changePct: 150 },
        },
      ],
    });

    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(r1).toEqual(r2);
    expect(r2).toEqual(r3);
    expect(r1.cards[0].priceNow).toBeNull();
    expect(r1.cards[0].priceAt).toBeNull();
    expect(r1.cards[0].changeFromAlertPct).toBeNull();
    expect(loadPicks).toHaveBeenCalledTimes(1);
    expect(loadSnapshot).toHaveBeenCalledTimes(1);
  });

  it("omits day high/low and skips fresh borrow/country lookup when falling back to a prior day", async () => {
    const loadPicks = vi.fn<SuperstarPicksLoader>(async () => ({
      day: "2026-12-11",
      isToday: false,
      rows: [
        {
          message_id: "m1",
          day: "2026-12-11",
          ticker: "FAIL",
          data: { ticker: "FAIL", name: "Fail Snap", at: "2026-12-11T14:00:00.000Z", price: 3, changePct: 210 },
        },
        {
          message_id: "m2",
          day: "2026-12-11",
          ticker: "OK",
          data: {
            ticker: "OK",
            name: "Ok Snap",
            at: "2026-12-11T14:05:00.000Z",
            price: 2,
            changePct: 120,
            country: "Singapore",
            borrow: { status: "etb", etb: true },
          },
        },
      ],
    }));
    const loadSnapshot = vi.fn<SuperstarSnapshotLoader>(async (ticker) => {
      if (ticker === "FAIL") throw new Error("upstream error");
      return {
        ticker,
        changePct: 50,
        dollarChange: 1,
        lastPrice: 2.5,
        volume: 500_000,
        providerUpdatedAt: "2026-12-11T21:00:00.000Z",
        dayHigh: 3.1,
        dayLow: 1.9,
      };
    });
    const loadFresh = vi.fn<SuperstarFreshLoader>(async () => new Map());

    const res = await loadSuperstarShortsCached({
      now: () => Date.parse("2026-12-14T13:00:00.000Z"),
      loadPicks,
      loadSnapshot,
      loadFresh,
    });
    expect(res.isToday).toBe(false);
    expect(res.day).toBe("2026-12-11");
    expect(loadFresh).not.toHaveBeenCalled();
    expect(res.cards).toHaveLength(2);
    expect(res.cards[0]).toMatchObject({ ticker: "FAIL", priceNow: null, priceAt: null, changeFromAlertPct: null });
    expect(res.cards[1]).toMatchObject({
      ticker: "OK",
      priceNow: 2.5,
      priceAt: "2026-12-11T21:00:00.000Z",
      changeFromAlertPct: 25,
      country: "Singapore",
      borrow: { status: "etb", etb: true },
    });
    expect(res.cards[1].highOfDay).toBeUndefined();
    expect(res.cards[1].lowOfDay).toBeUndefined();
  });
});

describe("Superstar Shorts shared member gate and chat app mount", () => {
  it("registers Superstar Shorts in CHAT_APPS with clean copy", () => {
    expect(isChatAppId("superstar")).toBe(true);
    expect(chatAppsIn(["superstar"])).toEqual([
      expect.objectContaining({ id: "superstar", label: "Superstar Shorts", initials: "SS" }),
    ]);
    for (const app of CHAT_APPS.filter((a) => a.id === "superstar")) {
      expect(`${app.label} ${app.description}`).not.toMatch(/buy|sell|short now|entry signal|source|polygon|\u2014/i);
    }
  });

  it("uses the Crossword's member rule in chatAppsFor and canAccessSuperstarShorts", async () => {
    const every = [adminAuth, memberAuth, readerOnlyAuth, roleMismatchAdminAuth, apiTokenAdminAuth, agentAdminAuth, publicOnlyAuth, noAccessAuth, botAdminAuth];
    for (const auth of every) {
      if (!auth.ok) continue;
      expect(canAccessSuperstarShorts(auth)).toBe(canUseCrossword(auth));
      const apps = await chatAppsFor(auth);
      expect(apps.includes("superstar")).toBe(apps.includes("crossword"));
    }
    expect(canAccessSuperstarShorts(adminAuth)).toBe(true);
    expect(canAccessSuperstarShorts(memberAuth)).toBe(true);
    expect(canAccessSuperstarShorts(readerOnlyAuth)).toBe(true);
    expect(canAccessSuperstarShorts(publicOnlyAuth)).toBe(false);
    expect(canAccessSuperstarShorts(noAccessAuth)).toBe(false);
    expect(canAccessSuperstarShorts(botAdminAuth)).toBe(false);
    expect(canAccessSuperstarShorts({ ok: false })).toBe(false);

    expect(await chatAppsFor({ user: { id: "a", role: "user" }, access: memberAccess })).toContain("superstar");
    expect(await chatAppsFor({ user: { id: "a", role: "user" }, access: readerOnlyAccess })).toContain("superstar");
    expect(await chatAppsFor({ user: { id: "a", role: "user" }, access: publicOnlyAccess })).not.toContain("superstar");
    expect(await chatAppsFor({ user: { id: "a", role: "admin" }, access: { ...adminAccess, botRooms: ["social"] } })).not.toContain("superstar");
  });
});
