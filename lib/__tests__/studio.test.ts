import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { authMock, adminClientMock, findMemberMock, getParticipantMock } = vi.hoisted(() => ({
  authMock: vi.fn(),
  adminClientMock: vi.fn(),
  findMemberMock: vi.fn(),
  getParticipantMock: vi.fn(),
}));

vi.mock("@/lib/chatAuth", () => ({ requireChatUser: authMock }));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: adminClientMock }));
vi.mock("@/lib/chatMembers", () => ({ findChatMember: findMemberMock }));
vi.mock("livekit-server-sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("livekit-server-sdk")>();
  class MockRoomServiceClient {
    getParticipant = getParticipantMock;
  }
  return { ...actual, RoomServiceClient: MockRoomServiceClient };
});

import { POST } from "@/app/api/chat/studio/token/route";
import { CHAT_OWNER_ENV } from "@/lib/chatOwner";
import { STAGE_ROOMS } from "@/lib/chatStageLive";
import { STAGE_VIEWER_TOKEN_TTL_SECONDS, stageViewerGrant } from "@/lib/chatStageLiveKit";
import { STAGE_BROADCAST_IDENTITY, chatRoomOfStageVideoRoom, stageWebhookChange, stageViewerIdentity } from "@/lib/chatStageVideo";
import type { ChatRoom } from "@/lib/publicChat";
import {
  DEFAULT_STUDIO_LAYOUT,
  DEFAULT_STUDIO_QUALITY,
  EMPTY_STUDIO_QUALITY_READINGS,
  STUDIO_CAMERA_PRESET,
  STUDIO_HOST_IDENTITY,
  STUDIO_NAME_MAX_LENGTH,
  STUDIO_QUALITY_PRESETS,
  STUDIO_TOKEN_TTL_SECONDS,
  STUDIO_WATCH_SEATS,
  bpsToMbPerMinute,
  chatRoomOfStudioVideoRoom,
  formatStudioQualityReadingsForCopy,
  formatViewerMbPerMinute,
  isStudioRoom,
  isStudioWatcherIdentity,
  parseStudioAttributes,
  parseStudioLayout,
  parseStudioQuality,
  parseStudioRole,
  parseStudioRoom,
  parseStudioWatchMemberId,
  parseStudioWatchSeat,
  qualityLimitationWarnings,
  resolveStudioComposition,
  sanitizeStudioName,
  selectStudioWatchSource,
  studioAttendanceIdentity,
  studioAttendanceIdentityOf,
  studioDisplaySurfaceLabel,
  studioHands,
  studioHostTracks,
  studioStateToAttributes,
  studioUniqueWatchers,
  studioVideoRoom,
  studioWatchIdentities,
  studioWatchIdentity,
  studioWatchIsOwn,
  studioWatchSeatIdentity,
  studioWebhookAttendance,
  studioWebhookChange,
  summarizeSentVideoTracks,
  viewerBitrateBps,
  type StudioLayout,
  type StudioOutboundStatRow,
} from "@/lib/studio";
import {
  STUDIO_MEMBER_ROOMS_ENV,
  forgetStudioLive,
  studioAccessibleRooms,
  studioGrant,
  studioHostAllowed,
  studioMembersEnabled,
  studioSeatFor,
  studioWatchAllowed,
} from "@/lib/studioServer";

const ROB = "77a2d10f-0000-4000-8000-0000000000aa";
const OTHER_ADMIN = "6ad10d99-0000-4000-8000-0000000000bb";
const MEMBER_ID = "88b3e210-0000-4000-8000-0000000000cc";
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

const postToken = (body: unknown, headers: Record<string, string> = {}) =>
  new NextRequest("https://chat.robbooker.com/api/chat/studio/token", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      host: "chat.robbooker.com",
      origin: "https://chat.robbooker.com",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const jwtPayload = (jwt: string) =>
  JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString("utf8")) as Record<string, unknown>;

describe("studio room isolation from existing stage", () => {
  it("names rooms 'studio-<slug>' and chatRoomOfStageVideoRoom returns null for all of them", () => {
    expect(studioVideoRoom("main")).toBe("studio-main");
    expect(chatRoomOfStageVideoRoom("studio-main")).toBeNull();

    for (const slug of STAGE_ROOMS) {
      const videoRoom = studioVideoRoom(slug as ChatRoom);
      expect(videoRoom).toBe(`studio-${slug}`);
      expect(videoRoom.startsWith("chat-")).toBe(false);
      expect(chatRoomOfStageVideoRoom(videoRoom)).toBeNull();
    }
  });

  it("stageWebhookChange returns null for every webhook event on 'studio-main'", () => {
    const events = [
      "ingress_started",
      "ingress_ended",
      "room_started",
      "room_finished",
      "track_published",
      "participant_left",
    ];
    for (const event of events) {
      expect(
        stageWebhookChange({
          id: `EV_broadcast_${event}`,
          event,
          room: "studio-main",
          participant: STAGE_BROADCAST_IDENTITY,
        }),
      ).toBeNull();
      expect(
        stageWebhookChange({
          id: `EV_host_${event}`,
          event,
          room: "studio-main",
          participant: STUDIO_HOST_IDENTITY,
        }),
      ).toBeNull();
    }
  });
});

