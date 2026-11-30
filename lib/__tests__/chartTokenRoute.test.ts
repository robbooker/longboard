import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const m = vi.hoisted(() => ({
  createHttpClient: vi.fn(),
  requestToken: vi.fn(),
  getCurrentUser: vi.fn(),
}));

vi.mock("@ably/pubsub-server", () => ({
  createHttpClient: (opts: unknown) => {
    m.createHttpClient(opts);
    return { auth: { requestToken: m.requestToken } };
  },
}));
vi.mock("@/lib/auth", () => ({
  getCurrentUser: m.getCurrentUser,
}));

import { GET } from "@/app/api/ably/chart-token/route";

const VIEWER_UUID = "11111111-2222-4333-8444-555555555555";

describe("/api/ably/chart-token", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("ABLY_API_KEY", "app.key:secret");
    m.getCurrentUser.mockResolvedValue({ ok: false, status: 401, error: "unauthenticated" });
    m.requestToken.mockImplementation(async (params: unknown) => ({ token: "tok", params }));
  });

  afterEach(() => vi.unstubAllEnvs());

  it("uses the signed-in account id as a per-viewer clientId when authenticated", async () => {
    m.getCurrentUser.mockResolvedValue({
      ok: true,
      user: { id: "user-abc-123", email: "a@example.test", role: "user" },
    });

    const res = await GET(
      new NextRequest(`https://app.test/api/ably/chart-token?symbol=nvda&res=1m&viewerId=${VIEWER_UUID}`),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(m.createHttpClient).toHaveBeenCalledWith({ key: "app.key:secret" });
    expect(m.requestToken).toHaveBeenCalledWith({
      clientId: "chart-user-user-abc-123",
      capability: { "private:chart:NVDA:1m": ["subscribe"] },
      ttl: 10 * 60 * 1000,
    });
  });

  it("uses the validated per-browser viewerId for anonymous visitors", async () => {
    const res = await GET(
      new NextRequest(
        `https://app.test/api/ably/chart-token?symbol=NVDA&res=1m&viewerId=${VIEWER_UUID.toUpperCase()}`,
      ),
    );
    expect(res.status).toBe(200);
    expect(m.requestToken).toHaveBeenCalledWith({
      clientId: `chart-anon-${VIEWER_UUID}`,
      capability: { "private:chart:NVDA:1m": ["subscribe"] },
      ttl: 10 * 60 * 1000,
    });
  });

  it("rejects malformed viewerId values", async () => {
    const res = await GET(
      new NextRequest("https://app.test/api/ably/chart-token?symbol=NVDA&res=1m&viewerId=not-a-uuid"),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_viewer_id" });
    expect(m.requestToken).not.toHaveBeenCalled();
  });

  it("generates a unique per-request clientId when viewerId is omitted for anonymous visitors", async () => {
    const r1 = await (await GET(new NextRequest("https://app.test/api/ably/chart-token?symbol=NVDA"))).json();
    const r2 = await (await GET(new NextRequest("https://app.test/api/ably/chart-token?symbol=NVDA"))).json();
    expect(r1.params.clientId).toMatch(/^chart-anon-[0-9a-f-]{36}$/);
    expect(r2.params.clientId).toMatch(/^chart-anon-[0-9a-f-]{36}$/);
    expect(r1.params.clientId).not.toBe(r2.params.clientId);
    expect(r1.params.clientId).not.toBe("chart-nvda");
  });
});
