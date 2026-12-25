import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// The older lookup routes spend paid keys (AI, research, market data), so each one must turn
// away a signed-out caller before any outside service is contacted.

const m = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  fetchResearchBrief: vi.fn(),
  fetchTopGainers: vi.fn(),
  from: vi.fn(),
  updateSession: vi.fn(),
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
vi.mock("@/lib/research-brief", () => ({ fetchResearchBrief: m.fetchResearchBrief }));
vi.mock("@/lib/gainers/topGainers", () => ({ fetchTopGainers: m.fetchTopGainers }));
vi.mock("@/lib/supabase/middleware", () => ({ updateSession: m.updateSession }));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ from: m.from }) }));

import { briefsForAnalysis, MAX_ANALYZE_BRIEFS } from "@/lib/research-format";
import type { ResearchBrief } from "@/types/research";
import { middleware, config as middlewareConfig } from "@/middleware";
import { POST as analyzePOST } from "@/app/api/analyze/route";
import { GET as researchGET } from "@/app/api/research/route";
import { GET as gainersGET } from "@/app/api/gainers/route";
import { GET as moversGET } from "@/app/api/command/movers/route";
import { GET as fundamentalsGET } from "@/app/api/command/fundamentals/route";
import { GET as filingsGET } from "@/app/api/command/filings/route";
import { GET as topGainersGET } from "@/app/api/command/manage/top-gainers/route";
import { GET as diagnosticsGET } from "@/app/api/command2/rvol-diagnostics/route";
import { GET as runDailyGET } from "@/app/api/research/run-daily/route";

const SIGNED_OUT = { ok: false, status: 401, error: "unauthenticated" };
const MEMBER = { ok: true, user: { id: "acct-member", email: "member@example.test", role: "user" } };
const ADMIN = { ok: true, user: { id: "acct-admin", email: "admin@example.test", role: "admin" } };

const fetchMock = vi.fn();

function get(path: string): NextRequest {
  return new NextRequest(`https://app.test${path}`);
}
function analyzeRequest(body: unknown): NextRequest {
  return new NextRequest("https://app.test/api/analyze", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}
function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => jsonResponse({}));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("ANTHROPIC_API_KEY", "test-anthropic");
  vi.stubEnv("POLYGON_API_KEY", "test-polygon");
  vi.stubEnv("FINNHUB_API_KEY", "test-finnhub");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://db.test");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-service");
  m.getCurrentUser.mockResolvedValue(SIGNED_OUT);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const memberRoutes: { name: string; call: () => Promise<Response> }[] = [
  { name: "POST /api/analyze", call: () => analyzePOST(analyzeRequest({ briefs: [{ ticker: "ABCD" }] })) },
  { name: "GET /api/research", call: () => researchGET(get("/api/research?ticker=ABCD")) },
  { name: "GET /api/gainers", call: () => gainersGET(get("/api/gainers?session=market")) },
  { name: "GET /api/command/movers", call: () => moversGET(get("/api/command/movers?kind=gainers&session=market")) },
  { name: "GET /api/command/fundamentals", call: () => fundamentalsGET(get("/api/command/fundamentals?symbol=ABCD")) },
  { name: "GET /api/command/filings", call: () => filingsGET(get("/api/command/filings?symbol=ABCD")) },
  { name: "GET /api/command/manage/top-gainers", call: () => topGainersGET(get("/api/command/manage/top-gainers")) },
];

describe("older lookup routes require sign-in", () => {
  for (const route of memberRoutes) {
    it(`${route.name}: signed out gets 401 and nothing outside is called`, async () => {
      const res = await route.call();
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "unauthenticated" });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(m.fetchResearchBrief).not.toHaveBeenCalled();
    });

    it(`${route.name}: an account with no profile gets 403 and nothing outside is called`, async () => {
      m.getCurrentUser.mockResolvedValue({ ok: false, status: 403, error: "no_profile" });
      const res = await route.call();
      expect(res.status).toBe(403);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(m.fetchResearchBrief).not.toHaveBeenCalled();
    });

    it(`${route.name}: a signed-in member still gets through`, async () => {
      m.getCurrentUser.mockResolvedValue(MEMBER);
      m.fetchResearchBrief.mockResolvedValue({ ticker: "ABCD" });
      const res = await route.call();
      expect([401, 403]).not.toContain(res.status);
      expect(fetchMock.mock.calls.length + m.fetchResearchBrief.mock.calls.length).toBeGreaterThan(0);
    });
  }
});

