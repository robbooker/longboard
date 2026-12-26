// #652: the stored realtime token (reuse across tabs and reloads) and the page's early token request.
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  CHAT_REALTIME_EARLY_GLOBAL,
  CHAT_REALTIME_TOKEN_CLEARED_KEY,
  chatRealtimeAccount,
  chatRealtimeTokenKeeper,
  chatSessionEnded,
  forgetOtherAccountsChatRealtimeToken,
  CHAT_REALTIME_EXPECT_MAX_AGE_MS,
  CHAT_REALTIME_TOKEN_KEY,
  CHAT_REALTIME_TOKEN_MAX_LIFE_MS,
  CHAT_REALTIME_TOKEN_MIN_LIFE_MS,
  CHAT_REALTIME_TOKEN_TTL_MS,
  chatRealtimeEarlyScript,
  chatRealtimeTokenMatches,
  forgetChatRealtimeToken,
  keepChatRealtimeToken,
  readChatRealtimeToken,
  reusableChatRealtimeToken,
  storedChatRealtimeToken,
  takeChatRealtimeEarly,
  type ChatRealtimeExpectation,
  type ChatRealtimeTokenDetails,
} from "@/lib/chatRealtimeToken";
import { chatRealtimeAllowed, chatRealtimeExpectation, chatRealtimeRights } from "@/lib/chatRealtimeGrant";
import { chatOpenPhases } from "@/lib/chatTimings";

const m = vi.hoisted(() => ({ tokenRequest: vi.fn(), auth: vi.fn(), grants: vi.fn() }));
vi.mock("@ably/pubsub-server", () => ({ createHttpClient: () => ({ auth: { createTokenRequest: m.tokenRequest } }) }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: m.auth }));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: () => ({}) }));
vi.mock("@/lib/chatTypingGrants", () => ({ chatTypingGrants: m.grants }));

const MEMBER = "5f0e8c3a-1b2d-4c5e-9f60-718293a4b5c6";
const DM = "6a1f9d4b-2c3e-4d6f-8a71-829304b5c6d7";
const room = (slug: string) => `private:chat:room:${slug}`;
const expect1: ChatRealtimeExpectation = {
  account: "acct-1",
  clientId: `chat:m:${MEMBER}`,
  capability: {
    [room("main")]: ["subscribe"],
    [room("main.typing")]: ["publish", "subscribe"],
    [room("social")]: ["subscribe"],
    [room("social.typing")]: ["subscribe"],
  },
};
// A token as the server asks for it today.
const LIFE = CHAT_REALTIME_TOKEN_TTL_MS;
const HOUR = 60 * 60_000;
const details = (over: Partial<ChatRealtimeTokenDetails> = {}): ChatRealtimeTokenDetails => ({
  token: "tok-1",
  issued: 1_000_000,
  expires: 1_000_000 + LIFE,
  // Ably may hand the ops back in another order, and a DM typing right the page cannot know.
  capability: JSON.stringify({
    [room("social")]: ["subscribe"],
    [room("main.typing")]: ["subscribe", "publish"],
    [room("main")]: ["subscribe"],
    [room("social.typing")]: ["subscribe"],
    [room(`dm.${DM}.typing`)]: ["publish", "subscribe"],
  }),
  clientId: `chat:m:${MEMBER}`,
  ...over,
});
const stored = (over: Partial<ChatRealtimeTokenDetails> = {}, receivedAt = 50_000, account = "acct-1") =>
  JSON.stringify({ v: 1, account, receivedAt, details: details(over) });

