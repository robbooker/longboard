import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  getParticipant: vi.fn(),
  publish: vi.fn(),
  syncNoticeNow: vi.fn(),
  latestBroadcast: vi.fn(),
  syncAttendees: vi.fn(),
  createAdminClient: vi.fn(),
  participants: vi.fn(),
  removeViewer: vi.fn(),
  roomMetadata: vi.fn(),
  setRoomMetadata: vi.fn(),
  recordHost: vi.fn(),
  publishNow: vi.fn(),
}));

vi.mock("@/lib/chatAuth", () => ({ requireChatUser: mocks.auth }));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: mocks.createAdminClient }));
vi.mock("@/lib/chatRealtimePublish", () => ({ publishRoomEventAfterResponse: mocks.publish, publishRoomEvent: mocks.publishNow }));
vi.mock("@/lib/chatStageNotifyServer", () => ({
  syncStageNoticeNow: mocks.syncNoticeNow,
  latestStageBroadcast: mocks.latestBroadcast,
  recordStageBroadcastHost: mocks.recordHost,
}));
vi.mock("@/lib/chatStageAttendeesServer", () => ({
  syncLiveBroadcastAttendees: mocks.syncAttendees,
}));
vi.mock("@/lib/chatStageLiveKit", () => ({
  stageVideoApi: () => ({
    ingresses: async () => [],
    removeViewer: mocks.removeViewer,
    roomMetadata: mocks.roomMetadata,
    setRoomMetadata: mocks.setRoomMetadata,
  }),
  stageHandApi: () => ({
    participants: mocks.participants,
  }),
}));
vi.mock("livekit-server-sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("livekit-server-sdk")>();
  class MockRoomServiceClient {
    getParticipant = mocks.getParticipant;
  }
  return { ...actual, RoomServiceClient: MockRoomServiceClient };
});

import { POST } from "@/app/api/chat/studio/live/route";
import { CHAT_OWNER_ENV } from "@/lib/chatOwner";
import { STAGE_SETTLED_MEMORY_MS, STAGE_STATE_MEMORY_MS } from "@/lib/chatStageVideo";
import { STUDIO_HOST_IDENTITY } from "@/lib/studio";
import { STUDIO_RECHECK_MS, forgetStudioChanges, removeStudioWatchers, studioChangeTiming, studioMayHaveChanged } from "@/lib/studioChange";
import { STUDIO_MEMBER_ROOMS_ENV, forgetStudioLive, readStudioLive, readStudioLiveStrict } from "@/lib/studioServer";

const ROB = "77a2d10f-0000-4000-8000-0000000000aa";
const OTHER_ADMIN = "6ad10d99-0000-4000-8000-0000000000bb";
const MEMBER = "88b3e210-0000-4000-8000-0000000000cc";
const adminAccess = { longboard: true, boardroom: true, shortscout: false, admin: true };
const memberAccess = { longboard: true, boardroom: true, shortscout: false, admin: false };

const robAuth = (id = ROB) => ({
  ok: true as const,
  user: { id, email: "rob@example.test", role: "admin" as const },
  access: adminAccess,
  serverSession: false,
});

const postLive = (body: unknown, headers: Record<string, string> = {}) =>
  new NextRequest("https://chat.robbooker.com/api/chat/studio/live", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      host: "chat.robbooker.com",
      origin: "https://chat.robbooker.com",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const settled = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

const waits: number[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  forgetStudioLive();
  forgetStudioChanges();
  waits.length = 0;
  studioChangeTiming.wait = async (ms) => {
    waits.push(ms);
  };
  vi.stubEnv(CHAT_OWNER_ENV, ROB);
  vi.stubEnv("LIVEKIT_URL", "wss://fake.livekit.test");
  vi.stubEnv("LIVEKIT_API_KEY", "APIfakekey");
  vi.stubEnv("LIVEKIT_API_SECRET", "fake-secret-0123456789abcdef");
  vi.stubEnv("CHAT_STAGE_MODE", "on");
  mocks.auth.mockResolvedValue(robAuth());
  mocks.createAdminClient.mockReturnValue({});
  mocks.syncNoticeNow.mockResolvedValue("announced");
  mocks.latestBroadcast.mockResolvedValue({ id: "notice-1", endedAt: null });
  mocks.syncAttendees.mockResolvedValue(undefined);
  mocks.recordHost.mockResolvedValue(false);
  mocks.publishNow.mockResolvedValue(undefined);
  mocks.participants.mockResolvedValue([]);
  mocks.removeViewer.mockResolvedValue(true);
  mocks.roomMetadata.mockResolvedValue(null);
  mocks.setRoomMetadata.mockResolvedValue(undefined);
});

