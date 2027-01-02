import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import * as nextStaticInfo from "next/dist/build/analysis/get-page-static-info";

// Next's own matcher compiler (it is there at run time; its type file does not list it).
const { getMiddlewareMatchers } = nextStaticInfo as unknown as { getMiddlewareMatchers: (matchers: string[], config: { basePath: string }) => { regexp: string }[] };

// The charts, scanner, command center and lab chart pages are for signed-in members: a Longboard
// sign-in or a chat member's sign-in, either one (lib/marketMember.ts). Their data routes spend
// paid keys (market data, filings, news) or read members' data, so each one must turn away
// everyone else before anything outside is contacted, and the pages themselves must send a
// signed-out visitor to sign in.

const m = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  requireChatUser: vi.fn(),
  from: vi.fn(),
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
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: m.requireChatUser }));
vi.mock("@/components/login/chatLoginFonts", () => ({ chatLoginFonts: "login-fonts" }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/command2/currentUser", () => ({ getCommand2CurrentUser: async () => null }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ from: m.from }) }));
vi.mock("@ably/pubsub-server", () => ({ createHttpClient: () => ({ auth: { requestToken: m.requestToken } }) }));
vi.mock("@/lib/gainers/shortSellersGainers", () => ({ fetchShortSellersGainers: m.shortSellersGainers }));

import { config as middlewareConfig } from "@/middleware";
import { requireMarketMember } from "@/lib/marketMember";
import { marketSignInHref, parseMarketReturnPath, requireMarketMemberPage } from "@/lib/marketMemberPage";
import ChatLogin from "@/app/chat/login/page";
import ChartsPage from "@/app/charts/page";
import ChartsTickerPage from "@/app/charts/[ticker]/page";
import ScannerPage from "@/app/scanner/page";
import ScannerHistoryPage from "@/app/scanner/history/page";
import LongingPage from "@/app/scanner/this-week-in-longing/page";
import LongingStatsPage from "@/app/scanner/this-week-in-longing/stats/page";
import Scanner2Page from "@/app/scanner2/page";
import Scanner3Page from "@/app/scanner3/page";
import Command2Page from "@/app/command2/page";
import BriefingPage from "@/app/command2/briefing/[ticker]/page";
import LabChartPage from "@/app/lab/chart/page";
import LabChart2Page from "@/app/lab/chart2/page";
import { setRvolSharedCacheForTests, writeShared } from "@/lib/scanners/rvolSharedCache";
import { sharedMemberAnswer } from "@/lib/memberRouteCache";
import { resetGhostPivotShare } from "@/lib/charts/ghostPivot";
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
import { GET as robListGET, PUT as robListPUT } from "@/app/api/charts/rob-list/route";
import { GET as chartTokenGET } from "@/app/api/ably/chart-token/route";
import { GET as polygonBarsGET } from "@/app/api/polygon/bars/route";

const SIGNED_OUT = { ok: false, status: 401, error: "unauthenticated" };
const NO_PROFILE = { ok: false, status: 403, error: "no_profile" };
const MEMBER = { ok: true, user: { id: "acct-member", email: "member@example.test", role: "user" } };

// What the chat's own check (requireChatUser) answers for each kind of chat sign-in.
const NO_ACCESS = { boardroom: false, longboard: false, shortscout: false, shortscoutMember: false, admin: false };
const chatSession = (access: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ ok: true, user: { id: "chat-acct", email: "", role: "user" }, access: { ...NO_ACCESS, ...access }, serverSession: true, ...extra });
const CHAT_CLUB = chatSession({ member: ["club-room", "gainers"] });
const CHAT_SHORTSCOUT = chatSession({ shortscout: true, shortscoutMember: true });
const CHAT_PAID_TIER = chatSession({ shortscoutMember: true });
const CHAT_HAND_GRANTED = chatSession({ member: ["rockwell"] });
// An expired, removed, lapsed or made-up chat sign-in: the chat answers 401 for all of them.
const CHAT_REFUSED = { ok: false, status: 401, error: "unauthenticated" };
const CHAT_DOWN = { ok: false, status: 503, error: "chat_unavailable" };
const CHAT_WEBINAR_ONLY = chatSession({ member: ["public-webinar"] });
const CHAT_API_TOKEN = chatSession({ member: ["club-room"] }, { apiToken: true });
const CHAT_AGENT = chatSession({ botRooms: ["main"] }, { agent: { id: "agent-1" } });
const CHAT_BOT = chatSession({ botRooms: ["main"] });

const CHAT_MEMBERS: [string, unknown][] = [["a club member", CHAT_CLUB], ["a ShortScout Mastermind member", CHAT_SHORTSCOUT], ["another paid ShortScout tier", CHAT_PAID_TIER], ["a member given access by hand", CHAT_HAND_GRANTED]];
const CHAT_NOT_MEMBERS: [string, unknown, number][] = [
  ["an expired, removed or invalid chat sign-in", CHAT_REFUSED, 401],
  ["a chat sign-in whose only access is the open webinar door", CHAT_WEBINAR_ONLY, 403],
  ["a chat API token", CHAT_API_TOKEN, 403],
  ["an agent token", CHAT_AGENT, 403],
  ["a bot account", CHAT_BOT, 403],
  ["the chat being unable to check", CHAT_DOWN, 503],
];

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
// A stand-in for the shared store. Like the real one it keeps a serialized copy (a JSON round
// trip), can refuse a write loudly, drop one silently, or fail a read.
const sets: { key: string; value: unknown; ttl?: number }[] = [];
const store = new Map<string, string>();
let failWrites = false;
let dropWrites = false;
let failNextReads = 0;
function memoryCache() {
  return {
    get: async (key: string) => {
      if (failNextReads > 0) {
        failNextReads -= 1;
        throw new Error("store read failed");
      }
      const text = store.get(key);
      return text === undefined ? undefined : JSON.parse(text);
    },
    set: async (key: string, value: unknown, options?: { ttl?: number }) => {
      if (failWrites) throw new Error("store refused the write");
      if (dropWrites) return;
      sets.push({ key, value, ttl: options?.ttl });
      store.set(key, JSON.stringify(value));
    },
  };
}
/** The store's own key for a member-route entry (lib/scanners/rvolSharedCache.ts adds the version). */
const stored = (suffix: string) => [...store.keys()].filter((key) => key.startsWith(`v1:member-route:${suffix}`));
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
  sets.length = 0;
  store.clear();
  resetGhostPivotShare();
  failWrites = false;
  dropWrites = false;
  failNextReads = 0;
  setRvolSharedCacheForTests(memoryCache());
  m.getCurrentUser.mockResolvedValue(SIGNED_OUT);
  m.requireChatUser.mockResolvedValue(CHAT_REFUSED);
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
  { name: "GET /api/polygon/bars", call: () => polygonBarsGET(get("/api/polygon/bars?ticker=ABCD&date=2026-10-16&res=1m")) },
  { name: "GET /api/ably/chart-token", call: () => chartTokenGET(get("/api/ably/chart-token?symbol=ABCD&res=1m")) },
];

