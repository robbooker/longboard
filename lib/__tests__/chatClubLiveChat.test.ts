// #562 Booker Stock Club: members chat there while a webinar is live in the room, and only then.
const m = vi.hoisted(() => ({ auth: vi.fn(), rpc: vi.fn(), from: vi.fn(), after: vi.fn(), publish: vi.fn() }));
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), after: m.after }));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ from: m.from, rpc: m.rpc }) }));
vi.mock("@/lib/chatAdmin", () => ({ requestOriginAllowed: () => true, readPublicRoomState: async () => ({ isOpen: true }) }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: m.auth }));
vi.mock("@/lib/chatRealtimePublish", () => ({ publishRoomEventAfterResponse: m.publish }));
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { POST } from "@/app/api/chat/route";
import { canChatInLiveClub, canWriteChatRoom, type ChatEntitlements } from "@/lib/chatAccess";
import { CLUB_CHAT_CLOSED, CLUB_CHAT_NO_FILES, clubWebinarLive, mayChatInLiveClub } from "@/lib/chatClubLive";

const member: ChatEntitlements = { longboard: true, boardroom: true, shortscout: false, admin: false };
const clubBuyer: ChatEntitlements = { longboard: false, shortscout: false, admin: false, member: ["club-room", "gainers"] };
const outsider: ChatEntitlements = { longboard: false, shortscout: false, admin: false, member: ["rockwell"] };
const browser = { apiToken: undefined, agent: undefined };
const clientId = "00000000-0000-4000-8000-000000000002";
const file = "00000000-0000-4000-8000-000000000009";
const message = { id: "00000000-0000-4000-8000-000000000003", body: "Hello", author_label: "Member", buddy_status: null, memberships: ["LB"] };
const request = (extra: object = {}) =>
  new NextRequest("https://example.test/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "send", room: "club", body: "Hello", clientId, ...extra }),
  });
/** The database: whether a club webinar is live, and what the send answers. */
const database = (live: unknown, send: unknown = { data: { status: "sent", message }, error: null }) =>
  m.rpc.mockImplementation(async (name: string) => (name === "chat_club_live" ? live : send));
const calls = () => m.rpc.mock.calls.map((call) => call[0]);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-only");
  m.auth.mockResolvedValue({ ok: true, user: { id: "account", role: "user" }, access: member });
  database({ data: true, error: null });
});

describe("who may chat in the club during a webinar", () => {
  it("anyone who can open the room, signed in through the browser", () => {
    expect(canChatInLiveClub(member, browser)).toBe(true);
    expect(canChatInLiveClub(clubBuyer, browser)).toBe(true);
    expect(canChatInLiveClub({ ...member, admin: true }, browser)).toBe(true);
  });
  it("never someone who cannot open the room", () => {
    expect(canChatInLiveClub(outsider, browser)).toBe(false);
  });
  it("never an API token, an agent or a bot account, and it fails closed without a sign-in source", () => {
    expect(canChatInLiveClub(member, { apiToken: true })).toBe(false);
    expect(canChatInLiveClub(member, { agent: { id: "a" } })).toBe(false);
    expect(canChatInLiveClub({ ...member, botRooms: ["club"] }, browser)).toBe(false);
    expect(canChatInLiveClub(member)).toBe(false);
  });
  it("leaves the standing rule alone: a member still has no general right to post there", () => {
    expect(canWriteChatRoom(member, "club", browser)).toBe(false);
    expect(canWriteChatRoom(clubBuyer, "club", browser)).toBe(false);
  });
});

