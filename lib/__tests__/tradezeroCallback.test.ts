import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { auth, exchangeMock, upsertMock } = vi.hoisted(() => ({
  auth: vi.fn(),
  exchangeMock: vi.fn(),
  upsertMock: vi.fn(),
}));

vi.mock("@/lib/chatAuth", () => ({ requireChatUser: auth }));
vi.mock("@/lib/tradeZeroRelay", () => ({ exchangeTradeZeroCode: exchangeMock }));
vi.mock("@/lib/tradeZeroStore", () => ({ upsertTradeZeroConnection: upsertMock }));

import { GET } from "@/app/api/trading-desk/tradezero/callback/route";
import { CHAT_OWNER_ENV } from "@/lib/chatOwner";
import {
  DEFAULT_TRADEZERO_REDIRECT_URI,
  TRADEZERO_RELAY_SHARED_KEY_ENV,
  TRADEZERO_RELAY_URL_ENV,
  TRADEZERO_STATE_COOKIE,
  signTradeZeroStateCookie,
} from "@/lib/tradeZeroConnect";

const ROB = "77a2d10f-0000-4000-8000-0000000000aa";
const OTHER = "6ad10d99-0000-4000-8000-0000000000bb";
const SHARED_KEY = "test-relay-shared-key";
const RELAY_URL = "https://relay.example.test";
const rob = {
  ok: true as const,
  user: { id: ROB, email: "rob@example.test", role: "admin" as const },
  access: { longboard: true, boardroom: true, shortscout: false, admin: true },
  serverSession: false,
};

function makeCallbackReq(query: string, cookieValue?: string) {
  const headers: Record<string, string> = {};
  if (cookieValue !== undefined) {
    headers.cookie = `${TRADEZERO_STATE_COOKIE}=${cookieValue}`;
  }
  return new NextRequest(`https://chat.robbooker.com/api/trading-desk/tradezero/callback${query}`, {
    method: "GET",
    headers,
  });
}

