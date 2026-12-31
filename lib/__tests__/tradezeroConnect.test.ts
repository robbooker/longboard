import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { auth, relayReadMock, readConnectionMock, readDeskSnapshotMock, connStore } = vi.hoisted(() => {
  const connStore = {
    rows: new Map<string, Record<string, unknown>>(),
    deleted: 0,
    updates: [] as Array<Record<string, unknown>>,
    nextUpdateResult: null as "saved" | "stale" | "unavailable" | null,
  };
  return {
    auth: vi.fn(),
    relayReadMock: vi.fn(),
    readConnectionMock: vi.fn(async (userId: string) => connStore.rows.get(userId) ?? null),
    readDeskSnapshotMock: vi.fn(async (): Promise<{ feed: Record<string, unknown>; receivedAt: string } | null> => null),
    connStore,
  };
});

vi.mock("@/lib/chatAuth", () => ({ requireChatUser: auth }));
vi.mock("@/lib/tradingDeskStore", () => ({ readDeskSnapshot: readDeskSnapshotMock }));
vi.mock("@/lib/tradeZeroRelay", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/tradeZeroRelay")>();
  return {
    ...actual,
    readTradeZeroRelay: relayReadMock,
  };
});
vi.mock("@/lib/tradeZeroStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/tradeZeroStore")>();
  return {
    ...actual,
    readTradeZeroConnection: readConnectionMock,
    updateTradeZeroConnection: async (userId: string, generation: string, patch: Record<string, unknown>) => {
      connStore.updates.push({ userId, generation, ...patch });
      if (connStore.nextUpdateResult) {
        const res = connStore.nextUpdateResult;
        connStore.nextUpdateResult = null;
        return res;
      }
      const prev = connStore.rows.get(userId);
      if (!prev || prev.generation !== generation) {
        return "stale" as const;
      }
      connStore.rows.set(userId, {
        ...prev,
        ...(patch.sealed !== undefined ? { sealed: patch.sealed } : {}),
        ...(patch.accountId !== undefined ? { accountId: patch.accountId } : {}),
        ...(patch.status !== undefined ? { status: patch.status } : {}),
      });
      return "saved" as const;
    },
    deleteTradeZeroConnection: async (userId: string) => {
      connStore.deleted += 1;
      connStore.rows.delete(userId);
      return "deleted" as const;
    },
  };
});

import { GET as connectGET } from "@/app/api/trading-desk/tradezero/connect/route";
import { POST as accountPOST } from "@/app/api/trading-desk/tradezero/account/route";
import { POST as disconnectPOST } from "@/app/api/trading-desk/tradezero/disconnect/route";
import { GET as deskGET } from "@/app/api/chat/trading-desk/route";
import { CHAT_OWNER_ENV } from "@/lib/chatOwner";
import {
  DEFAULT_TRADEZERO_REDIRECT_URI,
  TRADEZERO_CLIENT_IDS,
  TRADEZERO_REDIRECT_URI_ENV,
  TRADEZERO_RELAY_SHARED_KEY_ENV,
  TRADEZERO_RELAY_URL_ENV,
  TRADEZERO_STATE_COOKIE,
  buildTradeZeroAuthorizeUrl,
  canConnectTradeZero,
  signTradeZeroStateCookie,
  tradeZeroStateCookieOptions,
  verifyTradeZeroStateCookie,
} from "@/lib/tradeZeroConnect";
import {
  TRADEZERO_DESK_CACHE_TTL_MS,
  TRADEZERO_RETRY_BACKOFF_MS,
  TRADEZERO_UNAVAILABLE_NOTE,
  invalidateTradeZeroDeskCache,
  loadTradeZeroDesk,
} from "@/lib/tradeZeroDesk";
import {
  RELAY_EXCHANGE_TIMEOUT_MS,
  RELAY_READ_TIMEOUT_MS,
  exchangeTradeZeroCode,
  signRelayBody,
} from "@/lib/tradeZeroRelay";
import {
  mapTradeZeroAccount,
  mapTradeZeroOrders,
  mapTradeZeroPnl,
  mapTradeZeroPositions,
  parseTradeZeroAccounts,
  tradeZeroFeedFromRelay,
} from "@/lib/tradeZeroMapper";
import { deskFromTradeZero } from "@/lib/tradingDesk";

const ROB = "77a2d10f-0000-4000-8000-0000000000aa";
const OTHER = "6ad10d99-0000-4000-8000-0000000000bb";
const GEN_1 = "11111111-1111-4111-8111-111111111111";
const GEN_2 = "22222222-2222-4222-8222-222222222222";
const SHARED_KEY = "test-relay-shared-key";
const RELAY_URL = "https://relay.example.test";

const adminAccess = { longboard: true, boardroom: true, shortscout: false, admin: true };
const memberAccess = { longboard: true, boardroom: true, shortscout: false, admin: false };
const rob = {
  ok: true as const,
  user: { id: ROB, email: "rob@example.test", role: "admin" as const },
  access: adminAccess,
  serverSession: false,
};
const otherAdmin = {
  ok: true as const,
  user: { id: OTHER, email: "admin2@example.test", role: "admin" as const },
  access: adminAccess,
  serverSession: false,
};
const plainMember = {
  ok: true as const,
  user: { id: "88b3e210-0000-4000-8000-0000000000cc", email: "member@example.test", role: "user" as const },
  access: memberAccess,
  serverSession: false,
};

beforeEach(() => {
  vi.stubEnv(CHAT_OWNER_ENV, ROB);
  vi.stubEnv(TRADEZERO_RELAY_URL_ENV, RELAY_URL);
  vi.stubEnv(TRADEZERO_RELAY_SHARED_KEY_ENV, SHARED_KEY);
  auth.mockResolvedValue(rob);
  relayReadMock.mockReset();
  readConnectionMock.mockClear();
  readDeskSnapshotMock.mockReset();
  readDeskSnapshotMock.mockResolvedValue(null);
  connStore.rows.clear();
  connStore.deleted = 0;
  connStore.updates = [];
  connStore.nextUpdateResult = null;
  invalidateTradeZeroDeskCache();
});

afterEach(() => {
  vi.unstubAllEnvs();
  auth.mockReset();
  invalidateTradeZeroDeskCache();
});

describe("#612/#617 gate: canConnectTradeZero", () => {
  it("allows owner and admin browser sign-ins only; refuses members, bots, and tokens", () => {
    const env = { [CHAT_OWNER_ENV]: ROB };
    expect(canConnectTradeZero(rob, env)).toBe(true);
    expect(canConnectTradeZero({ ...rob, user: { id: OTHER } }, env)).toBe(true);
    expect(canConnectTradeZero({ ...rob, access: memberAccess }, env)).toBe(false);
    expect(canConnectTradeZero(plainMember, env)).toBe(false);
    expect(canConnectTradeZero({ ...rob, apiToken: true }, env)).toBe(false);
    expect(canConnectTradeZero({ ...otherAdmin, apiToken: true }, env)).toBe(false);
    expect(canConnectTradeZero({ ...rob, agent: { id: "a1" } }, env)).toBe(false);
    expect(canConnectTradeZero({ ...otherAdmin, agent: { id: "a1" } }, env)).toBe(false);
    expect(canConnectTradeZero({ ...rob, access: { ...adminAccess, botRooms: ["social"] } }, env)).toBe(false);
    expect(canConnectTradeZero(rob, {})).toBe(true);
    expect(canConnectTradeZero(plainMember, {})).toBe(false);
  });
});

