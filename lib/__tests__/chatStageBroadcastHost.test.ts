// Go Live alert host: how the account that started a broadcast in the Studio is put on record
// (lib/chatStageNotifyServer.ts). The read side is lib/__tests__/chatGoLiveAlerts.test.ts.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

const mocks = vi.hoisted(() => ({ publish: vi.fn(async () => undefined) }));
vi.mock("@/lib/chatRealtimePublish", () => ({ publishRoomEvent: mocks.publish }));

import { recordStageBroadcastHost, stageNoticeStore } from "@/lib/chatStageNotifyServer";

const NOTICE = "11111111-1111-4111-8111-111111111111";
const ROB = "77a2d10f-0000-4000-8000-0000000000aa";
type Answer = { data: unknown; error: { message: string; code?: string } | null };

function mockDb(updated: Answer | (() => never), opened: Answer = { data: { posted: true, closed: 0 }, error: null }) {
  const order: string[] = [];
  const calls: Array<[string, ...unknown[]]> = [];
  const chain = {
    update: (...args: unknown[]) => (order.push("update"), calls.push(["update", ...args]), chain),
    eq: (...args: unknown[]) => (calls.push(["eq", ...args]), chain),
    is: (...args: unknown[]) => (calls.push(["is", ...args]), chain),
    select: async (...args: unknown[]) => {
      calls.push(["select", ...args]);
      return typeof updated === "function" ? updated() : updated;
    },
  };
  const from = vi.fn((table: string) => (calls.push(["from", table]), chain));
  const rpc = vi.fn(async (name: string) => (order.push(name), opened));
  mocks.publish.mockImplementation(async () => void order.push("publish"));
  return { db: { from, rpc } as unknown as SupabaseClient, calls, from, order };
}

beforeEach(() => vi.clearAllMocks());

describe("recordStageBroadcastHost", () => {
  it("writes the host once: only on the open broadcast, and only when none is on record", async () => {
    const { db, calls } = mockDb({ data: [{ notice_id: NOTICE }], error: null });
    expect(await recordStageBroadcastHost(db, NOTICE, ROB)).toBe(true);
    expect(calls).toEqual([
      ["from", "chat_stage_broadcasts"],
      ["update", { host_user_id: ROB }],
      ["eq", "notice_id", NOTICE],
      ["is", "ended_at", null],
      ["is", "host_user_id", null],
      ["select", "notice_id"],
    ]);
  });

  it("is false, and never throws, when nothing was written", async () => {
    // A host is already on record, or the broadcast is over: no row matches.
    expect(await recordStageBroadcastHost(mockDb({ data: [], error: null }).db, NOTICE, ROB)).toBe(false);
    // The app shipped before the column exists.
    expect(await recordStageBroadcastHost(mockDb({ data: null, error: { message: "no column", code: "42703" } }).db, NOTICE, ROB)).toBe(false);
    expect(await recordStageBroadcastHost(mockDb(() => { throw new Error("boom"); }).db, NOTICE, ROB)).toBe(false);
  });
});

describe("stageNoticeStore.open and the host", () => {
  const open = (store: ReturnType<typeof stageNoticeStore>) => store.open(NOTICE, "club", "Live", Date.UTC(2026, 11, 28, 16, 0, 0), "Ended");

  it("records the host on the broadcast it announces before the room is told", async () => {
    const { db, order } = mockDb({ data: [{ notice_id: NOTICE }], error: null });
    expect(await open(stageNoticeStore(db, ROB, ROB))).toBe(true);
    expect(order).toEqual(["chat_stage_broadcast_open", "update", "publish"]);
  });

  it("still announces when the host cannot be recorded", async () => {
    const { db } = mockDb({ data: null, error: { message: "no column", code: "42703" } });
    expect(await open(stageNoticeStore(db, ROB, ROB))).toBe(true);
    expect(mocks.publish).toHaveBeenCalledTimes(1);
  });

  it("records nobody without a host: an admin whose player reported the broadcast (actor) is not its host", async () => {
    const { db, from } = mockDb({ data: [], error: null });
    expect(await open(stageNoticeStore(db, ROB))).toBe(true);
    expect(await open(stageNoticeStore(db))).toBe(true);
    expect(from).not.toHaveBeenCalled();
  });

  it("records nobody when this call did not announce the broadcast (another server did)", async () => {
    const { db, from } = mockDb({ data: [], error: null }, { data: { posted: false }, error: null });
    expect(await open(stageNoticeStore(db, ROB, ROB))).toBe(false);
    expect(from).not.toHaveBeenCalled();
  });
});
