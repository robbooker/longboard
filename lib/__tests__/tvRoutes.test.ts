import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { auth, admin } = vi.hoisted(() => ({ auth: vi.fn(), admin: vi.fn() }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: auth }));
vi.mock("@/lib/chatAdmin", async (real) => ({
  ...(await real<typeof import("@/lib/chatAdmin")>()),
  createChatAdminClient: admin,
}));

import { POST as postView } from "@/app/api/tv/view/route";
import { POST as postReaction } from "@/app/api/tv/reaction/route";
import { GET as getStats } from "@/app/api/tv/stats/route";
import { canWatchTv, tvAudience, tvWriteLimiter } from "@/lib/tv/server";

const VIEWER = "36880000-0000-4000-8000-0000000000aa";
const MEMBER = { ok: true, user: { id: "11111111-2222-4333-8444-555555555555", email: "", role: "user" }, access: { longboard: true, shortscout: false, admin: false, boardroom: false, shortscoutMember: false }, serverSession: true };

function fakeDb(answers: Record<string, unknown> = {}) {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  return {
    calls,
    rpc: vi.fn(async (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      return fn in answers ? { data: answers[fn], error: null } : { data: null, error: { message: "boom" } };
    }),
  };
}
const req = (path: string, init: { body?: unknown; cookie?: string; origin?: string; method?: string; ip?: string } = {}) => {
  const headers: Record<string, string> = { host: "tv.robbooker.com", "x-forwarded-for": init.ip ?? "203.0.113.9" };
  if (init.cookie) headers.cookie = init.cookie;
  if (init.origin) headers.origin = init.origin;
  if (init.body !== undefined) headers["content-type"] = "application/json";
  return new NextRequest(`https://tv.robbooker.com${path}`, {
    method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
};

beforeEach(() => {
  auth.mockReset();
  admin.mockReset();
  tvWriteLimiter.reset();
  delete process.env.TV_AUDIENCE;
});

describe("POST /api/tv/view", () => {
  it("records a view for a new viewer and sets an httpOnly cookie for /api/tv only", async () => {
    const db = fakeDb({ tv_record_view: { counted: true, views: 7 } });
    admin.mockReturnValue(db);
    const res = await postView(req("/api/tv/view", { body: { slug: "jacob-little" } }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ counted: true, views: 7 });
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/^rbtv_viewer=[0-9a-f-]{36};/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Path=\/api\/tv/);
    expect(cookie).toMatch(/SameSite=lax/i);
    expect(cookie).toMatch(/Secure/i);
    const id = /rbtv_viewer=([^;]+)/.exec(cookie)![1];
    expect(db.calls).toEqual([{ fn: "tv_record_view", args: { p_viewer: id, p_member: null, p_slug: "jacob-little" } }]);
    // Signed out (no sign-in cookie): the chat sign-in is not even looked up.
    expect(auth).not.toHaveBeenCalled();
  });

  it("reuses the viewer cookie and notes the signed-in member", async () => {
    const db = fakeDb({ tv_record_view: { counted: false, views: 7 } });
    admin.mockReturnValue(db);
    auth.mockResolvedValue(MEMBER);
    const res = await postView(req("/api/tv/view", { body: { slug: "jacob-little" }, cookie: `rbtv_viewer=${VIEWER}; lb-chat-session=abc` }));
    expect(await res.json()).toEqual({ counted: false, views: 7 });
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(db.calls[0].args).toEqual({ p_viewer: VIEWER, p_member: MEMBER.user.id, p_slug: "jacob-little" });
  });

  it("refuses unknown episodes, other sites and too many writes", async () => {
    admin.mockReturnValue(fakeDb({ tv_record_view: { counted: true, views: 1 } }));
    expect((await postView(req("/api/tv/view", { body: { slug: "not-a-show" } }))).status).toBe(400);
    expect((await postView(req("/api/tv/view", { body: "jacob-little" }))).status).toBe(400);
    expect((await postView(req("/api/tv/view", { body: { slug: "jacob-little" }, origin: "https://evil.example" }))).status).toBe(403);
    let last = 200;
    for (let i = 0; i < 31; i++) last = (await postView(req("/api/tv/view", { body: { slug: "jacob-little" }, cookie: `rbtv_viewer=${VIEWER}` }))).status;
    expect(last).toBe(429);
  });

  it("says unavailable rather than inventing a count", async () => {
    admin.mockReturnValue(fakeDb({}));
    const res = await postView(req("/api/tv/view", { body: { slug: "jacob-little" } }));
    expect(res.status).toBe(503);
    admin.mockReturnValue(null);
    expect((await postView(req("/api/tv/view", { body: { slug: "jacob-little" } }))).status).toBe(503);
  });
});

describe("POST /api/tv/reaction", () => {
  it("sets, switches and clears", async () => {
    const db = fakeDb({ tv_set_reaction: { reaction: 1, likes: 3 } });
    admin.mockReturnValue(db);
    for (const reaction of [1, -1, 0]) {
      const res = await postReaction(req("/api/tv/reaction", { body: { slug: "jesse-livermore", reaction }, cookie: `rbtv_viewer=${VIEWER}` }));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ reaction, likes: 3 });
    }
    expect(db.calls.map((c) => c.args.p_reaction)).toEqual([1, -1, 0]);
    expect(db.calls.every((c) => c.args.p_viewer === VIEWER && c.args.p_slug === "jesse-livermore")).toBe(true);
  });
  it("refuses a bad reaction", async () => {
    admin.mockReturnValue(fakeDb({ tv_set_reaction: { likes: 0 } }));
    for (const reaction of [2, "1", null]) expect((await postReaction(req("/api/tv/reaction", { body: { slug: "jesse-livermore", reaction } }))).status).toBe(400);
  });
});