describe("#612 state cookie signing and verification", () => {
  it("round-trips a valid cookie and verifies state, user, signature, and expiry in constant time", () => {
    const now = 1_750_000_000_000;
    const cookie = signTradeZeroStateCookie(
      { state: "test-state-abc", env: "live", userId: ROB, expiresAt: now + 600_000 },
      SHARED_KEY,
    );

    expect(
      verifyTradeZeroStateCookie({
        cookieValue: cookie,
        expectedState: "test-state-abc",
        expectedUserId: ROB,
        secret: SHARED_KEY,
        nowMs: now + 599_999,
      }),
    ).toEqual({
      ok: true,
      payload: { state: "test-state-abc", env: "live", userId: ROB, expiresAt: now + 600_000 },
    });

    expect(
      verifyTradeZeroStateCookie({
        cookieValue: cookie,
        expectedState: "test-state-abc",
        expectedUserId: ROB,
        secret: SHARED_KEY,
        nowMs: now + 600_000,
      }),
    ).toEqual({ ok: false, reason: "expired" });

    expect(
      verifyTradeZeroStateCookie({
        cookieValue: cookie,
        expectedState: "different-state",
        expectedUserId: ROB,
        secret: SHARED_KEY,
        nowMs: now,
      }),
    ).toEqual({ ok: false, reason: "state_mismatch" });

    expect(
      verifyTradeZeroStateCookie({
        cookieValue: cookie,
        expectedState: "test-state-abc",
        expectedUserId: OTHER,
        secret: SHARED_KEY,
        nowMs: now,
      }),
    ).toEqual({ ok: false, reason: "user_mismatch" });

    expect(
      verifyTradeZeroStateCookie({
        cookieValue: `${cookie}x`,
        expectedState: "test-state-abc",
        expectedUserId: ROB,
        secret: SHARED_KEY,
        nowMs: now,
      }),
    ).toEqual({ ok: false, reason: "bad_signature" });

    expect(tradeZeroStateCookieOptions(DEFAULT_TRADEZERO_REDIRECT_URI)).toMatchObject({
      httpOnly: true,
      secure: true,
      sameSite: "lax",
    });
  });

  it("builds the exact TradeZero partner sign-in URL for paper and live", () => {
    const paperUrl = new URL(
      buildTradeZeroAuthorizeUrl({ env: "paper", state: "st-1", redirectUri: DEFAULT_TRADEZERO_REDIRECT_URI }),
    );
    expect(paperUrl.origin + paperUrl.pathname).toBe("https://partner.tradezero.com/robbooker");
    expect(paperUrl.searchParams.get("client_id")).toBe(TRADEZERO_CLIENT_IDS.paper);
    expect(paperUrl.searchParams.get("redirect_uri")).toBe(DEFAULT_TRADEZERO_REDIRECT_URI);
    expect(paperUrl.searchParams.get("response_type")).toBe("code");
    expect(paperUrl.searchParams.get("state")).toBe("st-1");

    const liveUrl = new URL(
      buildTradeZeroAuthorizeUrl({ env: "live", state: "st-2", redirectUri: DEFAULT_TRADEZERO_REDIRECT_URI }),
    );
    expect(liveUrl.searchParams.get("client_id")).toBe(TRADEZERO_CLIENT_IDS.live);
  });
});