describe("#612 GET /api/trading-desk/tradezero/callback", () => {
  beforeEach(() => {
    vi.stubEnv(CHAT_OWNER_ENV, ROB);
    vi.stubEnv(TRADEZERO_RELAY_URL_ENV, RELAY_URL);
    vi.stubEnv(TRADEZERO_RELAY_SHARED_KEY_ENV, SHARED_KEY);
    auth.mockResolvedValue(rob);
    exchangeMock.mockResolvedValue({
      ok: true,
      sealed: "v1.sealed.test.blob",
      accessExpiresAt: Date.now() + 900_000,
    });
    upsertMock.mockResolvedValue("saved");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    auth.mockReset();
    exchangeMock.mockReset();
    upsertMock.mockReset();
  });

  it("exchanges code via relay, saves sealed token, clears state cookie, and redirects to Trading Desk", async () => {
    const state = "test-unique-state-value-123";
    const cookie = signTradeZeroStateCookie(
      { state, env: "paper", userId: ROB, expiresAt: Date.now() + 60_000 },
      SHARED_KEY,
    );
    const res = await GET(makeCallbackReq(`?code=test-code-30s&state=${state}`, cookie));

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/chat?page=trading-desk");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("set-cookie")).toContain(`${TRADEZERO_STATE_COOKIE}=;`);
    expect(res.headers.get("set-cookie")).toContain("Max-Age=0");

    expect(exchangeMock).toHaveBeenCalledWith(
      { code: "test-code-30s", env: "paper", redirectUri: DEFAULT_TRADEZERO_REDIRECT_URI },
      expect.objectContaining({ config: expect.objectContaining({ relayUrl: RELAY_URL }) }),
    );
    expect(upsertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: ROB,
        env: "paper",
        sealed: "v1.sealed.test.blob",
        status: "connected",
      }),
    );
  });

  it("rejects bad state, missing state cookie, and mismatched user without calling relay or saving", async () => {
    const goodCookie = signTradeZeroStateCookie(
      { state: "expected-state", env: "paper", userId: ROB, expiresAt: Date.now() + 60_000 },
      SHARED_KEY,
    );
    const wrongUserCookie = signTradeZeroStateCookie(
      { state: "expected-state", env: "paper", userId: OTHER, expiresAt: Date.now() + 60_000 },
      SHARED_KEY,
    );

    for (const req of [
      makeCallbackReq("?code=test-secret-code&state=wrong-state", goodCookie),
      makeCallbackReq("?code=test-secret-code&state=expected-state"),
      makeCallbackReq("?code=test-secret-code&state=expected-state", wrongUserCookie),
      makeCallbackReq("?code=test-secret-code&state=expected-state", `${goodCookie}tampered`),
    ]) {
      const res = await GET(req);
      expect(res.status).toBe(400);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");
      expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
      expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
      expect(res.headers.get("set-cookie")).toContain("Max-Age=0");
      const html = await res.text();
      expect(html).not.toContain("test-secret-code");
      expect(html).not.toContain("expected-state");
      expect(html).not.toContain("wrong-state");
      expect(html).toContain('href="/chat?page=trading-desk"');
    }

    expect(exchangeMock).not.toHaveBeenCalled();
    expect(upsertMock).not.toHaveBeenCalled();
  });

  it("rejects an expired state cookie with a plain message and saves nothing", async () => {
    const expiredCookie = signTradeZeroStateCookie(
      { state: "expired-state-val", env: "live", userId: ROB, expiresAt: Date.now() - 1_000 },
      SHARED_KEY,
    );
    const res = await GET(makeCallbackReq("?code=test-code&state=expired-state-val", expiredCookie));
    expect(res.status).toBe(400);
    const html = await res.text();
    expect(html).toContain("expired");
    expect(html).not.toContain("expired-state-val");
    expect(html).not.toContain("test-code");
    expect(exchangeMock).not.toHaveBeenCalled();
    expect(upsertMock).not.toHaveBeenCalled();
  });

  it("handles ?error= from TradeZero with safe headers, plain page, and no saved data", async () => {
    const res = await GET(makeCallbackReq("?error=access_denied&error_description=secret_detail"));
    expect(res.status).toBe(400);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    const html = await res.text();
    expect(html).toContain("TradeZero sign-in cancelled");
    expect(html).not.toContain("secret_detail");
    expect(html).not.toContain("access_denied");
    expect(exchangeMock).not.toHaveBeenCalled();
    expect(upsertMock).not.toHaveBeenCalled();
  });

  it("handles relay exchange failure without saving or leaking code/state", async () => {
    exchangeMock.mockResolvedValue({ ok: false, error: "relay_http_502", status: 502 });
    const state = "state-relay-fail";
    const cookie = signTradeZeroStateCookie(
      { state, env: "live", userId: ROB, expiresAt: Date.now() + 60_000 },
      SHARED_KEY,
    );
    const res = await GET(makeCallbackReq(`?code=secret-code-xyz&state=${state}`, cookie));
    expect(res.status).toBe(502);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const html = await res.text();
    expect(html).toContain("Couldn't finish connecting");
    expect(html).not.toContain("secret-code-xyz");
    expect(html).not.toContain(state);
    expect(upsertMock).not.toHaveBeenCalled();
  });

  it("refuses unauthorized callers and unconfigured deployments with safe headers", async () => {
    auth.mockResolvedValue({ ok: false, status: 401, error: "unauthenticated" });
    const r1 = await GET(makeCallbackReq("?code=abc&state=def"));
    expect(r1.status).toBe(403);
    expect(r1.headers.get("content-security-policy")).toContain("default-src 'none'");

    vi.stubEnv(TRADEZERO_RELAY_URL_ENV, "");
    auth.mockResolvedValue(rob);
    const r2 = await GET(makeCallbackReq("?code=abc&state=def"));
    expect(r2.status).toBe(503);
    expect(exchangeMock).not.toHaveBeenCalled();
  });
});