describe("whether a webinar is live", () => {
  const db = (answer: unknown) => ({ rpc: vi.fn(async () => answer) }) as unknown as SupabaseClient;
  it("is the database's answer, and only a plain true counts", async () => {
    expect(await clubWebinarLive(db({ data: true, error: null }))).toBe(true);
    expect(await clubWebinarLive(db({ data: false, error: null }))).toBe(false);
    expect(await clubWebinarLive(db({ data: null, error: null }))).toBe(false);
    expect(await clubWebinarLive(db({ data: "true", error: null }))).toBe(false);
  });
  it("fails closed when the read fails", async () => {
    expect(await clubWebinarLive(db({ data: true, error: { message: "boom" } }))).toBe(false);
    expect(await clubWebinarLive({ rpc: vi.fn(async () => Promise.reject(new Error("down"))) } as unknown as SupabaseClient)).toBe(false);
  });
  it("asks nothing for a sign-in that could not chat anyway", async () => {
    const asked = db({ data: true, error: null });
    expect(await mayChatInLiveClub(asked, member, { apiToken: true })).toBe(false);
    expect(await mayChatInLiveClub(asked, outsider, browser)).toBe(false);
    expect(asked.rpc).not.toHaveBeenCalled();
    expect(await mayChatInLiveClub(asked, member, browser)).toBe(true);
  });
});

describe("sending in the club", () => {
  it("a member's post goes through while a webinar is live", async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(calls()).toEqual(["chat_club_live", "send_chat_room_message"]);
    expect(m.rpc).toHaveBeenLastCalledWith("send_chat_room_message", { p_user: "account", p_room: "club", p_body: "Hello", p_reply: null, p_files: [], p_client: clientId });
  });
  it("a club buyer's post goes through too", async () => {
    m.auth.mockResolvedValue({ ok: true, user: { id: "account", role: "user" }, access: clubBuyer });
    expect((await POST(request())).status).toBe(200);
  });
  it("is refused with the opening rule when no webinar is live, and nothing is sent", async () => {
    database({ data: false, error: null });
    const response = await POST(request());
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: CLUB_CHAT_CLOSED });
    expect(calls()).toEqual(["chat_club_live"]);
  });
  it("is refused when the live read fails", async () => {
    database({ data: null, error: { message: "boom" } });
    expect((await POST(request())).status).toBe(403);
    expect(calls()).toEqual(["chat_club_live"]);
  });
  it("words only: a member's files are refused even while live", async () => {
    const response = await POST(request({ attachmentIds: [file] }));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "files_not_allowed", message: CLUB_CHAT_NO_FILES });
    expect(calls()).toEqual(["chat_club_live"]);
  });
  it("an API token never chats there, live or not, and the database is not asked", async () => {
    m.auth.mockResolvedValue({ ok: true, user: { id: "account", role: "user" }, access: member, apiToken: true });
    const response = await POST(request());
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "Booker Stock Club is a read-only channel." });
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it("an admin posts as before, with no live check", async () => {
    m.auth.mockResolvedValue({ ok: true, user: { id: "account", role: "admin" }, access: { ...member, admin: true } });
    database({ data: false, error: null });
    expect((await POST(request())).status).toBe(200);
    expect(calls()).toEqual(["send_chat_room_message"]);
  });
  it("the database guard's refusal (the webinar ended a moment ago) reads as read-only", async () => {
    database({ data: true, error: null }, { data: null, error: { message: "club_read_only" } });
    const response = await POST(request());
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "Booker Stock Club is a read-only channel." });
  });
  it("other rooms never ask whether the club is live", async () => {
    expect((await POST(request({ room: "main" }))).status).toBe(200);
    expect(calls()).toEqual(["send_chat_room_message"]);
  });
  it("#620 Studio broadcasts use the same chat_club_live gate (works regardless of broadcast source)", async () => {
    vi.stubEnv("CHAT_STUDIO_MEMBER_ROOMS", "club");
    try {
      database({ data: true, error: null });
      expect((await POST(request())).status).toBe(200);
      expect(calls()).toEqual(["chat_club_live", "send_chat_room_message"]);

      vi.clearAllMocks();
      database({ data: false, error: null });
      const closed = await POST(request());
      expect(closed.status).toBe(403);
      expect(await closed.json()).toEqual({ error: CLUB_CHAT_CLOSED });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