describe("#612 GET /api/trading-desk/tradezero/connect", () => {
  it("sets HttpOnly Secure SameSite=Lax state cookie and 302-redirects to TradeZero", async () => {
    vi.stubEnv(TRADEZERO_REDIRECT_URI_ENV, "https://preview.example.test/api/trading-desk/tradezero/callback");
    const req = new NextRequest("https://chat.robbooker.com/api/trading-desk/tradezero/connect?env=paper");
    const res = await connectGET(req);

    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get("location")!);
    expect(loc.origin + loc.pathname).toBe("https://partner.tradezero.com/robbooker");
    expect(loc.searchParams.get("client_id")).toBe("RBProdTZProdClientDemo");
    expect(loc.searchParams.get("redirect_uri")).toBe("https://preview.example.test/api/trading-desk/tradezero/callback");
    expect(loc.searchParams.get("response_type")).toBe("code");
    expect(loc.searchParams.get("state")!.length).toBeGreaterThanOrEqual(32);

    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${TRADEZERO_STATE_COOKIE}=`);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Secure");
    expect(setCookie.toLowerCase()).toContain("samesite=lax");
  });

  it("on the app's other address, opens the desk at the address registered with TradeZero", async () => {
    vi.stubEnv(TRADEZERO_REDIRECT_URI_ENV, "");
    const res = await connectGET(new NextRequest("https://app.robbooker.com/api/trading-desk/tradezero/connect?env=paper"));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://chat.robbooker.com/chat?page=trading-desk");
    expect(res.headers.get("set-cookie")).toBeNull();
    const registered = await connectGET(new NextRequest("https://chat.robbooker.com/api/trading-desk/tradezero/connect?env=paper"));
    expect(registered.status).toBe(302);
  });

  it("allows another admin browser sign-in, returns 404 for members/bots/tokens or missing relay settings, and 400 on bad env", async () => {
    expect(
      (await connectGET(new NextRequest("https://chat.robbooker.com/api/trading-desk/tradezero/connect?env=margin"))).status,
    ).toBe(400);

    // Another admin browser sign-in is allowed and gets the same 302 redirect as the owner
    auth.mockResolvedValue(otherAdmin);
    expect(
      (await connectGET(new NextRequest("https://chat.robbooker.com/api/trading-desk/tradezero/connect?env=paper"))).status,
    ).toBe(302);

    // Non-admin member, bot, personal API token, and agent token are refused with 404
    for (const refused of [
      plainMember,
      { ...rob, access: { ...adminAccess, botRooms: ["social"] } },
      { ...rob, apiToken: true },
      { ...rob, agent: { id: "a1" } },
    ]) {
      auth.mockResolvedValue(refused);
      expect(
        (await connectGET(new NextRequest("https://chat.robbooker.com/api/trading-desk/tradezero/connect?env=paper"))).status,
      ).toBe(404);
    }

    auth.mockResolvedValue(rob);
    vi.stubEnv(TRADEZERO_RELAY_URL_ENV, "");
    expect(
      (await connectGET(new NextRequest("https://chat.robbooker.com/api/trading-desk/tradezero/connect?env=paper"))).status,
    ).toBe(404);
  });
});

describe("#612 defensive mapper with missing or unexpected fields", () => {
  it("never crashes on null, garbage, or missing fields and falls back to null / dash", () => {
    expect(parseTradeZeroAccounts(null)).toEqual([]);
    expect(parseTradeZeroAccounts({ accounts: [{ account: "BAD ID!" }, { account: "ACC-1", accountType: "Paper" }, null] })).toHaveLength(1);

    // 12-08: the type is only ever what TradeZero says; nothing is guessed from the sign-in button.
    expect(mapTradeZeroAccount({ accountType: "Live" }).accountType).toBe("Live");
    expect(mapTradeZeroAccount({ accountType: "Real" }, "Paper").accountType).toBe("Live");
    expect(mapTradeZeroAccount({}, "Paper").accountType).toBe("Paper");
    // Anything that disagrees, is unrecognised, or names another account is never shown as Paper.
    expect(mapTradeZeroAccount({ accountType: "Paper" }, "Live").accountType).toBe("Live");
    expect(mapTradeZeroAccount({ accountType: "Margin" }, "Paper").accountType).toBeNull();
    expect(mapTradeZeroAccount({ account: "OTHER", accountType: "Paper" }, null, "ACC-1").accountType).toBeNull();
    expect(mapTradeZeroAccount({ accountId: "OTHER", account: { accountType: "Paper" } }, "Paper", "ACC-1").accountType).toBeNull();
    expect(mapTradeZeroAccount({ account: { account: "ACC-1", accountType: "Paper" } }, "Paper", "ACC-1").accountType).toBe("Paper");
    expect(mapTradeZeroAccount({ accountType: "Paper", account: { accountType: "Live" } }, null, "ACC-1").accountType).toBe("Live");
    expect(
      parseTradeZeroAccounts([{ account: "ACC-1", accountType: "Paper" }, { account: "ACC-1", accountType: "Live" }])[0].accountType,
    ).toBe("Live");
    expect(
      parseTradeZeroAccounts([{ account: "ACC-1", accountType: "Paper" }, { account: "ACC-1", accountType: "Margin" }])[0].accountType,
    ).toBeNull();
    const emptyAccount = mapTradeZeroAccount(undefined);
    expect(emptyAccount).toEqual({
      accountStatus: null,
      accountType: null,
      availableCash: null,
      buyingPower: null,
      equity: null,
      leverage: null,
      overnightBp: null,
      totalLocateCosts: null,
      sharesTraded: null,
    });

    const positions = mapTradeZeroPositions({
      positions: [
        { symbol: "aapl", shares: "150", side: "Short" },
        { symbol: "", shares: 100 },
        { symbol: "ZERO", shares: 0 },
        null,
      ],
    });
    expect(positions).toEqual([{ positionId: "AAPL", symbol: "AAPL", shares: 150, side: "Short", priceAvg: 0 }]);

    const pnl = mapTradeZeroPnl({ dayPnl: "bad", pnl: [{ symbol: "AAPL", unrealizedPnl: "-45.5" }, "junk"] }, positions);
    expect(pnl.dayPnl).toBeNull();
    expect(pnl.pnl).toEqual([{ positionId: "AAPL", unrealizedPnL: -45.5, exposure: 0, dayPnl: null }]);

    const orders = mapTradeZeroOrders({
      orders: [
        { symbol: "AAPL", orderStatus: "New", orderQuantity: 100, leavesQuantity: 100, side: "WeirdSide", orderType: "Mystery" },
        { symbol: "DONE", orderStatus: "Filled", orderQuantity: 100, leavesQuantity: 0 },
      ],
    });
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({
      symbol: "AAPL",
      side: null,
      orderType: null,
      timeInForce: null,
      route: "—",
      limitPrice: null,
      createdDate: null,
    });

    const desk = deskFromTradeZero(
      tradeZeroFeedFromRelay({
        accountRaw: null,
        positionsRaw: null,
        pnlRaw: null,
        ordersRaw: { orders: [{ symbol: "XYZ", orderStatus: "New", orderQuantity: 50, leavesQuantity: 50 }] },
        env: "live",
        updatedAt: "2026-12-08T15:00:00.000Z",
      }),
    );
    // TradeZero sent no account type: it stays unknown (never guessed from the sign-in button).
    expect(desk.accountType).toBeNull();
    expect(desk.account.equity).toBeNull();
    expect(desk.account.dayPnl).toBeNull();
    expect(desk.orders[0].price).toBe("—");
    expect(desk.orders[0].side).toBeNull();
  });
});

describe("#612 cache, parallel reads, reconnect handling, account picker, and disconnect", () => {
  it("caches per-user TradeZero reads for 3 seconds and refreshes after TTL", async () => {
    let fakeNow = 1_750_000_000_000;
    let relayCalls = 0;
    const readRelay = async ({ path }: { sealed: string; path: string }) => {
      relayCalls += 1;
      if (path === "/v1/api/accounts") {
        return {
          ok: true as const,
          status: 200,
          data: [{ account: "ACC-1", accountType: "Paper", equity: 15000, buyingPower: 60000 }],
          sealed: "v1.refreshed.sealed.blob",
          accessExpiresAt: fakeNow + 600_000,
        };
      }
      if (path === "/v1/api/account/ACC-1") return { ok: true as const, status: 200, data: { equity: 15000, buyingPower: 60000, accountType: "Paper" } };
      if (path.endsWith("/positions")) return { ok: true as const, status: 200, data: [] };
      if (path.endsWith("/pnl")) return { ok: true as const, status: 200, data: { dayPnl: 120 } };
      return { ok: true as const, status: 200, data: [] };
    };

    const updates: Array<Record<string, unknown>> = [];
    const conn = {
      userId: ROB,
      env: "paper" as const,
      sealed: "v1.initial.sealed.blob",
      accessExpiresAt: null,
      accountId: null,
      status: "connected" as const,
      generation: GEN_1,
      createdAt: "2026-12-08T00:00:00Z",
      updatedAt: "2026-12-08T00:00:00Z",
    };

    const r1 = await loadTradeZeroDesk(conn, {
      readRelay: readRelay as never,
      updateConnection: async (_id, generation, patch) => {
        updates.push({ generation, ...patch });
        return "saved";
      },
      now: () => fakeNow,
    });
    expect(r1.kind).toBe("ok");
    expect(relayCalls).toBe(5);
    expect(updates).toEqual([
      {
        generation: GEN_1,
        sealed: "v1.refreshed.sealed.blob",
        accessExpiresAtMs: fakeNow + 600_000,
        accountId: "ACC-1",
        expectSealed: "v1.initial.sealed.blob",
        expectAccountId: conn.accountId,
      },
    ]);

    // Within 3 s TTL -> cache hit, 0 new relay calls
    fakeNow += TRADEZERO_DESK_CACHE_TTL_MS - 1;
    const r2 = await loadTradeZeroDesk(conn, { readRelay: readRelay as never, now: () => fakeNow });
    expect(r2.kind).toBe("ok");
    expect(relayCalls).toBe(5);

    // Past 3 s TTL -> cache miss, fetches again
    fakeNow += 2;
    const r3 = await loadTradeZeroDesk(conn, {
      readRelay: readRelay as never,
      updateConnection: async () => "saved",
      now: () => fakeNow,
    });
    expect(r3.kind).toBe("ok");
    expect(relayCalls).toBe(10);
  });

  it("marks connection reconnect and logs UTC time + outcome without tokens when refresh fails definitively", async () => {
    const logs: string[] = [];
    const updates: Array<Record<string, unknown>> = [];
    const conn = {
      userId: ROB,
      env: "live" as const,
      sealed: "v1.secret.sealed.blob",
      accessExpiresAt: null,
      accountId: "ACC-9",
      status: "connected" as const,
      generation: GEN_1,
      createdAt: "2026-12-08T00:00:00Z",
      updatedAt: "2026-12-08T00:00:00Z",
    };

    const res = await loadTradeZeroDesk(conn, {
      readRelay: async () => ({ ok: false as const, reconnect: true as const, status: 401 as const }),
      updateConnection: async (_id, generation, patch) => {
        updates.push({ generation, ...patch });
        return "saved";
      },
      now: () => Date.parse("2026-12-08T16:30:00.000Z"),
      log: (line) => logs.push(line),
    });

    expect(res).toEqual({ kind: "reconnect" });
    expect(updates).toEqual([{ generation: GEN_1, status: "reconnect" }]);
    expect(logs).toHaveLength(1);
    const parsed = JSON.parse(logs[0]);
    expect(parsed.time).toBe("2026-12-08T16:30:00.000Z");
    expect(parsed.outcome).toBe("accounts_reconnect");
    expect(logs[0]).not.toContain("v1.secret.sealed.blob");
  });

  it("keeps status connected on 503/429/network failures, persists any new sealed, shows not-answering note, and backs off 10 s", async () => {
    let fakeNow = 1_750_000_000_000;
    let relayCalls = 0;
    let mode: "ok" | "503" | "429" | "network" = "ok";
    const updates: Array<Record<string, unknown>> = [];
    const conn = {
      userId: ROB,
      env: "paper" as const,
      sealed: "v1.initial.sealed",
      accessExpiresAt: null,
      accountId: "ACC-1",
      status: "connected" as const,
      generation: GEN_1,
      createdAt: "2026-12-08T00:00:00Z",
      updatedAt: "2026-12-08T00:00:00Z",
    };

    const readRelay = async ({ path }: { sealed: string; path: string }) => {
      relayCalls += 1;
      if (mode === "503") {
        return {
          ok: false as const,
          reconnect: false as const,
          retry: true,
          error: "tradezero_unavailable",
          status: 503,
          sealed: "v1.healed.during.503",
          accessExpiresAt: fakeNow + 600_000,
        };
      }
      if (mode === "429") {
        return { ok: true as const, status: 429, data: null };
      }
      if (mode === "network") {
        return { ok: false as const, reconnect: false as const, retry: true, error: "relay_unreachable" };
      }
      if (path === "/v1/api/accounts") {
        return { ok: true as const, status: 200, data: [{ account: "ACC-1", accountType: "Paper", equity: 20000 }] };
      }
      if (path === "/v1/api/account/ACC-1") {
        return { ok: true as const, status: 200, data: { equity: 20000, buyingPower: 80000, accountType: "Paper" } };
      }
      if (path.endsWith("/pnl")) return { ok: true as const, status: 200, data: { dayPnl: 500 } };
      return { ok: true as const, status: 200, data: [] };
    };

    // Prime a good desk first
    const good = await loadTradeZeroDesk(conn, {
      readRelay: readRelay as never,
      updateConnection: async (_id, generation, patch) => {
        updates.push({ generation, ...patch });
        return "saved";
      },
      now: () => fakeNow,
    });
    expect(good.kind).toBe("ok");
    if (good.kind === "ok") expect(good.desk.account.dayPnl).toBe(500);
    expect(relayCalls).toBe(5);

    // Expire 3 s cache, then hit 503 retryable failure with a rotated sealed blob
    fakeNow += TRADEZERO_DESK_CACHE_TTL_MS + 1;
    mode = "503";
    const r503 = await loadTradeZeroDesk(conn, {
      readRelay: readRelay as never,
      updateConnection: async (_id, generation, patch) => {
        updates.push({ generation, ...patch });
        return "saved";
      },
      now: () => fakeNow,
    });
    expect(r503.kind).toBe("ok");
    if (r503.kind === "ok") {
      expect(r503.desk.account.dayPnl).toBe(500); // preserves last good numbers
      expect(r503.desk.feedErrors).toContain(TRADEZERO_UNAVAILABLE_NOTE);
    }
    expect(relayCalls).toBe(6); // stopped after /accounts 503
    // Persisted the rotated sealed blob, and NEVER marked status: "reconnect"
    expect(updates).toEqual([
      { generation: GEN_1, sealed: "v1.healed.during.503", accessExpiresAtMs: fakeNow + 600_000, expectSealed: "v1.initial.sealed" },
    ]);

    // Within 10 s backoff -> 0 new relay calls!
    fakeNow += TRADEZERO_RETRY_BACKOFF_MS - 1;
    const backedOff = await loadTradeZeroDesk(conn, {
      readRelay: readRelay as never,
      updateConnection: async () => "saved",
      now: () => fakeNow,
    });
    expect(backedOff.kind).toBe("ok");
    expect(relayCalls).toBe(6);

    // After 10 s backoff expires -> tries again (test 429 -> still no reconnect, backs off again)
    fakeNow += 1;
    mode = "429";
    const r429 = await loadTradeZeroDesk(conn, {
      readRelay: readRelay as never,
      updateConnection: async (_id, generation, patch) => {
        updates.push({ generation, ...patch });
        return "saved";
      },
      now: () => fakeNow,
    });
    expect(r429.kind).toBe("ok");
    expect(relayCalls).toBe(7);
    expect(updates.some((u) => u.status === "reconnect")).toBe(false);

    // After 10 s backoff -> test network failure -> still no reconnect
    fakeNow += TRADEZERO_RETRY_BACKOFF_MS;
    mode = "network";
    const rNet = await loadTradeZeroDesk(conn, {
      readRelay: readRelay as never,
      updateConnection: async (_id, generation, patch) => {
        updates.push({ generation, ...patch });
        return "saved";
      },
      now: () => fakeNow,
    });
    expect(rNet.kind).toBe("ok");
    expect(relayCalls).toBe(8);
    expect(updates.some((u) => u.status === "reconnect")).toBe(false);

    // After 10 s backoff -> TradeZero recovers cleanly
    fakeNow += TRADEZERO_RETRY_BACKOFF_MS;
    mode = "ok";
    const recovered = await loadTradeZeroDesk(conn, {
      readRelay: readRelay as never,
      updateConnection: async () => "saved",
      now: () => fakeNow,
    });
    expect(recovered.kind).toBe("ok");
    if (recovered.kind === "ok") {
      expect(recovered.desk.feedErrors).toEqual([]);
      expect(recovered.desk.account.dayPnl).toBe(500);
    }
    expect(relayCalls).toBe(13);
  });

  it("keys cache by userId + generation + accountId and prevents invalidated in-flight promises from repopulating cache", async () => {
    const fakeNow = 1_750_000_000_000;
    const baseConn = {
      userId: ROB,
      env: "paper" as const,
      sealed: "v1.sealed.cache",
      accessExpiresAt: null,
      accountId: "ACC-1",
      status: "connected" as const,
      generation: GEN_1,
      createdAt: "2026-12-08T00:00:00Z",
      updatedAt: "2026-12-08T00:00:00Z",
    };

    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let callCount = 0;

    const slowRelay = async ({ path }: { sealed: string; path: string }) => {
      callCount += 1;
      if (callCount === 1) await firstGate;
      if (path === "/v1/api/accounts") {
        return { ok: true as const, status: 200, data: [{ account: "ACC-1", accountType: "Paper" }] };
      }
      return { ok: true as const, status: 200, data: path.endsWith("/pnl") ? { dayPnl: 42 } : [] };
    };

    // Start an in-flight load, invalidate while it is still running, then resolve it.
    const inflightPromise = loadTradeZeroDesk(baseConn, {
      readRelay: slowRelay as never,
      updateConnection: async () => "saved",
      now: () => fakeNow,
    });
    invalidateTradeZeroDeskCache(ROB);
    releaseFirst();
    await inflightPromise;
    expect(callCount).toBe(5);

    // Immediately requesting again must NOT hit cache populated by the invalidated in-flight promise.
    await loadTradeZeroDesk(baseConn, {
      readRelay: slowRelay as never,
      updateConnection: async () => "saved",
      now: () => fakeNow,
    });
    expect(callCount).toBe(10);

    // Same userId + generation + accountId hits cache (no new calls)
    await loadTradeZeroDesk(baseConn, {
      readRelay: slowRelay as never,
      updateConnection: async () => "saved",
      now: () => fakeNow,
    });
    expect(callCount).toBe(10);

    // Different accountId misses cache
    await loadTradeZeroDesk(
      { ...baseConn, accountId: "ACC-2" },
      { readRelay: slowRelay as never, updateConnection: async () => "saved", now: () => fakeNow },
    );
    expect(callCount).toBe(15);

    // Different generation misses cache and drops old generation entries
    await loadTradeZeroDesk(
      { ...baseConn, generation: GEN_2 },
      { readRelay: slowRelay as never, updateConnection: async () => "saved", now: () => fakeNow },
    );
    expect(callCount).toBe(20);
  });

  it("logs one secret-free line when saving a rotated sealed blob fails, and drops stale updates quietly", async () => {
    const logs: string[] = [];
    const conn = {
      userId: ROB,
      env: "paper" as const,
      sealed: "v1.old.sealed.secret",
      accessExpiresAt: null,
      accountId: "ACC-1",
      status: "connected" as const,
      generation: GEN_1,
      createdAt: "2026-12-08T00:00:00Z",
      updatedAt: "2026-12-08T00:00:00Z",
    };
    const readRelay = async ({ path }: { sealed: string; path: string }) => {
      if (path === "/v1/api/accounts") {
        return {
          ok: true as const,
          status: 200,
          data: [{ account: "ACC-1", accountType: "Paper" }],
          sealed: "v1.brand.new.sealed.secret",
          accessExpiresAt: 1_750_000_600_000,
        };
      }
      return { ok: true as const, status: 200, data: [] };
    };

    // DB unavailable -> logs 1 secret-free line
    await loadTradeZeroDesk(conn, {
      readRelay: readRelay as never,
      updateConnection: async () => "unavailable",
      now: () => 1_750_000_000_000,
      log: (line) => logs.push(line),
    });
    expect(logs).toHaveLength(1);
    const parsed = JSON.parse(logs[0]);
    expect(parsed.event).toBe("tradezero_seal_save_failed");
    expect(logs[0]).not.toContain("v1.brand.new.sealed.secret");
    expect(logs[0]).not.toContain("v1.old.sealed.secret");

    // Stale generation -> dropped quietly, no error logged
    invalidateTradeZeroDeskCache(ROB);
    logs.length = 0;
    await loadTradeZeroDesk(conn, {
      readRelay: readRelay as never,
      updateConnection: async () => "stale",
      now: () => 1_750_000_000_000,
      log: (line) => logs.push(line),
    });
    expect(logs).toHaveLength(0);
  });

  it("serves connected TradeZero desk from GET /api/chat/trading-desk and allows switching accounts, persisting sealed on account errors, & disconnecting", async () => {
    connStore.rows.set(ROB, {
      userId: ROB,
      env: "paper",
      sealed: "v1.sealed.test",
      accessExpiresAt: null,
      accountId: "ACC-1",
      status: "connected",
      generation: GEN_1,
      createdAt: "2026-12-08T00:00:00Z",
      updatedAt: "2026-12-08T00:00:00Z",
    });

    relayReadMock.mockImplementation(async ({ path }: { path: string }) => {
      if (path === "/v1/api/accounts") {
        return {
          ok: true,
          status: 200,
          data: [
            { account: "ACC-1", accountType: "Paper", equity: 10000 },
            { account: "ACC-2", accountType: "Paper", equity: 25000 },
          ],
        };
      }
      if (path.startsWith("/v1/api/account/")) {
        return { ok: true, status: 200, data: { equity: 10000, buyingPower: 40000, accountType: "Paper" } };
      }
      if (path.endsWith("/positions")) return { ok: true, status: 200, data: [] };
      if (path.endsWith("/pnl")) return { ok: true, status: 200, data: { dayPnl: 250, dayUnrealized: 100 } };
      return { ok: true, status: 200, data: [] };
    });

    const deskRes = await deskGET();
    expect(deskRes.status).toBe(200);
    const deskJson = await deskRes.json();
    expect(deskJson.desk.sample).toBe(false);
    expect(deskJson.desk.source).toBe("TradeZero");
    expect(deskJson.desk.account.dayPnl).toBe(250);
    expect(deskJson.tradezero).toMatchObject({
      configured: true,
      connected: true,
      status: "connected",
      env: "paper",
      accountId: "ACC-1",
      generation: GEN_1,
      source: "tradezero",
      canLocate: true,
    });
    expect(deskJson.tradezero.accounts).toHaveLength(2);

    // Pick valid account ACC-2 -> carries generation
    const pickGood = await accountPOST(
      new NextRequest("https://chat.robbooker.com/api/trading-desk/tradezero/account", {
        method: "POST",
        headers: { "content-type": "application/json", host: "chat.robbooker.com", origin: "https://chat.robbooker.com" },
        body: JSON.stringify({ accountId: "ACC-2" }),
      }),
    );
    expect(pickGood.status).toBe(200);
    expect(await pickGood.json()).toEqual({ ok: true, accountId: "ACC-2" });
    expect(connStore.updates.at(-1)).toMatchObject({ userId: ROB, generation: GEN_1, accountId: "ACC-2" });

    // Reject account not in /v1/api/accounts, BUT still persist a rotated sealed blob!
    relayReadMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: [{ account: "ACC-1", accountType: "Paper" }],
      sealed: "v1.rotated.on.invalid.account",
      accessExpiresAt: 1_750_000_900_000,
    });
    const pickBad = await accountPOST(
      new NextRequest("https://chat.robbooker.com/api/trading-desk/tradezero/account", {
        method: "POST",
        headers: { "content-type": "application/json", host: "chat.robbooker.com", origin: "https://chat.robbooker.com" },
        body: JSON.stringify({ accountId: "ACC-NOT-MINE" }),
      }),
    );
    expect(pickBad.status).toBe(400);
    expect(connStore.rows.get(ROB)?.sealed).toBe("v1.rotated.on.invalid.account");

    // When /v1/api/accounts fails with 503 retry + rotated sealed -> persists sealed, does NOT mark reconnect!
    relayReadMock.mockResolvedValueOnce({
      ok: false,
      reconnect: false,
      retry: true,
      error: "tradezero_unavailable",
      status: 503,
      sealed: "v1.rotated.on.read.fail",
      accessExpiresAt: 1_750_000_999_000,
    });
    const pickFail = await accountPOST(
      new NextRequest("https://chat.robbooker.com/api/trading-desk/tradezero/account", {
        method: "POST",
        headers: { "content-type": "application/json", host: "chat.robbooker.com", origin: "https://chat.robbooker.com" },
        body: JSON.stringify({ accountId: "ACC-1" }),
      }),
    );
    expect(pickFail.status).toBe(503);
    expect(connStore.rows.get(ROB)?.sealed).toBe("v1.rotated.on.read.fail");
    expect(connStore.rows.get(ROB)?.status).toBe("connected");

    // Disconnect deletes the user's own row
    const disc = await disconnectPOST(
      new NextRequest("https://chat.robbooker.com/api/trading-desk/tradezero/disconnect", {
        method: "POST",
        headers: { host: "chat.robbooker.com", origin: "https://chat.robbooker.com" },
      }),
    );
    expect(disc.status).toBe(200);
    expect(await disc.json()).toEqual({ ok: true, disconnected: true });
    expect(connStore.deleted).toBe(1);
    expect(connStore.rows.has(ROB)).toBe(false);

    // Cross-origin POST is rejected
    const badOrigin = await disconnectPOST(
      new NextRequest("https://chat.robbooker.com/api/trading-desk/tradezero/disconnect", {
        method: "POST",
        headers: { host: "chat.robbooker.com", origin: "https://evil.example.test" },
      }),
    );
    expect(badOrigin.status).toBe(403);
  });

  it("GET /api/chat/trading-desk keeps status connected (no reconnect) on 503 retryable failure", async () => {
    connStore.rows.set(ROB, {
      userId: ROB,
      env: "paper",
      sealed: "v1.sealed.test",
      accessExpiresAt: null,
      accountId: "ACC-1",
      status: "connected",
      generation: GEN_1,
      createdAt: "2026-12-08T00:00:00Z",
      updatedAt: "2026-12-08T00:00:00Z",
    });
    relayReadMock.mockResolvedValue({
      ok: false,
      reconnect: false,
      retry: true,
      error: "tradezero_unavailable",
      status: 503,
    });

    const res = await deskGET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.tradezero.status).toBe("connected");
    expect(body.desk.feedErrors).toContain(TRADEZERO_UNAVAILABLE_NOTE);
    expect(connStore.rows.get(ROB)?.status).toBe("connected");
  });

  it("#617 GET /api/chat/trading-desk serves an empty desk (never the sample or the owner's snapshot) to a non-owner admin whose connection needs reconnect", async () => {
    const ownerSnapshot = {
      receivedAt: "2026-12-09T15:00:00.000Z",
      feed: {
        sample: false,
        account: {
          accountStatus: "Active",
          accountType: "Live",
          availableCash: 99999,
          buyingPower: 199998,
          equity: 123456,
          leverage: 2,
          overnightBp: null,
          totalLocateCosts: null,
          sharesTraded: 0,
        },
        positions: [{ positionId: "OWNERONLY", symbol: "OWNERONLY", shares: 500, side: "Long", priceAvg: 12.34 }],
        pnl: {
          accountValue: 123456,
          exposure: 6170,
          dayPnl: 777,
          dayUnrealized: 777,
          totalUnrealized: 777,
          pnl: [{ positionId: "OWNERONLY", unrealizedPnL: 777, exposure: 6170, dayPnl: 777 }],
        },
        orders: [],
        bridge: {
          updatedAt: "2026-12-09T15:00:00.000Z",
          source: "home computer",
          automation: "off",
          positions: {},
          activity: [],
        },
      },
    };
    readDeskSnapshotMock.mockResolvedValue(ownerSnapshot);

    // Case 1: non-owner admin's stored connection already has status === "reconnect"
    connStore.rows.set(OTHER, {
      userId: OTHER,
      env: "paper",
      sealed: "v1.other.reconnect.sealed",
      accessExpiresAt: null,
      accountId: "OTHER-ACC-1",
      status: "reconnect",
      generation: GEN_1,
      createdAt: "2026-12-09T00:00:00Z",
      updatedAt: "2026-12-09T00:00:00Z",
    });
    auth.mockResolvedValue(otherAdmin);
    const storedReconnectRes = await deskGET();
    expect(storedReconnectRes.status).toBe(200);
    const storedReconnectBody = await storedReconnectRes.json();
    // F3: anyone but the owner gets an empty desk, never the made-up sample book.
    expect(storedReconnectBody.desk).toMatchObject({ sample: false, positions: [], orders: [], doneOrders: [], activity: [], account: { equity: null, buyingPower: null, dayPnl: null } });
    expect(storedReconnectBody.tradezero).toMatchObject({
      configured: true,
      connected: true,
      status: "reconnect",
      source: "none",
      canLocate: false,
    });
    expect(JSON.stringify(storedReconnectBody)).not.toContain("OWNERONLY");
    expect(readDeskSnapshotMock).not.toHaveBeenCalled();

    // Case 2: non-owner admin's connection transitions to reconnect during refresh
    connStore.rows.set(OTHER, {
      userId: OTHER,
      env: "paper",
      sealed: "v1.other.connected.sealed",
      accessExpiresAt: null,
      accountId: "OTHER-ACC-1",
      status: "connected",
      generation: GEN_2,
      createdAt: "2026-12-09T00:00:00Z",
      updatedAt: "2026-12-09T00:00:00Z",
    });
    relayReadMock.mockResolvedValueOnce({ ok: false, reconnect: true, status: 401 });
    const refreshReconnectRes = await deskGET();
    expect(refreshReconnectRes.status).toBe(200);
    const refreshReconnectBody = await refreshReconnectRes.json();
    // F3: anyone but the owner gets an empty desk, never the made-up sample book.
    expect(refreshReconnectBody.desk).toMatchObject({ sample: false, positions: [], orders: [], doneOrders: [], activity: [], account: { equity: null, buyingPower: null, dayPnl: null } });
    expect(refreshReconnectBody.tradezero).toMatchObject({
      configured: true,
      connected: true,
      status: "reconnect",
      source: "none",
      canLocate: false,
    });
    expect(JSON.stringify(refreshReconnectBody)).not.toContain("OWNERONLY");
    expect(readDeskSnapshotMock).not.toHaveBeenCalled();

    // Owner in reconnect state still falls back to the stored home-computer snapshot
    connStore.rows.set(ROB, {
      userId: ROB,
      env: "live",
      sealed: "v1.rob.reconnect.sealed",
      accessExpiresAt: null,
      accountId: "ROB-ACC-1",
      status: "reconnect",
      generation: GEN_1,
      createdAt: "2026-12-09T00:00:00Z",
      updatedAt: "2026-12-09T00:00:00Z",
    });
    auth.mockResolvedValue(rob);
    const ownerReconnectRes = await deskGET();
    expect(ownerReconnectRes.status).toBe(200);
    const ownerReconnectBody = await ownerReconnectRes.json();
    expect(ownerReconnectBody.desk.sample).toBe(false);
    expect(ownerReconnectBody.tradezero).toMatchObject({ status: "reconnect", source: "home-computer", canLocate: false });
    expect(ownerReconnectBody.desk.positions[0].symbol).toBe("OWNERONLY");
  });

  it("#617 never reads one admin's TradeZero connection for another: reads by auth.user.id", async () => {
    connStore.rows.set(ROB, {
      userId: ROB,
      env: "live",
      sealed: "v1.rob.private.sealed",
      accessExpiresAt: null,
      accountId: "ROB-LIVE-1",
      status: "connected",
      generation: GEN_1,
      createdAt: "2026-12-09T00:00:00Z",
      updatedAt: "2026-12-09T00:00:00Z",
    });

    // Other admin with no connection of their own -> reads by OTHER, never ROB, gets sample
    auth.mockResolvedValue(otherAdmin);
    const disconnectedRes = await deskGET();
    expect(disconnectedRes.status).toBe(200);
    expect(readConnectionMock).toHaveBeenCalledWith(OTHER);
    expect(readConnectionMock).not.toHaveBeenCalledWith(ROB);
    expect(relayReadMock).not.toHaveBeenCalled();
    const disconnectedBody = await disconnectedRes.json();
    // F3: anyone but the owner gets an empty desk, never the made-up sample book.
    expect(disconnectedBody.desk).toMatchObject({ sample: false, positions: [], orders: [], doneOrders: [], activity: [], account: { equity: null, buyingPower: null, dayPnl: null } });
    expect(disconnectedBody.tradezero).toMatchObject({ connected: false, status: "disconnected", source: "none", canLocate: false });
    expect(JSON.stringify(disconnectedBody)).not.toContain("ROB-LIVE-1");

    // Once the other admin connects their own account, the route reads OTHER's connection only
    readConnectionMock.mockClear();
    connStore.rows.set(OTHER, {
      userId: OTHER,
      env: "paper",
      sealed: "v1.other.own.sealed",
      accessExpiresAt: null,
      accountId: "OTHER-PAPER-1",
      status: "connected",
      generation: GEN_2,
      createdAt: "2026-12-09T00:00:00Z",
      updatedAt: "2026-12-09T00:00:00Z",
    });
    relayReadMock.mockImplementation(async ({ sealed, path }: { sealed: string; path: string }) => {
      expect(sealed).toBe("v1.other.own.sealed");
      if (path === "/v1/api/accounts") {
        return { ok: true, status: 200, data: [{ account: "OTHER-PAPER-1", accountType: "Paper", equity: 5000 }] };
      }
      if (path.startsWith("/v1/api/account/")) {
        return { ok: true, status: 200, data: { equity: 5000, buyingPower: 20000, accountType: "Paper" } };
      }
      if (path.endsWith("/pnl")) return { ok: true, status: 200, data: { dayPnl: 42 } };
      return { ok: true, status: 200, data: [] };
    });

    const ownRes = await deskGET();
    expect(ownRes.status).toBe(200);
    expect(readConnectionMock).toHaveBeenCalledWith(OTHER);
    expect(readConnectionMock).not.toHaveBeenCalledWith(ROB);
    const ownBody = await ownRes.json();
    expect(ownBody.desk.sample).toBe(false);
    expect(ownBody.tradezero).toMatchObject({
      connected: true,
      status: "connected",
      env: "paper",
      accountId: "OTHER-PAPER-1",
      source: "tradezero",
      canLocate: true,
    });
    expect(ownBody.desk.account.dayPnl).toBe(42);
  });
});

describe("#612 relay client nonces, timeouts, and store generation guard", () => {
  it("uses 15 s timeouts, sends unique X-Relay-Nonce in signed string, and preserves sealed on 502/503 replies", async () => {
    expect(RELAY_READ_TIMEOUT_MS).toBe(15_000);
    expect(RELAY_EXCHANGE_TIMEOUT_MS).toBe(15_000);

    const actualRelay = await vi.importActual<typeof import("@/lib/tradeZeroRelay")>("@/lib/tradeZeroRelay");
    const seenNonces = new Set<string>();
    const fakeNow = 1_750_000_000_000;

    const mockFetch: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      const headers = new Headers(init?.headers);
      const time = headers.get("x-relay-time") ?? "";
      const nonce = headers.get("x-relay-nonce") ?? "";
      const sig = headers.get("x-relay-signature") ?? "";
      const body = String(init?.body ?? "");

      expect(nonce).toMatch(/^[A-Za-z0-9_-]{22}$/);
      expect(seenNonces.has(nonce)).toBe(false);
      seenNonces.add(nonce);

      const expectedSig = signRelayBody(SHARED_KEY, {
        time,
        nonce,
        method: "POST",
        path: url.pathname,
        body,
      });
      expect(sig).toBe(expectedSig);

      if (url.pathname === "/exchange") {
        return new Response(JSON.stringify({ sealed: "v1.exchanged", accessExpiresAt: fakeNow + 600_000 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      // Return HTTP 502 with a rotated sealed blob -> readTradeZeroRelay must preserve it!
      return new Response(
        JSON.stringify({ error: "upstream_unreachable", sealed: "v1.saved.from.502", accessExpiresAt: fakeNow + 300_000 }),
        { status: 502, headers: { "content-type": "application/json" } },
      );
    };

    const config = { relayUrl: RELAY_URL, sharedKey: SHARED_KEY, redirectUri: DEFAULT_TRADEZERO_REDIRECT_URI };
    const ex = await exchangeTradeZeroCode(
      { code: "c1", env: "paper", redirectUri: DEFAULT_TRADEZERO_REDIRECT_URI },
      { config, fetchImpl: mockFetch, now: () => fakeNow },
    );
    expect(ex).toEqual({ ok: true, sealed: "v1.exchanged", accessExpiresAt: fakeNow + 600_000 });

    const r502 = await actualRelay.readTradeZeroRelay(
      { sealed: "v1.exchanged", path: "/v1/api/accounts" },
      { config, fetchImpl: mockFetch, now: () => fakeNow },
    );
    expect(r502).toEqual({
      ok: false,
      reconnect: false,
      retry: true,
      error: "relay_http_502",
      status: 502,
      sealed: "v1.saved.from.502",
      accessExpiresAt: fakeNow + 300_000,
    });
    expect(seenNonces.size).toBe(2);
  });

  it("store writes a new generation UUID on every upsert and rejects updates with stale generation", async () => {
    const actualStore = await vi.importActual<typeof import("@/lib/tradeZeroStore")>("@/lib/tradeZeroStore");
    let row: Record<string, unknown> | null = null;

    const fakeDb = {
      from: () => ({
        upsert: async (payload: Record<string, unknown>) => {
          row = { ...payload };
          return { error: null };
        },
        update: (patch: Record<string, unknown>) => {
          const filters: Record<string, unknown> = {};
          const builder = {
            eq: (col: string, val: unknown) => {
              filters[col] = val;
              return builder;
            },
            select: async () => {
              if (row && row.user_id === filters.user_id && row.generation === filters.generation) {
                row = { ...row, ...patch };
                return { data: [{ user_id: row.user_id }], error: null };
              }
              return { data: [], error: null };
            },
          };
          return builder;
        },
      }),
    };

    // First OAuth completion writes generation 1
    expect(
      await actualStore.upsertTradeZeroConnection(
        { userId: ROB, env: "paper", sealed: "v1.s1", accessExpiresAtMs: 1_750_000_600_000 },
        fakeDb as never,
      ),
    ).toBe("saved");
    const gen1 = String((row as Record<string, unknown> | null)?.generation ?? "");
    expect(gen1).toMatch(/^[0-9a-f-]{36}$/i);

    // Matching generation updates cleanly
    expect(
      await actualStore.updateTradeZeroConnection(ROB, gen1, { sealed: "v1.s1-refreshed" }, fakeDb as never),
    ).toBe("saved");
    expect((row as Record<string, unknown> | null)?.sealed).toBe("v1.s1-refreshed");

    // Second OAuth completion writes a brand new generation 2
    expect(
      await actualStore.upsertTradeZeroConnection(
        { userId: ROB, env: "live", sealed: "v1.s2", accessExpiresAtMs: 1_750_000_900_000 },
        fakeDb as never,
      ),
    ).toBe("saved");
    const gen2 = String((row as Record<string, unknown> | null)?.generation ?? "");
    expect(gen2).toMatch(/^[0-9a-f-]{36}$/i);
    expect(gen2).not.toBe(gen1);

    // Stale write carrying gen1 is dropped quietly and CANNOT overwrite gen2's row!
    expect(
      await actualStore.updateTradeZeroConnection(ROB, gen1, { status: "reconnect", sealed: "v1.stale" }, fakeDb as never),
    ).toBe("stale");
    expect((row as Record<string, unknown> | null)?.sealed).toBe("v1.s2");
    expect((row as Record<string, unknown> | null)?.status).toBe("connected");
  });
});

describe("#612 architectural invariant: chat app never calls TradeZero directly", () => {
  function walkFiles(dir: string): string[] {
    const out: string[] = [];
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) out.push(...walkFiles(full));
      else if (/\.(ts|tsx|mjs|js)$/.test(name)) out.push(full);
    }
    return out;
  }

  it("has zero references to webapi.tradezero.com or TradeZero order/locate endpoints in chat TradeZero code", () => {
    const root = process.cwd();
    const files = [
      ...walkFiles(resolve(root, "app/api/trading-desk/tradezero")),
      ...walkFiles(resolve(root, "app/api/chat/trading-desk")),
      ...walkFiles(resolve(root, "components/chat/tradingDesk")),
      resolve(root, "lib/tradeZeroConnect.ts"),
      resolve(root, "lib/tradeZeroRelay.ts"),
      resolve(root, "lib/tradeZeroMapper.ts"),
      resolve(root, "lib/tradeZeroStore.ts"),
      resolve(root, "lib/tradeZeroDesk.ts"),
      resolve(root, "lib/tradingDesk.ts"),
    ];

    const relayClientFile = resolve(root, "lib/tradeZeroRelay.ts");
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toContain("webapi.tradezero.com");
      expect(source, file).not.toContain("/oauth2/jwtexchange");
      if (file === relayClientFile) {
        // lib/tradeZeroRelay.ts may reference only the three allowed locate read paths.
        const stripped = source
          .replaceAll("/locates/history", "")
          .replaceAll("/locates/inventory", "");
        expect(stripped, file).not.toContain("/locates/");
        expect(source, file).not.toContain("/locates/sell");
        expect(source, file).not.toContain("/locates/cancel");
        expect(source, file).not.toContain("/locates/quote");
        expect(source, file).not.toContain("/locates/accept");
      } else {
        expect(source, file).not.toContain("/locates/");
        expect(source, file).not.toContain("/is-easy-to-borrow/");
      }
      expect(source, file).not.toContain("TZ_CLIENT_SECRET");
      expect(source, file).not.toContain("RELAY_SEAL_KEY");
    }
  });
});

describe("locates gate (Rob 12-14: owner and admins, own browser only)", () => {
  it("allows an admin browser and the owner; refuses members, API tokens and agents", async () => {
    const { canUseTradeZeroLocates } = await import("@/lib/tradeZeroConnect");
    const env = { CHAT_OWNER_USER_ID: "owner-1" };
    const admin = { ok: true as const, user: { id: "admin-1", email: "a@example.test", role: "admin" }, access: { admin: true } };
    const member = { ok: true as const, user: { id: "m-1", email: "m@example.test", role: "member" }, access: { admin: false } };
    expect(canUseTradeZeroLocates(admin as never, env)).toBe(true);
    expect(canUseTradeZeroLocates({ ...admin, apiToken: true } as never, env)).toBe(false);
    expect(canUseTradeZeroLocates({ ...admin, agent: { id: "x", name: "Bot" } } as never, env)).toBe(false);
    expect(canUseTradeZeroLocates(member as never, env)).toBe(false);
  });
});
