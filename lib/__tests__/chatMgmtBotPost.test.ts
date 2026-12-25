// lib/chatMgmtBotPost.ts: the one way the server posts in the private Mgmt room, always as Booker
// Bot and only when the bot is listed for the room.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ bot: vi.fn(), publish: vi.fn(async () => {}), push: vi.fn(async () => {}) }));
vi.mock("@/lib/chatBotDm", () => ({ findBookerBotMemberId: mocks.bot }));
vi.mock("@/lib/chatRealtimePublish", () => ({ publishRoomEvent: mocks.publish }));
vi.mock("@/lib/chatPush", () => ({ processChatPushJobs: mocks.push }));
import { postMgmtRoomAsBot } from "@/lib/chatMgmtBotPost";

const BOT_ACCOUNT = "00000000-0000-4000-8000-0000000000b0";
const CLIENT = "00000000-0000-4000-8000-00000000c11e";

function fakeDb(over: { account?: string | null; listed?: unknown; listedError?: boolean; send?: unknown; sendError?: boolean } = {}) {
  const rpc = vi.fn(async (name: string, _args: Record<string, unknown>) => {
    if (name === "chat_account_has_room") return over.listedError ? { data: null, error: { message: "x" } } : { data: "listed" in over ? over.listed : true, error: null };
    if (name === "send_chat_room_message") return over.sendError ? { data: null, error: { message: "x" } } : { data: over.send ?? { status: "sent", message: { id: "m1", body: "hi", memberships: ["lb"] } }, error: null };
    return { data: null, error: { message: "unexpected" } };
  });
  const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => ({ data: over.account === null ? null : { user_id: over.account ?? BOT_ACCOUNT }, error: null }) };
  return { db: { rpc, from: vi.fn(() => chain) } as never, rpc };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.bot.mockResolvedValue("bot-member");
});

describe("posting in the Mgmt room as Booker Bot", () => {
  it("posts as the bot's own account, to mgmt only, then nudges the room and the phones", async () => {
    const { db, rpc } = fakeDb();
    expect(await postMgmtRoomAsBot(db, { body: "Watchdog:\n\nHello.", clientId: CLIENT })).toEqual({ status: "posted", messageId: "m1" });
    expect(rpc).toHaveBeenNthCalledWith(1, "chat_account_has_room", { p_account: BOT_ACCOUNT, p_room: "mgmt" });
    expect(rpc).toHaveBeenNthCalledWith(2, "send_chat_room_message", { p_user: BOT_ACCOUNT, p_room: "mgmt", p_body: "Watchdog:\n\nHello.", p_reply: null, p_files: [], p_client: CLIENT });
    expect(mocks.publish).toHaveBeenCalledWith("mgmt", { kind: "message", eventType: "INSERT", row: { id: "m1", body: "hi" } });
    expect(mocks.push).toHaveBeenCalledTimes(1);
  });
  it("posts nothing when Booker Bot is missing or is not listed for the room", async () => {
    mocks.bot.mockResolvedValueOnce(null);
    const none = fakeDb();
    expect(await postMgmtRoomAsBot(none.db, { body: "x", clientId: CLIENT })).toEqual({ status: "failed", reason: "bot_not_found" });
    expect(none.rpc).not.toHaveBeenCalled();
    for (const [over, reason] of [[{ account: null }, "bot_not_found"], [{ listed: false }, "bot_not_listed"], [{ listed: null }, "bot_not_listed"], [{ listedError: true }, "room_check_failed"]] as const) {
      const { db, rpc } = fakeDb(over);
      expect(await postMgmtRoomAsBot(db, { body: "x", clientId: CLIENT })).toEqual({ status: "failed", reason });
      expect(rpc.mock.calls.some(([name]) => name === "send_chat_room_message")).toBe(false);
    }
    expect(mocks.publish).not.toHaveBeenCalled();
  });
  it("reports a repeat of the same named post as a duplicate, and a refused send as failed", async () => {
    expect(await postMgmtRoomAsBot(fakeDb({ send: { status: "duplicate", message: { id: "m1" } } }).db, { body: "x", clientId: CLIENT })).toEqual({ status: "duplicate", messageId: "m1" });
    expect(await postMgmtRoomAsBot(fakeDb({ sendError: true }).db, { body: "x", clientId: CLIENT })).toEqual({ status: "failed", reason: "send_failed" });
    expect(await postMgmtRoomAsBot(fakeDb({ send: { status: "paused" } }).db, { body: "x", clientId: CLIENT })).toEqual({ status: "failed", reason: "not_posted", detail: "paused" });
    expect(mocks.publish).not.toHaveBeenCalled();
  });
});
