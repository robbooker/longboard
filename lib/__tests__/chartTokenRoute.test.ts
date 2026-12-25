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
// No chat sign-in in these tests (the chat-member cases are in membersOnlyPagesAuth.test.ts).
vi.mock("@/lib/chatAuth", () => ({
  requireChatUser: async () => ({ ok: false, status: 401, error: "unauthenticated" }),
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

  it("gives a signed-out visitor no token, with or without a per-browser viewerId", async () => {
    for (const query of [`symbol=NVDA&res=1m&viewerId=${VIEWER_UUID.toUpperCase()}`, "symbol=NVDA"]) {
      const res = await GET(new NextRequest(`https://app.test/api/ably/chart-token?${query}`));
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "unauthenticated" });
    }
    expect(m.createHttpClient).not.toHaveBeenCalled();
    expect(m.requestToken).not.toHaveBeenCalled();
  });

  it("rejects malformed viewerId values", async () => {
    m.getCurrentUser.mockResolvedValue({ ok: true, user: { id: "user-abc-123", email: "a@example.test", role: "user" } });
    const res = await GET(
      new NextRequest("https://app.test/api/ably/chart-token?symbol=NVDA&res=1m&viewerId=not-a-uuid"),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_viewer_id" });
    expect(m.requestToken).not.toHaveBeenCalled();
  });
});