describe("the data routes behind the members-only pages accept any signed-in member and nobody else", () => {
  for (const route of memberRoutes) {
    it(`${route.name}: no session gets 401 and nothing outside is called`, async () => {
      const res = await route.call();
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "unauthenticated" });
      expect(m.requireChatUser).toHaveBeenCalledTimes(1);
      expect(outsideCalls()).toBe(0);
      // Nothing a shared cache in front of the app could keep and hand to the next caller.
      expect(res.headers.get("cache-control") ?? "").not.toContain("public");
    });

    it(`${route.name}: a Longboard account with no profile and no chat sign-in gets 403`, async () => {
      m.getCurrentUser.mockResolvedValue(NO_PROFILE);
      const res = await route.call();
      expect(res.status).toBe(403);
      expect(outsideCalls()).toBe(0);
    });

    it(`${route.name}: a Longboard member gets through, and the answer is not kept by a shared cache`, async () => {
      m.getCurrentUser.mockResolvedValue(MEMBER);
      const res = await route.call();
      expect([401, 403, 503]).not.toContain(res.status);
      expect(outsideCalls()).toBeGreaterThan(0);
      // A Longboard sign-in never touches the chat's check.
      expect(m.requireChatUser).not.toHaveBeenCalled();
      const cacheControl = res.headers.get("cache-control") ?? "";
      expect(cacheControl).not.toContain("public");
      expect(cacheControl).not.toContain("s-maxage");
    });

    for (const [who, session] of CHAT_MEMBERS) {
      it(`${route.name}: ${who} with only a chat sign-in gets through`, async () => {
        m.requireChatUser.mockResolvedValue(session);
        const res = await route.call();
        expect([401, 403, 503]).not.toContain(res.status);
        expect(outsideCalls()).toBeGreaterThan(0);
        expect(res.headers.get("cache-control") ?? "").not.toContain("public");
      });
    }

    for (const [who, session, status] of CHAT_NOT_MEMBERS) {
      it(`${route.name}: ${who} is refused (${status}) and nothing outside is called`, async () => {
        m.requireChatUser.mockResolvedValue(session);
        const res = await route.call();
        expect(res.status).toBe(status);
        expect(outsideCalls()).toBe(0);
      });
    }
  }
});

