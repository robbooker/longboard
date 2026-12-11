import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  attendeeCopyText,
  effectiveWatchedSeconds,
  formatMinutesWatched,
  sortStageAttendees,
  stageWebhookAttendance,
} from "../chatStageAttendees";

const mocks = vi.hoisted(() => ({
  requireChatUser: vi.fn(),
  createChatAdminClient: vi.fn(),
  readStageLiveAndHistory: vi.fn(),
  readStageBroadcastAttendees: vi.fn(),
  receiveStageWebhook: vi.fn(),
  stageMayHaveChanged: vi.fn(),
  studioMayHaveChanged: vi.fn(),
  recordStageAttendanceWebhook: vi.fn(),
  publishRoomEventAfterResponse: vi.fn(),
}));

vi.mock("@/lib/chatAuth", () => ({ requireChatUser: mocks.requireChatUser }));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: mocks.createChatAdminClient }));
vi.mock("@/lib/chatStageAttendeesServer", async (actual) => {
  const real = await actual<typeof import("@/lib/chatStageAttendeesServer")>();
  return {
    ...real,
    readStageLiveAndHistory: mocks.readStageLiveAndHistory,
    readStageBroadcastAttendees: mocks.readStageBroadcastAttendees,
    recordStageAttendanceWebhook: mocks.recordStageAttendanceWebhook,
  };
});
vi.mock("@/lib/chatStageLiveKit", () => ({
  receiveStageWebhook: mocks.receiveStageWebhook,
  stageVideoApi: () => ({}),
  stageHandApi: () => ({ participants: async () => [] }),
}));
vi.mock("@/lib/chatStageChange", () => ({ stageMayHaveChanged: mocks.stageMayHaveChanged }));
vi.mock("@/lib/studioChange", () => ({ studioMayHaveChanged: mocks.studioMayHaveChanged }));
vi.mock("@/lib/chatRealtimePublish", () => ({ publishRoomEventAfterResponse: mocks.publishRoomEventAfterResponse }));

import { GET } from "@/app/api/chat/stage/attendees/route";
import { POST as webhookPOST } from "@/app/api/chat/stage/livekit-webhook/route";
import { forgetStageWebhooks } from "@/lib/chatStageVideo";
import { syncLiveBroadcastAttendees } from "@/lib/chatStageAttendeesServer";

const MEMBER_A = "00000000-0000-4000-8000-0000000000a1";
const MEMBER_B = "00000000-0000-4000-8000-0000000000b2";
const BROADCAST_ID = "00000000-0000-4000-8000-000000000570";

const adminAuth = {
  ok: true as const,
  user: { id: "admin-1", email: "alice@example.test", role: "admin" as const },
  access: { longboard: true, boardroom: true, shortscout: false, admin: true },
};