describe("/api/analyze", () => {
  beforeEach(() => m.getCurrentUser.mockResolvedValue(MEMBER));

  it("returns the analysis to a signed-in member", async () => {
    const analysis = { topPick: "ABCD", summary: "ok", analyses: [] };
    fetchMock.mockResolvedValue(jsonResponse({ content: [{ type: "text", text: JSON.stringify(analysis) }] }));
    const res = await analyzePOST(analyzeRequest({ briefs: [{ ticker: "ABCD" }] }));
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain("api.anthropic.com");
  });

  it("refuses more briefs than the page ever sends, without calling the AI", async () => {
    const briefs = Array.from({ length: 26 }, (_, i) => ({ ticker: `T${i}` }));
    const res = await analyzePOST(analyzeRequest({ briefs }));
    expect(res.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses an oversized brief, without calling the AI", async () => {
    const res = await analyzePOST(analyzeRequest({ briefs: [{ ticker: "A".repeat(70_000) }] }));
    expect(res.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a body with no usable briefs, without calling the AI", async () => {
    for (const body of [{}, { briefs: "ABCD" }, { briefs: [null] }]) {
      const res = await analyzePOST(analyzeRequest(body));
      expect(res.status).toBe(400);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("/api/research", () => {
  beforeEach(() => m.getCurrentUser.mockResolvedValue(MEMBER));

  it("looks up a normal ticker for a signed-in member", async () => {
    m.fetchResearchBrief.mockResolvedValue({ ticker: "BRK.B" });
    const res = await researchGET(get("/api/research?ticker=brk.b"));
    expect(res.status).toBe(200);
    expect(m.fetchResearchBrief).toHaveBeenCalledWith("BRK.B");
  });

  it("refuses anything that is not a ticker, without any lookup", async () => {
    for (const bad of ["what is the weather today", "../../v1/other", "ABCD?x=1", "A".repeat(11)]) {
      const res = await researchGET(get(`/api/research?ticker=${encodeURIComponent(bad)}`));
      expect(res.status).toBe(400);
    }
    expect(m.fetchResearchBrief).not.toHaveBeenCalled();
  });
});

describe("/api/command2/rvol-diagnostics (no page uses it)", () => {
  it("signed out gets 401 and the database is not read", async () => {
    const res = await diagnosticsGET(get("/api/command2/rvol-diagnostics"));
    expect(res.status).toBe(401);
    expect(m.from).not.toHaveBeenCalled();
  });

  it("a member who is not an admin gets 403 and the database is not read", async () => {
    m.getCurrentUser.mockResolvedValue(MEMBER);
    const res = await diagnosticsGET(get("/api/command2/rvol-diagnostics"));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "admin_only" });
    expect(m.from).not.toHaveBeenCalled();
  });

  it("an admin still gets the rows", async () => {
    m.getCurrentUser.mockResolvedValue(ADMIN);
    const rows = [{ ticker: "ABCD" }];
    const query: Record<string, unknown> = {};
    for (const step of ["select", "order", "limit", "eq"]) query[step] = () => query;
    query.then = (resolve: (value: { data: unknown; error: null }) => void) => resolve({ data: rows, error: null });
    m.from.mockReturnValue(query);
    const res = await diagnosticsGET(get("/api/command2/rvol-diagnostics?ticker=ABCD"));
    expect(res.status).toBe(200);
    expect((await res.json()).diagnostics).toEqual(rows);
  });
});

describe("the scheduled daily research run", () => {
  it("still works with no member session, reading gainers and research directly", async () => {
    vi.stubEnv("CRON_SECRET", "cron-test");
    m.fetchTopGainers.mockResolvedValue({ tickers: [{ ticker: "ABCD" }, { ticker: "WXYZ" }], fetchedAt: "now", mode: "market" });
    m.fetchResearchBrief.mockImplementation(async (ticker: string) => ({ ticker }));
    fetchMock.mockResolvedValue(jsonResponse({ content: [{ type: "text", text: "[]" }] }));
    const upsert = vi.fn(async () => ({ error: null }));
    m.from.mockReturnValue({ upsert });

    const res = await runDailyGET(new NextRequest("https://app.test/api/research/run-daily", { headers: { authorization: "Bearer cron-test" } }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(m.getCurrentUser).not.toHaveBeenCalled();
    expect(m.fetchResearchBrief.mock.calls.map((c) => c[0])).toEqual(["ABCD", "WXYZ"]);
    expect(body.rowsWritten).toBe(2);
    // The only outside call left in the route itself is the ranking; nothing goes back through our own routes.
    for (const call of fetchMock.mock.calls) expect(String(call[0])).not.toContain("/api/");
  });

  it("still refuses a caller without the schedule's secret", async () => {
    vi.stubEnv("CRON_SECRET", "cron-test");
    const res = await runDailyGET(new NextRequest("https://app.test/api/research/run-daily"));
    expect(res.status).toBe(401);
    expect(m.fetchTopGainers).not.toHaveBeenCalled();
  });
});

function brief(ticker: string, minutesAgo: number): ResearchBrief {
  return { ticker, market: null, fundamentals: null, news: null, status: "complete", errors: [], researchedAt: new Date(Date.UTC(2026, 0, 5, 15, 0) - minutesAgo * 60_000).toISOString() };
}

describe("what the research panel sends for analysis", () => {
  it("sends everything when the member has no more than the limit", () => {
    const briefs = Array.from({ length: MAX_ANALYZE_BRIEFS }, (_, i) => brief(`T${i}`, i));
    const picked = briefsForAnalysis(briefs);
    expect(picked.send).toBe(briefs);
    expect(picked.leftOut).toBe(0);
  });

  it("keeps only the most recent ones past the limit, in the order shown, and counts the rest", () => {
    // Shown oldest first here, so the oldest five are the ones to drop.
    const briefs = Array.from({ length: 30 }, (_, i) => brief(`T${i}`, 300 - i));
    const picked = briefsForAnalysis(briefs);
    expect(picked.send).toHaveLength(MAX_ANALYZE_BRIEFS);
    expect(picked.leftOut).toBe(5);
    expect(picked.send.map((b) => b.ticker)).toEqual(briefs.slice(5).map((b) => b.ticker));
  });

  it("drops the oldest wherever they sit in the list", () => {
    const briefs = [brief("OLD", 200), brief("NEW", 1), brief("MID", 50)];
    const picked = briefsForAnalysis(briefs, 2);
    expect(picked.send.map((b) => b.ticker)).toEqual(["NEW", "MID"]);
    expect(picked.leftOut).toBe(1);
  });

  it("what the panel sends for a member with many briefs is accepted by the route", async () => {
    m.getCurrentUser.mockResolvedValue(MEMBER);
    fetchMock.mockResolvedValue(jsonResponse({ content: [{ type: "text", text: JSON.stringify({ topPick: "T0", summary: "ok", analyses: [] }) }] }));
    const briefs = Array.from({ length: 60 }, (_, i) => brief(`T${i}`, i));
    const res = await analyzePOST(analyzeRequest({ briefs: briefsForAnalysis(briefs).send }));
    expect(res.status).toBe(200);
  });
});

describe("/surf needs sign-in like /workspace", () => {
  function matches(pathname: string): boolean {
    return middlewareConfig.matcher.some((entry) => {
      if (typeof entry !== "string") return false;
      const base = entry.replace(/\/:path\*$/, "");
      return entry.endsWith("/:path*") ? pathname.startsWith(`${base}/`) : pathname === entry;
    });
  }

  it("the sign-in check covers /surf and still covers /workspace", () => {
    expect(matches("/surf")).toBe(true);
    expect(matches("/surf/anything")).toBe(true);
    expect(matches("/workspace")).toBe(true);
    expect(matches("/surfing")).toBe(false);
  });

  it("a signed-out visitor to /surf is sent to the sign-in page", async () => {
    m.updateSession.mockResolvedValue({ user: null, hasProfile: false, supabaseResponse: null });
    const res = await middleware(new NextRequest("https://app.test/surf"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("https://app.test/login");
  });
});