describe("the chart's pivot is read once for the timeframes of one refresh, and only for members", () => {
  const chartBars = (res: string) => chartBarsGET(get(`/api/command2/chart-bars?ticker=ABCD&res=${res}&date=2026-10-16`));
  // The pivot's own Polygon read is the only daily-bar request these timeframes make.
  const dailyReads = () => fetchMock.mock.calls.filter(([url]) => String(url).includes("/range/1/day/")).length;

  it("three timeframes asked together make one pivot read, and a later one reuses it", async () => {
    m.getCurrentUser.mockResolvedValue(MEMBER);
    const answers = await Promise.all(["1m", "5m", "1h"].map(chartBars));
    expect(answers.map((res) => res.status)).toEqual([200, 200, 200]);
    expect(dailyReads()).toBe(1);
    const bodies = await Promise.all(answers.map((res) => res.json()));
    expect(bodies.every((body) => "ghostPivot" in body && JSON.stringify(body.ghostPivot) === JSON.stringify(bodies[0].ghostPivot))).toBe(true);
    expect((await chartBars("4h")).status).toBe(200);
    expect(dailyReads()).toBe(1);
  });

  it("the member check runs on every request, and someone refused gets nothing from the shared pivot", async () => {
    m.getCurrentUser.mockResolvedValue(MEMBER);
    expect((await chartBars("5m")).status).toBe(200);
    expect(m.getCurrentUser).toHaveBeenCalledTimes(1);
    expect((await chartBars("5m")).status).toBe(200);
    expect(m.getCurrentUser).toHaveBeenCalledTimes(2);

    m.getCurrentUser.mockResolvedValue(SIGNED_OUT);
    const before = outsideCalls();
    const refused = await chartBars("5m");
    expect(refused.status).toBe(401);
    expect(await refused.json()).toEqual({ error: "unauthenticated" });
    expect(m.getCurrentUser).toHaveBeenCalledTimes(3);
    expect(outsideCalls()).toBe(before);
  });

  it("a failed pivot read is not kept: the next request reads again", async () => {
    m.getCurrentUser.mockResolvedValue(MEMBER);
    fetchMock.mockImplementation(async (url: unknown) => (String(url).includes("/range/1/day/") ? new Response("no", { status: 500 }) : new Response("{}", { status: 200 })));
    expect((await chartBars("5m")).status).toBe(500);
    fetchMock.mockImplementation(async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } }));
    expect((await chartBars("5m")).status).toBe(200);
    expect(dailyReads()).toBe(2);
  });
});

describe("the member check itself", () => {
  it("hands the request to the chat's own check, so a token on it is judged by the chat's rules", async () => {
    const req = get("/api/command/ticker?symbol=ABCD");
    await requireMarketMember(req);
    expect(m.requireChatUser).toHaveBeenCalledWith(req);
  });

  it("says which sign-in let the member in", async () => {
    m.requireChatUser.mockResolvedValue(CHAT_CLUB);
    expect(await requireMarketMember()).toEqual({ ok: true, id: "chat-acct", via: "chat" });
    m.getCurrentUser.mockResolvedValue(MEMBER);
    expect(await requireMarketMember()).toEqual({ ok: true, id: "acct-member", via: "longboard", role: "user" });
  });

  it("a Longboard account with no profile but a member's chat sign-in is let in by the chat sign-in", async () => {
    m.getCurrentUser.mockResolvedValue(NO_PROFILE);
    m.requireChatUser.mockResolvedValue(CHAT_SHORTSCOUT);
    expect((await requireMarketMember()).ok).toBe(true);
  });
});

