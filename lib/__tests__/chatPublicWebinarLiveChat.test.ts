// #568 Public Webinar: non-admins chat there while a webinar is live in the room, and only then.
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
import {
  canChatInLivePublicWebinar,
  canStartChatPost,
  canWriteChatRoom,
  isPublicOnlyAccount,
  type ChatEntitlements,
} from "@/lib/chatAccess";
import {
  mayChatInLivePublicWebinar,
  PUBLIC_WEBINAR_CLOSED,
  publicWebinarLive,
} from "@/lib/chatPublicWebinarLive";

const none: ChatEntitlements = { longboard: false, shortscout: false, admin: false };
const member: ChatEntitlements = { longboard: true, boardroom: true, shortscout: false, admin: false };
const clubBuyer: ChatEntitlements = { ...none, member: ["club-room", "gainers"] };
const guest: ChatEntitlements = { ...none, member: ["public-webinar"] };
const admin: ChatEntitlements = { ...member, admin: true };
const botAllowed: ChatEntitlements = { ...none, botRooms: ["public-webinar"] };
const botOther: ChatEntitlements = { ...none, botRooms: ["social"] };
const browser = { apiToken: undefined, agent: undefined };
const clientId = "00000000-0000-4000-8000-000000000002";
const replyTo = "00000000-0000-4000-8000-000000000008";
const file = "00000000-0000-4000-8000-000000000009";
const message = {
  id: "00000000-0000-4000-8000-000000000003",
  body: "Hello",
  author_label: "Member",
  buddy_status: null,
  memberships: ["LB"],
};

const request = (extra: object = {}) =>
  new NextRequest("https://example.test/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "send", room: "public-webinar", body: "Hello", clientId, ...extra }),
  });

const database = (live: unknown, send: unknown = { data: { status: "sent", message }, error: null }) =>
  m.rpc.mockImplementation(async (name: string) => (name === "chat_public_webinar_live" ? live : send));
const calls = () => m.rpc.mock.calls.map((call) => call[0]);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-only");
  m.auth.mockResolvedValue({ ok: true, user: { id: "account", role: "user" }, access: member });
  database({ data: true, error: null });
});

describe("who may chat in Public Webinar during a webinar", () => {
  it("any signed-in member or open-door guest through the browser", () => {
    expect(isPublicOnlyAccount(guest)).toBe(true);
    expect(canChatInLivePublicWebinar(member, browser)).toBe(true);
    expect(canChatInLivePublicWebinar(clubBuyer, browser)).toBe(true);
    expect(canChatInLivePublicWebinar(guest, browser)).toBe(true);
    expect(canChatInLivePublicWebinar(admin, browser)).toBe(true);
  });

  it("never someone who cannot open the room", () => {
    expect(canChatInLivePublicWebinar(none, browser)).toBe(false);
    expect(canChatInLivePublicWebinar(botOther, browser)).toBe(false);
  });

  it("never an API token, an agent or a bot account, and fails closed without a sign-in source", () => {
    expect(canChatInLivePublicWebinar(member, { apiToken: true })).toBe(false);
    expect(canChatInLivePublicWebinar(guest, { apiToken: true })).toBe(false);
    expect(canChatInLivePublicWebinar(member, { agent: { id: "a" } })).toBe(false);
    expect(canChatInLivePublicWebinar(botAllowed, browser)).toBe(false);
    expect(canChatInLivePublicWebinar(member)).toBe(false);
    expect(canChatInLivePublicWebinar(guest)).toBe(false);
  });

  it("standing rule: only browser admins always write; non-admins have no standing write right", () => {
    expect(canWriteChatRoom(admin, "public-webinar", browser)).toBe(true);
    expect(canStartChatPost(admin, "public-webinar", browser)).toBe(true);
    expect(canWriteChatRoom(admin, "public-webinar", { apiToken: true })).toBe(false);
    expect(canWriteChatRoom(admin, "public-webinar")).toBe(false);
    expect(canWriteChatRoom(member, "public-webinar", browser)).toBe(false);
    expect(canWriteChatRoom(clubBuyer, "public-webinar", browser)).toBe(false);
    expect(canWriteChatRoom(guest, "public-webinar", browser)).toBe(false);
    expect(canWriteChatRoom(botAllowed, "public-webinar", browser)).toBe(false);
    // Other webinar/chat rooms keep today's behaviour.
    expect(canWriteChatRoom(member, "webinars", browser)).toBe(true);
    expect(canWriteChatRoom(member, "rockwell", browser)).toBe(true);
    expect(canWriteChatRoom({ ...none, shortscout: true }, "ic-webinar", browser)).toBe(true);
    expect(canWriteChatRoom(member, "club", browser)).toBe(false);
  });
});

