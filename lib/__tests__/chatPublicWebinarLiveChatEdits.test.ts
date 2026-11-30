// #568 Public Webinar: non-admins edit, attach files, and create polls only while a webinar is live,
// while keeping #549's guest restrictions intact; deleting one's own post is always allowed.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";

const mock = vi.hoisted(() => ({ auth: vi.fn(), rpc: vi.fn(), member: vi.fn(), roomOpen: vi.fn(), after: vi.fn(), publish: vi.fn() }));
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), after: mock.after }));
vi.mock("@/lib/chatRealtimePublish", () => ({ publishRoomEventAfterResponse: mock.publish }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: mock.auth }));
vi.mock("@/lib/chatAdmin", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/chatAdmin")>()),
  readPublicRoomState: async () => ({ isOpen: mock.roomOpen() }),
  createChatAdminClient: () => ({ rpc: mock.rpc }),
}));
vi.mock("@/lib/chatMembers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/chatMembers")>()),
  findChatMember: () => mock.member(),
}));

import { POST as messagePost } from "@/app/api/chat/message/route";
import { POST as pollsPost } from "@/app/api/chat/polls/route";
import { attachmentAccess } from "@/lib/chatAttachments";
import { PUBLIC_WEBINAR_CLOSED } from "@/lib/chatPublicWebinarLive";
import type { ChatEntitlements } from "@/lib/chatAccess";

const id = "00000000-0000-4000-8000-000000000099";
const none: ChatEntitlements = { longboard: false, shortscout: false, admin: false };
const member: ChatEntitlements = { longboard: true, boardroom: true, shortscout: false, admin: false };
const guest: ChatEntitlements = { ...none, member: ["public-webinar"] };
const admin: ChatEntitlements = { ...member, admin: true };
const botAllowed: ChatEntitlements = { ...none, botRooms: ["public-webinar"] };

const messageReq = (overrides = {}) =>
  new NextRequest("https://www.longboardai.com/api/chat/message", {
    method: "POST",
    headers: { origin: "https://www.longboardai.com", host: "www.longboardai.com", "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "edit",
      room: "public-webinar",
      messageId: id,
      body: "Updated",
      expectedBody: "Original",
      ...overrides,
    }),
  });

const pollReq = (overrides = {}) =>
  new NextRequest("https://www.longboardai.com/api/chat/polls", {
    method: "POST",
    headers: { origin: "https://www.longboardai.com", host: "www.longboardai.com", "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "create",
      room: "public-webinar",
      question: "Which ticker?",
      options: ["AAPL", "MSFT"],
      ...overrides,
    }),
  });

const database = (
  live: unknown,
  change: unknown = { data: { id, body: "Updated" }, error: null },
  pollCreate: unknown = { data: { status: "sent", message: { id, body: "Poll" } }, error: null },
) =>
  mock.rpc.mockImplementation(async (name: string) => {
    if (name === "chat_public_webinar_live") return live;
    if (name === "create_chat_poll") return pollCreate;
    if (name === "read_chat_polls") return { data: [], error: null };
    return change;
  });
const calls = () => mock.rpc.mock.calls.map((call) => call[0]);

beforeEach(() => {
  vi.clearAllMocks();
  mock.auth.mockResolvedValue({ ok: true, user: { id: "account", role: "user" }, access: member });
  mock.member.mockResolvedValue({ id: "member-1", display_name: "Sample Member" });
  mock.roomOpen.mockReturnValue(true);
  database({ data: true, error: null });
});