describe("answers that used to be shared at the CDN are shared on the server for members", () => {
  afterEach(() => vi.useRealTimers());

  it("builds once per key while fresh, and again once too old", async () => {
    const build = vi.fn(async () => ({ n: build.mock.calls.length }));
    expect(await sharedMemberAnswer("k", build, { freshMs: 60_000 })).toEqual({ n: 1 });
    expect(await sharedMemberAnswer("k", build, { freshMs: 60_000 })).toEqual({ n: 1 });
    expect(await sharedMemberAnswer("other", build, { freshMs: 60_000 })).toEqual({ n: 2 });
    expect(await sharedMemberAnswer("k", build, { freshMs: -1 })).toEqual({ n: 3 });
  });

  it("does not keep an answer the route says is incomplete", async () => {
    const build = vi.fn(async () => ({ errors: ["upstream"] }));
    const options = { freshMs: 60_000, keep: (value: { errors: string[] }) => value.errors.length === 0 };
    await sharedMemberAnswer("partial", build, options);
    await sharedMemberAnswer("partial", build, options);
    expect(build).toHaveBeenCalledTimes(2);
  });

  it("requests arriving together share one build", async () => {
    let finish: (value: string) => void = () => undefined;
    const build = vi.fn(() => new Promise<string>((resolve) => { finish = resolve; }));
    const all = Promise.all(Array.from({ length: 20 }, () => sharedMemberAnswer("together", build, { freshMs: 60_000 })));
    await vi.waitFor(() => expect(build).toHaveBeenCalledTimes(1));
    finish("done");
    expect(new Set(await all)).toEqual(new Set(["done"]));
    expect(build).toHaveBeenCalledTimes(1);
  });

  it("serves an older copy at once and rebuilds it afterwards, one rebuild however many ask", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-16T15:00:00Z"));
    const build = vi.fn(async () => `report ${build.mock.calls.length}`);
    const deferred: (() => Promise<void>)[] = [];
    const options = { freshMs: 5 * 60_000, staleMs: 60 * 60_000, defer: (work: () => Promise<void>) => void deferred.push(work) };
    expect(await sharedMemberAnswer("report", build, options)).toBe("report 1");
    expect(deferred).toHaveLength(0);

    // Ten minutes on: past fresh, inside the hour. Nobody waits, and only one rebuild is queued.
    vi.setSystemTime(new Date("2026-10-16T15:10:00Z"));
    const answers = await Promise.all(Array.from({ length: 10 }, () => sharedMemberAnswer("report", build, options)));
    expect(new Set(answers)).toEqual(new Set(["report 1"]));
    expect(build).toHaveBeenCalledTimes(1);
    expect(deferred).toHaveLength(1);

    await deferred[0]();
    expect(build).toHaveBeenCalledTimes(2);
    expect(await sharedMemberAnswer("report", build, options)).toBe("report 2");
    expect(deferred).toHaveLength(1);

    // Past the hour as well: too old to serve, so this one waits for the rebuild.
    vi.setSystemTime(new Date("2026-10-16T17:00:00Z"));
    expect(await sharedMemberAnswer("report", build, options)).toBe("report 3");
    expect(deferred).toHaveLength(1);
  });

  it("does not start a second rebuild while another server's is under way", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-16T15:00:00Z"));
    const build = vi.fn(async () => `report ${build.mock.calls.length}`);
    const deferred: (() => Promise<void>)[] = [];
    const options = { freshMs: 5 * 60_000, staleMs: 60 * 60_000, defer: (work: () => Promise<void>) => void deferred.push(work) };
    await sharedMemberAnswer("claimed", build, options);
    vi.setSystemTime(new Date("2026-10-16T15:10:00Z"));
    // Another server has just claimed the rebuild (its marker is in the shared store).
    await writeShared("member-route:claimed:rebuilding", "other-server");
    expect(await sharedMemberAnswer("claimed", build, options)).toBe("report 1");
    await deferred[0]();
    expect(build).toHaveBeenCalledTimes(1);
    // Its claim lapses after two minutes, so a rebuild that never finished is retried.
    vi.setSystemTime(new Date("2026-10-16T15:13:00Z"));
    await sharedMemberAnswer("claimed", build, options);
    await deferred[1]();
    expect(build).toHaveBeenCalledTimes(2);
  });

  it("a failed background rebuild is logged and the older copy keeps being served", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-16T15:00:00Z"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let fail = false;
    const build = vi.fn(async () => {
      if (fail) throw new Error("upstream down");
      return "report 1";
    });
    const deferred: (() => Promise<void>)[] = [];
    const options = { freshMs: 5 * 60_000, staleMs: 60 * 60_000, defer: (work: () => Promise<void>) => void deferred.push(work) };
    await sharedMemberAnswer("flaky", build, options);
    vi.setSystemTime(new Date("2026-10-16T15:10:00Z"));
    fail = true;
    expect(await sharedMemberAnswer("flaky", build, options)).toBe("report 1");
    await expect(deferred[0]()).resolves.toBeUndefined();
    expect(logged).toHaveBeenCalledWith("member_route_cache_rebuild_failed", "flaky", "upstream down");
    expect(await sharedMemberAnswer("flaky", build, options)).toBe("report 1");
    logged.mockRestore();
  });

  it("stores a full 31-day weekly report in pieces under the store's 2 MB item limit, and reads it back whole", async () => {
    // The route reads at most 2,000 signals; each is about 0.9 KB of JSON at its longest.
    const signal = (i: number) => ({
      alertKey: `2026-10-16:ABCDE:5m:1760621100:openingRangeHigh:${i}`, etDate: "2026-10-16", ticker: "ABCDE", signalUnixSeconds: 1760621100, signalTimeEt: "2026-10-16 09:45:00 ET",
      detectedAt: "2026-10-16T13:45:20.123456+00:00", detectionDelayMinutes: 0.3353333333333333, signalRvol: 12.345678901234567, signalPrice: 3.4567, signalDayMovePct: 45.678901234567894,
      breakoutMode: "openingRangeHigh", rvolMethod: "historicalTimeOfDay", signalOrigin: "historical_backtest", status: "skipped", stale: false, volumeAtSignal: 12345678, dayVolume: 123456789,
      close4pm: 3.4567, close8pm: 3.4567, dayMove8pmPct: 45.678901234567894, return4pmPct: -12.345678901234567, return8pmPct: -12.345678901234567, maxFavorablePct: 23.456789012345678,
      maxAdversePct: -23.456789012345678, target20Hit: true, target20TimeEt: "2026-10-16 10:35:00 ET", pnl4pm: -123.45678901234567, pnl8pm: -123.45678901234567, pnlTargetOr8pm: 200.00000000000003,
    });
    const report = { weekStart: "2026-09-16", weekEnd: "2026-10-16", signals: Array.from({ length: 2_000 }, (_, i) => signal(i)) };
    expect(JSON.stringify(report).length).toBeGreaterThan(1_700_000);
    const build = vi.fn(async () => report);
    expect(await sharedMemberAnswer("big", build, { freshMs: 60_000 })).toEqual(report);
    expect(sets.length).toBeGreaterThan(2);
    for (const item of sets) expect(Buffer.byteLength(JSON.stringify(item.value), "utf8")).toBeLessThan(1_300_000);
    expect(await sharedMemberAnswer("big", build, { freshMs: 60_000 })).toEqual(report);
    expect(build).toHaveBeenCalledTimes(1);
  });

  it("a write the store refuses is logged, and the member still gets the answer", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    failWrites = true;
    const build = vi.fn(async () => ({ ok: true }));
    expect(await sharedMemberAnswer("refused", build, { freshMs: 60_000 })).toEqual({ ok: true });
    expect(logged.mock.calls.map((call) => call[0])).toContain("rvol_shared_cache_write_failed");
    expect(logged.mock.calls.map((call) => call[0])).toContain("member_route_cache_write_failed");
    failWrites = false;
    expect(await sharedMemberAnswer("refused", build, { freshMs: 60_000 })).toEqual({ ok: true });
    expect(build).toHaveBeenCalledTimes(2);
    logged.mockRestore();
  });

  it("a write the store drops without saying so is noticed and logged", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    dropWrites = true;
    expect(await sharedMemberAnswer("dropped", async () => ({ ok: true }), { freshMs: 60_000 })).toEqual({ ok: true });
    expect(logged.mock.calls.map((call) => call[0])).toEqual(["member_route_cache_write_failed"]);
    logged.mockRestore();
  });

  it("a missing piece means a rebuild, never a broken or partial answer", async () => {
    const big = { text: "a".repeat(900_000) };
    const build = vi.fn(async () => big);
    await sharedMemberAnswer("holey", build, { freshMs: 60_000 });
    const pieces = stored("holey:").filter((key) => !key.endsWith(":rebuilding"));
    expect(pieces.length).toBe(3);
    store.delete(pieces[1]);
    expect(await sharedMemberAnswer("holey", build, { freshMs: 60_000 })).toEqual(big);
    expect(build).toHaveBeenCalledTimes(2);
    // The rebuilt copy is whole again.
    expect(await sharedMemberAnswer("holey", build, { freshMs: 60_000 })).toEqual(big);
    expect(build).toHaveBeenCalledTimes(2);
  });

  it("a character that falls on a piece boundary is never cut in half", async () => {
    // 399,998 one-unit characters, the opening quote, then two-unit emoji: the 400,000th unit is the first half of one.
    const value = `${"é".repeat(399_998)}${"😀".repeat(300_000)}`;
    const build = vi.fn(async () => value);
    expect(await sharedMemberAnswer("emoji", build, { freshMs: 60_000 })).toBe(value);
    const pieces = sets.filter((item) => typeof (item.value as { value?: { text?: unknown } }).value?.text === "string").map((item) => (item.value as { value: { text: string } }).value.text);
    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) expect(piece.isWellFormed()).toBe(true);
    expect(pieces.some((piece) => piece.length === 399_999)).toBe(true);
    expect(await sharedMemberAnswer("emoji", build, { freshMs: 60_000 })).toBe(value);
    expect(build).toHaveBeenCalledTimes(1);
  });

  it("data stored under another key or another copy is never returned, only rebuilt", async () => {
    const build = vi.fn(async () => ({ owner: "mine" }));
    await sharedMemberAnswer("other", async () => ({ owner: "theirs" }), { freshMs: 60_000 });
    await sharedMemberAnswer("mine", build, { freshMs: 60_000 });
    const [mineHead] = stored("mine").filter((key) => key === "v1:member-route:mine");
    const [otherHead] = stored("other").filter((key) => key === "v1:member-route:other");
    // The store's 32-bit key hash sent "mine" to the other key's head...
    const original = store.get(mineHead)!;
    store.set(mineHead, store.get(otherHead)!);
    expect(await sharedMemberAnswer("mine", build, { freshMs: 60_000 })).toEqual({ owner: "mine" });
    expect(build).toHaveBeenCalledTimes(2);
    // ...or one piece of this key's copy was replaced by a piece of a different copy.
    const currentId = JSON.parse(store.get(mineHead)!).value.id as string;
    const [piece] = stored(`mine:${currentId}:`);
    const foreign = JSON.parse(store.get(piece)!);
    foreign.value.id = "another-copy";
    foreign.value.text = JSON.stringify({ owner: "theirs" });
    store.set(piece, JSON.stringify(foreign));
    expect(await sharedMemberAnswer("mine", build, { freshMs: 60_000 })).toEqual({ owner: "mine" });
    expect(build).toHaveBeenCalledTimes(3);
    expect(original).toContain("mine");
  });

  it("one failed read of the stored copy is retried instead of forcing a rebuild", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const build = vi.fn(async () => ({ n: 1 }));
    await sharedMemberAnswer("blip", build, { freshMs: 60_000 });
    failNextReads = 1;
    expect(await sharedMemberAnswer("blip", build, { freshMs: 60_000 })).toEqual({ n: 1 });
    expect(build).toHaveBeenCalledTimes(1);
    logged.mockRestore();
  });

  it("stored copies live about as long as they can be served: a live scan a minute, the weekly report a little over its hour", async () => {
    m.getCurrentUser.mockResolvedValue(MEMBER);
    await scannerGET(get("/api/command2/rvol-scanner?mode=longTerm&source=live"));
    const live = sets.filter((item) => item.key.includes("member-route:scanner-live"));
    expect(live.length).toBeGreaterThan(0);
    for (const item of live) expect(item.ttl).toBe(60);
    sets.length = 0;
    await longingGET(get("/api/command2/this-week-in-longing?start=2026-10-12&end=2026-10-16"));
    const report = sets.filter((item) => item.key.includes("member-route:longing"));
    expect(report.length).toBeGreaterThan(0);
    for (const item of report) expect(item.ttl).toBe(65 * 60 + 5 * 60);
  });

  it("an answer too large to share at all is logged, not stored, and still returned", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const huge = "x".repeat(10_000_000);
    expect(await sharedMemberAnswer("huge", async () => huge, { freshMs: 60_000 })).toBe(huge);
    expect(sets).toHaveLength(0);
    expect(logged.mock.calls[0][0]).toBe("member_route_cache_write_failed");
    logged.mockRestore();
  });

  it("the filing summary is really kept for 12 hours, and the scanner's own entries keep their 6", async () => {
    m.getCurrentUser.mockResolvedValue(MEMBER);
    await askEdgarGET(get("/api/command2/askedgar-summary?ticker=ABCD"));
    expect(sets.length).toBeGreaterThan(0);
    for (const item of sets) expect(item.ttl).toBe(12 * 60 * 60);
    sets.length = 0;
    await writeShared("scan:2026-10-16:5m", { hits: [] });
    expect(sets[0].ttl).toBe(6 * 60 * 60);
  });

  it("a live scan asked for by many members at once, and again within seconds, runs once", async () => {
    m.getCurrentUser.mockResolvedValue(MEMBER);
    const url = "/api/command2/rvol-scanner?mode=longTerm&source=live";
    const first = await Promise.all(Array.from({ length: 8 }, () => scannerGET(get(url))));
    const bodies = await Promise.all(first.map((res) => res.json()));
    const afterFirst = outsideCalls();
    expect(afterFirst).toBeGreaterThan(0);
    for (const body of bodies) expect(body).toEqual(bodies[0]);
    expect(first[0].status).toBe(200);
    const again = await scannerGET(get(url));
    expect(await again.json()).toEqual(bodies[0]);
    expect(outsideCalls()).toBe(afterFirst);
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
    // A chat-only member shares the same stored copy...
    m.getCurrentUser.mockResolvedValue(SIGNED_OUT);
    m.requireChatUser.mockResolvedValue(CHAT_CLUB);
    const third = await askEdgarGET(get("/api/command2/askedgar-summary?ticker=ABCD"));
    expect(third.status).toBe(200);
    expect(fetchMock.mock.calls.length).toBe(lookups);
    // ...and a signed-out caller still gets nothing from it.
    m.requireChatUser.mockResolvedValue(CHAT_REFUSED);
    expect((await askEdgarGET(get("/api/command2/askedgar-summary?ticker=ABCD"))).status).toBe(401);
  });
});

