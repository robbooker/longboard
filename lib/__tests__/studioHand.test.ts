import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { authMock, adminClientMock, findMemberMock, handParticipantsMock, handSetMock, watchAllowedOverride } =
  vi.hoisted(() => ({
    authMock: vi.fn(),
    adminClientMock: vi.fn(),
    findMemberMock: vi.fn(),
    handParticipantsMock: vi.fn(),
    handSetMock: vi.fn(),
    watchAllowedOverride: { fn: null as null | ((...args: unknown[]) => boolean) },
  }));

vi.mock("@/lib/chatAuth", () => ({ requireChatUser: authMock }));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: adminClientMock }));
vi.mock("@/lib/chatMembers", () => ({ findChatMember: findMemberMock }));
vi.mock("@/lib/chatStageLiveKit", () => ({
  stageHandApi: () => ({
    participants: handParticipantsMock,
    setHand: handSetMock,
  }),
}));
vi.mock("@/lib/studioServer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/studioServer")>();
  return {
    ...actual,
    studioWatchAllowed: (...args: Parameters<typeof actual.studioWatchAllowed>) =>
      watchAllowedOverride.fn ? watchAllowedOverride.fn(...args) : actual.studioWatchAllowed(...args),
  };
});

import { POST } from "@/app/api/chat/studio/hand/route";
import { CHAT_OWNER_ENV } from "@/lib/chatOwner";
import { STUDIO_HOST_IDENTITY } from "@/lib/studio";

const ROB = "77a2d10f-0000-4000-8000-0000000000aa";
const OTHER_ADMIN = "6ad10d99-0000-4000-8000-0000000000bb";
const MEMBER_ACCOUNT = "88b3e210-0000-4000-8000-0000000000cc";
const ROB_MEMBER = "member-rob-1";
const OTHER_MEMBER = "member-alice-2";

const LK_URL = "wss://fake.livekit.test";
const LK_KEY = "APIfakestudiokey";
const LK_SECRET = "fake-studio-secret-0123456789abcdef";

const adminAccess = { longboard: true, boardroom: true, shortscout: false, admin: true };
const memberAccess = { longboard: true, boardroom: true, shortscout: false, admin: false };

const robAuth = (id = ROB) => ({
  ok: true as const,
  user: { id, email: "rob@example.test", role: "admin" as const },
  access: adminAccess,
  serverSession: false,
});

const memberAuth = (id = MEMBER_ACCOUNT) => ({
  ok: true as const,
  user: { id, email: "member@example.test", role: "user" as const },
  access: memberAccess,
  serverSession: false,
});