describe("whether Public Webinar is live", () => {
  const db = (answer: unknown) => ({ rpc: vi.fn(async () => answer) }) as unknown as SupabaseClient;

  it("uses the database answer and only plain true counts", async () => {
    expect(await publicWebinarLive(db({ data: true, error: null }))).toBe(true);
    expect(await publicWebinarLive(db({ data: false, error: null }))).toBe(false);
    expect(await publicWebinarLive(db({ data: null, error: null }))).toBe(false);
    expect(await publicWebinarLive(db({ data: "true", error: null }))).toBe(false);
  });

  it("fails closed when the read fails", async () => {
    expect(await publicWebinarLive(db({ data: true, error: { message: "boom" } }))).toBe(false);
    expect(
      await publicWebinarLive({ rpc: vi.fn(async () => Promise.reject(new Error("down"))) } as unknown as SupabaseClient),
    ).toBe(false);
  });

  it("asks nothing for a sign-in that could not chat anyway", async () => {
    const asked = db({ data: true, error: null });
    expect(await mayChatInLivePublicWebinar(asked, member, { apiToken: true })).toBe(false);
    expect(await mayChatInLivePublicWebinar(asked, botAllowed, browser)).toBe(false);
    expect(await mayChatInLivePublicWebinar(asked, none, browser)).toBe(false);
    expect(asked.rpc).not.toHaveBeenCalled();
    expect(await mayChatInLivePublicWebinar(asked, guest, browser)).toBe(true);
    expect(asked.rpc).toHaveBeenCalledWith("chat_public_webinar_live");
  });
});