describe("the live chart token", () => {
  it("is named for a chat-only member's chat account and covers one chart, read only", async () => {
    m.requireChatUser.mockResolvedValue(CHAT_CLUB);
    const res = await chartTokenGET(get("/api/ably/chart-token?symbol=abcd&res=1m"));
    expect(res.status).toBe(200);
    expect(m.requestToken).toHaveBeenCalledWith({ clientId: "chart-user-chat-acct", capability: { "private:chart:ABCD:1m": ["subscribe"] }, ttl: 10 * 60 * 1000 });
  });

  it("is named for the signed-in member and covers one chart, read only", async () => {
    m.getCurrentUser.mockResolvedValue(MEMBER);
    const res = await chartTokenGET(get("/api/ably/chart-token?symbol=abcd&res=1m"));
    expect(res.status).toBe(200);
    expect(m.requestToken).toHaveBeenCalledWith({ clientId: "chart-user-acct-member", capability: { "private:chart:ABCD:1m": ["subscribe"] }, ttl: 10 * 60 * 1000 });
  });
});

type PageCase = { address: string; signIn: string; open: () => unknown };
const sp = (params: Record<string, string>) => Promise.resolve(params);
const MEMBER_PAGES: PageCase[] = [
  { address: "/charts", signIn: "/charts", open: () => ChartsPage() },
  { address: "/charts/nvda", signIn: "/charts/NVDA", open: () => ChartsTickerPage({ params: Promise.resolve({ ticker: "nvda" }) }) },
  { address: "/scanner", signIn: "/scanner", open: () => ScannerPage() },
  { address: "/scanner/history?date=2026-10-16", signIn: "/scanner/history?date=2026-10-16", open: () => ScannerHistoryPage({ searchParams: sp({ date: "2026-10-16" }) }) },
  { address: "/scanner/this-week-in-longing?start=2026-10-12&end=2026-10-16", signIn: "/scanner/this-week-in-longing?start=2026-10-12&end=2026-10-16", open: () => LongingPage({ searchParams: sp({ start: "2026-10-12", end: "2026-10-16" }) }) },
  { address: "/scanner/this-week-in-longing/stats", signIn: "/scanner/this-week-in-longing/stats", open: () => LongingStatsPage() },
  { address: "/scanner2", signIn: "/scanner2", open: () => Scanner2Page() },
  { address: "/scanner3?popout=1", signIn: "/scanner3?popout=1", open: () => Scanner3Page({ searchParams: sp({ popout: "1" }) }) },
  { address: "/command2", signIn: "/command2", open: () => Command2Page() },
  { address: "/command2/briefing/nvda", signIn: "/command2/briefing/NVDA", open: () => BriefingPage({ params: Promise.resolve({ ticker: "nvda" }) }) },
  { address: "/lab/chart?ticker=NVDA&date=2026-10-16", signIn: "/lab/chart?ticker=NVDA&date=2026-10-16", open: () => LabChartPage({ searchParams: sp({ ticker: "NVDA", date: "2026-10-16" }) }) },
  { address: "/lab/chart2?date=2026-10-16&res=5m&c1=NVDA&c2=TSLA", signIn: "/lab/chart2?date=2026-10-16&res=5m&c1=NVDA&c2=TSLA", open: () => LabChart2Page({ searchParams: sp({ date: "2026-10-16", res: "5m", c1: "NVDA", c2: "TSLA" }) }) },
];