const postHand = (body: unknown, headers: Record<string, string> = {}) =>
  new NextRequest("https://chat.robbooker.com/api/chat/studio/hand", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      host: "chat.robbooker.com",
      origin: "https://chat.robbooker.com",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

describe("POST /api/chat/studio/hand — owner guard, own-hand isolation, moderation, fail-closed", () => {
  beforeEach(() => {
    watchAllowedOverride.fn = null;
    vi.stubEnv(CHAT_OWNER_ENV, ROB);
    vi.stubEnv("LIVEKIT_URL", LK_URL);
    vi.stubEnv("LIVEKIT_API_KEY", LK_KEY);
    vi.stubEnv("LIVEKIT_API_SECRET", LK_SECRET);
    vi.stubEnv("CHAT_STAGE_MODE", "on");
    adminClientMock.mockReturnValue({});
    findMemberMock.mockResolvedValue({
      id: ROB_MEMBER,
      display_name: "Rob Booker",
      accepts_requests: true,
    });
    handParticipantsMock.mockResolvedValue([]);
    handSetMock.mockResolvedValue(true);
  });

  afterEach(() => {
    watchAllowedOverride.fn = null;
    vi.unstubAllEnvs();
    authMock.mockReset();
    adminClientMock.mockReset();
    findMemberMock.mockReset();
    handParticipantsMock.mockReset();
    handSetMock.mockReset();
  });

  it("answers 404 not_found with private, no-store to every non-owner in every action case", async () => {
    const nonOwners = [
      { ok: false, status: 401, error: "unauthenticated" },
      { ok: false, status: 503, error: "chat_unavailable" },
      { ...robAuth(), user: { ...robAuth().user, id: OTHER_ADMIN } },
      memberAuth(),
      { ...robAuth(), access: { ...adminAccess, botRooms: ["developers"] } },
      { ...robAuth(), apiToken: true },
      { ...robAuth(), agent: { id: "agent-1" } },
    ];
    const payloads = [
      { room: "main", raised: true },
      { room: "main", raised: false },
      { room: "main", identity: `studio-watch-${OTHER_MEMBER}-a1b2`, raised: false },
      { room: "main", all: true, raised: false },
    ];

    for (const caller of nonOwners) {
      authMock.mockResolvedValue(caller);
      for (const payload of payloads) {
        const res = await POST(postHand(payload));
        expect(res.status).toBe(404);
        expect(res.headers.get("cache-control")).toBe("private, no-store");
        expect(await res.json()).toEqual({ error: "not_found" });
      }
    }
    expect(handParticipantsMock).not.toHaveBeenCalled();
    expect(handSetMock).not.toHaveBeenCalled();
  });

  it("fails closed with 404 when CHAT_OWNER_ACCOUNT_ID is unset or malformed", async () => {
    authMock.mockResolvedValue(robAuth());
    for (const badOwner of ["", "not-a-uuid"]) {
      vi.stubEnv(CHAT_OWNER_ENV, badOwner);
      const res = await POST(postHand({ room: "main", raised: true }));
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "not_found" });
    }
  });

  it("enforces same-origin and rejects bad/non-stage rooms and malformed requests", async () => {
    authMock.mockResolvedValue(robAuth());

    const badOrigin = await POST(postHand({ room: "main", raised: true }, { origin: "https://evil.test" }));
    expect(badOrigin.status).toBe(403);
    expect(await badOrigin.json()).toEqual({ error: "origin_not_allowed" });

    const bare = new NextRequest("https://chat.robbooker.com/api/chat/studio/hand", {
      method: "POST",
      headers: { "Content-Type": "application/json", host: "chat.robbooker.com" },
      body: JSON.stringify({ room: "main", raised: true }),
    });
    expect((await POST(bare)).status).toBe(403);

    expect((await POST(postHand("not-json"))).status).toBe(400);
    expect((await POST(postHand({ room: "", raised: true }))).status).toBe(400);
    expect((await POST(postHand({ room: "no-such-room", raised: true }))).status).toBe(400);
    expect((await POST(postHand({ room: "main", raised: "yes" }))).status).toBe(400);
    expect((await POST(postHand({ room: "main", all: true, raised: true }))).status).toBe(400);
    expect((await POST(postHand({ room: "main", identity: `studio-watch-${OTHER_MEMBER}-a1b2`, raised: true }))).status).toBe(400);
    expect((await POST(postHand({ room: "main", identity: STUDIO_HOST_IDENTITY, raised: false }))).status).toBe(400);
    expect((await POST(postHand({ room: "main", identity: "studio-watch-../evil-abcd", raised: false }))).status).toBe(400);
    expect((await POST(postHand({ room: "main", all: true, identity: `studio-watch-${OTHER_MEMBER}-a1b2`, raised: false }))).status).toBe(400);

    for (const nonStage of ["gainers", "whats-new", "lb-announcements", "lb-recordings", "webinars", "options-alerts"]) {
      const res = await POST(postHand({ room: nonStage, raised: true }));
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "stage_not_offered" });
    }
  });

  it("raises and lowers ONLY all connections belonging to the caller's own member id in studio-<slug>", async () => {
    const ownerId = "33333333-3333-4333-8333-333333333333";
    vi.stubEnv(CHAT_OWNER_ENV, ownerId);
    authMock.mockResolvedValue(robAuth(ownerId));
    findMemberMock.mockResolvedValue({ id: ROB_MEMBER, display_name: "Rob Booker", accepts_requests: true });

    handParticipantsMock.mockResolvedValue([
      { identity: STUDIO_HOST_IDENTITY, name: "Host" },
      { identity: `studio-watch-${ROB_MEMBER}-1111`, name: "Rob Booker" },
      { identity: `studio-watch-${ROB_MEMBER}-2222`, name: "Rob Booker" },
      { identity: `studio-watch-${OTHER_MEMBER}-aaaa`, name: "Alice" },
      { identity: `studio-watch-${ROB_MEMBER}-extra-3333`, name: "Lookalike" },
    ]);

    const raiseRes = await POST(postHand({ room: "club", raised: true }));
    expect(raiseRes.status).toBe(200);
    const raiseJson = (await raiseRes.json()) as { raised: boolean; at: number };
    expect(raiseJson.raised).toBe(true);
    expect(typeof raiseJson.at).toBe("number");

    // Must ONLY touch the caller's exact member id connections, in studio-club (never chat-club).
    expect(handParticipantsMock).toHaveBeenCalledWith("studio-club");
    expect(handSetMock).toHaveBeenCalledTimes(2);
    expect(handSetMock).toHaveBeenCalledWith("studio-club", `studio-watch-${ROB_MEMBER}-1111`, raiseJson.at);
    expect(handSetMock).toHaveBeenCalledWith("studio-club", `studio-watch-${ROB_MEMBER}-2222`, raiseJson.at);

    handSetMock.mockClear();

    const lowerRes = await POST(postHand({ room: "club", raised: false }));
    expect(lowerRes.status).toBe(200);
    expect(await lowerRes.json()).toEqual({ raised: false, lowered: 2 });
    expect(handSetMock).toHaveBeenCalledTimes(2);
    expect(handSetMock).toHaveBeenCalledWith("studio-club", `studio-watch-${ROB_MEMBER}-1111`, null);
    expect(handSetMock).toHaveBeenCalledWith("studio-club", `studio-watch-${ROB_MEMBER}-2222`, null);
  });

  it("allows owner to lower one member (all their tabs) or lower all raised hands, and blocks non-owners even if watch is allowed", async () => {
    const ownerId = "44444444-4444-4444-8444-444444444444";
    vi.stubEnv(CHAT_OWNER_ENV, ownerId);
    authMock.mockResolvedValue(robAuth(ownerId));

    handParticipantsMock.mockResolvedValue([
      { identity: STUDIO_HOST_IDENTITY, name: "Host", hand: "1000" },
      { identity: `studio-watch-${OTHER_MEMBER}-aaaa`, name: "Alice", hand: "1500" },
      { identity: `studio-watch-${OTHER_MEMBER}-bbbb`, name: "Alice", hand: "1600" },
      { identity: `studio-watch-${ROB_MEMBER}-1111`, name: "Rob", hand: "1700" },
      { identity: "studio-watch-member-3-cccc", name: "Bob", hand: "" },
    ]);

    // Owner lowers one (Alice) -> lowers both of Alice's tabs, never touches Rob or Host.
    const lowerOneRes = await POST(
      postHand({ room: "main", identity: `studio-watch-${OTHER_MEMBER}-aaaa`, raised: false }),
    );
    expect(lowerOneRes.status).toBe(200);
    expect(await lowerOneRes.json()).toEqual({ raised: false, lowered: 2 });
    expect(handSetMock).toHaveBeenCalledTimes(2);
    expect(handSetMock).toHaveBeenCalledWith("studio-main", `studio-watch-${OTHER_MEMBER}-aaaa`, null);
    expect(handSetMock).toHaveBeenCalledWith("studio-main", `studio-watch-${OTHER_MEMBER}-bbbb`, null);

    handSetMock.mockClear();

    // Owner lowers all -> lowers every raised watcher (Alice x2 + Rob x1), ignores studio-host and unraised Bob.
    const lowerAllRes = await POST(postHand({ room: "main", all: true, raised: false }));
    expect(lowerAllRes.status).toBe(200);
    expect(await lowerAllRes.json()).toEqual({ lowered: 3 });
    expect(handSetMock).toHaveBeenCalledTimes(3);
    expect(handSetMock).toHaveBeenCalledWith("studio-main", `studio-watch-${OTHER_MEMBER}-aaaa`, null);
    expect(handSetMock).toHaveBeenCalledWith("studio-main", `studio-watch-${OTHER_MEMBER}-bbbb`, null);
    expect(handSetMock).toHaveBeenCalledWith("studio-main", `studio-watch-${ROB_MEMBER}-1111`, null);

    handSetMock.mockClear();

    // Even if studioWatchAllowed is opened to a non-owner member in the future:
    // - lower-one and lower-all stay owner-only (403);
    // - raising/lowering own hand still only touches that member's own identities.
    watchAllowedOverride.fn = () => true;
    authMock.mockResolvedValue(memberAuth());
    findMemberMock.mockResolvedValue({ id: OTHER_MEMBER, display_name: "Alice", accepts_requests: true });

    const forbiddenOne = await POST(
      postHand({ room: "main", identity: `studio-watch-${ROB_MEMBER}-1111`, raised: false }),
    );
    expect(forbiddenOne.status).toBe(403);
    expect(await forbiddenOne.json()).toEqual({ error: "owner_only" });

    const forbiddenAll = await POST(postHand({ room: "main", all: true, raised: false }));
    expect(forbiddenAll.status).toBe(403);
    expect(await forbiddenAll.json()).toEqual({ error: "owner_only" });
    expect(handSetMock).not.toHaveBeenCalled();

    const memberOwnRaise = await POST(postHand({ room: "main", raised: true }));
    expect(memberOwnRaise.status).toBe(200);
    expect(handSetMock).toHaveBeenCalledTimes(2);
    expect(handSetMock).toHaveBeenCalledWith("studio-main", `studio-watch-${OTHER_MEMBER}-aaaa`, expect.any(Number));
    expect(handSetMock).toHaveBeenCalledWith("studio-main", `studio-watch-${OTHER_MEMBER}-bbbb`, expect.any(Number));
  });

  it("fails closed when LiveKit is unavailable, video is off, member lookup fails, or caller is not watching", async () => {
    const ownerId = "55555555-5555-4555-8555-555555555555";
    vi.stubEnv(CHAT_OWNER_ENV, ownerId);
    authMock.mockResolvedValue(robAuth(ownerId));

    // Caller not watching when raising -> 409 not_watching.
    handParticipantsMock.mockResolvedValue([{ identity: STUDIO_HOST_IDENTITY, name: "Host" }]);
    const notWatching = await POST(postHand({ room: "main", raised: true }));
    expect(notWatching.status).toBe(409);
    expect(await notWatching.json()).toEqual({ error: "not_watching" });

    // LiveKit participants() throws -> 502 livekit_unavailable.
    handParticipantsMock.mockRejectedValueOnce(new Error("LiveKit down"));
    const lkErr1 = await POST(postHand({ room: "main", raised: true }));
    expect(lkErr1.status).toBe(502);
    expect(await lkErr1.json()).toEqual({ error: "livekit_unavailable" });

    // LiveKit setHand() throws -> 502 livekit_unavailable.
    handParticipantsMock.mockResolvedValue([{ identity: `studio-watch-${ROB_MEMBER}-1111`, name: "Rob" }]);
    handSetMock.mockRejectedValueOnce(new Error("LiveKit write failed"));
    const lkErr2 = await POST(postHand({ room: "main", raised: true }));
    expect(lkErr2.status).toBe(502);
    expect(await lkErr2.json()).toEqual({ error: "livekit_unavailable" });

    // DB client missing -> 503 unavailable.
    adminClientMock.mockReturnValueOnce(null);
    const noDb = await POST(postHand({ room: "main", raised: true }));
    expect(noDb.status).toBe(503);
    expect(await noDb.json()).toEqual({ error: "unavailable" });

    // Member lookup throws -> 503 unavailable.
    findMemberMock.mockRejectedValueOnce(new Error("DB error"));
    const dbThrow = await POST(postHand({ room: "main", raised: true }));
    expect(dbThrow.status).toBe(503);
    expect(await dbThrow.json()).toEqual({ error: "unavailable" });

    // Member row missing -> 403 member_required.
    findMemberMock.mockResolvedValueOnce(null);
    const noMember = await POST(postHand({ room: "main", raised: true }));
    expect(noMember.status).toBe(403);
    expect(await noMember.json()).toEqual({ error: "member_required" });

    // Video off -> 404 video_off.
    vi.stubEnv("CHAT_STAGE_MODE", "off");
    const off = await POST(postHand({ room: "main", raised: true }));
    expect(off.status).toBe(404);
    expect(await off.json()).toEqual({ error: "video_off" });
  });

  it("rate limits excessive own-hand requests per account", async () => {
    const rateOwnerId = "66666666-6666-4666-8666-666666666666";
    vi.stubEnv(CHAT_OWNER_ENV, rateOwnerId);
    authMock.mockResolvedValue(robAuth(rateOwnerId));
    handParticipantsMock.mockResolvedValue([{ identity: `studio-watch-${ROB_MEMBER}-1111`, name: "Rob" }]);

    for (let i = 0; i < 20; i++) {
      expect((await POST(postHand({ room: "main", raised: i % 2 === 0 }))).status).toBe(200);
    }
    const limited = await POST(postHand({ room: "main", raised: true }));
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: "rate_limited" });
  });

  it("#620 allows enabled room members to raise/lower own seated hands (0001/0002) and blocks unenabled rooms", async () => {
    const memberAcct = "77777777-7777-4777-8777-777777777777";
    vi.stubEnv("CHAT_STUDIO_MEMBER_ROOMS", "club");
    authMock.mockResolvedValue(memberAuth(memberAcct));
    findMemberMock.mockResolvedValue({ id: OTHER_MEMBER, display_name: "Alice", accepts_requests: true });
    handParticipantsMock.mockResolvedValue([
      { identity: STUDIO_HOST_IDENTITY, name: "Host" },
      { identity: `studio-watch-${OTHER_MEMBER}-0001`, name: "Alice" },
      { identity: `studio-watch-${OTHER_MEMBER}-0002`, name: "Alice" },
      { identity: `studio-watch-${ROB_MEMBER}-0001`, name: "Rob" },
    ]);

    // Unenabled room -> 404.
    const blocked = await POST(postHand({ room: "main", raised: true }));
    expect(blocked.status).toBe(404);
    expect(await blocked.json()).toEqual({ error: "not_found" });

    // Enabled room -> raises across both of the member's seats only.
    const raised = await POST(postHand({ room: "club", raised: true }));
    expect(raised.status).toBe(200);
    expect(handSetMock).toHaveBeenCalledTimes(2);
    expect(handSetMock).toHaveBeenCalledWith("studio-club", `studio-watch-${OTHER_MEMBER}-0001`, expect.any(Number));
    expect(handSetMock).toHaveBeenCalledWith("studio-club", `studio-watch-${OTHER_MEMBER}-0002`, expect.any(Number));

    // Member still cannot lower another viewer or lower all.
    handSetMock.mockClear();
    expect((await POST(postHand({ room: "club", identity: `studio-watch-${ROB_MEMBER}-0001`, raised: false }))).status).toBe(403);
    expect((await POST(postHand({ room: "club", all: true, raised: false }))).status).toBe(403);
    expect(handSetMock).not.toHaveBeenCalled();

    // Owner can lower a member's seated hand across both seats 0001 and 0002.
    authMock.mockResolvedValue(robAuth());
    const ownerLower = await POST(postHand({ room: "club", identity: `studio-watch-${OTHER_MEMBER}-0001`, raised: false }));
    expect(ownerLower.status).toBe(200);
    expect(await ownerLower.json()).toEqual({ raised: false, lowered: 2 });
    expect(handSetMock).toHaveBeenCalledWith("studio-club", `studio-watch-${OTHER_MEMBER}-0001`, null);
    expect(handSetMock).toHaveBeenCalledWith("studio-club", `studio-watch-${OTHER_MEMBER}-0002`, null);
  });
});