describe("sending in Public Webinar", () => {
  it("a member's post and reply go through while live, including files", async () => {
    const res = await POST(request());
    expect(res.status).toBe(200);
    expect(calls()).toEqual(["chat_public_webinar_live", "send_chat_room_message"]);
    expect(m.rpc).toHaveBeenLastCalledWith("send_chat_room_message", {
      p_user: "account",
      p_room: "public-webinar",
      p_body: "Hello",
      p_reply: null,
      p_files: [],
      p_client: clientId,
    });

    vi.clearAllMocks();
    database({ data: true, error: null });
    expect((await POST(request({ replyTo }))).status).toBe(200);
    expect(calls()).toEqual(["chat_public_webinar_live", "send_chat_room_message"]);

    vi.clearAllMocks();
    database({ data: true, error: null });
    expect((await POST(request({ attachmentIds: [file] }))).status).toBe(200);
    expect(calls()).toEqual(["chat_public_webinar_live", "send_chat_room_message"]);
  });

  it("a public-only guest posts and replies while live, and #549 still blocks their files", async () => {
    m.auth.mockResolvedValue({ ok: true, user: { id: "guest-acct", role: "user" }, access: guest });
    expect((await POST(request())).status).toBe(200);
    expect(calls()).toEqual(["chat_public_webinar_live", "send_chat_room_message"]);

    vi.clearAllMocks();
    database({ data: true, error: null });
    expect((await POST(request({ replyTo }))).status).toBe(200);

    vi.clearAllMocks();
    database({ data: true, error: null });
    const withFile = await POST(request({ attachmentIds: [file] }));
    expect(withFile.status).toBe(403);
    expect(await withFile.json()).toEqual({
      error: "files_not_allowed",
      message: "File uploads aren't available on a webinar-only sign-in.",
    });
    expect(calls()).toEqual(["chat_public_webinar_live"]);
  });

  it("refuses member and guest sends and replies with 403 when not live", async () => {
    database({ data: false, error: null });
    for (const access of [member, guest]) {
      vi.clearAllMocks();
      database({ data: false, error: null });
      m.auth.mockResolvedValue({ ok: true, user: { id: "account", role: "user" }, access });
      const res = await POST(request());
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: PUBLIC_WEBINAR_CLOSED });
      expect(calls()).toEqual(["chat_public_webinar_live"]);

      vi.clearAllMocks();
      database({ data: false, error: null });
      const rep = await POST(request({ replyTo }));
      expect(rep.status).toBe(403);
      expect(await rep.json()).toEqual({ error: PUBLIC_WEBINAR_CLOSED });
    }
  });

  it("fails closed when chat_public_webinar_live read fails", async () => {
    database({ data: null, error: { message: "boom" } });
    const res = await POST(request());
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: PUBLIC_WEBINAR_CLOSED });
    expect(calls()).toEqual(["chat_public_webinar_live"]);
  });

  it("an API token or bot account is refused without asking the database (live or not)", async () => {
    for (const auth of [
      { ok: true, user: { id: "account", role: "user" }, access: member, apiToken: true },
      { ok: true, user: { id: "account", role: "user" }, access: guest, apiToken: true },
      { ok: true, user: { id: "boss", role: "admin" }, access: admin, apiToken: true },
      { ok: true, user: { id: "bot-acct", role: "user" }, access: botAllowed },
    ]) {
      vi.clearAllMocks();
      database({ data: true, error: null });
      m.auth.mockResolvedValue(auth);
      const res = await POST(request());
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: PUBLIC_WEBINAR_CLOSED });
      expect(m.rpc).not.toHaveBeenCalled();
    }
  });

  it("a bot account without public-webinar gets room_forbidden", async () => {
    m.auth.mockResolvedValue({ ok: true, user: { id: "bot-acct", role: "user" }, access: botOther });
    const res = await POST(request());
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "room_forbidden" });
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it("an admin posts as always via browser without asking whether it is live", async () => {
    m.auth.mockResolvedValue({ ok: true, user: { id: "boss", role: "admin" }, access: admin });
    database({ data: false, error: null });
    expect((await POST(request())).status).toBe(200);
    expect(calls()).toEqual(["send_chat_room_message"]);
  });

  it("maps the database guard's public_webinar_closed refusal to 403 with the opening rule", async () => {
    database({ data: true, error: null }, { data: null, error: { message: "public_webinar_closed" } });
    const res = await POST(request());
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: PUBLIC_WEBINAR_CLOSED });
  });

  it("other rooms never ask whether Public Webinar is live", async () => {
    for (const room of ["webinars", "rockwell", "main"]) {
      vi.clearAllMocks();
      database({ data: false, error: null });
      expect((await POST(request({ room }))).status).toBe(200);
      expect(calls()).toEqual(["send_chat_room_message"]);
    }
  });
  it("#620 Studio broadcasts use the same chat_public_webinar_live gate for members and guests", async () => {
    vi.stubEnv("CHAT_STUDIO_MEMBER_ROOMS", "public-webinar");
    try {
      m.auth.mockResolvedValue({ ok: true, user: { id: "guest-acct", role: "user" }, access: guest });
      database({ data: true, error: null });
      expect((await POST(request())).status).toBe(200);
      expect(calls()).toEqual(["chat_public_webinar_live", "send_chat_room_message"]);

      vi.clearAllMocks();
      database({ data: false, error: null });
      const closed = await POST(request());
      expect(closed.status).toBe(403);
      expect(await closed.json()).toEqual({ error: PUBLIC_WEBINAR_CLOSED });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