describe("the members-only pages", () => {
  for (const page of MEMBER_PAGES) {
    const signInAt = `redirect:/chat/login?from=${encodeURIComponent(page.signIn)}`;

    it(`${page.address}: a visitor with no session is sent to sign in before anything is loaded`, async () => {
      await expect(Promise.resolve().then(page.open)).rejects.toThrow(signInAt);
      expect(outsideCalls()).toBe(0);
    });

    for (const [who, session, status] of CHAT_NOT_MEMBERS) {
      it(`${page.address}: ${who} does not get the page`, async () => {
        m.requireChatUser.mockResolvedValue(session);
        await expect(Promise.resolve().then(page.open)).rejects.toThrow(status === 503 ? "member_check_unavailable" : signInAt);
        expect(outsideCalls()).toBe(0);
      });
    }

    it(`${page.address}: a Longboard member gets the page, with no redirect`, async () => {
      m.getCurrentUser.mockResolvedValue(MEMBER);
      expect(await page.open()).toBeTruthy();
      expect(m.requireChatUser).not.toHaveBeenCalled();
    });

    for (const [who, session] of CHAT_MEMBERS) {
      it(`${page.address}: ${who} with only a chat sign-in gets the page, with no redirect`, async () => {
        m.requireChatUser.mockResolvedValue(session);
        expect(await page.open()).toBeTruthy();
      });
    }
  }

  it("every page file under the members-only addresses starts with the member check (or only forwards)", () => {
    const roots = ["app/charts", "app/scanner", "app/scanner2", "app/scanner3", "app/command2", "app/lab/chart", "app/lab/chart2"];
    const pages: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name === "page.tsx") pages.push(full);
      }
    };
    for (const root of roots) walk(path.join(process.cwd(), root));
    expect(pages.length).toBeGreaterThanOrEqual(MEMBER_PAGES.length);
    for (const file of pages) {
      const source = readFileSync(file, "utf8");
      const relative = path.relative(process.cwd(), file);
      // Old addresses that only send the visitor on, and the CMP scanner, which keeps its own Longboard-only check.
      const forwards = /^\s*(permanentRedirect|redirect)\("\/(scanner|scanner2|scanner3|chat)"\);$/m.test(source) && source.split("\n").length < 8;
      if (forwards || relative === "app/scanner/cmp/page.tsx") continue;
      expect(source, relative).toContain("await requireMarketMemberPage(");
    }
  });

  it("only /api/polygon/bars leaves the Longboard-only matcher; the other /api/polygon routes stay in it", () => {
    const entries = middlewareConfig.matcher.filter((item): item is string => typeof item === "string" && item.startsWith("/api/polygon"));
    expect(entries).toHaveLength(1);
    // Compiled the way Next compiles it for the running app.
    const [compiled] = getMiddlewareMatchers(entries, { basePath: "" });
    const covered = new RegExp(compiled.regexp);
    expect(covered.test("/api/polygon/bars")).toBe(false);
    for (const other of ["/api/polygon/l2", "/api/polygon/quotes", "/api/polygon/trades", "/api/polygon/bars/extra", "/api/polygon/barsx", "/api/polygon/bars\n", "/api/polygon/l2\nx"]) expect(covered.test(other), JSON.stringify(other)).toBe(true);
  });

  it("are not in the Longboard-only sign-in matcher, which would turn chat members away", () => {
    for (const entry of middlewareConfig.matcher) {
      if (typeof entry !== "string") continue;
      expect(entry).not.toMatch(/^\/(charts|scanner|scanner2|scanner3|command2|lab)(\/|$)/);
    }
  });
});

