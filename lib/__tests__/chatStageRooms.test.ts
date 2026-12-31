// #524: the rooms that offer live video (one list, lib/chatStageLive.ts), enforced on every stage
// route that names a room, and the admin's recording-link route. LiveKit, sign-in, the database and
// Ably are all faked.
//  - Gainers, What's New and the announcement and recording rooms: no status asked of LiveKit, no
//    key made, no token, no hand, no stock on screen, no notice attempted;
//  - the rooms on the list (Booker Stock Club, #537's Webinars and #541's Rockwell among them) work as before;
//  - the private Mgmt chat room is on the list, for test broadcasts: every stage route there answers
//    only an account holding the "mgmt-team" grant. An admin without it, and an ordinary member, are
//    refused on each one, LiveKit is asked nothing about the room and nobody is told anything;
//  - recording: chat admins only, browser sign-in only, same origin, a stage room, a real notice id,
//    a YouTube, Loom or (#540) StreamYard link only (stored rebuilt from its video id), never cached.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { StageIngress } from "@/lib/chatStageVideo";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  publish: vi.fn(),
  publishNow: vi.fn(),
  lk: { ingresses: [] as StageIngress[], calls: [] as string[] },
  rpc: vi.fn(),
  after: vi.fn(),
}));
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), after: mocks.after }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: mocks.auth }));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: () => ({ rpc: mocks.rpc }) }));
vi.mock("@/lib/chatMembers", () => ({ findChatMember: async () => ({ id: "member-alice", display_name: "Alice" }) }));
vi.mock("@/lib/chatRealtimePublish", () => ({ publishRoomEventAfterResponse: mocks.publish, publishRoomEvent: mocks.publishNow }));
vi.mock("@/lib/chatStageLiveKit", async (original) => ({
  ...(await original<typeof import("@/lib/chatStageLiveKit")>()),
  stageVideoApi: () => ({
    ingresses: async (room: string) => (mocks.lk.calls.push(`list:${room}`), mocks.lk.ingresses),
    createIngress: async (room: string) => {
      mocks.lk.calls.push(`create:${room}`);
      const ingress = { id: "IN_1", url: "rtmps://fake.livekit.test/x", streamKey: "FAKE-STREAM-KEY-not-real", publishing: false };
      mocks.lk.ingresses = [ingress];
      return ingress;
    },
    deleteIngress: async (id: string) => void mocks.lk.calls.push(`delete:${id}`),
    roomMetadata: async (room: string) => (mocks.lk.calls.push(`metadata:${room}`), null),
    setRoomMetadata: async (room: string) => void mocks.lk.calls.push(`setMetadata:${room}`),
    viewerToken: async () => "token",
    viewer: async () => null,
    removeViewer: async () => false,
    closeRoom: async (room: string) => void mocks.lk.calls.push(`close:${room}`),
    videoRooms: async () => [],
  }),
  stageHandApi: () => ({ participants: async (room: string) => (mocks.lk.calls.push(`participants:${room}`), []), setHand: async () => true }),
}));
import { GET as status } from "@/app/api/chat/stage/status/route";
import { POST as token } from "@/app/api/chat/stage/token/route";
import { GET as liveGet, POST as livePost } from "@/app/api/chat/stage/live/route";
import { POST as onScreenPost } from "@/app/api/chat/stage/on-screen/route";
import { GET as handGet, POST as handPost } from "@/app/api/chat/stage/hand/route";
import { POST as recordingPost } from "@/app/api/chat/stage/recording/route";
import { GET as stockGet } from "@/app/api/chat/stage/stock/route";
import { GET as attendeesGet } from "@/app/api/chat/stage/attendees/route";
import { GET as pollsGet } from "@/app/api/chat/stage/polls/route";
import { STAGE_ROOMS, UNSCHEDULED_STAGE_ROOMS, isStageRoom, isWebinarScheduleRoom } from "@/lib/chatStageLive";
import { stageCopyRooms } from "@/lib/chatStageNotify";
import { stageNoticeAfterResponse } from "@/lib/chatStageNotifyServer";
import { forgetStageState } from "@/lib/chatStageVideo";
import { CHAT_ROOMS, type ChatRoom } from "@/lib/publicChat";