describe("reusing a stored token (#652)", () => {
  it("reuses a token whose rights match what the server would sign now", () => {
    expect(reusableChatRealtimeToken(stored(), expect1, 50_000 + 8 * 60_000)?.token).toBe("tok-1");
    expect(chatRealtimeTokenMatches(details(), expect1)).toBe(true);
  });

  it("measures the token's life on this device from when it was received, whatever the device clock says", () => {
    // The device clock is days away from Ably's: only the token's own length counts.
    const receivedAt = 9_000_000_000;
    expect(reusableChatRealtimeToken(stored({}, receivedAt), expect1, receivedAt + LIFE - CHAT_REALTIME_TOKEN_MIN_LIFE_MS)).not.toBeNull();
    expect(reusableChatRealtimeToken(stored({}, receivedAt), expect1, receivedAt + LIFE - CHAT_REALTIME_TOKEN_MIN_LIFE_MS + 1)).toBeNull();
    // Never past its own expiry.
    expect(reusableChatRealtimeToken(stored({}, receivedAt), expect1, receivedAt + LIFE + 1)).toBeNull();
  });

  it("never reuses a token with too little life, an impossible life, or one received in the future", () => {
    expect(reusableChatRealtimeToken(stored({ expires: 1_000_000 + CHAT_REALTIME_TOKEN_MIN_LIFE_MS - 1 }), expect1, 50_000)).toBeNull();
    expect(reusableChatRealtimeToken(stored({ expires: 1_000_000 }), expect1, 50_000)).toBeNull();
    expect(reusableChatRealtimeToken(stored({ expires: 1_000_000 + 24 * HOUR }), expect1, 50_000)).toBeNull();
    // An hour-long token (what the server signed before the life was shortened) is not trusted either.
    expect(CHAT_REALTIME_TOKEN_MAX_LIFE_MS).toBe(30 * 60_000);
    expect(reusableChatRealtimeToken(stored({ expires: 1_000_000 + HOUR }), expect1, 50_000)).toBeNull();
    expect(reusableChatRealtimeToken(stored({ expires: 1_000_000 + CHAT_REALTIME_TOKEN_MAX_LIFE_MS + 1 }), expect1, 50_000)).toBeNull();
    expect(reusableChatRealtimeToken(stored({ expires: 1_000_000 + CHAT_REALTIME_TOKEN_MAX_LIFE_MS }), expect1, 50_000)).not.toBeNull();
    // The device clock went back since it was stored: its life can't be judged.
    expect(reusableChatRealtimeToken(stored({}, 50_000), expect1, 49_999)).toBeNull();
  });

  it("never reuses another account's token", () => {
    expect(reusableChatRealtimeToken(stored({}, 50_000, "acct-2"), expect1, 60_000)).toBeNull();
  });

  it("asks for a new token when the member's rights changed since (a room lost or gained, posting rights, typing)", () => {
    const lost = { ...expect1, capability: { [room("main")]: ["subscribe"], [room("main.typing")]: ["publish", "subscribe"] } } as ChatRealtimeExpectation;
    expect(reusableChatRealtimeToken(stored(), lost, 60_000)).toBeNull();
    const gained = { ...expect1, capability: { ...expect1.capability, [room("club")]: ["subscribe"], [room("club.typing")]: ["subscribe"] } } as ChatRealtimeExpectation;
    expect(reusableChatRealtimeToken(stored(), gained, 60_000)).toBeNull();
    const muted = { ...expect1, capability: { ...expect1.capability, [room("main.typing")]: ["subscribe"] } } as ChatRealtimeExpectation;
    expect(reusableChatRealtimeToken(stored(), muted, 60_000)).toBeNull();
    // Typing switched off (or the member's id changed): another clientId.
    expect(reusableChatRealtimeToken(stored(), { ...expect1, clientId: "chat:acct-1" }, 60_000)).toBeNull();
    // Only DM typing may differ (a DM begun later re-authorizes on its own).
    expect(reusableChatRealtimeToken(stored({ capability: JSON.stringify({ ...expect1.capability }) }), expect1, 60_000)).not.toBeNull();
  });

  it("never widens: a token with a right the server would not give now is not reused", () => {
    const wider = JSON.stringify({ ...expect1.capability, [room("social")]: ["publish", "subscribe"] });
    expect(reusableChatRealtimeToken(stored({ capability: wider }), expect1, 60_000)).toBeNull();
    expect(reusableChatRealtimeToken(stored({ capability: JSON.stringify({ "*": ["*"] }) }), expect1, 60_000)).toBeNull();
  });

  it("ignores anything malformed, and needs a page that said what to expect", () => {
    for (const raw of [null, "", "{", "null", "[]", JSON.stringify({ v: 2 }), stored({ token: "" }), stored({ capability: "{" }), stored({ capability: '{"x":"subscribe"}' })])
      expect(reusableChatRealtimeToken(raw, expect1, 60_000)).toBeNull();
    expect(reusableChatRealtimeToken(stored(), null, 60_000)).toBeNull();
    expect(reusableChatRealtimeToken(stored(), { ...expect1, capability: {} }, 60_000)).toBeNull();
  });
});