describe("POST /api/chat/studio/token — owner guard, origin check, rooms, grants", () => {
  beforeEach(() => {
    forgetStudioLive();
    vi.stubEnv(CHAT_OWNER_ENV, ROB);
    vi.stubEnv("LIVEKIT_URL", LK_URL);
    vi.stubEnv("LIVEKIT_API_KEY", LK_KEY);
    vi.stubEnv("LIVEKIT_API_SECRET", LK_SECRET);
    vi.stubEnv("CHAT_STAGE_MODE", "on");
    getParticipantMock.mockRejectedValue({ code: "not_found", status: 404 });
    adminClientMock.mockReturnValue({});
    findMemberMock.mockResolvedValue({
      id: "member-row-1",
      display_name: "Rob Booker",
      accepts_requests: true,
    });
  });

  afterEach(() => {
    forgetStudioLive();
    vi.unstubAllEnvs();
    authMock.mockReset();
    adminClientMock.mockReset();
    findMemberMock.mockReset();
    getParticipantMock.mockReset();
  });

  it("answers the exact same 404 not_found with private, no-store to every non-owner for BOTH host and watch roles", async () => {
    const nonOwners = [
      { ok: false, status: 401, error: "unauthenticated" },
      { ok: false, status: 503, error: "chat_unavailable" },
      { ...robAuth(), user: { ...robAuth().user, id: OTHER_ADMIN } },
      {
        ok: true,
        user: { id: MEMBER_ID, email: "member@example.test", role: "user" },
        access: memberAccess,
        serverSession: false,
      },
      { ...robAuth(), access: { ...adminAccess, botRooms: ["developers"] } },
      { ...robAuth(), apiToken: true },
      { ...robAuth(), agent: { id: "agent-1" } },
    ];

    for (const caller of nonOwners) {
      authMock.mockResolvedValue(caller);
      for (const role of ["host", "watch"] as const) {
        const res = await POST(postToken({ room: "main", role }));
        expect(res.status).toBe(404);
        expect(res.headers.get("cache-control")).toBe("private, no-store");
        expect(await res.json()).toEqual({ error: "not_found" });
      }
    }
  });

  it("fails closed with 404 when CHAT_OWNER_ACCOUNT_ID is unset or malformed", async () => {
    authMock.mockResolvedValue(robAuth());
    for (const badOwner of ["", "not-a-uuid"]) {
      vi.stubEnv(CHAT_OWNER_ENV, badOwner);
      for (const role of ["host", "watch"] as const) {
        const res = await POST(postToken({ room: "main", role }));
        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({ error: "not_found" });
      }
    }
  });

  it("studioWatchAllowed returns true only for the configured owner with stage-room access", () => {
    const env = { [CHAT_OWNER_ENV]: ROB };
    expect(studioWatchAllowed(robAuth(), "main", env)).toBe(true);
    expect(studioWatchAllowed(robAuth(), "gainers", env)).toBe(false);
    expect(
      studioWatchAllowed(
        {
          ok: true,
          user: { id: MEMBER_ID, email: "m@example.test", role: "user" },
          access: memberAccess,
          serverSession: false,
        },
        "main",
        env,
      ),
    ).toBe(false);
    expect(studioWatchAllowed({ ok: false, status: 401, error: "unauthenticated" }, "main", env)).toBe(false);
  });

  it("applies stageOriginAllowed and rejects cross-origin or headerless requests with 403", async () => {
    authMock.mockResolvedValue(robAuth());
    const badOrigin = await POST(postToken({ room: "main", role: "host" }, { origin: "https://evil.test" }));
    expect(badOrigin.status).toBe(403);
    expect(await badOrigin.json()).toEqual({ error: "origin_not_allowed" });

    const bare = new NextRequest("https://chat.robbooker.com/api/chat/studio/token", {
      method: "POST",
      headers: { "Content-Type": "application/json", host: "chat.robbooker.com" },
      body: JSON.stringify({ room: "main", role: "host" }),
    });
    const noOrigin = await POST(bare);
    expect(noOrigin.status).toBe(403);
    expect(await noOrigin.json()).toEqual({ error: "origin_not_allowed" });
  });

  it("rejects malformed bodies, invalid roles, and invalid/non-stage rooms", async () => {
    authMock.mockResolvedValue(robAuth());

    expect((await POST(postToken("not-json"))).status).toBe(400);
    expect((await POST(postToken({ room: "main", role: "admin" }))).status).toBe(400);
    expect((await POST(postToken({ room: "", role: "host" }))).status).toBe(400);
    expect((await POST(postToken({ role: "host" }))).status).toBe(400);
    expect((await POST(postToken({ room: "no-such-room", role: "host" }))).status).toBe(400);

    // Valid chat rooms that are NOT in STAGE_ROOMS must be rejected.
    for (const nonStage of ["gainers", "whats-new", "lb-announcements", "lb-recordings", "webinars", "options-alerts"]) {
      for (const role of ["host", "watch"] as const) {
        const res = await POST(postToken({ room: nonStage, role }));
        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({ error: "stage_not_offered" });
      }
    }
  });

  it("answers 404 video_off when LiveKit config is missing or CHAT_STAGE_MODE=off", async () => {
    authMock.mockResolvedValue(robAuth());
    vi.stubEnv("LIVEKIT_API_SECRET", "");
    const missing = await POST(postToken({ room: "main", role: "host" }));
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "video_off" });

    vi.stubEnv("LIVEKIT_API_SECRET", LK_SECRET);
    vi.stubEnv("CHAT_STAGE_MODE", "off");
    const off = await POST(postToken({ room: "main", role: "watch" }));
    expect(off.status).toBe(404);
    expect(await off.json()).toEqual({ error: "video_off" });
  });

  it("mints host and watch tokens with exact grants, identities, display name, TTL, and no secret leakage", async () => {
    const ownerId = "11111111-1111-4111-8111-111111111111";
    vi.stubEnv(CHAT_OWNER_ENV, ownerId);
    authMock.mockResolvedValue(robAuth(ownerId));

    const before = Math.floor(Date.now() / 1000);
    const hostRes = await POST(postToken({ room: "club", role: "host" }));
    expect(hostRes.status).toBe(200);
    expect(hostRes.headers.get("cache-control")).toBe("private, no-store");
    const hostJson = (await hostRes.json()) as { url: string; token: string };
    expect(hostJson.url).toBe(LK_URL);
    expect(hostJson.token).not.toContain(LK_SECRET);

    const hostClaims = jwtPayload(hostJson.token);
    expect(hostClaims.sub).toBe(STUDIO_HOST_IDENTITY);
    expect(hostClaims.iss).toBe(LK_KEY);
    expect(hostClaims.video).toEqual(studioGrant("club", "host"));
    expect(hostClaims.video).toEqual({
      room: "studio-club",
      roomJoin: true,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
      canUpdateOwnMetadata: true,
    });
    expect((hostClaims.exp as number) - before).toBeGreaterThanOrEqual(STUDIO_TOKEN_TTL_SECONDS - 5);
    expect((hostClaims.exp as number) - before).toBeLessThanOrEqual(STUDIO_TOKEN_TTL_SECONDS + 5);

    const watchRes1 = await POST(postToken({ room: "club", role: "watch" }));
    const watchRes2 = await POST(postToken({ room: "club", role: "watch" }));
    expect(watchRes1.status).toBe(200);
    expect(watchRes2.status).toBe(200);
    const watchJson1 = (await watchRes1.json()) as { url: string; token: string };
    const watchJson2 = (await watchRes2.json()) as { url: string; token: string };

    const watchClaims1 = jwtPayload(watchJson1.token);
    const watchClaims2 = jwtPayload(watchJson2.token);
    expect(watchClaims1.sub).toMatch(/^studio-watch-member-row-1-[0-9a-f]{4}$/);
    expect(watchClaims2.sub).toMatch(/^studio-watch-member-row-1-[0-9a-f]{4}$/);
    expect(parseStudioWatchMemberId(watchClaims1.sub)).toBe("member-row-1");
    expect(parseStudioWatchMemberId(watchClaims2.sub)).toBe("member-row-1");
    expect(watchClaims1.name).toBe("Rob Booker");
    expect(watchClaims1.video).toEqual(stageViewerGrant("studio-club"));
    // Watch can NEVER publish media, publish data, or update metadata/attributes.
    expect(watchClaims1.video).toEqual({
      room: "studio-club",
      roomJoin: true,
      canPublish: false,
      canSubscribe: true,
      canPublishData: false,
      canUpdateOwnMetadata: false,
    });
    expect((watchClaims1.exp as number) - before).toBeGreaterThanOrEqual(STAGE_VIEWER_TOKEN_TTL_SECONDS - 5);
    expect((watchClaims1.exp as number) - before).toBeLessThanOrEqual(STAGE_VIEWER_TOKEN_TTL_SECONDS + 5);

    for (const forbidden of [
      "roomAdmin",
      "roomCreate",
      "roomList",
      "roomRecord",
      "ingressAdmin",
      "hidden",
      "recorder",
    ]) {
      expect((hostClaims.video as Record<string, unknown>)[forbidden]).toBeUndefined();
      expect((watchClaims1.video as Record<string, unknown>)[forbidden]).toBeUndefined();
    }
  });

  it("the private Mgmt chat room: only the owner holding the mgmt-team grant hosts, and nobody without the grant watches, whatever the switch says", async () => {
    const ownerId = "33333333-3333-4333-8333-333333333333";
    const lizId = "44444444-4444-4444-8444-444444444444";
    vi.stubEnv(CHAT_OWNER_ENV, ownerId);
    const teamAccess = { ...adminAccess, member: ["mgmt-team"] };
    const owner = { ...robAuth(ownerId), access: teamAccess };
    const liz = { ...robAuth(lizId), access: teamAccess };
    const member = { ok: true as const, user: { id: MEMBER_ID, email: "member@example.test", role: "user" as const }, access: memberAccess, serverSession: false };
    const ask = async (role: "host" | "watch") => POST(postToken({ room: "mgmt", role }));
    const refused = async (role: "host" | "watch") => {
      const res = await ask(role);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "not_found" });
    };

    // The pure rules: the room is a Studio room only for someone who can open it.
    const ownerEnv = { [CHAT_OWNER_ENV]: ownerId };
    expect(isStudioRoom("mgmt")).toBe(true);
    expect(studioHostAllowed(owner, "mgmt", ownerEnv)).toBe(true);
    expect(studioHostAllowed(robAuth(ownerId), "mgmt", ownerEnv)).toBe(false);
    expect(studioHostAllowed(liz, "mgmt", ownerEnv)).toBe(false);
    expect(studioAccessibleRooms(owner, ownerEnv).map((room) => room.slug)).toContain("mgmt");
    expect(studioAccessibleRooms(robAuth(ownerId), ownerEnv).map((room) => room.slug)).not.toContain("mgmt");
    // The member switch is unchanged: the room is on only when it is listed (or "all").
    expect(studioMembersEnabled("mgmt", {})).toBe(false);
    expect(studioMembersEnabled("mgmt", { [STUDIO_MEMBER_ROOMS_ENV]: "club, shortscout" })).toBe(false);
    expect(studioMembersEnabled("mgmt", { [STUDIO_MEMBER_ROOMS_ENV]: "club, mgmt" })).toBe(true);
    for (const value of ["all", "club, mgmt"]) {
      const env = { ...ownerEnv, [STUDIO_MEMBER_ROOMS_ENV]: value };
      expect(studioWatchAllowed(liz, "mgmt", env), value).toBe(true);
      expect(studioWatchAllowed(robAuth(lizId), "mgmt", env), value).toBe(false);
      expect(studioWatchAllowed(member, "mgmt", env), value).toBe(false);
      expect(studioAccessibleRooms(robAuth(lizId), env).map((room) => room.slug), value).not.toContain("mgmt");
      expect(studioAccessibleRooms(member, env).map((room) => room.slug), value).not.toContain("mgmt");
    }

    // The owner with the grant: a host token for studio-mgmt and nothing else, and a watch token.
    authMock.mockResolvedValue(owner);
    const hostRes = await ask("host");
    expect(hostRes.status).toBe(200);
    expect(jwtPayload(((await hostRes.json()) as { token: string }).token).video).toEqual(studioGrant("mgmt", "host"));
    const watchRes = await ask("watch");
    expect(watchRes.status).toBe(200);
    expect(jwtPayload(((await watchRes.json()) as { token: string }).token).video).toEqual(stageViewerGrant("studio-mgmt"));

    // The owner without the grant is refused like anyone else.
    authMock.mockResolvedValue(robAuth(ownerId));
    await refused("host");
    await refused("watch");

    // With the switch off for the room, nobody but the owner gets anything, grant or not.
    authMock.mockResolvedValue(liz);
    await refused("host");
    await refused("watch");

    // With the switch on for every room: an admin without the grant and a member are still refused.
    vi.stubEnv(STUDIO_MEMBER_ROOMS_ENV, "all");
    getParticipantMock.mockClear();
    for (const caller of [robAuth(OTHER_ADMIN), member]) {
      authMock.mockResolvedValue(caller);
      await refused("host");
      await refused("watch");
    }
    expect(getParticipantMock).not.toHaveBeenCalled();

    // Someone holding the grant never hosts, and watches only while the Studio is live there.
    authMock.mockResolvedValue(liz);
    await refused("host");
    const early = await ask("watch");
    expect(early.status).toBe(409);
    expect(await early.json()).toEqual({ error: "not_live" });
    forgetStudioLive();
    getParticipantMock.mockResolvedValue({ identity: STUDIO_HOST_IDENTITY, attributes: { live: "1", startedAt: String(Date.now()) } });
    const watching = await ask("watch");
    expect(watching.status).toBe(200);
    expect(jwtPayload(((await watching.json()) as { token: string }).token).video).toEqual(stageViewerGrant("studio-mgmt"));
    expect(getParticipantMock).toHaveBeenCalledWith("studio-mgmt", STUDIO_HOST_IDENTITY);
  });

  it("rate limits excessive token requests per account", async () => {
    const rateOwnerId = "22222222-2222-4222-8222-222222222222";
    vi.stubEnv(CHAT_OWNER_ENV, rateOwnerId);
    authMock.mockResolvedValue(robAuth(rateOwnerId));

    for (let i = 0; i < 20; i++) {
      expect((await POST(postToken({ room: "main", role: "host" }))).status).toBe(200);
    }
    const limited = await POST(postToken({ room: "main", role: "host" }));
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: "rate_limited" });
  });
});