describe("#570 webinar attendees helpers", () => {
  it("parses participant_joined and participant_left for stage rooms and ignores stage-broadcast and non-stage rooms", () => {
    const joined = stageWebhookAttendance({
      id: "ev-1",
      event: "participant_joined",
      room: "chat-main",
      participant: `${MEMBER_A}#00000001`,
      participantName: "Bob Trader",
      createdAt: 1_700_000_000_000,
    });
    expect(joined).toEqual({
      room: "main",
      action: "join",
      identity: `${MEMBER_A}#00000001`,
      name: "Bob Trader",
      at: 1_700_000_000_000,
    });

    const left = stageWebhookAttendance(
      { id: "ev-2", event: "participant_left", room: "chat-public-webinar", participant: `${MEMBER_B}#00000002` },
      1_700_000_060_000,
    );
    expect(left).toEqual({
      room: "public-webinar",
      action: "leave",
      identity: `${MEMBER_B}#00000002`,
      name: "",
      at: 1_700_000_060_000,
    });

    // Ingress participant, non-stage room (gainers), invalid identity, or unrelated event -> null.
    expect(stageWebhookAttendance({ id: "ev-3", event: "participant_joined", room: "chat-main", participant: "stage-broadcast" })).toBeNull();
    expect(stageWebhookAttendance({ id: "ev-4", event: "participant_joined", room: "chat-gainers", participant: `${MEMBER_A}#00000001` })).toBeNull();
    expect(stageWebhookAttendance({ id: "ev-5", event: "participant_joined", room: "chat-main", participant: "not-a-uuid" })).toBeNull();
    expect(stageWebhookAttendance({ id: "ev-6", event: "ingress_started", room: "chat-main", participant: `${MEMBER_A}#00000001` })).toBeNull();
  });

  it("sorts alphabetically (case-insensitive) and builds one-name-per-line copy text", () => {
    const list = [
      { key: "3", name: "zoe", firstJoinedAt: "2026-11-30T15:00:00Z" },
      { key: "1", name: "Alice", firstJoinedAt: "2026-11-30T15:02:00Z" },
      { key: "2", name: "bob", firstJoinedAt: "2026-11-30T15:01:00Z" },
    ];
    expect(sortStageAttendees(list).map((x) => x.name)).toEqual(["Alice", "bob", "zoe"]);
    expect(attendeeCopyText(list)).toBe("Alice\nbob\nzoe");
  });

  it("computes effective watched seconds across stored total + live stretch and formats minutes cleanly", () => {
    const start = Date.parse("2026-11-30T15:00:00Z");
    const now = Date.parse("2026-11-30T15:05:30Z");
    // 120s previously stored + 330s currently active = 450s
    expect(effectiveWatchedSeconds(120, "2026-11-30T15:00:00Z", now)).toBe(450);
    // Already left (activeJoinedAt null): keeps stored total only
    expect(effectiveWatchedSeconds(120, null, now)).toBe(120);
    // Clock skew (now < start): never subtracts
    expect(effectiveWatchedSeconds(120, "2026-11-30T15:10:00Z", start)).toBe(120);

    expect(formatMinutesWatched(0)).toBe("< 1 min");
    expect(formatMinutesWatched(45)).toBe("< 1 min");
    expect(formatMinutesWatched(60)).toBe("1 min");
    expect(formatMinutesWatched(450)).toBe("8 min");
    expect(formatMinutesWatched(3600)).toBe("1 hr");
    expect(formatMinutesWatched(3900)).toBe("1 hr 5 min");
  });
});

describe("#570 GET /api/chat/stage/attendees access and validation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createChatAdminClient.mockReturnValue({});
  });

  const req = (query: string) => new NextRequest(`http://localhost/api/chat/stage/attendees?${query}`);

  it("refuses unauthenticated callers with 401", async () => {
    mocks.requireChatUser.mockResolvedValue({ ok: false, status: 401, error: "unauthorized" });
    const res = await GET(req("room=main"));
    expect(res.status).toBe(401);
  });

  it("refuses regular members, public-webinar guests, API tokens, agents, and bots with 403", async () => {
    const nonAdmins = [
      { ok: true, user: { id: "m1" }, access: { longboard: true, boardroom: true, shortscout: false, admin: false } },
      { ok: true, user: { id: "g1" }, access: { longboard: false, shortscout: false, admin: false, member: ["public-webinar"] } },
      { ...adminAuth, apiToken: { id: "tok-1" } },
      { ...adminAuth, agent: { id: "ag-1" } },
      { ...adminAuth, access: { ...adminAuth.access, botRooms: ["main"] } },
    ];
    for (const auth of nonAdmins) {
      mocks.requireChatUser.mockResolvedValue(auth);
      const res = await GET(req("room=main"));
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: "admin_only" });
    }
    expect(mocks.readStageLiveAndHistory).not.toHaveBeenCalled();
  });

  it("validates room, stage support, and broadcast UUID", async () => {
    mocks.requireChatUser.mockResolvedValue(adminAuth);
    expect((await GET(new NextRequest("http://localhost/api/chat/stage/attendees"))).status).toBe(400);
    expect((await GET(req("room=gainers"))).status).toBe(404);
    expect((await GET(req("room=main&broadcast=not-a-uuid"))).status).toBe(400);
  });

  it("returns live watching + recent broadcasts for a browser admin, with no emails or raw account IDs", async () => {
    mocks.requireChatUser.mockResolvedValue(adminAuth);
    const payload = {
      live: {
        broadcastId: BROADCAST_ID,
        startedAt: "2026-11-30T15:00:00.000Z",
        watching: [
          { key: "abc123", name: "Alice", isAdmin: true, watching: true, firstJoinedAt: "2026-11-30T15:00:05.000Z", secondsWatched: 120 },
          { key: "def456", name: "Bob", isAdmin: false, watching: true, firstJoinedAt: "2026-11-30T15:01:00.000Z", secondsWatched: 65 },
        ],
      },
      broadcasts: [{ id: BROADCAST_ID, startedAt: "2026-11-30T15:00:00.000Z", endedAt: null, attendeeCount: 2 }],
    };
    mocks.readStageLiveAndHistory.mockResolvedValue(payload);
    const res = await GET(req("room=main"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const body = await res.json();
    expect(body).toEqual(payload);
    expect(JSON.stringify(body)).not.toContain("email");
    expect(JSON.stringify(body)).not.toContain("account_id");
  });

  it("returns a broadcast's Who watched report or 404 when not in that room", async () => {
    mocks.requireChatUser.mockResolvedValue(adminAuth);
    mocks.readStageBroadcastAttendees.mockResolvedValueOnce(null);
    expect((await GET(req(`room=main&broadcast=${BROADCAST_ID}`))).status).toBe(404);

    const report = {
      broadcast: { id: BROADCAST_ID, startedAt: "2026-11-30T15:00:00.000Z", endedAt: "2026-11-30T15:30:00.000Z" },
      totalCount: 2,
      attendees: [
        { key: "abc123", name: "Alice", isAdmin: true, watching: false, firstJoinedAt: "2026-11-30T15:00:05.000Z", secondsWatched: 1795 },
        { key: "def456", name: "Bob", isAdmin: false, watching: false, firstJoinedAt: "2026-11-30T15:05:00.000Z", secondsWatched: 900 },
      ],
    };
    mocks.readStageBroadcastAttendees.mockResolvedValueOnce(report);
    const res = await GET(req(`room=main&broadcast=${BROADCAST_ID}`));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(report);
  });
});

