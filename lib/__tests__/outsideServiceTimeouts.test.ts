import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const m = vi.hoisted(() => ({ getUser: vi.fn(), profile: vi.fn() }));
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: { getUser: m.getUser },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: m.profile }) }) }),
  }),
}));

import { POLYGON_FETCH_TIMEOUT_MS, polygonFetch } from "@/lib/polygon-api";
import { POLYGON_SCAN_TIMEOUT_MS, polygonAggsAll, polygonGet } from "@/lib/polygon/client";
import { AUTH_CHECK_TIMEOUT_MS, updateSession } from "@/lib/supabase/middleware";
import { middleware } from "@/middleware";

const KEY = "test-polygon-key";
/** A server that never answers: the request only ends when its signal aborts it, as fetch does. */
const hang = (_url: unknown, init?: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    const signal = init?.signal;
    if (!signal) return;
    signal.addEventListener("abort", () => reject(signal.reason));
  });
const never = () => new Promise<never>(() => undefined);
/** Settles to the error a promise rejects with, attached at once so nothing is left unhandled. */
const failure = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => error as Error);

let timeoutSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.useFakeTimers();
  // AbortSignal.timeout keeps its own clock, which the test clock cannot move. This stand-in aborts
  // the same way (a "TimeoutError" DOMException as the reason) on the test clock.
  timeoutSpy = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError")), ms);
    return controller.signal;
  });
  vi.stubEnv("POLYGON_API_KEY", KEY);
  m.getUser.mockReset();
  m.profile.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  timeoutSpy.mockRestore();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Polygon requests have a time limit", () => {
  it("the page helper gives up after 8 seconds with the plain Error its callers already handle", async () => {
    const fetchMock = vi.fn(hang);
    vi.stubGlobal("fetch", fetchMock);
    const result = failure(polygonFetch("/v2/snapshot/locale/us/markets/stocks/tickers?tickers=AAPL"));
    await vi.advanceTimersByTimeAsync(POLYGON_FETCH_TIMEOUT_MS - 100);
    expect(await Promise.race([result, "still waiting"])).toBe("still waiting");
    await vi.advanceTimersByTimeAsync(200);
    const error = await result;
    expect(POLYGON_FETCH_TIMEOUT_MS).toBe(8_000);
    expect(error).toBeInstanceOf(Error);
    expect(error!.constructor).toBe(Error);
    expect(error!.message).toBe("Polygon /v2/snapshot/locale/us/markets/stocks/tickers?tickers=AAPL timed out after 8s");
    expect(error!.message).not.toContain(KEY);
    expect(fetchMock.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
    expect(timeoutSpy.mock.calls).toEqual([[8_000]]);
  });

  it("a slow body is cut off too, not only a slow first byte", async () => {
    vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => ({ ok: true, status: 200, json: () => hang(_url, init) }));
    const result = failure(polygonFetch("/v3/trades/AAPL?limit=50"));
    await vi.advanceTimersByTimeAsync(POLYGON_FETCH_TIMEOUT_MS + 100);
    expect((await result)!.message).toBe("Polygon /v3/trades/AAPL?limit=50 timed out after 8s");
  });

  it("an answer in time is passed on unchanged, sent the way it always was", async () => {
    const fetchMock = vi.fn(async (..._args: unknown[]) => Response.json({ tickers: [{ ticker: "AAPL" }] }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await polygonFetch("/v2/x")).toEqual({ tickers: [{ ticker: "AAPL" }] });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.polygon.io/v2/x");
    expect(init.headers).toEqual({ Authorization: `Bearer ${KEY}` });
    expect(init.cache).toBe("no-store");
  });

  it("a refusal from Polygon and a missing key fail exactly as before", async () => {
    vi.stubGlobal("fetch", async () => new Response("slow down", { status: 429 }));
    expect((await failure(polygonFetch("/v2/x")))!.message).toBe("Polygon /v2/x returned 429: slow down");
    const down = new TypeError("fetch failed");
    vi.stubGlobal("fetch", async () => {
      throw down;
    });
    expect(await failure(polygonFetch("/v2/x"))).toBe(down);
    vi.stubEnv("POLYGON_API_KEY", "");
    expect((await failure(polygonFetch("/v2/x")))!.message).toBe("POLYGON_API_KEY not configured");
  });

  it("the scanner helpers give up after 20 seconds, per request and per page of bars", async () => {
    vi.stubGlobal("fetch", vi.fn(hang));
    const snapshot = failure(polygonGet("/v2/snapshot/locale/us/markets/stocks/tickers"));
    const bars = failure(polygonAggsAll("AAPL", 1, "minute", "2026-01-02", "2026-01-02"));
    await vi.advanceTimersByTimeAsync(POLYGON_SCAN_TIMEOUT_MS - 100);
    expect(await Promise.race([snapshot, bars, "still waiting"])).toBe("still waiting");
    await vi.advanceTimersByTimeAsync(200);
    expect(POLYGON_SCAN_TIMEOUT_MS).toBe(20_000);
    expect(timeoutSpy.mock.calls).toEqual([[20_000], [20_000]]);
    for (const error of [await snapshot, await bars]) {
      expect(error!.constructor).toBe(Error);
      expect(error!.message).not.toContain(KEY);
    }
    expect((await snapshot)!.message).toBe("Polygon /v2/snapshot/locale/us/markets/stocks/tickers timed out after 20s");
    expect((await bars)!.message).toBe("Polygon AAPL 1 minute bars timed out after 20s");
  });

  it("the scanner helpers still pass answers and refusals on as before", async () => {
    vi.stubGlobal("fetch", async (url: string) =>
      url.includes("/v2/aggs/") ? Response.json({ results: [{ t: 1, o: 2, h: 3, l: 1, c: 2, v: 10 }] }) : Response.json({ ok: 1 }),
    );
    expect(await polygonGet("/v1/x")).toEqual({ ok: 1 });
    expect(await polygonAggsAll("AAPL", 1, "minute", 1, 2)).toEqual([{ t: 1, o: 2, h: 3, l: 1, c: 2, v: 10 }]);
    vi.stubGlobal("fetch", async () => new Response("no", { status: 403 }));
    expect((await failure(polygonGet("/v1/x")))!.message).toBe("Polygon /v1/x returned 403: no");
    expect((await failure(polygonAggsAll("AAPL", 1, "minute", 1, 2)))!.message).toBe("Polygon AAPL 1 minute bars returned 403");
  });
});