describe("keeping and forgetting the stored token", () => {
  const memory = () => {
    const map = new Map<string, string>();
    return { map, getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k) };
  };

  it("keeps only the token's own fields, for the account it was issued for", () => {
    const store = memory();
    keepChatRealtimeToken({ ...details(), keyName: "app.key", extra: "x" }, "acct-1", 50_000, store);
    const kept = JSON.parse(store.map.get(CHAT_REALTIME_TOKEN_KEY)!);
    expect(kept).toEqual({ v: 1, account: "acct-1", receivedAt: 50_000, details: details() });
    expect(JSON.stringify(kept)).not.toContain("app.key");
    expect(readChatRealtimeToken(expect1, 60_000, store)?.token).toBe("tok-1");
    // Nothing is kept without an account, or for something that is not a token.
    const other = memory();
    keepChatRealtimeToken(details(), undefined, 50_000, other);
    keepChatRealtimeToken({ token: "x" }, "acct-1", 50_000, other);
    expect(storedChatRealtimeToken(details({ expires: 0 }), "acct-1", 1)).toBeNull();
    expect(other.map.size).toBe(0);
  });

  it("a window stores each token once, and never again once the account's store was cleared (sign-out, revoked session)", () => {
    const store = memory();
    const keeper = chatRealtimeTokenKeeper("acct-1", 10_000, store);
    expect(keeper.keep(details(), 50_000)).toBe(true);
    // A later "connected" with the same token writes nothing, even after the entry was removed.
    store.map.delete(CHAT_REALTIME_TOKEN_KEY);
    expect(keeper.keep(details(), 60_000)).toBe(false);
    expect(store.map.has(CHAT_REALTIME_TOKEN_KEY)).toBe(false);
    // A renewed token is stored.
    expect(keeper.keep(details({ token: "tok-2" }), 70_000)).toBe(true);
    // Sign-out in this or another tab (same localStorage) after the window started: it stops for good.
    forgetChatRealtimeToken(undefined, store, 80_000);
    expect(store.map.get(CHAT_REALTIME_TOKEN_CLEARED_KEY)).toBe("80000");
    expect(keeper.keep(details({ token: "tok-3" }), 90_000)).toBe(false);
    expect(keeper.stopped).toBe(true);
    expect(store.map.has(CHAT_REALTIME_TOKEN_KEY)).toBe(false);
    // A window opened after that (signed in again) stores as usual.
    expect(chatRealtimeTokenKeeper("acct-1", 85_000, store).keep(details({ token: "tok-4" }), 90_000)).toBe(true);
  });

  it("a window started from a stored token does not store it again, and without an account stores nothing", () => {
    const store = memory();
    const keeper = chatRealtimeTokenKeeper("acct-1", 10_000, store);
    keeper.seen("tok-1");
    expect(keeper.keep(details(), 50_000)).toBe(false);
    expect(chatRealtimeTokenKeeper(null, 10_000, store).keep(details({ token: "x" }), 50_000)).toBe(false);
    expect(store.map.size).toBe(0);
  });

  it("a revoked or expired session clears the stored token (and marks it cleared) before the view leaves, in every chat view", () => {
    const store = memory();
    keepChatRealtimeToken(details(), "acct-1", 50_000, store);
    const order: string[] = [];
    chatSessionEnded(() => order.push(store.map.has(CHAT_REALTIME_TOKEN_KEY) ? "left with token" : "left cleared"), store);
    expect(order).toEqual(["left cleared"]);
    expect(store.map.has(CHAT_REALTIME_TOKEN_CLEARED_KEY)).toBe(true);
    // Every chat view (PublicChat, Quad, Six, Dual, popouts, Studio) gets its updates from
    // ChatUpdatesProvider, whose two session-ended paths both go through chatSessionEnded.
    const source = readFileSync("components/chat/ChatUpdates.tsx", "utf8");
    expect(source.match(/chatSessionEnded\(leave\)/g)).toHaveLength(2);
    expect(source).toContain("useAblyRoomEvents(updates, roomRef, accountId)");
    // And sign-out everywhere clears it with the rest of the device's chat data.
    expect(readFileSync("lib/chatDeviceStore.ts", "utf8")).toMatch(/clearChatDeviceStore\(\) \{\n[^\n]*\n\s*forgetChatRealtimeToken\(\);/);
  });

  it("deletes a token labelled with another account than the one mounting", () => {
    const store = memory();
    keepChatRealtimeToken(details(), "acct-2", 50_000, store);
    forgetOtherAccountsChatRealtimeToken("acct-2", store);
    expect(store.map.has(CHAT_REALTIME_TOKEN_KEY)).toBe(true);
    forgetOtherAccountsChatRealtimeToken("acct-1", store);
    expect(store.map.has(CHAT_REALTIME_TOKEN_KEY)).toBe(false);
    // Not a sign-out: no cleared marker.
    expect(store.map.has(CHAT_REALTIME_TOKEN_CLEARED_KEY)).toBe(false);
    store.map.set(CHAT_REALTIME_TOKEN_KEY, "{");
    forgetOtherAccountsChatRealtimeToken("acct-1", store);
    expect(store.map.has(CHAT_REALTIME_TOKEN_KEY)).toBe(false);
  });

  it("forgets a token Ably refused only if it is still the stored one, and everything on sign-out", () => {
    const store = memory();
    keepChatRealtimeToken(details({ token: "newer" }), "acct-1", 50_000, store);
    forgetChatRealtimeToken("tok-1", store);
    expect(store.map.size).toBe(1);
    forgetChatRealtimeToken("newer", store);
    expect(store.map.size).toBe(0);
    keepChatRealtimeToken(details(), "acct-1", 50_000, store);
    forgetChatRealtimeToken(undefined, store);
    expect(store.map.has(CHAT_REALTIME_TOKEN_KEY)).toBe(false);
    expect(store.map.has(CHAT_REALTIME_TOKEN_CLEARED_KEY)).toBe(true);
  });
});

