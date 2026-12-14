import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";

const mocks = vi.hoisted(() => ({
  publish: vi.fn(async () => undefined),
  createAdmin: vi.fn<() => SupabaseClient | null>(() => null),
  processPush: vi.fn(async () => ({ processed: 0 })),
}));

vi.mock("@/lib/chatRealtimePublish", () => ({ publishRoomEvent: mocks.publish }));
vi.mock("@/lib/chatAdmin", async (original) => ({
  ...(await original<typeof import("@/lib/chatAdmin")>()),
  createChatAdminClient: mocks.createAdmin,
}));
vi.mock("@/lib/chatPush", async (original) => ({
  ...(await original<typeof import("@/lib/chatPush")>()),
  processChatPushJobs: mocks.processPush,
}));

import { GET as chatPushCron } from "@/app/api/cron/chat-push/route";
import { clearDueClubWebinarChats } from "@/lib/chatClubWebinarClear";
import { stageNoticeStore, syncStageNoticeNow } from "@/lib/chatStageNotifyServer";
import { forgetStageState, type StageVideoApi } from "@/lib/chatStageVideo";
import { forgetStudioLive } from "@/lib/studioServer";

const B1 = "11111111-1111-4111-8111-111111111111";
const B2 = "22222222-2222-4222-8222-222222222222";

function mockDb(
  rpcImpl?: (name: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string; code?: string } | null }>,
) {
  const rpc = vi.fn(rpcImpl ?? (async () => ({ data: 0, error: null })));
  const from = vi.fn(() => {
    const chain = {
      select: vi.fn(() => chain),
      eq: vi.fn(() => chain),
      order: vi.fn(() => chain),
      limit: vi.fn(async () => ({ data: [], error: null })),
      update: vi.fn(() => chain),
      is: vi.fn(() => chain),
      lt: vi.fn(async () => ({ error: null })),
    };
    return chain;
  });
  return { db: { rpc, from } as unknown as SupabaseClient, rpc, from };
}

beforeEach(() => {
  vi.clearAllMocks();
  forgetStageState();
  forgetStudioLive();
  vi.stubEnv("CRON_SECRET", "cron-secret-test");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  forgetStageState();
  forgetStudioLive();
});

describe("clearDueClubWebinarChats", () => {
  it("calls clear_due_chat_club_webinar_chats and publishes hard-delete signal when rows are deleted", async () => {
    const { db, rpc } = mockDb(async () => ({ data: 5, error: null }));
    expect(await clearDueClubWebinarChats(db)).toBe(5);
    expect(rpc).toHaveBeenCalledWith("clear_due_chat_club_webinar_chats");
    expect(mocks.publish).toHaveBeenCalledTimes(1);
    expect(mocks.publish).toHaveBeenCalledWith("club", { kind: "changed", topics: ["history", "room"] });
  });

  it("does not publish a realtime signal when 0 rows are deleted", async () => {
    const { db, rpc } = mockDb(async () => ({ data: 0, error: null }));
    expect(await clearDueClubWebinarChats(db)).toBe(0);
    expect(rpc).toHaveBeenCalledWith("clear_due_chat_club_webinar_chats");
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it("logs console.error and returns 0 without throwing on RPC error", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { db } = mockDb(async () => ({ data: null, error: { message: "boom" } }));
    expect(await clearDueClubWebinarChats(db)).toBe(0);
    expect(errorSpy).toHaveBeenCalledWith("[chat-club-webinar-clear] sweep rpc failed", "boom");
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it("logs console.error and returns 0 without throwing when RPC rejects", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { db } = mockDb(async () => {
      throw new Error("network down");
    });
    expect(await clearDueClubWebinarChats(db)).toBe(0);
    expect(errorSpy).toHaveBeenCalledWith("[chat-club-webinar-clear] sweep unexpected error", "network down");
    expect(mocks.publish).not.toHaveBeenCalled();
  });
});

describe("stageNoticeStore never clears at close or open", () => {
  it("close('club', ...) does not call any clear RPC", async () => {
    const { db, rpc } = mockDb(async (name) =>
      name === "chat_stage_broadcast_close" ? { data: true, error: null } : { data: 0, error: null },
    );
    const store = stageNoticeStore(db);
    expect(await store.close("club", B1, "Ended", Date.UTC(2026, 11, 28, 15, 0, 0))).toBe(true);
    expect(rpc.mock.calls.map((c) => c[0])).toEqual(["chat_stage_broadcast_close"]);
    expect(mocks.publish.mock.calls).toEqual([["club", { kind: "changed", topics: ["history"] }]]);
  });

  it("open('club', ...) does not query broadcasts or call any clear RPC even when closing stale rows", async () => {
    const { db, rpc, from } = mockDb(async (name) =>
      name === "chat_stage_broadcast_open" ? { data: { posted: true, closed: 1 }, error: null } : { data: 0, error: null },
    );
    const store = stageNoticeStore(db);
    expect(await store.open(B2, "club", "Live", Date.UTC(2026, 11, 28, 16, 0, 0), "Ended")).toBe(true);
    expect(from).not.toHaveBeenCalled();
    expect(rpc.mock.calls.map((c) => c[0])).toEqual(["chat_stage_broadcast_open"]);
    expect(mocks.publish.mock.calls).toEqual([["club", { kind: "changed", topics: ["history"] }]]);
  });
});

describe("syncStageNoticeNow deferred sweep for club", () => {
  it("runs clear_due_chat_club_webinar_chats after a club status look and publishes when rows are cleared", async () => {
    const { db, rpc } = mockDb(async (name) =>
      name === "clear_due_chat_club_webinar_chats" ? { data: 3, error: null } : { data: null, error: null },
    );
    mocks.createAdmin.mockReturnValue(db);
    const api = { ingresses: vi.fn(async () => []) } as unknown as StageVideoApi;

    expect(await syncStageNoticeNow("club", api, null, { origin: "https://chat.example.test" })).toBe("none");
    expect(rpc).toHaveBeenCalledWith("clear_due_chat_club_webinar_chats");
    expect(mocks.publish).toHaveBeenCalledWith("club", { kind: "changed", topics: ["history", "room"] });
  });

  it("never breaks syncStageNoticeNow if the club sweep fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { db } = mockDb(async (name) =>
      name === "clear_due_chat_club_webinar_chats" ? { data: null, error: { message: "sweep err" } } : { data: null, error: null },
    );
    mocks.createAdmin.mockReturnValue(db);
    const api = { ingresses: vi.fn(async () => []) } as unknown as StageVideoApi;

    expect(await syncStageNoticeNow("club", api, null, { origin: "https://chat.example.test" })).toBe("none");
    expect(errorSpy).toHaveBeenCalledWith("[chat-club-webinar-clear] sweep rpc failed", "sweep err");
  });

  it("does not run club sweep for non-club rooms", async () => {
    const { db, rpc } = mockDb(async () => ({ data: 0, error: null }));
    mocks.createAdmin.mockReturnValue(db);
    const api = { ingresses: vi.fn(async () => []) } as unknown as StageVideoApi;

    expect(await syncStageNoticeNow("main", api, null, { origin: "https://chat.example.test" })).toBe("none");
    expect(rpc).not.toHaveBeenCalledWith("clear_due_chat_club_webinar_chats");
  });
});

