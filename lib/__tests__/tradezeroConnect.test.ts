import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { auth, relayReadMock, connStore } = vi.hoisted(() => ({
  auth: vi.fn(),
  relayReadMock: vi.fn(),
  connStore: {
    rows: new Map<string, Record<string, unknown>>(),
    deleted: 0,
    updates: [] as Array<Record<string, unknown>>,
  },
}));

vi.mock("@/lib/chatAuth", () => ({ requireChatUser: auth }));
vi.mock("@/lib/tradeZeroRelay", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/tradeZeroRelay")>();
  return {
    ...actual,
    readTradeZeroRelay: relayReadMock,
  };
});
vi.mock("@/lib/tradeZeroStore", () => ({
  readTradeZeroConnection: async (userId: string) => connStore.rows.get(userId) ?? null,
  updateTradeZeroConnection: async (userId: string, patch: Record<string, unknown>) => {
    connStore.updates.push({ userId, ...patch });
    const prev = connStore.rows.get(userId);
    if (prev) {
      connStore.rows.set(userId, {
        ...prev,
        ...(patch.sealed !== undefined ? { sealed: patch.sealed } : {}),
        ...(patch.accountId !== undefined ? { accountId: patch.accountId } : {}),
        ...(patch.status !== undefined ? { status: patch.status } : {}),
      });
    }
    return "saved" as const;
  },
  deleteTradeZeroConnection: async (userId: string) => {
    connStore.deleted += 1;
    connStore.rows.delete(userId);
    return "deleted" as const;
  },
}));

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
  invalidateTradeZeroDeskCache,
  loadTradeZeroDesk,
} from "@/lib/tradeZeroDesk";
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

beforeEach(() => {
  vi.stubEnv(CHAT_OWNER_ENV, ROB);
  vi.stubEnv(TRADEZERO_RELAY_URL_ENV, RELAY_URL);
  vi.stubEnv(TRADEZERO_RELAY_SHARED_KEY_ENV, SHARED_KEY);
  auth.mockResolvedValue(rob);
  relayReadMock.mockReset();
  connStore.rows.clear();
  connStore.deleted = 0;
  connStore.updates = [];
  invalidateTradeZeroDeskCache();
});

afterEach(() => {
  vi.unstubAllEnvs();
  auth.mockReset();
  invalidateTradeZeroDeskCache();
});

describe("#612 gate: canConnectTradeZero", () => {
  it("delegates to isChatOwner: allows owner browser sign-in only", () => {
    const env = { [CHAT_OWNER_ENV]: ROB };
    expect(canConnectTradeZero(rob, env)).toBe(true);
    expect(canConnectTradeZero({ ...rob, user: { id: OTHER } }, env)).toBe(false);
    expect(canConnectTradeZero({ ...rob, access: memberAccess }, env)).toBe(false);
    expect(canConnectTradeZero({ ...rob, apiToken: true }, env)).toBe(false);
    expect(canConnectTradeZero({ ...rob, agent: { id: "a1" } }, env)).toBe(false);
    expect(canConnectTradeZero({ ...rob, access: { ...adminAccess, botRooms: ["social"] } }, env)).toBe(false);
    expect(canConnectTradeZero(rob, {})).toBe(false);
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

  it("returns 404 for non-owners or when relay settings are missing, and 400 on bad env", async () => {
    expect(
      (await connectGET(new NextRequest("https://chat.robbooker.com/api/trading-desk/tradezero/connect?env=margin"))).status,
    ).toBe(400);

    auth.mockResolvedValue({ ...rob, user: { ...rob.user, id: OTHER } });
    expect(
      (await connectGET(new NextRequest("https://chat.robbooker.com/api/trading-desk/tradezero/connect?env=paper"))).status,
    ).toBe(404);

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

    const emptyAccount = mapTradeZeroAccount(undefined, "paper");
    expect(emptyAccount).toEqual({
      accountStatus: null,
      accountType: "Paper",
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
    expect(desk.accountType).toBe("Live");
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
      createdAt: "2026-12-08T00:00:00Z",
      updatedAt: "2026-12-08T00:00:00Z",
    };

    const r1 = await loadTradeZeroDesk(conn, {
      readRelay: readRelay as never,
      updateConnection: async (_id, patch) => {
        updates.push(patch);
        return "saved";
      },
      now: () => fakeNow,
    });
    expect(r1.kind).toBe("ok");
    expect(relayCalls).toBe(5);
    expect(updates).toEqual([
      { sealed: "v1.refreshed.sealed.blob", accessExpiresAtMs: fakeNow + 600_000, accountId: "ACC-1" },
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

  it("marks connection reconnect and logs UTC time + outcome without tokens when refresh fails", async () => {
    const logs: string[] = [];
    const updates: Array<Record<string, unknown>> = [];
    const conn = {
      userId: ROB,
      env: "live" as const,
      sealed: "v1.secret.sealed.blob",
      accessExpiresAt: null,
      accountId: "ACC-9",
      status: "connected" as const,
      createdAt: "2026-12-08T00:00:00Z",
      updatedAt: "2026-12-08T00:00:00Z",
    };

    const res = await loadTradeZeroDesk(conn, {
      readRelay: async () => ({ ok: false as const, reconnect: true as const, status: 401 as const }),
      updateConnection: async (_id, patch) => {
        updates.push(patch);
        return "saved";
      },
      now: () => Date.parse("2026-12-08T16:30:00.000Z"),
      log: (line) => logs.push(line),
    });

    expect(res).toEqual({ kind: "reconnect" });
    expect(updates).toEqual([{ status: "reconnect" }]);
    expect(logs).toHaveLength(1);
    const parsed = JSON.parse(logs[0]);
    expect(parsed.time).toBe("2026-12-08T16:30:00.000Z");
    expect(parsed.outcome).toBe("accounts_reconnect");
    expect(logs[0]).not.toContain("v1.secret.sealed.blob");
  });

  it("serves connected TradeZero desk from GET /api/chat/trading-desk and allows switching accounts & disconnecting", async () => {
    connStore.rows.set(ROB, {
      userId: ROB,
      env: "paper",
      sealed: "v1.sealed.test",
      accessExpiresAt: null,
      accountId: "ACC-1",
      status: "connected",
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
      source: "tradezero",
    });
    expect(deskJson.tradezero.accounts).toHaveLength(2);

    // Pick valid account ACC-2
    const pickGood = await accountPOST(
      new NextRequest("https://chat.robbooker.com/api/trading-desk/tradezero/account", {
        method: "POST",
        headers: { "content-type": "application/json", host: "chat.robbooker.com", origin: "https://chat.robbooker.com" },
        body: JSON.stringify({ accountId: "ACC-2" }),
      }),
    );
    expect(pickGood.status).toBe(200);
    expect(await pickGood.json()).toEqual({ ok: true, accountId: "ACC-2" });

    // Reject account not in /v1/api/accounts
    const pickBad = await accountPOST(
      new NextRequest("https://chat.robbooker.com/api/trading-desk/tradezero/account", {
        method: "POST",
        headers: { "content-type": "application/json", host: "chat.robbooker.com", origin: "https://chat.robbooker.com" },
        body: JSON.stringify({ accountId: "ACC-NOT-MINE" }),
      }),
    );
    expect(pickBad.status).toBe(400);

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

    for (const file of files) {
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toContain("webapi.tradezero.com");
      expect(source, file).not.toContain("/oauth2/jwtexchange");
      expect(source, file).not.toContain("/locates/");
      expect(source, file).not.toContain("TZ_CLIENT_SECRET");
      expect(source, file).not.toContain("RELAY_SEAL_KEY");
    }
  });
});