describe("#570 LiveKit webhook & missed-leave reconciliation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    forgetStageWebhooks();
    process.env.LIVEKIT_URL = "wss://lk.example.test";
    process.env.LIVEKIT_API_KEY = "k";
    process.env.LIVEKIT_API_SECRET = "s";
  });

  it("routes verified participant_joined and participant_left webhooks to attendance recording (deduped by event id)", async () => {
    mocks.receiveStageWebhook.mockResolvedValue({
      id: "EV_join_1",
      event: "participant_joined",
      room: "chat-public-webinar",
      participant: `${MEMBER_A}#00000001`,
      participantName: "Casey Guest",
      createdAt: 1_700_000_000_000,
    });
    const req = () =>
      new NextRequest("http://localhost/api/chat/stage/livekit-webhook", {
        method: "POST",
        headers: { authorization: "Bearer signed" },
        body: "{}",
      });
    expect((await webhookPOST(req())).status).toBe(200);
    expect(mocks.recordStageAttendanceWebhook).toHaveBeenCalledTimes(1);
    expect(mocks.stageMayHaveChanged).not.toHaveBeenCalled();

    // Duplicate event id is ignored.
    expect((await webhookPOST(req())).status).toBe(200);
    expect(mocks.recordStageAttendanceWebhook).toHaveBeenCalledTimes(1);
  });

  it("syncLiveBroadcastAttendees passes only viewer identities (never stage-broadcast) to chat_stage_attendee_sync", async () => {
    delete process.env.CHAT_STUDIO_MEMBER_ROOMS;
    const rpc = vi.fn().mockResolvedValue({ data: 1, error: null });
    const fakeDb = { rpc } as never;
    const handsApi = {
      participants: vi.fn().mockResolvedValue([
        { identity: "stage-broadcast", name: "Live video" },
        { identity: `${MEMBER_A}#00000001`, name: "Alice" },
      ]),
    };
    await syncLiveBroadcastAttendees(fakeDb, "main", BROADCAST_ID, handsApi, 1_700_000_100_000);
    expect(handsApi.participants).toHaveBeenCalledTimes(1);
    expect(handsApi.participants).toHaveBeenCalledWith("chat-main");
    expect(rpc).toHaveBeenCalledWith("chat_stage_attendee_sync", {
      p_notice_id: BROADCAST_ID,
      p_identities: [`${MEMBER_A}#00000001`],
      p_at: new Date(1_700_000_100_000).toISOString(),
    });
  });

  it("#620 routes Studio attendance webhooks to #5300000N when enabled, ignores when off or studio-host, and unions studio-<slug> in sync", async () => {
    const req = () =>
      new NextRequest("http://localhost/api/chat/stage/livekit-webhook", {
        method: "POST",
        headers: { authorization: "Bearer signed" },
        body: "{}",
      });

    // Switch off -> Studio attendance and host webhooks are completely ignored.
    delete process.env.CHAT_STUDIO_MEMBER_ROOMS;
    mocks.receiveStageWebhook.mockResolvedValue({
      id: "EV_studio_off_1",
      event: "participant_joined",
      room: "studio-club",
      participant: `studio-watch-${MEMBER_A}-0001`,
      participantName: "Alice",
      createdAt: 1_700_000_000_000,
    });
    expect((await webhookPOST(req())).status).toBe(200);
    expect(mocks.recordStageAttendanceWebhook).not.toHaveBeenCalled();

    // Switch on for club -> Studio watcher maps to #53000001, studio-host ignored.
    process.env.CHAT_STUDIO_MEMBER_ROOMS = "club";
    mocks.receiveStageWebhook.mockResolvedValue({
      id: "EV_studio_on_1",
      event: "participant_joined",
      room: "studio-club",
      participant: `studio-watch-${MEMBER_A}-0001`,
      participantName: "Alice",
      createdAt: 1_700_000_000_000,
    });
    expect((await webhookPOST(req())).status).toBe(200);
    expect(mocks.recordStageAttendanceWebhook).toHaveBeenCalledWith({
      room: "club",
      action: "join",
      identity: `${MEMBER_A}#53000001`,
      name: "Alice",
      at: 1_700_000_000_000,
    });

    mocks.recordStageAttendanceWebhook.mockClear();
    mocks.receiveStageWebhook.mockResolvedValue({
      id: "EV_studio_host_join",
      event: "participant_joined",
      room: "studio-club",
      participant: "studio-host",
      participantName: "Rob",
      createdAt: 1_700_000_005_000,
    });
    expect((await webhookPOST(req())).status).toBe(200);
    expect(mocks.recordStageAttendanceWebhook).not.toHaveBeenCalled();

    // Host track_published routes to studioMayHaveChanged when enabled.
    mocks.receiveStageWebhook.mockResolvedValue({
      id: "EV_studio_host_pub",
      event: "track_published",
      room: "studio-club",
      participant: "studio-host",
    });
    expect((await webhookPOST(req())).status).toBe(200);
    expect(mocks.studioMayHaveChanged).toHaveBeenCalledWith("club", expect.objectContaining({ expect: "live" }));

    // syncLiveBroadcastAttendees unions chat-<slug> and studio-<slug> seats (never studio-host).
    const rpc = vi.fn().mockResolvedValue({ data: 2, error: null });
    const handsApi = {
      participants: vi.fn(async (videoRoom: string) =>
        videoRoom === "chat-club"
          ? [
              { identity: "stage-broadcast", name: "Live video" },
              { identity: `${MEMBER_A}#00000001`, name: "Alice" },
            ]
          : [
              { identity: "studio-host", name: "Rob" },
              { identity: `studio-watch-${MEMBER_A}-0001`, name: "Alice" },
              { identity: `studio-watch-${MEMBER_B}-0002`, name: "Bob" },
            ],
      ),
    };
    await syncLiveBroadcastAttendees({ rpc } as never, "club", BROADCAST_ID, handsApi, 1_700_000_200_000);
    expect(rpc).toHaveBeenCalledWith("chat_stage_attendee_sync", {
      p_notice_id: BROADCAST_ID,
      p_identities: [`${MEMBER_A}#00000001`, `${MEMBER_A}#53000001`, `${MEMBER_B}#53000002`],
      p_at: new Date(1_700_000_200_000).toISOString(),
    });

    // Item 7: transient error listing studio-<slug> participants skips sync instead of pruning Studio watchers.
    rpc.mockClear();
    const failingStudioApi = {
      participants: vi.fn(async (videoRoom: string) => {
        if (videoRoom === "studio-club") throw new Error("LiveKit transient error");
        return [{ identity: `${MEMBER_A}#00000001`, name: "Alice" }];
      }),
    };
    await syncLiveBroadcastAttendees({ rpc } as never, "club", BROADCAST_ID, failingStudioApi, 1_700_000_300_000);
    expect(rpc).not.toHaveBeenCalled();
    delete process.env.CHAT_STUDIO_MEMBER_ROOMS;
  });
});