describe("editing and deleting posts in Public Webinar", () => {
  it("member and guest edit their own post while live, never as moderator", async () => {
    for (const access of [member, guest]) {
      vi.clearAllMocks();
      database({ data: true, error: null });
      mock.auth.mockResolvedValue({ ok: true, user: { id: "account", role: "user" }, access });
      expect((await messagePost(messageReq())).status).toBe(200);
      expect(calls()).toEqual(["chat_public_webinar_live", "change_chat_message"]);
      expect(mock.rpc).toHaveBeenLastCalledWith(
        "change_chat_message",
        expect.objectContaining({ p_actor: "account", p_room: "public-webinar", p_action: "edit", p_admin: false }),
      );
    }
  });

  it("refuses edits with 403 when closed or when the live read fails", async () => {
    for (const live of [
      { data: false, error: null },
      { data: null, error: { message: "boom" } },
    ]) {
      for (const access of [member, guest]) {
        vi.clearAllMocks();
        database(live);
        mock.auth.mockResolvedValue({ ok: true, user: { id: "account", role: "user" }, access });
        const res = await messagePost(messageReq());
        expect(res.status).toBe(403);
        expect(await res.json()).toEqual({ error: PUBLIC_WEBINAR_CLOSED });
        expect(calls()).toEqual(["chat_public_webinar_live"]);
      }
    }
  });

  it("allows deleting one's own post even after the webinar ends (without requiring live)", async () => {
    for (const access of [member, guest]) {
      vi.clearAllMocks();
      database({ data: false, error: null }, { data: { deletedId: id, message: { id, deleted_at: "2026-12-01T00:00:00Z" } }, error: null });
      mock.auth.mockResolvedValue({ ok: true, user: { id: "account", role: "user" }, access });
      const res = await messagePost(messageReq({ action: "delete" }));
      expect(res.status).toBe(200);
      expect(calls()).toEqual(["change_chat_message"]);
      expect(mock.rpc).toHaveBeenLastCalledWith(
        "change_chat_message",
        expect.objectContaining({ p_actor: "account", p_room: "public-webinar", p_action: "delete", p_admin: false }),
      );
    }
  });

  it("refuses API tokens and bot accounts without asking the database", async () => {
    for (const auth of [
      { ok: true, user: { id: "account", role: "user" }, access: member, apiToken: true },
      { ok: true, user: { id: "account", role: "user" }, access: guest, apiToken: true },
      { ok: true, user: { id: "bot-acct", role: "user" }, access: botAllowed },
    ]) {
      for (const action of ["edit", "delete"]) {
        vi.clearAllMocks();
        database({ data: true, error: null });
        mock.auth.mockResolvedValue(auth);
        const res = await messagePost(messageReq({ action }));
        expect(res.status).toBe(403);
        expect(await res.json()).toEqual({ error: PUBLIC_WEBINAR_CLOSED });
        expect(mock.rpc).not.toHaveBeenCalled();
      }
    }
  });

  it("an admin edits and moderates without a live check", async () => {
    mock.auth.mockResolvedValue({ ok: true, user: { id: "boss", role: "admin" }, access: admin });
    database({ data: false, error: null }, { data: { deletedId: id, message: null }, error: null });
    expect((await messagePost(messageReq({ action: "delete" }))).status).toBe(200);
    expect(calls()).toEqual(["change_chat_message"]);
    expect(mock.rpc).toHaveBeenLastCalledWith(
      "change_chat_message",
      expect.objectContaining({ p_actor: "boss", p_room: "public-webinar", p_action: "delete", p_admin: true }),
    );
  });

  it("maps public_webinar_closed from change_chat_message to 403", async () => {
    database({ data: true, error: null }, { data: null, error: { message: "public_webinar_closed" } });
    const res = await messagePost(messageReq());
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: PUBLIC_WEBINAR_CLOSED });
  });
});

describe("files and polls in Public Webinar follow live state without changing #549 guest rules", () => {
  it("real members can attach files while live and are refused when closed; guests stay blocked by #549", async () => {
    const db = { rpc: mock.rpc } as unknown as SupabaseClient;
    const memberAuth = {
      ok: true as const,
      user: { id: "account", email: "member@example.test", role: "user" as const },
      access: member,
      serverSession: true,
    };
    const guestAuth = {
      ok: true as const,
      user: { id: "guest-acct", email: "guest@example.test", role: "user" as const },
      access: guest,
      serverSession: true,
    };

    database({ data: true, error: null });
    await expect(attachmentAccess(db, memberAuth, { room_slug: "public-webinar" }, true)).resolves.toEqual({
      id: "member-1",
      display_name: "Sample Member",
    });

    database({ data: false, error: null });
    await expect(attachmentAccess(db, memberAuth, { room_slug: "public-webinar" }, true)).rejects.toMatchObject({
      status: 403,
      message: PUBLIC_WEBINAR_CLOSED,
    });

    database({ data: true, error: null });
    await expect(attachmentAccess(db, guestAuth, { room_slug: "public-webinar" }, true)).rejects.toMatchObject({
      status: 403,
      message: "File uploads aren't available on a webinar-only sign-in.",
    });
  });

  it("real members create polls while live and are refused when closed; guests stay blocked by #549", async () => {
    expect((await pollsPost(pollReq())).status).toBe(200);
    expect(calls()).toEqual(["chat_public_webinar_live", "create_chat_poll", "read_chat_polls"]);

    vi.clearAllMocks();
    database({ data: false, error: null });
    const closed = await pollsPost(pollReq());
    expect(closed.status).toBe(403);
    expect(await closed.json()).toEqual({ error: "public_webinar_closed", message: PUBLIC_WEBINAR_CLOSED });

    vi.clearAllMocks();
    database({ data: true, error: null });
    mock.auth.mockResolvedValue({ ok: true, user: { id: "guest-acct", role: "user" }, access: guest });
    const guestPoll = await pollsPost(pollReq());
    expect(guestPoll.status).toBe(403);
    expect((await guestPoll.json()).error).toBe("polls_not_allowed");
  });
});
