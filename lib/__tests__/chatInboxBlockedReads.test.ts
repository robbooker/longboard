import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const mock = vi.hoisted(() => ({ admin: vi.fn(), member: vi.fn() }));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: mock.admin }));
vi.mock("@/lib/chatMembers", async (original) => ({
  ...(await original<typeof import("@/lib/chatMembers")>()),
  findChatMember: mock.member,
}));
vi.mock("@/lib/chatMembershipProjection", () => ({ withMessageMemberships: async (_db: unknown, rows: unknown[]) => rows }));
vi.mock("@/lib/chatAttachmentMedia", () => ({
  messageAttachmentMedia: async () => new Map(),
  applyAttachmentMedia: (rows: unknown[]) => rows,
}));
import { readInbox } from "@/lib/chatReads/inbox";
import type { ChatAuthResult } from "@/lib/chatAuth";

const alice = "00000000-0000-4000-8000-00000000000a";
const bob = "00000000-0000-4000-8000-00000000000b";
const conversation = "00000000-0000-4000-8000-0000000000c1";
const message = "00000000-0000-4000-8000-0000000000d1";
const row = { id: message, seq: 7, sender_id: bob, client_id: null, body: "Private", created_at: "2026-12-21", edited_at: null, deleted_at: null, revision: 1, attachment_ids: [] };
const auth = { ok: true, access: { longboard: true, boardroom: true, shortscout: false, admin: false }, user: { id: "account-a", email: "test@example.invalid", role: "user" } } as unknown as ChatAuthResult;

type State = { status: string; blocks: Array<{ blocker_id: string }>; blocksError?: boolean };
let messageReads = 0;
let blockFilter = "";
/** A stand-in database: every query on a table answers with that table's rows. */
function database(state: State) {
  return {
    from(table: string) {
      const answer = () => {
        if (table === "longboard_chat_conversations")
          return { data: { id: conversation, requester_id: alice, recipient_id: bob, status: state.status }, error: null };
        if (table === "longboard_chat_blocks")
          return state.blocksError ? { data: null, error: { message: "down" } } : { data: state.blocks, error: null };
        messageReads++;
        return { data: [row], error: null };
      };
      const query: Record<string, unknown> = {};
      for (const method of ["select", "eq", "in", "lt", "gt", "order", "limit"]) query[method] = () => query;
      query.or = (filter: string) => {
        if (table === "longboard_chat_blocks") blockFilter = filter;
        return query;
      };
      query.maybeSingle = async () => {
        const result = answer();
        return { ...result, data: Array.isArray(result.data) ? (result.data[0] ?? null) : result.data };
      };
      query.then = (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
        Promise.resolve(answer()).then(resolve, reject);
      return query;
    },
  };
}
const read = (query: string, as = alice) => {
  mock.member.mockResolvedValue({ id: as });
  return readInbox(new NextRequest(`https://longboard.test/api/chat/inbox?conversation=${conversation}${query}`), auth);
};
/** Every way a member's chat reads one conversation's messages. */
const reads = [
  ["newest page", ""],
  ["earlier messages", "&before=7"],
  ["refresh by id", `&ids=${message}`],
  ["newer messages", "&after=6"],
  ["around a message", `&around=${message}`],
] as const;

beforeEach(() => {
  vi.clearAllMocks();
  messageReads = 0;
  blockFilter = "";
});

describe("DM message reads of a blocked or declined conversation", () => {
  it.each(reads)("refuses the %s read to the member who was blocked", async (_name, query) => {
    mock.admin.mockReturnValue(database({ status: "accepted", blocks: [{ blocker_id: bob }] }));
    const response = await read(query);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "conversation_not_found" });
    expect(messageReads).toBe(0);
  });
  it.each(reads)("refuses the %s read to the member who blocked", async (_name, query) => {
    mock.admin.mockReturnValue(database({ status: "accepted", blocks: [{ blocker_id: bob }] }));
    const response = await read(query, bob);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "conversation_not_found" });
    expect(messageReads).toBe(0);
    // Both directions of a block, between these two members only.
    expect(blockFilter).toBe(
      `and(blocker_id.eq.${bob},blocked_id.eq.${alice}),and(blocker_id.eq.${alice},blocked_id.eq.${bob})`,
    );
  });
  it.each(reads)("refuses the %s read of a declined request", async (_name, query) => {
    mock.admin.mockReturnValue(database({ status: "declined", blocks: [] }));
    const response = await read(query);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "conversation_not_found" });
    expect(messageReads).toBe(0);
  });
  it.each(reads)("does not hand out messages on the %s read when the block check fails", async (_name, query) => {
    mock.admin.mockReturnValue(database({ status: "accepted", blocks: [], blocksError: true }));
    const response = await read(query);
    expect(response.status).toBe(503);
    expect(messageReads).toBe(0);
  });
  it.each(["accepted", "pending"])("still answers every read of an unblocked %s conversation", async (status) => {
    mock.admin.mockReturnValue(database({ status, blocks: [] }));
    for (const [, query] of reads) {
      const response = await read(query);
      expect(response.status).toBe(200);
      expect((await response.json()).messages.map((m: { id: string }) => m.id)).toContain(message);
    }
  });
});