describe("studio pure helpers — layout, attributes, presets, MB-per-viewer math", () => {
  it("resolves effective composition from layout and active tracks", () => {
    const allLayouts: StudioLayout[] = ["screen-corner", "side", "camera"];

    // Neither track -> empty regardless of layout.
    for (const layout of allLayouts) {
      expect(resolveStudioComposition(layout, { hasCamera: false, hasScreen: false })).toBe("empty");
    }
    // No screen share -> camera fills picture regardless of layout.
    for (const layout of allLayouts) {
      expect(resolveStudioComposition(layout, { hasCamera: true, hasScreen: false })).toBe("camera-only");
    }
    // Camera off, screen on -> screen fills picture regardless of layout.
    for (const layout of allLayouts) {
      expect(resolveStudioComposition(layout, { hasCamera: false, hasScreen: true })).toBe("screen-only");
    }
    // Both tracks present -> host's layout applies.
    expect(resolveStudioComposition("screen-corner", { hasCamera: true, hasScreen: true })).toBe("screen-corner");
    expect(resolveStudioComposition("side", { hasCamera: true, hasScreen: true })).toBe("side");
    expect(resolveStudioComposition("camera", { hasCamera: true, hasScreen: true })).toBe("camera-only");
  });

  it("reads the host's tracks a viewer should show: subscribed, not muted, and not the one just unsubscribed", () => {
    const camera = { id: "camera" };
    const screen = { id: "screen" };
    const mic = { id: "mic" };
    const screenAudio = { id: "screen-audio" };
    const pubs = (muted: string[] = []) => [
      { kind: "video", source: "camera", isMuted: muted.includes("camera"), track: camera },
      { kind: "video", source: "screen_share", isMuted: muted.includes("screen"), track: screen },
      { kind: "audio", source: "microphone", isMuted: muted.includes("mic"), track: mic },
      { kind: "audio", source: "screen_share_audio", isMuted: false, track: screenAudio },
    ];
    expect(studioHostTracks(pubs())).toEqual({ camera, screen, mic, screenAudio });
    // The host turns the camera off. livekit-client says so while the publication still holds the
    // track: read from the publication alone, the dead camera would stay on the picture.
    expect(studioHostTracks(pubs(), camera)).toEqual({ camera: null, screen, mic, screenAudio });
    expect(studioHostTracks(pubs(), screen)).toEqual({ camera, screen: null, mic, screenAudio });
    expect(studioHostTracks(pubs(), mic)).toEqual({ camera, screen, mic: null, screenAudio });
    // Muted (camera or microphone) is not shown or played either.
    expect(studioHostTracks(pubs(["camera", "mic"]))).toEqual({ camera: null, screen, mic: null, screenAudio });
    // Published but not subscribed here yet, and sources the Studio does not use.
    expect(
      studioHostTracks([
        { kind: "video", source: "camera", isMuted: false },
        { kind: "video", source: "unknown", isMuted: false, track: screen },
        { kind: "audio", source: "camera", isMuted: false, track: mic },
      ]),
    ).toEqual({ camera: null, screen: null, mic: null, screenAudio: null });
    // And what the picture then is: with the camera gone, the screen fills it; with both gone, nothing.
    const after = studioHostTracks(pubs(), camera);
    expect(resolveStudioComposition("screen-corner", { hasCamera: !!after.camera, hasScreen: !!after.screen })).toBe("screen-only");
    expect(resolveStudioComposition("side", { hasCamera: !!after.camera, hasScreen: !!after.screen })).toBe("screen-only");
  });

  it("round-trips broadcast state through host participant attributes", () => {
    const started = 1764765600123;
    const attrs = studioStateToAttributes({
      live: true,
      startedAt: started,
      layout: "side",
      name: "  Rob   Booker \n Host ",
    });
    expect(attrs).toEqual({
      live: "1",
      startedAt: String(started),
      layout: "side",
      name: "Rob Booker Host",
    });
    expect(parseStudioAttributes(attrs)).toEqual({
      live: true,
      startedAt: started,
      layout: "side",
      name: "Rob Booker Host",
    });

    const offAttrs = studioStateToAttributes({
      live: false,
      startedAt: started,
      layout: "camera",
      name: "",
    });
    expect(offAttrs).toEqual({ live: "0", startedAt: "", layout: "camera", name: "" });
    expect(parseStudioAttributes(offAttrs)).toEqual({
      live: false,
      startedAt: null,
      layout: "camera",
      name: "",
    });

    expect(parseStudioAttributes(undefined)).toEqual({
      live: false,
      startedAt: null,
      layout: DEFAULT_STUDIO_LAYOUT,
      name: "",
    });
    expect(sanitizeStudioName("a".repeat(200))).toHaveLength(STUDIO_NAME_MAX_LENGTH);
  });

  it("exposes exact screen quality presets and camera preset", () => {
    expect(DEFAULT_STUDIO_QUALITY).toBe("standard");
    expect(parseStudioQuality("sharp")).toBe("sharp");
    expect(parseStudioQuality("unknown")).toBe("standard");

    expect(STUDIO_QUALITY_PRESETS.sharp).toMatchObject({
      width: 3840,
      height: 2160,
      fps: 15,
      maxBitrateBps: 6_000_000,
      contentHint: "detail",
      degradationPreference: "maintain-resolution",
    });
    expect(STUDIO_QUALITY_PRESETS.standard).toMatchObject({
      width: 2560,
      height: 1440,
      fps: 15,
      maxBitrateBps: 3_000_000,
      contentHint: "detail",
      degradationPreference: "maintain-resolution",
    });
    expect(STUDIO_QUALITY_PRESETS.light).toMatchObject({
      width: 1920,
      height: 1080,
      fps: 15,
      maxBitrateBps: 1_500_000,
      contentHint: "detail",
      degradationPreference: "maintain-resolution",
    });
    expect(STUDIO_CAMERA_PRESET).toEqual({
      width: 1280,
      height: 720,
      fps: 30,
      maxBitrateBps: 1_700_000,
      simulcast: true,
    });
  });

  it("computes viewer bitrate (top camera simulcast layer + screen + audio) and MB per viewer per minute", () => {
    const rows: StudioOutboundStatRow[] = [
      // Camera simulcast: 3 layers (f=720p, h=360p, q=180p) -> only 720p (1.5 Mbps) counts for a full-size viewer.
      {
        trackSid: "TR_cam",
        source: "camera",
        kind: "video",
        width: 1280,
        height: 720,
        fps: 30,
        bitrateBps: 1_500_000,
        qualityLimitationReason: "none",
      },
      {
        trackSid: "TR_cam",
        source: "camera",
        kind: "video",
        width: 640,
        height: 360,
        fps: 30,
        bitrateBps: 450_000,
        qualityLimitationReason: "none",
      },
      {
        trackSid: "TR_cam",
        source: "camera",
        kind: "video",
        width: 320,
        height: 180,
        fps: 15,
        bitrateBps: 150_000,
        qualityLimitationReason: "none",
      },
      // Screen share: single layer (2.4 Mbps)
      {
        trackSid: "TR_screen",
        source: "screen_share",
        kind: "video",
        width: 2560,
        height: 1440,
        fps: 15,
        bitrateBps: 2_400_000,
        qualityLimitationReason: "bandwidth",
      },
      // Mic + tab audio (100 kbps total)
      {
        trackSid: "TR_mic",
        source: "microphone",
        kind: "audio",
        width: null,
        height: null,
        fps: null,
        bitrateBps: 40_000,
        qualityLimitationReason: null,
      },
      {
        trackSid: "TR_screen_audio",
        source: "screen_share_audio",
        kind: "audio",
        width: null,
        height: null,
        fps: null,
        bitrateBps: 60_000,
        qualityLimitationReason: null,
      },
    ];

    // Top camera (1.5M) + screen (2.4M) + audio (0.1M) = 4.0 Mbps (excludes 450k + 150k lower simulcast layers).
    const vBps = viewerBitrateBps(rows);
    expect(vBps).toBe(4_000_000);

    // 1 Mbps = 7.5 MB/min; 4 Mbps = 30 MB/min.
    expect(bpsToMbPerMinute(1_000_000)).toBeCloseTo(7.5, 6);
    expect(bpsToMbPerMinute(vBps)).toBeCloseTo(30, 6);
    expect(formatViewerMbPerMinute(vBps)).toBe("about 30 MB per viewer per minute");
    expect(formatViewerMbPerMinute(50_000)).toBe("about 0.4 MB per viewer per minute");
    expect(formatViewerMbPerMinute(0)).toBe("—");

    expect(qualityLimitationWarnings(rows)).toEqual(["Upload bandwidth is limiting video quality"]);
    expect(summarizeSentVideoTracks(rows)).toEqual(["Camera 1280×720 @ 30 fps", "Screen 2560×1440 @ 15 fps"]);
  });

  it("parses roles, rooms, layouts, watcher identities, and display surface labels", () => {
    expect(parseStudioRole("host")).toBe("host");
    expect(parseStudioRole("watch")).toBe("watch");
    expect(parseStudioRole("viewer")).toBeNull();

    expect(isStudioRoom("main")).toBe(true);
    expect(isStudioRoom("gainers")).toBe(false);
    expect(parseStudioRoom("club")).toBe("club");
    expect(parseStudioRoom("lb-recordings")).toBeNull();

    expect(parseStudioLayout("side")).toBe("side");
    expect(parseStudioLayout("bogus")).toBe("screen-corner");

    expect(isStudioWatcherIdentity("studio-watch-member-row-1-12ab")).toBe(true);
    expect(isStudioWatcherIdentity("studio-watch-12ab34cd")).toBe(false);
    expect(isStudioWatcherIdentity("studio-host")).toBe(false);

    expect(studioDisplaySurfaceLabel("monitor")).toBe("screen");
    expect(studioDisplaySurfaceLabel("window")).toBe("window");
    expect(studioDisplaySurfaceLabel("browser")).toBe("tab");
    expect(studioDisplaySurfaceLabel(undefined)).toBe("screen");
  });

  it("selects the watch page source across all combinations (Studio wins when both are live)", () => {
    const cases: Array<{
      studioHostPresent: boolean;
      studioLive: boolean;
      stageState: "off" | "waiting" | "live";
      expected: "studio" | "streamyard" | "waiting";
    }> = [
      // Studio host present and live -> always "studio", even when StreamYard is also live.
      { studioHostPresent: true, studioLive: true, stageState: "off", expected: "studio" },
      { studioHostPresent: true, studioLive: true, stageState: "waiting", expected: "studio" },
      { studioHostPresent: true, studioLive: true, stageState: "live", expected: "studio" },
      // Studio host not live (device check) -> StreamYard if live, else waiting.
      { studioHostPresent: true, studioLive: false, stageState: "live", expected: "streamyard" },
      { studioHostPresent: true, studioLive: false, stageState: "waiting", expected: "waiting" },
      { studioHostPresent: true, studioLive: false, stageState: "off", expected: "waiting" },
      // Studio host not present (even if stale studioLive flag) -> StreamYard if live, else waiting.
      { studioHostPresent: false, studioLive: true, stageState: "live", expected: "streamyard" },
      { studioHostPresent: false, studioLive: true, stageState: "waiting", expected: "waiting" },
      { studioHostPresent: false, studioLive: true, stageState: "off", expected: "waiting" },
      // Neither live -> StreamYard if live, else waiting.
      { studioHostPresent: false, studioLive: false, stageState: "live", expected: "streamyard" },
      { studioHostPresent: false, studioLive: false, stageState: "waiting", expected: "waiting" },
      { studioHostPresent: false, studioLive: false, stageState: "off", expected: "waiting" },
    ];

    for (const c of cases) {
      expect(
        selectStudioWatchSource({
          studioHostPresent: c.studioHostPresent,
          studioLive: c.studioLive,
          stageState: c.stageState,
        }),
      ).toBe(c.expected);
    }
  });

  it("formats and parses member-bound watch identities and rejects hostile strings", () => {
    const uuid = "88b3e210-0000-4000-8000-0000000000cc";
    const id = studioWatchIdentity(uuid, "a1b2");
    expect(id).toBe(`studio-watch-${uuid}-a1b2`);
    expect(isStudioWatcherIdentity(id)).toBe(true);
    expect(parseStudioWatchMemberId(id)).toBe(uuid);
    expect(studioWatchIsOwn(uuid, id)).toBe(true);
    expect(studioWatchIsOwn("other-member", id)).toBe(false);

    expect(parseStudioWatchMemberId(studioWatchIdentity("member_1", "00ff"))).toBe("member_1");
    expect(parseStudioWatchMemberId(studioWatchIdentity("a", "dead"))).toBe("a");

    expect(() => studioWatchIdentity("", "abcd")).toThrow();
    expect(() => studioWatchIdentity("../evil", "abcd")).toThrow();
    expect(() => studioWatchIdentity("member-1", "xyz1")).toThrow();
    expect(() => studioWatchIdentity("member-1", "abcde")).toThrow();

    const hostile: unknown[] = [
      "",
      null,
      undefined,
      123,
      {},
      "studio-host",
      "studio-watch-",
      "studio-watch--abcd",
      "studio-watch---abcd",
      "studio-watch-12ab34cd",
      "studio-watch-member--abcd",
      "studio-watch--member-abcd",
      "studio-watch-member-ABCD",
      "studio-watch-member-abc",
      "studio-watch-member-abcde",
      "studio-watch-member-abcd ",
      " studio-watch-member-abcd",
      "studio-watch-member-abcd\n",
      "studio-watch-mem ber-abcd",
      "studio-watch-member#1-abcd",
      "studio-watch-../etc/passwd-abcd",
      "studio-watch-member\x00-abcd",
      "studio-watch-<script>-abcd",
      `studio-watch-${"a".repeat(81)}-abcd`,
      `studio-watch-${"a".repeat(120)}-abcd`,
      "chat-watch-member-abcd",
    ];
    for (const bad of hostile) {
      expect(parseStudioWatchMemberId(bad)).toBeNull();
      expect(isStudioWatcherIdentity(bad)).toBe(false);
      expect(studioWatchIsOwn(uuid, bad)).toBe(false);
    }
  });

  it("deduplicates watchers and raised hands per member across multiple tabs and formats quality readings", () => {
    const watchers = studioUniqueWatchers([
      { identity: STUDIO_HOST_IDENTITY, name: "Host" },
      { identity: "studio-watch-m2-aaaa", name: "Zoe" },
      { identity: "studio-watch-m1-1111", name: "Alice" },
      { identity: "studio-watch-m1-2222", name: "Alice" },
      { identity: "studio-watch-m3-3333", name: "" },
      { identity: "not-a-watcher", name: "Bogus" },
    ]);
    expect(watchers).toEqual([
      { memberId: "m3", name: "A member" },
      { memberId: "m1", name: "Alice" },
      { memberId: "m2", name: "Zoe" },
    ]);

    const hands = studioHands([
      { identity: STUDIO_HOST_IDENTITY, name: "Host", hand: "1000" },
      { identity: "studio-watch-m2-aaaa", name: "Zoe", hand: "2000" },
      { identity: "studio-watch-m1-1111", name: "Alice", hand: "3000" },
      { identity: "studio-watch-m1-2222", name: "Alice", hand: "1500" },
      { identity: "studio-watch-m3-3333", name: "NoHand", hand: "" },
      { identity: "studio-watch-m4-4444", name: "BadHand", hand: "not-a-number" },
    ]);
    expect(hands).toEqual([
      { member: "m1", name: "Alice", at: 1500, identities: ["studio-watch-m1-1111", "studio-watch-m1-2222"] },
      { member: "m2", name: "Zoe", at: 2000, identities: ["studio-watch-m2-aaaa"] },
    ]);

    expect(formatStudioQualityReadingsForCopy(EMPTY_STUDIO_QUALITY_READINGS)).toBe(
      "Sharp: —\nStandard: —\nLight: —",
    );
    expect(
      formatStudioQualityReadingsForCopy({
        sharp: "about 45 MB per viewer per minute",
        standard: "about 22 MB per viewer per minute",
        light: null,
      }),
    ).toBe("Sharp: about 45 MB per viewer per minute\nStandard: about 22 MB per viewer per minute\nLight: —");
  });
});