describe("the way back after sign-in", () => {
  it("accepts only a members-only page's own plain address", () => {
    for (const good of ["/charts", "/charts/NVDA", "/scanner/history?date=2026-10-16", "/lab/chart2?date=2026-10-16&res=5m&c1=NVDA", "/scanner3?popout=1", "/command2/briefing/BRK.B"]) {
      expect(parseMarketReturnPath(good), good).toBe(good);
    }
    const bad: unknown[] = [
      "https://evil.example/charts", "//evil.example/charts", "/\\evil.example", "/charts//evil.example", "/charts/../admin", "/charts?next=https://evil.example",
      "/chartsy", "/admin", "/chat", "/login", "/lab", "/lab/chart-webinar", "/api/command/ticker", "charts", " /charts", "/charts#x", "/charts\n", "javascript:alert(1)",
      `/charts?${"a".repeat(400)}`, ["/charts"], ["/charts", "/scanner"], "", null, undefined, 7,
    ];
    for (const value of bad) expect(parseMarketReturnPath(value), String(value)).toBeNull();
  });

  it("drops settings it cannot carry safely and keeps the page", () => {
    expect(marketSignInHref("/lab/chart2", { c1: "NVDA", note: "a b<script>" })).toBe(`/chat/login?from=${encodeURIComponent("/lab/chart2?c1=NVDA&note=a+b%3Cscript%3E")}`);
    expect(marketSignInHref("/lab/chart2", { c1: "x".repeat(400) })).toBe(`/chat/login?from=${encodeURIComponent("/lab/chart2")}`);
    expect(marketSignInHref("/somewhere-else")).toBe("/chat/login");
  });

  it("a chat member who is let in is not redirected, and the chat being down is an error, not a sign-in loop", async () => {
    m.requireChatUser.mockResolvedValue(CHAT_CLUB);
    await expect(requireMarketMemberPage("/charts")).resolves.toBeUndefined();
    m.requireChatUser.mockResolvedValue(CHAT_DOWN);
    await expect(requireMarketMemberPage("/charts")).rejects.toThrow("member_check_unavailable");
  });

  it("the sign-in page sends a Rob Booker account back to the page, and leaves the other sign-ins as they were", async () => {
    const from = "/lab/chart2?date=2026-10-16&c1=NVDA";
    const html = renderToStaticMarkup(await ChatLogin({ searchParams: Promise.resolve({ from }) }));
    expect(html).toContain(`href="/login?next=${encodeURIComponent(from)}"`);
    expect(html).toContain('href="/api/chat/login/start?room=main"');
    expect(html).toContain('href="/join/club"');
  });

  it("the sign-in page ignores a way back that is not a members-only page", async () => {
    for (const from of ["https://evil.example", "//evil.example", "/admin", "/chat?room=main", ["/charts", "/scanner"]]) {
      const html = renderToStaticMarkup(await ChatLogin({ searchParams: Promise.resolve({ from: from as string }) }));
      expect(html).toContain(`href="/login?next=${encodeURIComponent("/chat?room=main")}"`);
      expect(html).not.toContain("evil.example");
    }
  });
});

