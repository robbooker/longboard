// #562 Booker Stock Club: a member changes their own post while a webinar is live; an admin can
// remove a person's post there (the stock-pick cards stay with the database guard).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const mock = vi.hoisted(() => ({ auth: vi.fn(), rpc: vi.fn(), target: vi.fn(), asked: vi.fn() }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: mock.auth }));
vi.mock("@/lib/chatAdmin", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/chatAdmin")>()),
  createChatAdminClient: () => ({
    rpc: mock.rpc,
    // The one read: is the post an admin wants to remove a person's post in the club?
    from: (table: string) => ({
      select: (columns: string) => ({
        eq: (a: string, id: string) => ({
          eq: (b: string, room: string) => ({
            maybeSingle: async () => (mock.asked(table, columns, a, id, b, room), mock.target()),
          }),
        }),
      }),
    }),
  }),
}));
import { POST } from "@/app/api/chat/message/route";
import { CLUB_CHAT_CLOSED } from "@/lib/chatClubLive";

const id = "00000000-0000-4000-8000-000000000099";
const member = { longboard: true, boardroom: true, shortscout: false, admin: false };
const request = (overrides = {}) =>
  new NextRequest("https://www.longboardai.com/api/chat/message", {
    method: "POST",
    headers: { origin: "https://www.longboardai.com", host: "www.longboardai.com", "Content-Type": "application/json" },
    body: JSON.stringify({ action: "edit", room: "club", messageId: id, body: "Updated", expectedBody: "Original", ...overrides }),
  });
const database = (live: unknown, change: unknown = { data: { id, body: "Updated" }, error: null }) =>
  mock.rpc.mockImplementation(async (name: string) => (name === "chat_club_live" ? live : change));
const calls = () => mock.rpc.mock.calls.map((call) => call[0]);

beforeEach(() => {
  vi.clearAllMocks();
  mock.auth.mockResolvedValue({ ok: true, user: { id: "account", role: "user" }, access: member });
  database({ data: true, error: null });
  mock.target.mockReturnValue({ data: { guest_id: "someone", bot_slug: null }, error: null });
});

describe("changing a post in the club", () => {
  it("a member edits their own post while a webinar is live, never as a moderator", async () => {
    expect((await POST(request())).status).toBe(200);
    expect(calls()).toEqual(["chat_club_live", "change_chat_message"]);
    expect(mock.rpc).toHaveBeenLastCalledWith("change_chat_message", expect.objectContaining({ p_actor: "account", p_room: "club", p_admin: false }));
  });
  it("is refused with the opening rule when no webinar is live", async () => {
    database({ data: false, error: null });
    const response = await POST(request({ action: "delete" }));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: CLUB_CHAT_CLOSED });
    expect(calls()).toEqual(["chat_club_live"]);
  });
  it("an API token is refused without asking the database", async () => {
    mock.auth.mockResolvedValue({ ok: true, user: { id: "account", role: "user" }, access: member, apiToken: true });
    const response = await POST(request());
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "Booker Stock Club is a read-only channel." });
    expect(mock.rpc).not.toHaveBeenCalled();
  });
  it("an admin removes a person's post there as a moderator, with no live check", async () => {
    mock.auth.mockResolvedValue({ ok: true, user: { id: "boss", role: "admin" }, access: { ...member, admin: true } });
    expect((await POST(request({ action: "delete" }))).status).toBe(200);
    expect(calls()).toEqual(["change_chat_message"]);
    expect(mock.asked).toHaveBeenCalledWith("longboard_chat_messages", "guest_id,bot_slug", "id", id, "room_slug", "club");
    expect(mock.rpc).toHaveBeenLastCalledWith("change_chat_message", expect.objectContaining({ p_actor: "boss", p_room: "club", p_action: "delete", p_admin: true }));
  });
  it.each([
    ["a stock-pick card", { data: { guest_id: null, bot_slug: "club" }, error: null }],
    ["Longboard Bot's notice", { data: { guest_id: null, bot_slug: "longboard" }, error: null }],
    ["a post that is not in the club", { data: null, error: null }],
    ["a failed read", { data: null, error: { message: "boom" } }],
  ])("an admin is never a moderator over %s", async (_what, target) => {
    mock.auth.mockResolvedValue({ ok: true, user: { id: "boss", role: "admin" }, access: { ...member, admin: true } });
    mock.target.mockReturnValue(target);
    await POST(request({ action: "delete" }));
    expect(mock.rpc).toHaveBeenLastCalledWith("change_chat_message", expect.objectContaining({ p_room: "club", p_admin: false }));
  });
  it("a member's own change never looks the post up", async () => {
    await POST(request());
    expect(mock.asked).not.toHaveBeenCalled();
  });
});
