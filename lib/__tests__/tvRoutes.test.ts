import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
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
import { canWatchTv, tvAudience, tvIpHash, tvNewViewerLimiter, tvWriteLimiter } from "@/lib/tv/server";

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
  tvNewViewerLimiter.reset();
  delete process.env.TV_AUDIENCE;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "tv-test-secret";
});
afterAll(() => {
  if (savedSecret === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  else process.env.SUPABASE_SERVICE_ROLE_KEY = savedSecret;
});

const savedSecret = process.env.SUPABASE_SERVICE_ROLE_KEY;
const IP_HASH = tvIpHash(new Headers({ "x-forwarded-for": "203.0.113.9" }), "tv-test-secret");

describe("the address hash", () => {
  it("is a keyed HMAC of the client address, never the address, and fails closed without the secret", () => {
    const h = new Headers({ "x-forwarded-for": "203.0.113.9, 10.0.0.1" });
    expect(tvIpHash(h, "a")).toMatch(/^[0-9a-f]{64}$/);
    expect(tvIpHash(h, "a")).not.toBe(tvIpHash(h, "b"));
    expect(tvIpHash(h, "a")).toBe(tvIpHash(new Headers({ "x-forwarded-for": "203.0.113.9" }), "a"));
    expect(tvIpHash(h, "a")).not.toBe(tvIpHash(new Headers({ "x-forwarded-for": "203.0.113.10" }), "a"));
    expect(tvIpHash(h, "")).toBeNull();
  });
});

describe("POST /api/tv/view", () => {
  it("records a view for a known viewer with the address hash; no cookie is set here", async () => {
    const db = fakeDb({ tv_record_view: { counted: true, views: 7 } });
    admin.mockReturnValue(db);
    const res = await postView(req("/api/tv/view", { body: { slug: "jacob-little" }, cookie: `rbtv_viewer=${VIEWER}` }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ counted: true, views: 7 });
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(db.calls).toEqual([{ fn: "tv_record_view", args: { p_viewer: VIEWER, p_member: null, p_ip_hash: IP_HASH, p_slug: "jacob-little" } }]);
    // Signed out (no sign-in cookie): the chat sign-in is not even looked up.
    expect(auth).not.toHaveBeenCalled();
  });

  it("without a viewer cookie: 401, nothing written, no cookie handed out", async () => {
    const db = fakeDb({ tv_record_view: { counted: true, views: 7 } });
    admin.mockReturnValue(db);
    for (const cookie of [undefined, "rbtv_viewer=not-a-uuid"]) {
      const res = await postView(req("/api/tv/view", { body: { slug: "jacob-little" }, cookie }));
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "unknown_viewer" });
      expect(res.headers.get("set-cookie")).toBeNull();
    }
    expect(db.calls).toEqual([]);
  });

  it("a viewer id the database does not know: 401", async () => {
    admin.mockReturnValue(fakeDb({ tv_record_view: { error: "unknown_viewer" } }));
    const res = await postView(req("/api/tv/view", { body: { slug: "jacob-little" }, cookie: `rbtv_viewer=${VIEWER}` }));
    expect(res.status).toBe(401);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("notes the signed-in member", async () => {
    const db = fakeDb({ tv_record_view: { counted: false, views: "7" } });
    admin.mockReturnValue(db);
    auth.mockResolvedValue(MEMBER);
    const res = await postView(req("/api/tv/view", { body: { slug: "jacob-little" }, cookie: `rbtv_viewer=${VIEWER}; lb-chat-session=abc` }));
    expect(await res.json()).toEqual({ counted: false, views: 7 });
    expect(db.calls[0].args).toEqual({ p_viewer: VIEWER, p_member: MEMBER.user.id, p_ip_hash: IP_HASH, p_slug: "jacob-little" });
  });

  it("refuses unknown episodes, other sites and too many writes", async () => {
    admin.mockReturnValue(fakeDb({ tv_record_view: { counted: true, views: 1 } }));
    const cookie = `rbtv_viewer=${VIEWER}`;
    expect((await postView(req("/api/tv/view", { body: { slug: "not-a-show" }, cookie }))).status).toBe(400);
    expect((await postView(req("/api/tv/view", { body: "jacob-little", cookie }))).status).toBe(400);
    expect((await postView(req("/api/tv/view", { body: { slug: "jacob-little" }, origin: "https://evil.example", cookie }))).status).toBe(403);
    let last = 200;
    for (let i = 0; i < 31; i++) last = (await postView(req("/api/tv/view", { body: { slug: "jacob-little" }, cookie }))).status;
    expect(last).toBe(429);
  });

  it("says unavailable rather than inventing a count", async () => {
    const cookie = `rbtv_viewer=${VIEWER}`;
    for (const answer of [{}, { counted: true }, { counted: "yes", views: 3 }, { counted: true, views: -1 }, { counted: true, views: "lots" }, [], "7"]) {
      admin.mockReturnValue(fakeDb({ tv_record_view: answer }));
      expect((await postView(req("/api/tv/view", { body: { slug: "jacob-little" }, cookie }))).status).toBe(503);
    }
    admin.mockReturnValue(fakeDb({}));
    expect((await postView(req("/api/tv/view", { body: { slug: "jacob-little" }, cookie }))).status).toBe(503);
    admin.mockReturnValue(null);
    expect((await postView(req("/api/tv/view", { body: { slug: "jacob-little" }, cookie }))).status).toBe(503);
    // No server secret, no address hash: nothing is written.
    const db = fakeDb({ tv_record_view: { counted: true, views: 1 } });
    admin.mockReturnValue(db);
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    expect((await postView(req("/api/tv/view", { body: { slug: "jacob-little" }, cookie }))).status).toBe(503);
    expect(db.calls).toEqual([]);
  });
});

describe("POST /api/tv/reaction", () => {
  it("sets, switches and clears", async () => {
    const db = fakeDb({ tv_set_reaction: { reaction: 1, counted: true, likes: 3 } });
    admin.mockReturnValue(db);
    for (const reaction of [1, -1, 0]) {
      const res = await postReaction(req("/api/tv/reaction", { body: { slug: "jesse-livermore", reaction }, cookie: `rbtv_viewer=${VIEWER}` }));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ reaction, likes: 3 });
      expect(res.headers.get("set-cookie")).toBeNull();
    }
    expect(db.calls.map((c) => c.args.p_reaction)).toEqual([1, -1, 0]);
    expect(db.calls.every((c) => c.args.p_viewer === VIEWER && c.args.p_slug === "jesse-livermore" && c.args.p_ip_hash === IP_HASH)).toBe(true);
  });
  it("refuses a bad reaction", async () => {
    admin.mockReturnValue(fakeDb({ tv_set_reaction: { likes: 0 } }));
    for (const reaction of [2, "1", null]) expect((await postReaction(req("/api/tv/reaction", { body: { slug: "jesse-livermore", reaction }, cookie: `rbtv_viewer=${VIEWER}` }))).status).toBe(400);
  });
  it("needs a known viewer cookie", async () => {
    const db = fakeDb({ tv_set_reaction: { error: "unknown_viewer" } });
    admin.mockReturnValue(db);
    expect((await postReaction(req("/api/tv/reaction", { body: { slug: "jesse-livermore", reaction: 1 } }))).status).toBe(401);
    expect(db.calls).toEqual([]);
    expect((await postReaction(req("/api/tv/reaction", { body: { slug: "jesse-livermore", reaction: 1 }, cookie: `rbtv_viewer=${VIEWER}` }))).status).toBe(401);
  });
  it("a broken answer is 503, not 0 likes", async () => {
    for (const answer of [{ reaction: 1 }, { likes: null }, { likes: -2 }, null]) {
      admin.mockReturnValue(fakeDb({ tv_set_reaction: answer }));
      expect((await postReaction(req("/api/tv/reaction", { body: { slug: "jesse-livermore", reaction: 1 }, cookie: `rbtv_viewer=${VIEWER}` }))).status).toBe(503);
    }
  });
});