describe("GET /api/tv/stats", () => {
  it("shapes the counts and this viewer's reactions, never dislike totals", async () => {
    const db = fakeDb({ tv_stats: { views: { "jacob-little": 1234 }, likes: { "jacob-little": 4 }, dislikes: { "jacob-little": 9 }, mine: { "jacob-little": -1 } } });
    admin.mockReturnValue(db);
    const res = await getStats(req("/api/tv/stats", { cookie: `rbtv_viewer=${VIEWER}` }));
    expect(await res.json()).toEqual({
      episodes: { "isaac-le-maire": { views: 0, likes: 0 }, "jacob-little": { views: 1234, likes: 4 }, "jesse-livermore": { views: 0, likes: 0 } },
      mine: { "jacob-little": -1 },
    });
    expect(db.calls[0].args).toEqual({ p_viewer: VIEWER });
  });
  it("without a cookie asks for no reactions and creates no viewer", async () => {
    const db = fakeDb({ tv_stats: { views: {}, likes: {}, mine: {} } });
    admin.mockReturnValue(db);
    const res = await getStats(req("/api/tv/stats", { cookie: "rbtv_viewer=not-a-uuid" }));
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(db.calls[0].args).toEqual({ p_viewer: null });
  });
  it("fails closed", async () => {
    admin.mockReturnValue(fakeDb({}));
    expect((await getStats(req("/api/tv/stats"))).status).toBe(503);
  });
});

describe("TV_AUDIENCE", () => {
  it("defaults to public; members only when set", () => {
    expect(tvAudience({})).toBe("public");
    expect(tvAudience({ TV_AUDIENCE: "public" })).toBe("public");
    expect(tvAudience({ TV_AUDIENCE: " Members " })).toBe("members");
    expect(tvAudience({ TV_AUDIENCE: "everyone" })).toBe("public");
  });
  it("members mode: the API needs a real member", async () => {
    process.env.TV_AUDIENCE = "members";
    admin.mockReturnValue(fakeDb({ tv_stats: { views: {}, likes: {}, mine: {} } }));
    auth.mockResolvedValue({ ok: false, status: 401, error: "unauthenticated" });
    expect((await getStats(req("/api/tv/stats"))).status).toBe(401);
    auth.mockResolvedValue({ ...MEMBER, access: { ...MEMBER.access, botRooms: ["main"] } });
    expect((await getStats(req("/api/tv/stats"))).status).toBe(403);
    auth.mockResolvedValue(MEMBER);
    expect((await getStats(req("/api/tv/stats"))).status).toBe(200);
  });
  it("the members rule: never bots, API tokens or agents", () => {
    expect(canWatchTv(MEMBER as never)).toBe(true);
    expect(canWatchTv({ ...MEMBER, apiToken: true } as never)).toBe(false);
    expect(canWatchTv({ ...MEMBER, access: { ...MEMBER.access, botRooms: [] } } as never)).toBe(false);
    expect(canWatchTv({ ok: false, status: 401, error: "unauthenticated" })).toBe(false);
  });
});
