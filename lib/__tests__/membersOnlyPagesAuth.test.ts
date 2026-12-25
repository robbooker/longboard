import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

// The charts, scanner, command center and lab chart pages are for signed-in members. Their data
// routes spend paid keys (market data, filings, news) or read members' data, so each one must
// turn away a signed-out caller before anything outside is contacted, and the pages themselves
// must send a signed-out visitor to sign in and bring them back afterwards.

const m = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  from: vi.fn(),
  updateSession: vi.fn(),
  requestToken: vi.fn(),
  shortSellersGainers: vi.fn(),
}));

vi.mock("@/lib/auth", () => {
  const requireUser = () => m.getCurrentUser();
  const requireAdmin = async () => {
    const result = await m.getCurrentUser();
    if (!result.ok) return result;
    if (result.user.role !== "admin") return { ok: false, status: 403, error: "admin_only" };
    return result;
  };
  return { getCurrentUser: m.getCurrentUser, requireUser, requireAdmin };
});
vi.mock("@/lib/supabase/middleware", () => ({ updateSession: m.updateSession }));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ from: m.from }) }));
vi.mock("@ably/pubsub-server", () => ({ createHttpClient: () => ({ auth: { requestToken: m.requestToken } }) }));
vi.mock("@/lib/gainers/shortSellersGainers", () => ({ fetchShortSellersGainers: m.shortSellersGainers }));

import { middleware, config as middlewareConfig } from "@/middleware";
import { setRvolSharedCacheForTests } from "@/lib/scanners/rvolSharedCache";
import { sharedMemberAnswer } from "@/lib/memberRouteCache";
import { GET as newsGET } from "@/app/api/command/news/route";
import { GET as tickerGET } from "@/app/api/command/ticker/route";
import { GET as askEdgarGET } from "@/app/api/command2/askedgar-summary/route";
import { GET as chartBarsGET } from "@/app/api/command2/chart-bars/route";
import { GET as scannerGET } from "@/app/api/command2/rvol-scanner/route";
import { GET as scanner2GET } from "@/app/api/command2/rvol-scanner2/route";
import { GET as historyGET } from "@/app/api/command2/rvol-history/route";
import { GET as snapshotGET } from "@/app/api/command2/snapshot/route";
import { GET as weekSummaryGET } from "@/app/api/command2/week-summary/route";
import { GET as longingGET } from "@/app/api/command2/this-week-in-longing/route";
import { POST as briefingRequestPOST } from "@/app/api/briefings/request/route";
import { GET as briefingStatusGET } from "@/app/api/briefings/status/route";
import { GET as chartsGainersGET } from "@/app/api/charts/gainers/route";
import { GET as robListGET } from "@/app/api/charts/rob-list/route";
import { GET as chartTokenGET } from "@/app/api/ably/chart-token/route";

const SIGNED_OUT = { ok: false, status: 401, error: "unauthenticated" };
const MEMBER = { ok: true, user: { id: "acct-member", email: "member@example.test", role: "user" } };

const fetchMock = vi.fn();