const admin = (over: Record<string, unknown> = {}) => ({
  ok: true,
  user: { id: "acct-alice", email: "alice@example.test", role: "admin" },
  access: { longboard: true, boardroom: true, shortscout: true, shortscoutMember: true, admin: true },
  serverSession: false,
  ...over,
});
// The private Mgmt chat room opens only with the "mgmt-team" grant (lib/chatAccess.ts mgmtRoomAccess).
const mgmtAdmin = (over: Record<string, unknown> = {}) => admin({ access: { longboard: true, boardroom: true, shortscout: true, shortscoutMember: true, admin: true, member: ["mgmt-team"] }, ...over });
const get = (path: string) => new NextRequest(`https://example.test${path}`);
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(`https://example.test${path}`, { method: "POST", headers: { "Content-Type": "application/json", origin: "https://example.test", host: "example.test", ...headers }, body: JSON.stringify(body) });
const NOT_OFFERED = CHAT_ROOMS.map((room) => room.slug).filter((room) => !STAGE_ROOMS.includes(room));
const NOTICE = "0b0e7a52-8d0e-4d5e-9d39-0c1f7c1f2a11";

beforeEach(() => {
  vi.clearAllMocks();
  forgetStageState();
  mocks.lk.ingresses = [];
  mocks.lk.calls = [];
  mocks.auth.mockResolvedValue(admin());
  mocks.rpc.mockResolvedValue({ data: true, error: null });
  process.env.LIVEKIT_URL = "wss://fake.livekit.test";
  process.env.LIVEKIT_API_KEY = "APIfakekey";
  process.env.LIVEKIT_API_SECRET = "fake-secret-never-real-0123456789abcdef";
  delete process.env.CHAT_STAGE_MODE;
});

describe("the list", () => {
  it("is the conversation rooms and Booker Stock Club, and nothing else", () => {
    expect([...STAGE_ROOMS].sort()).toEqual(["admins", "ai-insights", "bsc-inner-circle", "club", "developers", "ic-chat", "ic-webinar", "lb-review", "main", "mgmt", "public-webinar", "rockwell", "runner-watch", "shortscout", "social"]);
    expect(NOT_OFFERED.sort()).toEqual(["club-recordings", "gainers", "ic-announcements", "lb-announcements", "lb-recordings", "options-alerts", "rockwell-announcements", "short-selling-news", "sol-alerts", "ss-announcements", "ss-recordings", "webinars", "whats-new"]);
    for (const room of STAGE_ROOMS) expect(CHAT_ROOMS.some((known) => known.slug === room), room).toBe(true);
    for (const value of [null, undefined, "", "nowhere", 7, ["main"]]) expect(isStageRoom(value)).toBe(false);
  });
});