const USER = { id: "00000000-0000-4000-8000-000000000001" };
const request = (path: string) => new NextRequest(`https://chat.robbooker.com${path}`, { headers: { host: "chat.robbooker.com" } });

describe("the middleware sign-in check has a time limit and fails closed", () => {
  it("a signed-in member with a profile goes through as before", async () => {
    m.getUser.mockResolvedValue({ data: { user: USER }, error: null });
    m.profile.mockResolvedValue({ data: { id: USER.id }, error: null });
    const result = await updateSession(request("/settings"));
    expect(result).toMatchObject({ user: USER, hasProfile: true, unavailable: false });
    const response = await middleware(request("/settings"));
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
  });

  it("signed out, or no profile, is still the sign-in page (pages) and 401 (APIs)", async () => {
    m.getUser.mockResolvedValue({ data: { user: null }, error: { name: "AuthSessionMissingError", status: 400 } });
    expect(await updateSession(request("/settings"))).toMatchObject({ user: null, hasProfile: false, unavailable: false });
    const page = await middleware(request("/settings"));
    expect(page.status).toBe(307);
    expect(page.headers.get("location")).toBe("https://chat.robbooker.com/login");
    const api = await middleware(request("/api/settings/status"));
    expect(api.status).toBe(401);
    expect(await api.json()).toEqual({ error: "unauthorized" });
    m.getUser.mockResolvedValue({ data: { user: USER }, error: null });
    m.profile.mockResolvedValue({ data: null, error: null });
    expect(await updateSession(request("/settings"))).toMatchObject({ user: USER, hasProfile: false, unavailable: false });
    expect((await middleware(request("/api/admin/members"))).status).toBe(401);
  });

  it("a sign-in service that never answers is cut off at 5 seconds and lets nobody in", async () => {
    m.getUser.mockImplementation(never);
    const pending = updateSession(request("/admin/members"));
    await vi.advanceTimersByTimeAsync(AUTH_CHECK_TIMEOUT_MS - 100);
    expect(await Promise.race([pending, "still waiting"])).toBe("still waiting");
    await vi.advanceTimersByTimeAsync(200);
    expect(AUTH_CHECK_TIMEOUT_MS).toBe(5_000);
    expect(await pending).toMatchObject({ user: null, hasProfile: false, unavailable: true });
  });

  it("a slow profile read after a good sign-in is cut off by the same limit and lets nobody in", async () => {
    m.getUser.mockResolvedValue({ data: { user: USER }, error: null });
    m.profile.mockImplementation(never);
    const pending = updateSession(request("/admin/members"));
    await vi.advanceTimersByTimeAsync(AUTH_CHECK_TIMEOUT_MS + 100);
    expect(await pending).toMatchObject({ user: null, hasProfile: false, unavailable: true });
  });

  it("answers 503 saying the trouble is ours: no sign-in redirect, no 401, and never the page itself", async () => {
    m.getUser.mockImplementation(never);
    const pagePending = middleware(request("/admin/members"));
    const apiPending = middleware(request("/api/tradezero/orders"));
    await vi.advanceTimersByTimeAsync(AUTH_CHECK_TIMEOUT_MS + 100);
    const page = await pagePending;
    expect(page.status).toBe(503);
    expect(page.headers.get("location")).toBeNull();
    expect(page.headers.get("x-middleware-next")).toBeNull();
    expect(page.headers.get("cache-control")).toBe("no-store");
    const html = await page.text();
    expect(html).toContain("<h1>Sign-in is having trouble</h1>");
    expect(html).toContain("This is a problem on our side. Your account is fine. Please try again in a few minutes.");
    const api = await apiPending;
    expect(api.status).toBe(503);
    expect(api.headers.get("x-middleware-next")).toBeNull();
    expect(await api.json()).toEqual({
      error: "sign_in_unavailable",
      message: "Sign-in is having trouble. This is a problem on our side. Your account is fine. Please try again in a few minutes.",
    });
  });

  it("a sign-in service that fails outright is trouble too, and a check that throws lets nobody in", async () => {
    for (const error of [{ name: "AuthRetryableFetchError", status: 0 }, { name: "AuthApiError", status: 503 }, { name: "AuthUnknownError" }]) {
      m.getUser.mockResolvedValue({ data: { user: null }, error });
      expect(await updateSession(request("/settings")), error.name).toMatchObject({ user: null, hasProfile: false, unavailable: true });
    }
    m.getUser.mockRejectedValue(new Error("boom"));
    expect(await updateSession(request("/settings"))).toMatchObject({ user: null, hasProfile: false, unavailable: true });
    m.getUser.mockResolvedValue({ data: { user: USER }, error: null });
    m.profile.mockResolvedValue({ data: null, error: { message: "upstream connect error" } });
    expect(await updateSession(request("/settings"))).toMatchObject({ user: null, hasProfile: false, unavailable: true });
    expect((await middleware(request("/settings"))).status).toBe(503);
  });

  it("a real refusal from the sign-in service (a bad or expired sign-in) is still signed out, not trouble", async () => {
    for (const error of [{ name: "AuthApiError", status: 401 }, { name: "AuthApiError", status: 403 }, { name: "AuthSessionMissingError", status: 400 }]) {
      m.getUser.mockResolvedValue({ data: { user: null }, error });
      expect(await updateSession(request("/settings")), error.name).toMatchObject({ user: null, unavailable: false });
    }
  });
});