describe("the page's early token request", () => {
  const run = (storage: Record<string, string>, now = 1_000_000) => {
    const fetches: string[] = [];
    const window: Record<string, unknown> = {};
    const context = {
      window,
      Date: { now: () => now },
      location: { pathname: "/chat" },
      localStorage: { getItem: (k: string) => storage[k] ?? null },
      JSON,
      fetch: (url: string) => (fetches.push(url), Promise.resolve({ ok: true, json: () => Promise.resolve({ mac: "m", capability: "{}" }) })),
    };
    window.performance = { now: () => 42 };
    runInNewContext(chatRealtimeEarlyScript(expect1), context);
    return { fetches, early: window[CHAT_REALTIME_EARLY_GLOBAL] as Record<string, unknown> };
  };

  it("starts the token request at once when nothing usable is stored", async () => {
    const { fetches, early } = run({});
    expect(fetches).toEqual(["/api/chat/realtime-token"]);
    expect(early.sentAt).toBe(42);
    expect(early.expect).toEqual(expect1);
    expect(early.path).toBe("/chat");
    expect(await early.token).toEqual({ mac: "m", capability: "{}" });
    expect(early.answeredAt).toBe(42);
  });

  it("makes no request while this account's stored token has life left", () => {
    expect(run({ [CHAT_REALTIME_TOKEN_KEY]: stored({}, 999_000) }, 1_000_000).fetches).toEqual([]);
    // Another account's, or one about to expire: ask.
    expect(run({ [CHAT_REALTIME_TOKEN_KEY]: stored({}, 999_000, "acct-2") }).fetches).toHaveLength(1);
    expect(run({ [CHAT_REALTIME_TOKEN_KEY]: stored({}, 999_000) }, 999_000 + LIFE - 60_000).fetches).toHaveLength(1);
    // An hour-long token left from before the life was shortened: ask.
    expect(run({ [CHAT_REALTIME_TOKEN_KEY]: stored({ expires: 1_000_000 + HOUR }, 999_000) }, 1_000_000).fetches).toHaveLength(1);
    expect(run({ [CHAT_REALTIME_TOKEN_KEY]: "{" }).fetches).toHaveLength(1);
  });

  it("cannot be broken out of by the values it carries", () => {
    const script = chatRealtimeEarlyScript({ ...expect1, account: "</script><script>alert(1)</script>" });
    expect(script).not.toContain("</script>");
  });

  describe("handing it to the page", () => {
    beforeEach(() => vi.stubGlobal("window", { location: { pathname: "/chat" } }));
    afterEach(() => vi.unstubAllGlobals());
    const early = (at: number, path = "/chat") => {
      const state = { expect: expect1, path, at, sentAt: 1, token: Promise.resolve(null) };
      (window as unknown as Record<string, unknown>)[CHAT_REALTIME_EARLY_GLOBAL] = state;
      return state;
    };

    it("hands out its request once", () => {
      early(1000);
      const first = takeChatRealtimeEarly("acct-1", { path: "/chat", now: 2000 });
      expect(first.expect).toEqual(expect1);
      expect(first.early?.token).toBeDefined();
      expect(takeChatRealtimeEarly("acct-1", { path: "/chat", now: 2000 }).early?.token).toBeUndefined();
    });

    it("trusts what the server said only on that page and only for a while", () => {
      early(1000);
      expect(takeChatRealtimeEarly("acct-1", { path: "/chat/quad", now: 2000 }).expect).toBeNull();
      expect(takeChatRealtimeEarly("acct-1", { path: "/chat", now: 1000 + CHAT_REALTIME_EXPECT_MAX_AGE_MS + 1 }).expect).toBeNull();
      expect(takeChatRealtimeEarly("acct-1", { path: "/chat", now: 999 }).expect).toBeNull();
      expect(takeChatRealtimeEarly("acct-1", { path: "/chat", now: 1000 + CHAT_REALTIME_EXPECT_MAX_AGE_MS }).expect).toEqual(expect1);
    });

    it("is trusted only for the account the window mounted for", () => {
      early(1000);
      expect(takeChatRealtimeEarly("acct-2", { path: "/chat", now: 2000 })).toEqual({ expect: null, early: null });
      expect(takeChatRealtimeEarly(undefined, { path: "/chat", now: 2000 })).toEqual({ expect: null, early: null });
      // The other account's attempt did not use up the request.
      expect(takeChatRealtimeEarly("acct-1", { path: "/chat", now: 2000 }).early?.token).toBeDefined();
      expect(chatRealtimeAccount("acct-1")).toBe("acct-1");
      expect(chatRealtimeAccount("acct-2")).toBeNull();
      expect(chatRealtimeAccount(undefined)).toBeNull();
    });

    it("has nothing for a page without the script", () => {
      expect(takeChatRealtimeEarly("acct-1", { path: "/chat", now: 1 })).toEqual({ expect: null, early: null });
      expect(takeChatRealtimeEarly("acct-1", null)).toEqual({ expect: null, early: null });
    });
  });
});