describe("a room that does not offer live video", () => {
  it.each(NOT_OFFERED)("%s: every stage route refuses, even for an admin, and LiveKit is asked nothing", async (room) => {
    // The room's status is simply off (an older page may still ask).
    expect(await (await status(get(`/api/chat/stage/status?room=${room}`))).json()).toEqual({ state: "off", video: false });
    // Dual, Quad and Six: the room is left out.
    expect(await (await status(get(`/api/chat/stage/status?rooms=${room},main`))).json()).toEqual({ states: { main: "off" }, video: true });
    expect(mocks.lk.calls).toEqual(["list:chat-main"]);
    mocks.lk.calls = [];
    for (const response of [
      await liveGet(get(`/api/chat/stage/live?room=${room}`)),
      await livePost(post("/api/chat/stage/live", { room, action: "open" })),
      await livePost(post("/api/chat/stage/live", { room, action: "reset" })),
      await livePost(post("/api/chat/stage/live", { room, action: "refresh" })),
      await token(post("/api/chat/stage/token", { room })),
      await onScreenPost(post("/api/chat/stage/on-screen", { room, symbol: "APUS" })),
      await handPost(post("/api/chat/stage/hand", { room, raised: true, identity: "member-alice#abcd1234" })),
      await recordingPost(post("/api/chat/stage/recording", { room, message: NOTICE, url: "https://youtu.be/dQw4w9WgXcQ" })),
      await stockGet(get(`/api/chat/stage/stock?room=${room}&ticker=APUS`)),
    ]) {
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "stage_not_offered" });
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    }
    // No key was made, nothing was read, the room was told nothing, the database was not touched.
    expect(mocks.lk.calls).toEqual([]);
    expect(mocks.publish).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("no notice is attempted there, whatever hints (a webhook for a key made before this rule)", () => {
    const api = { ingresses: vi.fn() } as never;
    for (const room of NOT_OFFERED) stageNoticeAfterResponse(room as ChatRoom, api);
    expect(mocks.after).not.toHaveBeenCalled();
    stageNoticeAfterResponse("club", api);
    expect(mocks.after).toHaveBeenCalledTimes(1);
  });
});

describe("a room that offers it", () => {
  it.each([...STAGE_ROOMS])("%s: status, key and token work", async (room) => {
    // The private Mgmt chat room is nobody's by being an admin: this admin holds its grant.
    mocks.auth.mockResolvedValue(mgmtAdmin());
    expect(await (await status(get(`/api/chat/stage/status?room=${room}`))).json()).toEqual({ state: "off", video: true, onScreen: null });
    const opened = await livePost(post("/api/chat/stage/live", { room, action: "open" }));
    expect(opened.status).toBe(200);
    expect(mocks.lk.calls).toContain(`create:chat-${room}`);
    forgetStageState();
    mocks.lk.ingresses = [{ id: "IN_1", url: "rtmps://fake.livekit.test/x", streamKey: "FAKE-STREAM-KEY-not-real", publishing: true }];
    expect((await token(post("/api/chat/stage/token", { room }))).status).toBe(200);
  });
});

