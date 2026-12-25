import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";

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
    expect(await requireMarketMember()).toEqual({ ok: true, id: "acct-member", via: "longboard" });
  });

  it("a Longboard account with no profile but a member's chat sign-in is let in by the chat sign-in", async () => {
    m.getCurrentUser.mockResolvedValue(NO_PROFILE);
    m.requireChatUser.mockResolvedValue(CHAT_SHORTSCOUT);
    expect((await requireMarketMember()).ok).toBe(true);
  });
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