describe("GET /api/tv/stats", () => {
  it("shapes the counts and this viewer's reactions, never dislike totals; a known viewer gets no new cookie", async () => {
    const db = fakeDb({ tv_stats: { viewer: VIEWER, views: { "jacob-little": 1234 }, likes: { "jacob-little": 4 }, dislikes: { "jacob-little": 9 }, mine: { "jacob-little": -1 } } });
    admin.mockReturnValue(db);
    const res = await getStats(req("/api/tv/stats", { cookie: `rbtv_viewer=${VIEWER}` }));
    expect(await res.json()).toEqual({
      episodes: { "isaac-le-maire": { views: 0, likes: 0 }, "jacob-little": { views: 1234, likes: 4 }, "jesse-livermore": { views: 0, likes: 0 }, enron: { views: 0, likes: 0 }, herbalife: { views: 0, likes: 0 } },
      mine: { "jacob-little": -1 },
    });
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(db.calls).toEqual([{ fn: "tv_stats", args: { p_viewer: VIEWER, p_new_viewer: null, p_member: null } }]);
  });
  it("without a cookie: creates a viewer and sets an httpOnly cookie for /api/tv only", async () => {
    const db = { calls: [] as Array<Record<string, unknown>>, rpc: vi.fn(async (_fn: string, args: Record<string, unknown>) => { db.calls.push(args); return { data: { viewer: args.p_new_viewer, views: {}, likes: {}, mine: {} }, error: null }; }) };
    admin.mockReturnValue(db);
    const res = await getStats(req("/api/tv/stats"));
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/^rbtv_viewer=[0-9a-f-]{36};/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Path=\/api\/tv/);
    expect(cookie).toMatch(/SameSite=lax/i);
    expect(cookie).toMatch(/Secure/i);
    const id = /rbtv_viewer=([^;]+)/.exec(cookie)![1];
    expect(db.calls).toEqual([{ p_viewer: null, p_new_viewer: id, p_member: null }]);
  });
  it("an unknown or malformed cookie: a new viewer", async () => {
    const db = { calls: [] as Array<Record<string, unknown>>, rpc: vi.fn(async (_fn: string, args: Record<string, unknown>) => { db.calls.push(args); return { data: { viewer: args.p_new_viewer ?? null, views: {}, likes: {}, mine: {} }, error: null }; }) };
    admin.mockReturnValue(db);
    const res = await getStats(req("/api/tv/stats", { cookie: `rbtv_viewer=${VIEWER}` }));
    const id = /rbtv_viewer=([^;]+)/.exec(res.headers.get("set-cookie") ?? "")?.[1];
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(id).not.toBe(VIEWER);
    expect(db.calls).toEqual([{ p_viewer: VIEWER, p_new_viewer: null, p_member: null }, { p_viewer: VIEWER, p_new_viewer: id, p_member: null }]);
    db.calls.length = 0;
    const bad = await getStats(req("/api/tv/stats", { cookie: "rbtv_viewer=not-a-uuid" }));
    expect(bad.headers.get("set-cookie")).toMatch(/^rbtv_viewer=[0-9a-f-]{36};/);
    expect(db.calls).toHaveLength(1);
    expect(db.calls[0].p_viewer).toBeNull();
  });
  it("at most 20 new viewers a minute per address; the counts still come back", async () => {
    const db = { rpc: vi.fn(async (_fn: string, args: Record<string, unknown>) => ({ data: { viewer: args.p_new_viewer ?? null, views: {}, likes: {}, mine: {} }, error: null })) };
    admin.mockReturnValue(db);
    let made = 0;
    for (let i = 0; i < 25; i++) {
      const res = await getStats(req("/api/tv/stats"));
      expect(res.status).toBe(200);
      if (res.headers.get("set-cookie")) made++;
    }
    expect(made).toBe(20);
    expect((await getStats(req("/api/tv/stats", { ip: "198.51.100.7" }))).headers.get("set-cookie")).toMatch(/rbtv_viewer=/);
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
    admin.mockReturnValue(fakeDb({ tv_stats: { viewer: null, views: {}, likes: {}, mine: {} } }));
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