describe("the private Mgmt chat room", () => {
  const ROOM = "mgmt";
  const member = (over: Record<string, unknown> = {}) => admin({ user: { id: "acct-bob", email: "bob@example.test", role: "user" }, access: { longboard: true, boardroom: true, shortscout: true, shortscoutMember: true, admin: false }, ...over });
  // Every stage route that names a room, asked about the Mgmt chat room.
  const everyRoute = async () => [
    await status(get(`/api/chat/stage/status?room=${ROOM}`)),
    await status(get(`/api/chat/stage/status?room=${ROOM}&fresh=1`)),
    await liveGet(get(`/api/chat/stage/live?room=${ROOM}`)),
    await livePost(post("/api/chat/stage/live", { room: ROOM, action: "open" })),
    await livePost(post("/api/chat/stage/live", { room: ROOM, action: "reset" })),
    await livePost(post("/api/chat/stage/live", { room: ROOM, action: "refresh" })),
    await token(post("/api/chat/stage/token", { room: ROOM })),
    await onScreenPost(post("/api/chat/stage/on-screen", { room: ROOM, symbol: "APUS" })),
    await handPost(post("/api/chat/stage/hand", { room: ROOM, raised: true, identity: "member-alice#abcd1234" })),
    await handPost(post("/api/chat/stage/hand", { room: ROOM, raised: false, all: true })),
    await handGet(get(`/api/chat/stage/hand?room=${ROOM}`)),
    await recordingPost(post("/api/chat/stage/recording", { room: ROOM, message: NOTICE, url: "https://youtu.be/dQw4w9WgXcQ" })),
    await stockGet(get(`/api/chat/stage/stock?room=${ROOM}&ticker=APUS`)),
    await attendeesGet(get(`/api/chat/stage/attendees?room=${ROOM}`)),
    await attendeesGet(get(`/api/chat/stage/attendees?room=${ROOM}&broadcast=${NOTICE}`)),
    await pollsGet(get(`/api/chat/stage/polls?room=${ROOM}`)),
  ];
  const nothingHappened = () => {
    // LiveKit was asked nothing about the room, nobody was told anything, the database was not touched.
    expect(mocks.lk.calls).toEqual([]);
    expect(mocks.publish).not.toHaveBeenCalled();
    expect(mocks.publishNow).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.after).not.toHaveBeenCalled();
  };

  it("an admin WITHOUT the grant is refused on every stage route, and learns nothing", async () => {
    // A broadcast is on in the room: the answers must not show it.
    mocks.lk.ingresses = [{ id: "IN_1", url: "rtmps://fake.livekit.test/x", streamKey: "FAKE-STREAM-KEY-not-real", publishing: true }];
    for (const response of await everyRoute()) {
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: "room_forbidden" });
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    }
    // Dual, Quad and Six: the room is left out, exactly as a room that does not exist for them.
    expect(await (await status(get(`/api/chat/stage/status?rooms=${ROOM}`))).json()).toEqual({ states: {}, video: true });
    nothingHappened();
    // Asked beside a room they do have: only that room is read.
    expect(await (await status(get(`/api/chat/stage/status?rooms=${ROOM},main`))).json()).toEqual({ states: { main: "live" }, video: true });
    expect(mocks.lk.calls).toEqual(["list:chat-main"]);
  });

  it("an ordinary member is refused on every stage route, and learns nothing", async () => {
    mocks.auth.mockResolvedValue(member());
    mocks.lk.ingresses = [{ id: "IN_1", url: "rtmps://fake.livekit.test/x", streamKey: "FAKE-STREAM-KEY-not-real", publishing: true }];
    for (const response of await everyRoute()) {
      expect(response.status).toBe(403);
      // The admin-only routes turn a member away before the room is looked at; the rest at the room.
      expect(["admin_only", "room_forbidden", "room_access_required"]).toContain((await response.json()).error);
    }
    expect(await (await status(get(`/api/chat/stage/status?rooms=${ROOM}`))).json()).toEqual({ states: {}, video: true });
    nothingHappened();
  });

  it("an account holding the grant: status, key, viewer token, stock on screen, hands, attendees", async () => {
    mocks.auth.mockResolvedValue(mgmtAdmin());
    expect(await (await status(get(`/api/chat/stage/status?room=${ROOM}`))).json()).toEqual({ state: "off", video: true, onScreen: null });
    const opened = await livePost(post("/api/chat/stage/live", { room: ROOM, action: "open" }));
    expect(opened.status).toBe(200);
    expect(mocks.lk.calls).toContain("create:chat-mgmt");
    // The room is told on its own channel, and on no other.
    expect(mocks.publish.mock.calls.map((call) => call[0])).toEqual([ROOM]);
    forgetStageState();
    mocks.lk.ingresses = [{ id: "IN_1", url: "rtmps://fake.livekit.test/x", streamKey: "FAKE-STREAM-KEY-not-real", publishing: true }];
    expect((await token(post("/api/chat/stage/token", { room: ROOM }))).status).toBe(200);
    expect(await (await status(get(`/api/chat/stage/status?rooms=${ROOM}`))).json()).toEqual({ states: { mgmt: "live" }, video: true });
    expect((await handGet(get(`/api/chat/stage/hand?room=${ROOM}`))).status).toBe(200);
    expect((await liveGet(get(`/api/chat/stage/live?room=${ROOM}`))).status).toBe(200);
    // Everything the room was told went to the room itself.
    for (const call of [...mocks.publish.mock.calls, ...mocks.publishNow.mock.calls]) expect(call[0]).toBe(ROOM);
  });

  it("someone holding the grant who is not an admin may watch, and cannot host", async () => {
    mocks.auth.mockResolvedValue(member({ access: { longboard: true, boardroom: true, shortscout: true, shortscoutMember: true, admin: false, member: ["mgmt-team"] } }));
    mocks.lk.ingresses = [{ id: "IN_1", url: "rtmps://fake.livekit.test/x", streamKey: "FAKE-STREAM-KEY-not-real", publishing: true }];
    expect((await token(post("/api/chat/stage/token", { room: ROOM }))).status).toBe(200);
    for (const response of [
      await liveGet(get(`/api/chat/stage/live?room=${ROOM}`)),
      await livePost(post("/api/chat/stage/live", { room: ROOM, action: "open" })),
      await livePost(post("/api/chat/stage/live", { room: ROOM, action: "reset" })),
      await onScreenPost(post("/api/chat/stage/on-screen", { room: ROOM, symbol: "APUS" })),
      await recordingPost(post("/api/chat/stage/recording", { room: ROOM, message: NOTICE, url: null })),
      await attendeesGet(get(`/api/chat/stage/attendees?room=${ROOM}`)),
      await pollsGet(get(`/api/chat/stage/polls?room=${ROOM}`)),
    ]) {
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: "admin_only" });
    }
  });

  it("a bot listed for the room, an API token and an agent get no viewer token", async () => {
    for (const who of [mgmtAdmin({ apiToken: { id: "token" } }), mgmtAdmin({ agent: { id: "agent" } }), admin({ access: { longboard: false, boardroom: false, shortscout: false, admin: false, botRooms: ["mgmt"] } })]) {
      mocks.auth.mockResolvedValue(who);
      const response = await token(post("/api/chat/stage/token", { room: ROOM }));
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: "browser_only" });
    }
    expect(mocks.lk.calls).toEqual([]);
  });

  it("its notice is told in the room alone, and it has no webinar schedule", () => {
    expect(stageCopyRooms(ROOM)).toEqual([]);
    for (const room of CHAT_ROOMS) expect(stageCopyRooms(room.slug), room.slug).not.toContain(ROOM);
    expect([...UNSCHEDULED_STAGE_ROOMS]).toEqual([ROOM]);
    expect(isWebinarScheduleRoom(ROOM)).toBe(false);
    for (const room of STAGE_ROOMS) expect(isWebinarScheduleRoom(room), room).toBe(room !== ROOM);
    for (const room of NOT_OFFERED) expect(isWebinarScheduleRoom(room), room).toBe(false);
  });
});