describe("GET /api/cron/chat-push deferred club webinar sweep", () => {
  it("refuses missing or wrong CRON_SECRET without touching push or webinar clear", async () => {
    const { db, rpc } = mockDb();
    mocks.createAdmin.mockReturnValue(db);
    for (const auth of ["", "Bearer wrong"]) {
      const res = await chatPushCron(
        new NextRequest("https://example.test/api/cron/chat-push", { headers: auth ? { authorization: auth } : {} }),
      );
      expect(res.status).toBe(401);
    }
    expect(mocks.processPush).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("runs push delivery and deferred club webinar sweep, publishing when rows are cleared", async () => {
    const { db, rpc } = mockDb(async () => ({ data: 2, error: null }));
    mocks.createAdmin.mockReturnValue(db);
    mocks.processPush.mockResolvedValue({ processed: 4 });

    const res = await chatPushCron(
      new NextRequest("https://example.test/api/cron/chat-push", {
        headers: { authorization: "Bearer cron-secret-test" },
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ processed: 4 });
    expect(rpc).toHaveBeenCalledWith("clear_due_chat_club_webinar_chats");
    expect(mocks.publish).toHaveBeenCalledWith("club", { kind: "changed", topics: ["history", "room"] });
  });

  it("still succeeds for push cron if club webinar sweep fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { db } = mockDb(async () => ({ data: null, error: { message: "clear failed" } }));
    mocks.createAdmin.mockReturnValue(db);
    mocks.processPush.mockResolvedValue({ processed: 1 });

    const res = await chatPushCron(
      new NextRequest("https://example.test/api/cron/chat-push", {
        headers: { authorization: "Bearer cron-secret-test" },
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ processed: 1 });
    expect(errorSpy).toHaveBeenCalledWith("[chat-club-webinar-clear] sweep rpc failed", "clear failed");
  });

  it("still runs deferred club webinar sweep even if push delivery throws", async () => {
    const { db, rpc } = mockDb(async () => ({ data: 1, error: null }));
    mocks.createAdmin.mockReturnValue(db);
    mocks.processPush.mockRejectedValue(new Error("push_down"));

    const res = await chatPushCron(
      new NextRequest("https://example.test/api/cron/chat-push", {
        headers: { authorization: "Bearer cron-secret-test" },
      }),
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "push_unavailable" });
    expect(rpc).toHaveBeenCalledWith("clear_due_chat_club_webinar_chats");
    expect(mocks.publish).toHaveBeenCalledWith("club", { kind: "changed", topics: ["history", "room"] });
  });
});