afterEach(() => {
  forgetStudioLive();
  forgetStudioChanges();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("readStudioLive and memory", () => {
  it("reads studio-host attributes, treats missing participant and errors as not live, and applies 4s/30s memory", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-11T15:00:00Z"));
    const started = 1_765_465_200_000;

    // Live participant -> 4 s memory regardless of longMemory.
    mocks.getParticipant.mockResolvedValue({
      identity: STUDIO_HOST_IDENTITY,
      attributes: { live: "1", startedAt: String(started), layout: "side", name: "Rob" },
    });
    expect(await readStudioLive("club", { longMemory: true })).toEqual({ live: true, startedAt: started });
    expect(mocks.getParticipant).toHaveBeenCalledWith("studio-club", STUDIO_HOST_IDENTITY);
    vi.advanceTimersByTime(STAGE_STATE_MEMORY_MS - 1);
    expect(await readStudioLive("club", { longMemory: true })).toEqual({ live: true, startedAt: started });
    expect(mocks.getParticipant).toHaveBeenCalledTimes(1);

    // After 4 s, reads again: missing participant (404) -> settled not-live (30 s on non-fresh, 4 s on fresh).
    mocks.getParticipant.mockRejectedValue({ code: "not_found", status: 404 });
    vi.advanceTimersByTime(1);
    expect(await readStudioLive("club", { longMemory: true })).toEqual({ live: false, startedAt: null });
    expect(mocks.getParticipant).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(STAGE_SETTLED_MEMORY_MS - 1);
    expect(await readStudioLive("club", { longMemory: true })).toEqual({ live: false, startedAt: null });
    expect(mocks.getParticipant).toHaveBeenCalledTimes(2);
    // Fresh read bypasses 30 s settled memory once past 4 s.
    expect(await readStudioLive("club", { longMemory: false })).toEqual({ live: false, startedAt: null });
    expect(mocks.getParticipant).toHaveBeenCalledTimes(3);

    // Network/server error -> not live, remembered only 4 s (not 30 s).
    forgetStudioLive("club");
    mocks.getParticipant.mockRejectedValue(new Error("LiveKit timeout"));
    expect(await readStudioLive("club", { longMemory: true })).toEqual({ live: false, startedAt: null });
    expect(mocks.getParticipant).toHaveBeenCalledTimes(4);
    vi.advanceTimersByTime(STAGE_STATE_MEMORY_MS);
    mocks.getParticipant.mockResolvedValue({ identity: STUDIO_HOST_IDENTITY, attributes: { live: "0" } });
    expect(await readStudioLive("club", { longMemory: true })).toEqual({ live: false, startedAt: null });
    expect(mocks.getParticipant).toHaveBeenCalledTimes(5);

    // forgetStudioLive clears memory immediately.
    forgetStudioLive("club");
    mocks.getParticipant.mockResolvedValue({
      identity: STUDIO_HOST_IDENTITY,
      attributes: { live: "1", startedAt: String(started) },
    });
    expect(await readStudioLive("club", { longMemory: true })).toEqual({ live: true, startedAt: started });
    expect(mocks.getParticipant).toHaveBeenCalledTimes(6);
  });
});

describe("POST /api/chat/studio/live", () => {
  it("refuses non-owners, signed-out, API tokens, agents, and bots with identical 404", async () => {
    vi.stubEnv(STUDIO_MEMBER_ROOMS_ENV, "all");
    const nonOwners = [
      { ok: false, status: 401, error: "unauthenticated" },
      { ...robAuth(), user: { ...robAuth().user, id: OTHER_ADMIN } },
      { ok: true, user: { id: MEMBER, email: "m@example.test", role: "user" }, access: memberAccess, serverSession: false },
      { ...robAuth(), apiToken: true },
      { ...robAuth(), agent: { id: "agent-1" } },
      { ...robAuth(), access: { ...adminAccess, botRooms: ["main"] } },
    ];
    for (const caller of nonOwners) {
      mocks.auth.mockResolvedValue(caller);
      const res = await POST(postLive({ room: "main" }));
      expect(res.status).toBe(404);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(await res.json()).toEqual({ error: "not_found" });
    }
    expect(mocks.getParticipant).not.toHaveBeenCalled();
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it("checks origin and validates body/room", async () => {
    vi.stubEnv(STUDIO_MEMBER_ROOMS_ENV, "all");
    expect((await POST(postLive({ room: "main" }, { origin: "https://evil.test" }))).status).toBe(403);
    expect((await POST(postLive("bad-json"))).status).toBe(400);
    expect((await POST(postLive({ room: "nowhere" }))).status).toBe(400);
    expect((await POST(postLive({ room: "gainers" }))).status).toBe(404);
  });

  it("is inert and returns {enabled:false} when the switch is off for the room", async () => {
    vi.stubEnv(STUDIO_MEMBER_ROOMS_ENV, "club");
    const res = await POST(postLive({ room: "main" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ enabled: false });
    expect(mocks.getParticipant).not.toHaveBeenCalled();
    expect(mocks.publish).not.toHaveBeenCalled();
    expect(mocks.syncNoticeNow).not.toHaveBeenCalled();
    expect(mocks.syncAttendees).not.toHaveBeenCalled();
  });

  it("the private Mgmt chat room: the owner needs the mgmt-team grant, the switch still decides, and only that room is told", async () => {
    const ownerId = "55555555-5555-4555-8555-555555555555";
    vi.stubEnv(CHAT_OWNER_ENV, ownerId);
    const withGrant = { ...robAuth(ownerId), access: { ...adminAccess, member: ["mgmt-team"] } };
    const quiet = () => {
      expect(mocks.getParticipant).not.toHaveBeenCalled();
      expect(mocks.publish).not.toHaveBeenCalled();
      expect(mocks.syncNoticeNow).not.toHaveBeenCalled();
      expect(mocks.syncAttendees).not.toHaveBeenCalled();
    };

    // Without the grant the owner is refused like anyone else, even with the switch on everywhere.
    vi.stubEnv(STUDIO_MEMBER_ROOMS_ENV, "all");
    mocks.auth.mockResolvedValue(robAuth(ownerId));
    const refused = await POST(postLive({ room: "mgmt", expect: "live" }));
    expect(refused.status).toBe(404);
    expect(await refused.json()).toEqual({ error: "not_found" });
    quiet();

    // With the grant and the switch not listing the room: inert, nothing read, nobody told.
    vi.stubEnv(STUDIO_MEMBER_ROOMS_ENV, "club, shortscout");
    mocks.auth.mockResolvedValue(withGrant);
    const off = await POST(postLive({ room: "mgmt", expect: "live" }));
    expect(off.status).toBe(200);
    expect(await off.json()).toEqual({ enabled: false });
    quiet();

    // With the switch listing the room: the same path as any webinar, and only the room itself is told.
    vi.stubEnv(STUDIO_MEMBER_ROOMS_ENV, "club, mgmt");
    mocks.getParticipant.mockResolvedValue({ identity: STUDIO_HOST_IDENTITY, attributes: { live: "1", startedAt: String(Date.now()) } });
    const on = await POST(postLive({ room: "mgmt", expect: "live" }));
    expect(on.status).toBe(200);
    expect(await on.json()).toEqual({ enabled: true, live: true });
    await settled();
    expect(mocks.getParticipant).toHaveBeenCalledWith("studio-mgmt", STUDIO_HOST_IDENTITY);
    expect(mocks.publish.mock.calls).toEqual([["mgmt", { kind: "changed", topics: ["stage"] }]]);
    expect(mocks.syncNoticeNow.mock.calls.map((call) => call[0])).toEqual(["mgmt"]);
  });

  it("reads LiveKit truth (ignoring body), publishes once per state change, chains notice + attendee sync, and sweeps watchers on end", async () => {
    const ownerId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    vi.stubEnv(CHAT_OWNER_ENV, ownerId);
    vi.stubEnv(STUDIO_MEMBER_ROOMS_ENV, "club");
    mocks.auth.mockResolvedValue(robAuth(ownerId));

    // Going live (even if body tries to claim live: false, server reads LiveKit truth).
    mocks.getParticipant.mockResolvedValue({
      identity: STUDIO_HOST_IDENTITY,
      attributes: { live: "1", startedAt: "1765465200000" },
    });
    const r1 = await POST(postLive({ room: "club", live: false }));
    expect(r1.status).toBe(200);
    expect(await r1.json()).toEqual({ enabled: true, live: true });
    await settled();
    expect(mocks.publish).toHaveBeenCalledTimes(1);
    expect(mocks.publish).toHaveBeenCalledWith("club", { kind: "changed", topics: ["stage"] });
    expect(mocks.syncNoticeNow).toHaveBeenCalledTimes(1);
    expect(mocks.syncAttendees).toHaveBeenCalledTimes(1);
    expect(mocks.removeViewer).not.toHaveBeenCalled();

    // 60 s heartbeat while still live -> does NOT republish ["stage"], still syncs notice + attendees.
    mocks.syncNoticeNow.mockResolvedValue("already");
    const r2 = await POST(postLive({ room: "club" }));
    expect(r2.status).toBe(200);
    expect(await r2.json()).toEqual({ enabled: true, live: true });
    await settled();
    expect(mocks.publish).toHaveBeenCalledTimes(1);
    expect(mocks.syncNoticeNow).toHaveBeenCalledTimes(2);
    expect(mocks.syncAttendees).toHaveBeenCalledTimes(2);

    // Ending broadcast -> publishes ["stage"] once, closes notice, sweeps studio-watch-* (never studio-host).
    mocks.getParticipant.mockResolvedValue({
      identity: STUDIO_HOST_IDENTITY,
      attributes: { live: "0", startedAt: "" },
    });
    mocks.syncNoticeNow.mockResolvedValue("ended");
    mocks.latestBroadcast.mockResolvedValue({ id: "notice-1", endedAt: Date.now() });
    mocks.participants.mockResolvedValue([
      { identity: STUDIO_HOST_IDENTITY, name: "Rob" },
      { identity: "studio-watch-member-1-0001", name: "Bob" },
      { identity: "studio-watch-member-2-0002", name: "Cara" },
    ]);
    mocks.roomMetadata.mockResolvedValue('{"onScreen":"NVDA","at":1700000000000}');
    const r3 = await POST(postLive({ room: "club" }));
    expect(r3.status).toBe(200);
    expect(await r3.json()).toEqual({ enabled: true, live: false });
    await settled();
    expect(mocks.publish).toHaveBeenCalledTimes(2);
    expect(waits.length).toBe(1);
    expect(mocks.removeViewer).toHaveBeenCalledTimes(2);
    expect(mocks.removeViewer).toHaveBeenCalledWith("studio-club", "studio-watch-member-1-0001", true);
    expect(mocks.removeViewer).toHaveBeenCalledWith("studio-club", "studio-watch-member-2-0002", true);
    expect(mocks.removeViewer).not.toHaveBeenCalledWith("studio-club", STUDIO_HOST_IDENTITY, expect.anything());
    // Item 5: confirmed Studio end clears studio-<slug> on-screen metadata when present.
    expect(mocks.setRoomMetadata).toHaveBeenCalledWith("studio-club", "");
  });

  it("Go Live host: records the signed-in Studio host while live (never a body value), tells the bells once, and never for the webhook or a stopped Studio", async () => {
    const ownerId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    vi.stubEnv(CHAT_OWNER_ENV, ownerId);
    vi.stubEnv(STUDIO_MEMBER_ROOMS_ENV, "club");
    mocks.auth.mockResolvedValue(robAuth(ownerId));
    mocks.getParticipant.mockResolvedValue({ identity: STUDIO_HOST_IDENTITY, attributes: { live: "1", startedAt: "1765465200000" } });

    // The webhook announced the broadcast first: this call fills the host in and the bells read again.
    mocks.syncNoticeNow.mockResolvedValue("already");
    mocks.recordHost.mockResolvedValueOnce(true);
    await POST(postLive({ room: "club", expect: "live", host: MEMBER, host_user_id: MEMBER, actor: MEMBER }));
    await settled();
    expect(mocks.syncNoticeNow.mock.calls[0][2]).toBe(ownerId);
    expect(mocks.syncNoticeNow.mock.calls[0][3]).toEqual({ tellRoom: false, host: ownerId });
    expect(mocks.recordHost.mock.calls).toEqual([[{}, "notice-1", ownerId]]);
    expect(mocks.publishNow.mock.calls).toEqual([["club", { kind: "changed", topics: [] }]]);

    // A heartbeat: the host is already on record (nothing recorded), so nobody is told again.
    await POST(postLive({ room: "club" }));
    await settled();
    expect(mocks.recordHost).toHaveBeenCalledTimes(2);
    expect(mocks.publishNow).toHaveBeenCalledTimes(1);

    // LiveKit's webhook has no account: no host is passed and none is recorded.
    mocks.recordHost.mockClear();
    await studioMayHaveChanged("club", { expect: "live" });
    await settled();
    expect(mocks.syncNoticeNow.mock.calls.at(-1)?.[3]).toEqual({ tellRoom: false, host: null });
    expect(mocks.recordHost).not.toHaveBeenCalled();

    // The owner's Studio page is open but not live (say StreamYard is sending): they are not the host.
    mocks.getParticipant.mockResolvedValue({ identity: STUDIO_HOST_IDENTITY, attributes: { live: "0", startedAt: "" } });
    mocks.syncNoticeNow.mockResolvedValue("already");
    await POST(postLive({ room: "club" }));
    await settled();
    expect(mocks.syncNoticeNow.mock.calls.at(-1)?.[3]).toEqual({ tellRoom: false, host: null });
    expect(mocks.recordHost).not.toHaveBeenCalled();
  });

  it("readStudioLiveStrict throws on non-404 errors and studioMayHaveChanged / removeStudioWatchers do nothing on LiveKit error", async () => {
    vi.stubEnv(STUDIO_MEMBER_ROOMS_ENV, "club");
    mocks.getParticipant.mockRejectedValue({ code: "not_found", status: 404 });
    expect(await readStudioLiveStrict("club")).toEqual({ live: false, startedAt: null });

    mocks.getParticipant.mockRejectedValue(new Error("LiveKit 503"));
    await expect(readStudioLiveStrict("club")).rejects.toThrow("LiveKit 503");

    // studioMayHaveChanged does nothing (no publish, no notice sync, no sweep) when LiveKit throws.
    await studioMayHaveChanged("club", { expect: "stopped" });
    await settled();
    expect(mocks.publish).not.toHaveBeenCalled();
    expect(mocks.syncNoticeNow).not.toHaveBeenCalled();
    expect(mocks.removeViewer).not.toHaveBeenCalled();

    // removeStudioWatchers does nothing when LiveKit throws during post-grace check.
    const sweepRes = await removeStudioWatchers(
      "club",
      { removeViewer: mocks.removeViewer, roomMetadata: mocks.roomMetadata, setRoomMetadata: mocks.setRoomMetadata },
      { participants: mocks.participants },
      undefined,
      100,
      async () => undefined,
    );
    expect(sweepRes).toBe("failed");
    expect(mocks.removeViewer).not.toHaveBeenCalled();
    expect(mocks.setRoomMetadata).not.toHaveBeenCalled();
  });

  it("Item 6: does NOT sweep watchers on expect='stopped' when broadcast was not live and notice did not end", async () => {
    vi.stubEnv(STUDIO_MEMBER_ROOMS_ENV, "club");
    mocks.getParticipant.mockRejectedValue({ code: "not_found", status: 404 });
    mocks.syncNoticeNow.mockResolvedValue("none");
    mocks.latestBroadcast.mockResolvedValue(null);
    mocks.participants.mockResolvedValue([{ identity: "studio-watch-member-1-0001", name: "Bob" }]);

    await studioMayHaveChanged("club", { expect: "stopped" });
    await settled();
    expect(mocks.removeViewer).not.toHaveBeenCalled();
    expect(mocks.setRoomMetadata).not.toHaveBeenCalled();
  });

  it("Item 8: re-checks once after ~3 s when expect='live' mismatches first read, then announces on second read", async () => {
    const ownerId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    vi.stubEnv(CHAT_OWNER_ENV, ownerId);
    vi.stubEnv(STUDIO_MEMBER_ROOMS_ENV, "club");
    mocks.auth.mockResolvedValue(robAuth(ownerId));

    // First read still sees live="0", then LiveKit propagates live="1" during the 3 s wait.
    mocks.getParticipant.mockResolvedValueOnce({
      identity: STUDIO_HOST_IDENTITY,
      attributes: { live: "0", startedAt: "" },
    });
    studioChangeTiming.wait = async (ms) => {
      waits.push(ms);
      mocks.getParticipant.mockResolvedValue({
        identity: STUDIO_HOST_IDENTITY,
        attributes: { live: "1", startedAt: "1765465200000" },
      });
    };

    const res = await POST(postLive({ room: "club", expect: "live" }));
    expect(res.status).toBe(200);
    await settled();
    expect(waits).toEqual([STUDIO_RECHECK_MS]);
    expect(mocks.publish).toHaveBeenCalledWith("club", { kind: "changed", topics: ["stage"] });
    expect(mocks.syncNoticeNow).toHaveBeenCalledTimes(1);
    expect(mocks.syncAttendees).toHaveBeenCalledTimes(1);
  });

  it("rate limits excessive requests per account (~10/min)", async () => {
    const rateOwner = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    vi.stubEnv(CHAT_OWNER_ENV, rateOwner);
    vi.stubEnv(STUDIO_MEMBER_ROOMS_ENV, "main");
    mocks.auth.mockResolvedValue(robAuth(rateOwner));
    mocks.getParticipant.mockRejectedValue({ code: "not_found", status: 404 });

    for (let i = 0; i < 10; i++) {
      expect((await POST(postLive({ room: "main" }))).status).toBe(200);
    }
    const limited = await POST(postLive({ room: "main" }));
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: "rate_limited" });
  });
});