describe("#620 studio member switch, seats, webhook mappers, and attendance identity", () => {
  const memberAuthObj = (accessOverride = memberAccess) => ({
    ok: true as const,
    user: { id: MEMBER_ID, email: "member@example.test", role: "user" as const },
    access: accessOverride,
    serverSession: false,
  });

  it("gates rooms via CHAT_STUDIO_MEMBER_ROOMS (unset/off, comma list, all, rejects non-studio rooms)", () => {
    expect(studioMembersEnabled("main", {})).toBe(false);
    expect(studioMembersEnabled("main", { [STUDIO_MEMBER_ROOMS_ENV]: "" })).toBe(false);
    expect(studioMembersEnabled("main", { [STUDIO_MEMBER_ROOMS_ENV]: "off" })).toBe(false);
    expect(studioMembersEnabled("main", { [STUDIO_MEMBER_ROOMS_ENV]: "club, public-webinar" })).toBe(false);
    expect(studioMembersEnabled("club", { [STUDIO_MEMBER_ROOMS_ENV]: "club, public-webinar" })).toBe(true);
    expect(studioMembersEnabled("public-webinar", { [STUDIO_MEMBER_ROOMS_ENV]: "club, public-webinar" })).toBe(true);
    expect(studioMembersEnabled("gainers", { [STUDIO_MEMBER_ROOMS_ENV]: "gainers, all" })).toBe(false);
    expect(studioMembersEnabled("gainers", { [STUDIO_MEMBER_ROOMS_ENV]: "all" })).toBe(false);
    expect(studioMembersEnabled("main", { [STUDIO_MEMBER_ROOMS_ENV]: "all" })).toBe(true);
    expect(studioMembersEnabled("club", { [STUDIO_MEMBER_ROOMS_ENV]: "ALL" })).toBe(true);
    expect(studioMembersEnabled("../main", { [STUDIO_MEMBER_ROOMS_ENV]: "all" })).toBe(false);
  });

  it("applies the full studioWatchAllowed and studioAccessibleRooms access matrix across switch modes", () => {
    const offEnv = { [CHAT_OWNER_ENV]: ROB };
    const listEnv = { [CHAT_OWNER_ENV]: ROB, [STUDIO_MEMBER_ROOMS_ENV]: "club, main" };
    const allEnv = { [CHAT_OWNER_ENV]: ROB, [STUDIO_MEMBER_ROOMS_ENV]: "all" };
    const member = memberAuthObj();
    const limitedMember = memberAuthObj({ longboard: false, boardroom: false, shortscout: false, admin: false, member: ["club-room"] } as never);

    // Unset switch: owner only; members denied with or without room.
    expect(studioWatchAllowed(robAuth(), "main", offEnv)).toBe(true);
    expect(studioWatchAllowed(robAuth(), undefined, offEnv)).toBe(true);
    expect(studioWatchAllowed(member, "main", offEnv)).toBe(false);
    expect(studioWatchAllowed(member, undefined, offEnv)).toBe(false);
    expect(studioAccessibleRooms(member, offEnv)).toEqual([]);
    expect(studioAccessibleRooms(robAuth(), offEnv).length).toBeGreaterThan(0);

    // Comma list: member allowed only for enabled + accessible rooms.
    expect(studioWatchAllowed(member, "main", listEnv)).toBe(true);
    expect(studioWatchAllowed(member, "club", listEnv)).toBe(true);
    expect(studioWatchAllowed(member, "social", listEnv)).toBe(false);
    expect(studioWatchAllowed(member, "gainers", listEnv)).toBe(false);
    expect(studioWatchAllowed(member, undefined, listEnv)).toBe(true);
    expect(studioAccessibleRooms(member, listEnv).map((r) => r.slug)).toEqual(["main", "club"]);
    // Member without access to main cannot watch main even when enabled, but can watch club.
    expect(studioWatchAllowed(limitedMember, "main", listEnv)).toBe(false);
    expect(studioWatchAllowed(limitedMember, "club", listEnv)).toBe(true);
    expect(studioAccessibleRooms(limitedMember, listEnv).map((r) => r.slug)).toEqual(["club"]);
    // Member with no accessible enabled rooms is denied when no room is given.
    const rockwellOnly = memberAuthObj({ longboard: false, shortscout: false, admin: false, member: ["rockwell"] } as never);
    expect(studioWatchAllowed(rockwellOnly, undefined, listEnv)).toBe(false);
    expect(studioWatchAllowed(rockwellOnly, "rockwell", allEnv)).toBe(true);
    expect(studioWatchAllowed(rockwellOnly, undefined, allEnv)).toBe(true);

    // API token, agent, botRooms, signed-out: ALWAYS denied even for owner and even with switch=all.
    expect(studioWatchAllowed({ ...robAuth(), apiToken: true }, "main", allEnv)).toBe(false);
    expect(studioWatchAllowed({ ...robAuth(), agent: { id: "a1" } as never }, "main", allEnv)).toBe(false);
    expect(studioWatchAllowed({ ...robAuth(), access: { ...adminAccess, botRooms: ["main"] } }, "main", allEnv)).toBe(false);
    expect(studioWatchAllowed({ ...member, apiToken: true }, "main", allEnv)).toBe(false);
    expect(studioWatchAllowed({ ...member, agent: { id: "a1" } as never }, "main", allEnv)).toBe(false);
    expect(studioWatchAllowed({ ok: false, status: 401, error: "unauthenticated" }, "main", allEnv)).toBe(false);
  });

  it("allows studioHostAllowed only for the chat owner's signed-in browser on accessible Studio rooms", () => {
    const offEnv = { [CHAT_OWNER_ENV]: ROB };
    const allEnv = { [CHAT_OWNER_ENV]: ROB, [STUDIO_MEMBER_ROOMS_ENV]: "all" };
    const member = memberAuthObj();
    const otherAdmin = robAuth(OTHER_ADMIN);

    // Owner on accessible Studio rooms (works even when CHAT_STUDIO_MEMBER_ROOMS is unset).
    expect(studioHostAllowed(robAuth(), undefined, offEnv)).toBe(true);
    expect(studioHostAllowed(robAuth(), "club", offEnv)).toBe(true);
    expect(studioHostAllowed(robAuth(), "main", allEnv)).toBe(true);
    expect(studioHostAllowed(robAuth(ROB.toUpperCase()), "club", offEnv)).toBe(true);

    // Non-studio room is false even for the owner.
    expect(studioHostAllowed(robAuth(), "gainers", offEnv)).toBe(false);
    expect(studioHostAllowed(robAuth(), "whats-new", allEnv)).toBe(false);

    // Owner without access to a room is false for that room, and false overall if they have no Studio rooms.
    const limitedOwner = {
      ...robAuth(),
      access: { longboard: false, boardroom: false, shortscout: false, admin: true, member: ["club-room"] },
    };
    expect(studioHostAllowed(limitedOwner, "club", offEnv)).toBe(true);
    expect(studioHostAllowed(limitedOwner, "main", offEnv)).toBe(false);
    expect(studioHostAllowed(limitedOwner, undefined, offEnv)).toBe(true);
    const noStudioOwner = {
      ...robAuth(),
      access: { longboard: false, boardroom: false, shortscout: false, admin: true },
    };
    expect(studioHostAllowed(noStudioOwner, undefined, offEnv)).toBe(false);
    expect(studioHostAllowed(noStudioOwner, "club", offEnv)).toBe(false);

    // Missing or malformed owner env fails closed.
    expect(studioHostAllowed(robAuth(), "club", {})).toBe(false);
    expect(studioHostAllowed(robAuth(), undefined, { [CHAT_OWNER_ENV]: "not-a-uuid" })).toBe(false);

    // Every other account (other admin, member), bot, API token, agent, and signed-out: ALWAYS false, even with switch=all.
    expect(studioHostAllowed(otherAdmin, undefined, allEnv)).toBe(false);
    expect(studioHostAllowed(otherAdmin, "club", allEnv)).toBe(false);
    expect(studioHostAllowed(member, undefined, allEnv)).toBe(false);
    expect(studioHostAllowed(member, "club", allEnv)).toBe(false);
    expect(studioHostAllowed({ ...robAuth(), apiToken: true }, undefined, allEnv)).toBe(false);
    expect(studioHostAllowed({ ...robAuth(), apiToken: true }, "club", allEnv)).toBe(false);
    expect(studioHostAllowed({ ...robAuth(), agent: { id: "a1" } as never }, undefined, allEnv)).toBe(false);
    expect(studioHostAllowed({ ...robAuth(), agent: { id: "a1" } as never }, "club", allEnv)).toBe(false);
    expect(studioHostAllowed({ ...robAuth(), access: { ...adminAccess, botRooms: ["club"] } }, "club", allEnv)).toBe(false);
    expect(studioHostAllowed({ ok: false, status: 401, error: "unauthenticated" }, "club", allEnv)).toBe(false);
  });

  it("formats, parses, and picks Studio seats (1..2) and maps non-colliding attendance identities", async () => {
    const uuid = "88b3e210-0000-4000-8000-0000000000cc";
    expect(STUDIO_WATCH_SEATS).toBe(2);
    expect(studioWatchIdentities(uuid)).toEqual([
      `studio-watch-${uuid}-0001`,
      `studio-watch-${uuid}-0002`,
    ]);
    expect(studioWatchSeatIdentity(uuid, 1)).toBe(`studio-watch-${uuid}-0001`);
    expect(studioWatchSeatIdentity(uuid, 2)).toBe(`studio-watch-${uuid}-0002`);
    expect(() => studioWatchSeatIdentity(uuid, 0)).toThrow();
    expect(() => studioWatchSeatIdentity(uuid, 3)).toThrow();

    expect(parseStudioWatchSeat(`studio-watch-${uuid}-0001`)).toEqual({ memberId: uuid, seat: 1 });
    expect(parseStudioWatchSeat(`studio-watch-${uuid}-0002`)).toEqual({ memberId: uuid, seat: 2 });
    expect(parseStudioWatchSeat(`studio-watch-${uuid}-0003`)).toBeNull();
    expect(parseStudioWatchSeat(`studio-watch-${uuid}-a1b2`)).toBeNull();
    expect(parseStudioWatchSeat(STUDIO_HOST_IDENTITY)).toBeNull();

    // Attendance identity satisfies RPC regex and never collides with StreamYard seats.
    const att1 = studioAttendanceIdentity(uuid, 1);
    const att2 = studioAttendanceIdentity(uuid, 2);
    expect(att1).toBe(`${uuid}#53000001`);
    expect(att2).toBe(`${uuid}#53000002`);
    expect(att1).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}#[0-9a-f]{8}$/);
    expect(att1).not.toBe(stageViewerIdentity(uuid, 1));
    expect(att2).not.toBe(stageViewerIdentity(uuid, 2));
    expect(studioAttendanceIdentityOf(`studio-watch-${uuid}-0001`)).toBe(att1);
    expect(studioAttendanceIdentityOf(`studio-watch-${uuid}-0002`)).toBe(att2);
    expect(studioAttendanceIdentityOf(STUDIO_HOST_IDENTITY)).toBeNull();
    expect(() => studioAttendanceIdentity(uuid, 0)).toThrow();
    expect(() => studioAttendanceIdentity(uuid, 3)).toThrow();

    // Seat selection via studioSeatFor reuses tab's own seat, uses free seat, or replaces oldest.
    const holders: Record<string, { joinedAt: number; tab?: string }> = {};
    const api = { viewer: async (_r: string, id: string) => holders[id] ?? null };
    const s1 = await studioSeatFor(api, "studio-main", uuid, "tab1111111", 1);
    expect(s1).toBe(`studio-watch-${uuid}-0001`);
    holders[s1] = { joinedAt: 100, tab: "tab1111111" };
    // Same tab reconnects -> same seat.
    expect(await studioSeatFor(api, "studio-main", uuid, "tab1111111", 2)).toBe(s1);
    // Second tab -> seat 2.
    const s2 = await studioSeatFor(api, "studio-main", uuid, "tab2222222", 1);
    expect(s2).toBe(`studio-watch-${uuid}-0002`);
    holders[s2] = { joinedAt: 200, tab: "tab2222222" };
    // Third tab -> replaces oldest (seat 1).
    expect(await studioSeatFor(api, "studio-main", uuid, "tab3333333", 2)).toBe(s1);
  });

  it("maps Studio webhooks (studioWebhookChange & studioWebhookAttendance) and rejects hostile room names", () => {
    const uuid = "88b3e210-0000-4000-8000-0000000000cc";
    expect(chatRoomOfStudioVideoRoom("studio-main")).toBe("main");
    expect(chatRoomOfStudioVideoRoom("studio-public-webinar")).toBe("public-webinar");
    for (const hostile of [
      "",
      null,
      undefined,
      "chat-main",
      "studio-",
      "studio-gainers",
      "studio-../main",
      "studio-main ",
      "studio-MAIN",
      "studio-main/evil",
      "studio-nowhere",
    ]) {
      expect(chatRoomOfStudioVideoRoom(hostile)).toBeNull();
      expect(
        studioWebhookChange({ id: "e1", event: "track_published", room: String(hostile ?? ""), participant: STUDIO_HOST_IDENTITY }),
      ).toBeNull();
      expect(
        studioWebhookAttendance({ id: "e2", event: "participant_joined", room: String(hostile ?? ""), participant: `studio-watch-${uuid}-0001` }),
      ).toBeNull();
    }

    // Host change events.
    expect(studioWebhookChange({ id: "1", event: "track_published", room: "studio-club", participant: STUDIO_HOST_IDENTITY })).toEqual({
      room: "club",
      live: true,
    });
    expect(studioWebhookChange({ id: "2", event: "track_unpublished", room: "studio-club", participant: STUDIO_HOST_IDENTITY })).toEqual({
      room: "club",
      live: false,
    });
    expect(studioWebhookChange({ id: "3", event: "participant_left", room: "studio-club", participant: STUDIO_HOST_IDENTITY })).toEqual({
      room: "club",
      live: false,
    });
    expect(studioWebhookChange({ id: "4", event: "room_finished", room: "studio-club", participant: "" })).toEqual({
      room: "club",
      live: false,
    });
    // Watcher events never trigger studioWebhookChange.
    expect(studioWebhookChange({ id: "5", event: "participant_left", room: "studio-club", participant: `studio-watch-${uuid}-0001` })).toBeNull();
    expect(studioWebhookChange({ id: "6", event: "track_published", room: "studio-club", participant: `studio-watch-${uuid}-0001` })).toBeNull();

    // Attendance events map seated watchers and ignore studio-host.
    expect(
      studioWebhookAttendance({
        id: "7",
        event: "participant_joined",
        room: "studio-club",
        participant: `studio-watch-${uuid}-0001`,
        participantName: "Bob",
        createdAt: 1_700_000_000_000,
      }),
    ).toEqual({
      room: "club",
      action: "join",
      identity: `${uuid}#53000001`,
      name: "Bob",
      at: 1_700_000_000_000,
    });
    expect(
      studioWebhookAttendance(
        { id: "8", event: "participant_left", room: "studio-club", participant: `studio-watch-${uuid}-0002` },
        1_700_000_060_000,
      ),
    ).toEqual({
      room: "club",
      action: "leave",
      identity: `${uuid}#53000002`,
      name: "",
      at: 1_700_000_060_000,
    });
    expect(
      studioWebhookAttendance({ id: "9", event: "participant_joined", room: "studio-club", participant: STUDIO_HOST_IDENTITY }),
    ).toBeNull();
    expect(
      studioWebhookAttendance({ id: "10", event: "participant_joined", room: "studio-club", participant: `studio-watch-${uuid}-abcd` }),
    ).toBeNull();
  });
});