function get(path: string): NextRequest {
  return new NextRequest(`https://app.test${path}`);
}
function post(path: string, body: unknown): NextRequest {
  return new NextRequest(`https://app.test${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}
/** A database query that accepts any chain of steps and answers with no rows. */
function emptyQuery(): unknown {
  const query: unknown = new Proxy(() => undefined, {
    get: (_target, step) => (step === "then" ? (resolve: (value: { data: null; error: null }) => void) => resolve({ data: null, error: null }) : () => query),
  });
  return query;
}
function memoryCache() {
  const store = new Map<string, unknown>();
  return { get: async (key: string) => store.get(key), set: async (key: string, value: unknown) => void store.set(key, value) };
}
/** Everything outside the app a route could reach: the network, the database, the live-chart token service, the gainers list. */
function outsideCalls(): number {
  return fetchMock.mock.calls.length + m.from.mock.calls.length + m.requestToken.mock.calls.length + m.shortSellersGainers.mock.calls.length;
}

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fetchMock);
  for (const name of ["POLYGON_API_KEY", "EXA_API_KEY", "ASKEDGAR_API_KEY", "ABLY_API_KEY", "SUPABASE_SERVICE_ROLE_KEY"]) vi.stubEnv(name, "test-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://db.test");
  setRvolSharedCacheForTests(memoryCache());
  m.getCurrentUser.mockResolvedValue(SIGNED_OUT);
  m.from.mockImplementation(() => emptyQuery());
  m.requestToken.mockResolvedValue({ token: "tok" });
  m.shortSellersGainers.mockResolvedValue({ tickers: [] });
});

afterEach(() => {
  setRvolSharedCacheForTests(null);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const memberRoutes: { name: string; call: () => Promise<Response> }[] = [
  { name: "GET /api/command/news", call: () => newsGET(get("/api/command/news?tickers=ABCD&limit=1")) },
  { name: "GET /api/command/ticker", call: () => tickerGET(get("/api/command/ticker?symbol=ABCD")) },
  { name: "GET /api/command2/askedgar-summary", call: () => askEdgarGET(get("/api/command2/askedgar-summary?ticker=ABCD")) },
  { name: "GET /api/command2/chart-bars", call: () => chartBarsGET(get("/api/command2/chart-bars?ticker=ABCD&res=5m")) },
  { name: "GET /api/command2/rvol-scanner", call: () => scannerGET(get("/api/command2/rvol-scanner?mode=intraday&resolution=5m")) },
  { name: "GET /api/command2/rvol-scanner2", call: () => scanner2GET(get("/api/command2/rvol-scanner2?mode=intraday&resolution=5m")) },
  { name: "GET /api/command2/rvol-history", call: () => historyGET(get("/api/command2/rvol-history?date=2026-10-16")) },
  { name: "GET /api/command2/snapshot", call: () => snapshotGET() },
  { name: "GET /api/command2/week-summary", call: () => weekSummaryGET() },
  { name: "GET /api/command2/this-week-in-longing", call: () => longingGET(get("/api/command2/this-week-in-longing?start=2026-10-12&end=2026-10-16")) },
  { name: "POST /api/briefings/request", call: () => briefingRequestPOST(post("/api/briefings/request", { ticker: "ABCD" })) },
  { name: "GET /api/briefings/status", call: () => briefingStatusGET(get("/api/briefings/status?ticker=ABCD")) },
  { name: "GET /api/charts/gainers", call: () => chartsGainersGET(get("/api/charts/gainers")) },
  { name: "GET /api/charts/rob-list", call: () => robListGET(get("/api/charts/rob-list")) },
  { name: "GET /api/ably/chart-token", call: () => chartTokenGET(get("/api/ably/chart-token?symbol=ABCD&res=1m")) },
];

describe("the data routes behind the members-only pages require sign-in", () => {
  for (const route of memberRoutes) {
    it(`${route.name}: signed out gets 401 and nothing outside is called`, async () => {
      const res = await route.call();
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "unauthenticated" });
      expect(outsideCalls()).toBe(0);
      // Nothing a shared cache in front of the app could keep and hand to the next caller.
      expect(res.headers.get("cache-control") ?? "").not.toContain("public");
    });

    it(`${route.name}: an account with no profile gets 403 and nothing outside is called`, async () => {
      m.getCurrentUser.mockResolvedValue({ ok: false, status: 403, error: "no_profile" });
      const res = await route.call();
      expect(res.status).toBe(403);
      expect(outsideCalls()).toBe(0);
    });

    it(`${route.name}: a signed-in member still gets through, and the answer is not kept by a shared cache`, async () => {
      m.getCurrentUser.mockResolvedValue(MEMBER);
      const res = await route.call();
      expect([401, 403]).not.toContain(res.status);
      expect(outsideCalls()).toBeGreaterThan(0);
      const cacheControl = res.headers.get("cache-control") ?? "";
      expect(cacheControl).not.toContain("public");
      expect(cacheControl).not.toContain("s-maxage");
    });
  }
});

describe("answers that used to be shared at the CDN are shared on the server for members", () => {
  it("builds once per key while fresh, and again once stale", async () => {
    const build = vi.fn(async () => ({ n: build.mock.calls.length }));
    expect(await sharedMemberAnswer("k", 60_000, build)).toEqual({ n: 1 });
    expect(await sharedMemberAnswer("k", 60_000, build)).toEqual({ n: 1 });
    expect(await sharedMemberAnswer("other", 60_000, build)).toEqual({ n: 2 });
    expect(await sharedMemberAnswer("k", -1, build)).toEqual({ n: 3 });
  });

  it("does not keep an answer the route says is incomplete", async () => {
    const build = vi.fn(async () => ({ errors: ["upstream"] }));
    await sharedMemberAnswer("partial", 60_000, build, (value) => value.errors.length === 0);
    await sharedMemberAnswer("partial", 60_000, build, (value) => value.errors.length === 0);
    expect(build).toHaveBeenCalledTimes(2);
  });

  it("a second member asking for the same filing summary costs no new outside lookups", async () => {
    m.getCurrentUser.mockResolvedValue(MEMBER);
    const first = await askEdgarGET(get("/api/command2/askedgar-summary?ticker=ABCD"));
    expect(first.status).toBe(200);
    const lookups = fetchMock.mock.calls.length;
    expect(lookups).toBeGreaterThan(0);
    const second = await askEdgarGET(get("/api/command2/askedgar-summary?ticker=ABCD"));
    expect(await second.json()).toEqual(await first.json());
    expect(fetchMock.mock.calls.length).toBe(lookups);
    // ...and a signed-out caller still gets nothing from that stored copy.
    m.getCurrentUser.mockResolvedValue(SIGNED_OUT);
    expect((await askEdgarGET(get("/api/command2/askedgar-summary?ticker=ABCD"))).status).toBe(401);
  });
});

describe("the live chart token", () => {
  it("is named for the signed-in member and covers one chart, read only", async () => {
    m.getCurrentUser.mockResolvedValue(MEMBER);
    const res = await chartTokenGET(get("/api/ably/chart-token?symbol=abcd&res=1m"));
    expect(res.status).toBe(200);
    expect(m.requestToken).toHaveBeenCalledWith({ clientId: "chart-user-acct-member", capability: { "private:chart:ABCD:1m": ["subscribe"] }, ttl: 10 * 60 * 1000 });
  });
});

const MEMBER_PAGES = [
  "/charts",
  "/charts/NVDA",
  "/scanner",
  "/scanner/history",
  "/scanner/this-week-in-longing",
  "/scanner/this-week-in-longing/stats",
  "/scanner/cmp",
  "/scanner2",
  "/scanner3",
  "/command2",
  "/command2/briefing/NVDA",
  "/command2/scanner",
  "/lab/chart",
  "/lab/chart2",
];
// Stay open: public pages, old links that only forward, and look-alike addresses.
const OPEN_PAGES = ["/", "/login", "/learn", "/updates", "/webinar", "/join/club", "/tv", "/chat", "/chat/quad", "/command2/chat", "/lab", "/lab/chart-webinar", "/lab/rvol-april", "/chartsy", "/scanner22", "/command22"];

function matches(pathname: string): boolean {
  return middlewareConfig.matcher.some((entry) => {
    if (typeof entry !== "string") return false;
    const base = entry.replace(/\/:path\*$/, "");
    return entry.endsWith("/:path*") ? pathname.startsWith(`${base}/`) : pathname === entry;
  });
}

describe("the members-only pages", () => {
  it("are all covered by the sign-in check, and public pages are not", () => {
    for (const page of MEMBER_PAGES) expect(matches(page), page).toBe(true);
    for (const page of OPEN_PAGES) expect(matches(page), page).toBe(false);
  });

  for (const page of MEMBER_PAGES) {
    it(`${page}: a signed-out visitor is sent to sign in and comes back to the same page`, async () => {
      m.updateSession.mockResolvedValue({ user: null, hasProfile: false, supabaseResponse: null });
      const res = await middleware(new NextRequest(`https://app.test${page}`));
      expect(res.status).toBe(307);
      const location = new URL(res.headers.get("location")!);
      expect(`${location.origin}${location.pathname}`).toBe("https://app.test/login");
      expect(location.searchParams.get("next")).toBe(page);
    });
  }

  it("keeps the visitor's exact chart layout in the way back", async () => {
    m.updateSession.mockResolvedValue({ user: null, hasProfile: false, supabaseResponse: null });
    const res = await middleware(new NextRequest("https://app.test/lab/chart2?date=2026-10-16&res=5m&c1=NVDA&c2=TSLA"));
    const location = new URL(res.headers.get("location")!);
    expect(location.searchParams.get("next")).toBe("/lab/chart2?date=2026-10-16&res=5m&c1=NVDA&c2=TSLA");
    expect([...location.searchParams.keys()]).toEqual(["next"]);
  });

  it("leaves the older signed-in pages' redirect as it was", async () => {
    m.updateSession.mockResolvedValue({ user: null, hasProfile: false, supabaseResponse: null });
    const res = await middleware(new NextRequest("https://app.test/workspace"));
    expect(res.headers.get("location")).toBe("https://app.test/login");
  });

  it("answers a signed-out call to a matched data route with 401, not a redirect", async () => {
    m.updateSession.mockResolvedValue({ user: null, hasProfile: false, supabaseResponse: null });
    const res = await middleware(new NextRequest("https://app.test/api/polygon/bars?ticker=NVDA"));
    expect(res.status).toBe(401);
  });

  // The pages are also opened inside frames and pop-out windows on the same site, and refresh
  // themselves; a member's request there carries the same session, so it must pass untouched.
  for (const page of ["/lab/chart2?date=2026-10-16&c1=NVDA", "/lab/chart?ticker=NVDA", "/scanner3?popout=1", "/charts/NVDA", "/command2"]) {
    it(`${page}: a signed-in member's request passes straight through, with no redirect`, async () => {
      const passThrough = NextResponse.next();
      m.updateSession.mockResolvedValue({ user: { id: "acct-member" }, hasProfile: true, supabaseResponse: passThrough });
      const headers = { "sec-fetch-dest": "iframe", "sec-fetch-site": "same-origin" };
      const res = await middleware(new NextRequest(`https://app.test${page}`, { headers }));
      expect(res).toBe(passThrough);
      expect(res.headers.get("location")).toBeNull();
    });
  }
});