describe("POST /api/chat/stage/recording", () => {
  const send = (body: unknown, headers?: Record<string, string>) => recordingPost(post("/api/chat/stage/recording", body, headers));
  it("an admin adds a link: stored rebuilt from the video id, the notice rewritten, the room told, nobody notified", async () => {
    const response = await send({ room: "club", message: NOTICE, url: " https://youtu.be/dQw4w9WgXcQ?si=tracking&t=90 " });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=90s" });
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.rpc.mock.calls).toEqual([
      [
        "chat_stage_broadcast_recording",
        {
          p_id: NOTICE,
          p_room: "club",
          p_url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=90s",
          p_body: "The live video in Booker Stock Club has ended. Watch the recording: https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=90s",
          p_source: "admin",
          p_only_if_empty: false,
        },
      ],
    ]);
    expect(mocks.publishNow.mock.calls).toEqual([["club", { kind: "changed", topics: ["history"] }]]);
  });
  it("a Loom link, and removing the link", async () => {
    await send({ room: "main", message: NOTICE, url: "https://www.loom.com/share/0123456789abcdef0123456789abcdef?sid=x" });
    expect(mocks.rpc.mock.calls[0][1]).toMatchObject({ p_url: "https://www.loom.com/share/0123456789abcdef0123456789abcdef" });
    mocks.rpc.mockClear();
    expect((await send({ room: "main", message: NOTICE, url: null })).status).toBe(200);
    expect(mocks.rpc.mock.calls[0][1]).toMatchObject({ p_url: null, p_body: "The live video in LB has ended. The recording will follow.", p_source: "admin" });
  });
  it("#540: a StreamYard recording link is saved as streamyard.com/<id>", async () => {
    expect((await send({ room: "main", message: NOTICE, url: "https://www.streamyard.com/ecvw755fxizy/?utm_source=share" })).status).toBe(200);
    expect(mocks.rpc.mock.calls[0][1]).toMatchObject({
      p_url: "https://streamyard.com/ecvw755fxizy",
      p_body: "The live video in LB has ended. Watch the recording: https://streamyard.com/ecvw755fxizy",
      p_source: "admin",
    });
  });
  it("refuses anything that is not a YouTube, Loom or StreamYard video link", async () => {
    for (const url of ["https://streamyard.com/pricing", "https://streamyard.com/e/ecvw755fxizy", "https://streamyard.com.evil.io/ecvw755fxizy", "https://notstreamyard.com/ecvw755fxizy", "", "hello", "https://example.test/video", "https://vimeo.com/123456", "javascript:alert(1)", "https://www.youtube.com/playlist?list=PL123", "https://youtube.com.evil.test/watch?v=dQw4w9WgXcQ", 7, undefined, { href: "https://youtu.be/dQw4w9WgXcQ" }]) {
      const response = await send({ room: "main", message: NOTICE, url });
      expect(response.status, String(url)).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_link" });
    }
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("admins only, signed in through the browser, from this site, for a room and a notice that are named", async () => {
    expect((await send({ room: "main", message: NOTICE, url: "https://youtu.be/dQw4w9WgXcQ" }, { origin: "https://evil.test" })).status).toBe(403);
    mocks.auth.mockResolvedValue({ ok: false, status: 401, error: "unauthenticated" });
    expect((await send({ room: "main", message: NOTICE, url: null })).status).toBe(401);
    for (const who of [
      admin({ user: { id: "acct-bob", email: "bob@example.test", role: "user" }, access: { longboard: true, boardroom: true, admin: false } }),
      admin({ apiToken: { id: "token" } }),
      admin({ agent: { id: "agent" } }),
    ]) {
      mocks.auth.mockResolvedValue(who);
      const response = await send({ room: "main", message: NOTICE, url: "https://youtu.be/dQw4w9WgXcQ" });
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: "admin_only" });
    }
    mocks.auth.mockResolvedValue(admin());
    // #522: the body must be a JSON object that names its room as text; a missing room never means LB.
    for (const body of [null, [], "x", 5, {}, { message: NOTICE, url: null }, { room: 7, message: NOTICE, url: null }, { room: "", message: NOTICE, url: null }, { room: ["main"], message: NOTICE, url: null }, { room: "nowhere", message: NOTICE, url: null }]) {
      const response = await send(body);
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_room" });
    }
    // #522: the stricter origin check: no Origin, Sec-Fetch-Site or Referer at all is refused; another site's is too.
    const bare = new NextRequest("https://example.test/api/chat/stage/recording", { method: "POST", headers: { "Content-Type": "application/json", host: "example.test" }, body: JSON.stringify({ room: "main", message: NOTICE, url: null }) });
    expect((await recordingPost(bare)).status).toBe(403);
    expect((await send({ room: "main", message: NOTICE, url: null }, { origin: "null" })).status).toBe(403);
    for (const message of [undefined, "", "not-a-uuid", 5, `${NOTICE} or 1=1`]) expect((await send({ room: "main", message, url: null })).status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("a message that is not an ended notice of that room is refused, and a database failure is not a success", async () => {
    mocks.rpc.mockResolvedValue({ data: false, error: null });
    const response = await send({ room: "main", message: NOTICE, url: "https://youtu.be/dQw4w9WgXcQ" });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "not_ended_notice" });
    expect(mocks.publishNow).not.toHaveBeenCalled();
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "down" } });
    expect((await send({ room: "main", message: NOTICE, url: null })).status).toBe(503);
  });
});