describe("shared chart list", () => {
  const owner = "00000000-0000-4000-8000-000000000001";
  const other = "00000000-0000-4000-8000-000000000002";

  it.each([
    { name: "owner", setting: owner, id: owner, role: "admin", canEdit: true },
    { name: "another admin", setting: owner, id: other, role: "admin", canEdit: false },
    { name: "ordinary member", setting: owner, id: owner, role: "user", canEdit: false },
    { name: "missing setting", setting: undefined, id: owner, role: "admin", canEdit: false },
    { name: "invalid setting", setting: "invalid", id: owner, role: "admin", canEdit: false },
  ])("enforces edit permission for $name", async ({ setting, id, role, canEdit }) => {
    vi.stubEnv("CHAT_OWNER_ACCOUNT_ID", setting);
    m.getCurrentUser.mockResolvedValue({ ok: true, user: { ...MEMBER.user, id, role } });
    const path = "/api/charts/rob-list";
    const read = await robListGET(get(path));
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({ canEdit, symbols: expect.any(Array), updatedAt: null });
    m.from.mockClear();
    const write = await robListPUT(new NextRequest("https://app.test" + path, {
      method: "PUT", body: JSON.stringify({ symbols: ["ABC"] }),
    }));
    expect(write.status).toBe(canEdit ? 200 : 403);
    if (canEdit) {
      expect(m.from).toHaveBeenCalledWith("chart_shared_watchlists");
      expect(await write.json()).toEqual({ canEdit: true, symbols: expect.any(Array), updatedAt: null });
    } else {
      expect(m.from).not.toHaveBeenCalled();
      expect(await write.json()).toEqual({ error: role === "admin" ? "rob_list_editor_only" : "admin_only" });
    }
  });

  it("keeps chat members read-only", async () => {
    m.requireChatUser.mockResolvedValue(chatSession({ longboard: true }));
    expect(await (await robListGET(get("/api/charts/rob-list"))).json()).toMatchObject({ canEdit: false });
  });
});