describe("the page's expectation and the token route agree", () => {
  const auth = (over: Record<string, unknown> = {}) => ({
    ok: true as const,
    user: { id: "acct-1", email: "", role: "user" as const },
    access: { longboard: true, boardroom: false, shortscout: false, admin: false },
    serverSession: false,
    ...over,
  });
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("CHAT_ABLY_API_KEY", "app.key:secret");
    vi.stubEnv("CHAT_ABLY_ROLLOUT", "all");
    vi.stubEnv("CHAT_TYPING", "on");
    m.tokenRequest.mockImplementation(async (params: unknown) => ({ params }));
    m.grants.mockResolvedValue({ memberId: MEMBER, conversations: [DM] });
  });
  afterEach(() => vi.unstubAllEnvs());

  it("a token from the route matches what the page expects (DM typing aside)", async () => {
    m.auth.mockResolvedValue(auth());
    const { GET } = await import("@/app/api/chat/realtime-token/route");
    const body = await (await GET(new NextRequest("https://chat.test/api/chat/realtime-token"))).json();
    const expected = chatRealtimeExpectation(auth(), MEMBER)!;
    expect(body.params.clientId).toBe(expected.clientId);
    expect(body.params.capability[room(`dm.${DM}.typing`)]).toEqual(["publish", "subscribe"]);
    const token = details({ clientId: body.params.clientId, capability: JSON.stringify(body.params.capability) });
    expect(chatRealtimeTokenMatches(token, expected)).toBe(true);
    // Room channels stay subscribe-only, and the token is short-lived.
    for (const [channel, ops] of Object.entries(body.params.capability as Record<string, string[]>))
      if (!channel.endsWith(".typing")) expect(ops).toEqual(["subscribe"]);
    expect(m.tokenRequest.mock.calls[0][0].ttl).toBe(15 * 60_000);
  });

  it("a personal API token keeps its hour-long token", async () => {
    m.auth.mockResolvedValue({ ...auth(), apiToken: true });
    m.tokenRequest.mockClear();
    const { GET } = await import("@/app/api/chat/realtime-token/route");
    await GET(new NextRequest("https://chat.test/api/chat/realtime-token"));
    expect(m.tokenRequest.mock.calls[0][0].ttl).toBe(60 * 60_000);
  });

  it("without a member (or typing off) the token has no typing rights and an account clientId", () => {
    expect(chatRealtimeRights(auth(), null).clientId).toBe("chat:acct-1");
    expect(Object.keys(chatRealtimeRights(auth(), null).capability).some((c) => c.endsWith(".typing"))).toBe(false);
    vi.stubEnv("CHAT_TYPING", "off");
    expect(chatRealtimeExpectation(auth(), MEMBER)?.clientId).toBe("chat:acct-1");
    // A member id that is not a member id is not used.
    vi.stubEnv("CHAT_TYPING", "on");
    expect(chatRealtimeExpectation(auth(), "not-a-uuid")?.clientId).toBe("chat:acct-1");
  });

  it("no expectation (so no early request) where no token would be given", () => {
    vi.stubEnv("CHAT_ABLY_ROLLOUT", "off");
    expect(chatRealtimeExpectation(auth(), MEMBER)).toBeNull();
    vi.stubEnv("CHAT_ABLY_ROLLOUT", "admins");
    expect(chatRealtimeExpectation(auth(), MEMBER)).toBeNull();
    expect(chatRealtimeAllowed(auth({ access: { longboard: true, shortscout: false, admin: true } }))).toBe(true);
    vi.stubEnv("CHAT_ABLY_ROLLOUT", "all");
    vi.stubEnv("CHAT_ABLY_API_KEY", "");
    vi.stubEnv("ABLY_API_KEY", "");
    expect(chatRealtimeExpectation(auth(), MEMBER)).toBeNull();
    expect(chatRealtimeExpectation({ ok: false, status: 401, error: "unauthenticated" } as never, MEMBER)).toBeNull();
  });
});

describe("realtime connection breakdown rows (#652)", () => {
  it("times the token request, the token and the library from the open's start", () => {
    const rows = chatOpenPhases(
      { start: 1000, room: "main" },
      { ably: 2600, catchUp: {}, ablyStages: { tokenStart: 1050, token: 1400, library: 1900 } },
      -1,
      new Set(),
    );
    expect(rows).toEqual([
      { metric: "open_ably_connect", value: 1600 },
      { metric: "open_ably_token_start", value: 50 },
      { metric: "open_ably_token", value: 400 },
      { metric: "open_ably_library", value: 900 },
    ]);
    // A stored token: no request, so no token_start row.
    expect(chatOpenPhases({ start: 1000, room: "main" }, { catchUp: {}, ablyStages: { token: 1200 } }, -1, new Set()).map((r) => r.metric)).toEqual(["open_ably_token"]);
  });
});
