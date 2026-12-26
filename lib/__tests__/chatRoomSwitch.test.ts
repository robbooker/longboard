// SWITCH-FAST: a room switch is answered in one request. These tests make up many rooms and require
// that the one answer (/api/chat/opening?page=1) is, every time, exactly the two answers the
// browser used to fetch in a row (/api/chat/opening, then /api/chat/history?around=), and that the
// kill switch brings the old answer back.
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";

type Row = Record<string, unknown> & { id: string; unread_seq: number };
type Tables = { reads: { through_seq: number } | null; messages: Row[]; reactions: Array<Record<string, unknown>> };
const state = vi.hoisted(() => ({ db: null as unknown, queries: [] as string[], countsFail: false }));
const member = vi.hoisted(() => ({ find: null as unknown as () => Promise<{ id: string; display_name: string; accepts_requests: boolean } | null> }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: () => state.db }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: async () => auth }));
vi.mock("@/lib/chatMembers", async (original) => ({
  ...(await original<typeof import("@/lib/chatMembers")>()),
  findChatMember: () => member.find(),
}));
// The same for both ways of asking; what they add is not what is compared here.
vi.mock("@/lib/chatMembershipProjection", () => ({
  withMessageMemberships: async (_db: unknown, rows: unknown[]) => rows.map((row) => ({ ...(row as object), memberships: [] })),
}));
vi.mock("@/lib/chatAttachmentMedia", () => ({
  messageAttachmentMedia: async () => new Map(),
  applyAttachmentMedia: (rows: unknown[]) => rows,
}));
vi.mock("@/lib/chatGainersAlertNews", () => ({ withGainersAlertNews: async (_db: unknown, _room: string, rows: unknown[]) => rows }));

import { GET as openingRoute } from "@/app/api/chat/opening/route";
import { readCounts } from "@/lib/chatReads/counts";
import { readHistory } from "@/lib/chatReads/history";
import { readRoomOpening } from "@/lib/chatRoomOpening";
import { openingPageQuery, openingWithPage } from "@/lib/chatRoomSwitch";
import { REPLY_COUNT_BATCH_SIZE, replyCountIds } from "@/lib/chatReplyCounts";
import type { ChatAuthResult } from "@/lib/chatAuth";

const uuid = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ME = uuid(900001),
  ACCOUNT = "account";
member.find = async () => ({ id: ME, display_name: "Me", accepts_requests: true });
const auth = { ok: true, user: { id: ACCOUNT, email: "me@example.test", role: "user" }, access: { longboard: true, boardroom: false, shortscout: false, admin: false }, serverSession: false } as unknown as ChatAuthResult;

/** A stand-in for the database client: it really filters, orders and limits the rows. */
function fakeDb(tables: Tables) {
  const from = (table: string) => {
    let rows: Array<Record<string, unknown>> =
      table === "chat_room_reads" ? (tables.reads ? [tables.reads] : []) : table === "longboard_chat_reactions" ? tables.reactions : tables.messages;
    let single = false,
      columns = "*";
    const number = (row: Record<string, unknown>, column: string) => Number(row[column]);
    const query = {
      select(list: string) {
        columns = list;
        return query;
      },
      eq(column: string, value: unknown) {
        if (table !== "chat_room_reads") rows = rows.filter((row) => row[column] === value);
        return query;
      },
      in(column: string, values: string[]) {
        rows = rows.filter((row) => values.includes(String(row[column])));
        return query;
      },
      is(column: string, value: null) {
        rows = rows.filter((row) => (row[column] ?? null) === value);
        return query;
      },
      or(filter: string) {
        const mine = /^member_id\.is\.null,member_id\.neq\.(.+)$/.exec(filter)?.[1];
        if (!mine) throw Error(`unexpected or(): ${filter}`);
        rows = rows.filter((row) => row.member_id === null || row.member_id !== mine);
        return query;
      },
      gt: (column: string, value: unknown) => ((rows = rows.filter((row) => number(row, column) > Number(value))), query),
      lt: (column: string, value: unknown) => ((rows = rows.filter((row) => number(row, column) < Number(value))), query),
      gte: (column: string, value: unknown) => ((rows = rows.filter((row) => number(row, column) >= Number(value))), query),
      lte: (column: string, value: unknown) => ((rows = rows.filter((row) => number(row, column) <= Number(value))), query),
      order(column: string, { ascending }: { ascending: boolean }) {
        rows = [...rows].sort((a, b) => (number(a, column) - number(b, column)) * (ascending ? 1 : -1));
        return query;
      },
      limit(count: number) {
        rows = rows.slice(0, count);
        return query;
      },
      maybeSingle() {
        single = true;
        return query;
      },
      then(resolve: (value: unknown) => void, reject: (error: unknown) => void) {
        state.queries.push(table);
        const picked = rows.map((row) => (columns === "*" ? { ...row } : Object.fromEntries(columns.split(",").map((name) => [name.trim(), row[name.trim()] ?? null]))));
        return Promise.resolve({ data: single ? (picked[0] ?? null) : picked, error: null }).then(resolve, reject);
      },
    };
    return query;
  };
  // chat_thread_summaries: per message asked for (in this room, not removed), its replies.
  const rpc = async (name: string, args: { p_room: string; p_ids: string[] }) => {
    state.queries.push(`rpc:${name}`);
    if (state.countsFail) return { data: null, error: { code: "XX000", message: "down" } };
    const data = args.p_ids
      .map((id) => tables.messages.find((m) => m.id === id && m.room_slug === args.p_room && !m.removed))
      .filter((m): m is Row => !!m)
      .map((m) => {
        const replies = tables.messages.filter((r) => r.reply_to_id === m.id && !r.removed && r.room_slug === args.p_room).sort((a, b) => b.unread_seq - a.unread_seq);
        return { message_id: m.id, reply_count: replies.length, last_reply_at: replies[0]?.created_at ?? null, repliers: replies.map((r) => ({ name: r.author_label, member: r.member_id, guest: r.guest_id })) };
      });
    return { data, error: null };
  };
  return { from, rpc } as unknown as SupabaseClient;
}

/** A small seeded generator, so a failing room can be made again from its number. */
function random(seed: number) {
  let s = seed >>> 0 || 1;
  const next = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  return { next, int: (n: number) => Math.floor(next() * n), chance: (p: number) => next() < p };
}

/** A made-up room: its own and other people's messages, replies (some to removed parents), deletions, a read marker. */
function room(seed: number): { tables: Tables; known: string } {
  const r = random(seed);
  const count = r.int(4) === 0 ? r.int(12) : 30 + r.int(260);
  const messages: Row[] = [];
  let seq = 0;
  for (let i = 0; i < count; i++) {
    seq += 1 + (r.chance(0.1) ? r.int(4) : 0);
    const roots = messages.filter((m) => !m.reply_to_id);
    const parent = roots.length && r.chance(0.18) ? roots[r.int(roots.length)] : r.chance(0.03) && messages.length ? messages[r.int(messages.length)] : null;
    messages.push({
      id: uuid(seq),
      unread_seq: seq,
      room_slug: "social",
      guest_id: null,
      member_id: r.chance(0.25) ? ME : r.chance(0.1) ? null : uuid(900002 + r.int(5)),
      author_label: "Someone",
      body: `Message ${seq}`,
      bot_slug: null,
      reply_to_id: parent ? parent.id : null,
      created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, seq)).toISOString(),
      edited_at: null,
      deleted_at: r.chance(0.05) ? "2026-01-02T00:00:00.000Z" : null,
      removed: r.chance(0.06),
      revision: 1,
      attachment_ids: null,
      client_id: null,
      buddy_status: null,
    });
  }
  // Another room's rows never belong in the answer.
  messages.push({ ...(messages[0] ?? { id: uuid(1), unread_seq: 1 }), id: uuid(800000), room_slug: "main", unread_seq: 3, removed: false, deleted_at: null, reply_to_id: null, member_id: null });
  const last = seq;
  const through = r.int(5) === 0 ? last + 5 : r.int(4) === 0 ? 0 : r.int(last + 1);
  const reactions = messages.filter(() => r.chance(0.1)).map((m) => ({ message_id: m.id, guest_id: uuid(700000 + r.int(9)), active: true, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" }));
  // What the browser says it holds: nothing, a range of positions, or a list of ids.
  const from = 1 + r.int(Math.max(1, last)),
    to = from + r.int(90);
  const held = messages.filter((m) => m.unread_seq >= from && m.unread_seq <= to && m.room_slug === "social").slice(0, 150);
  const kind = r.int(3);
  const known = kind === 0 || !held.length ? "ids=" : kind === 1 ? `known=${from}-${to}` : `ids=${held.map((m) => m.id).join(",")}`;
  return { tables: { reads: through ? { through_seq: through } : null, messages, reactions }, known };
}

/** A room whose only unread messages are replies under removed messages, more of them than the landing lookup follows. */
function hiddenBranches(seed: number): { tables: Tables; known: string } {
  const base = room(seed).tables.messages[0];
  const messages: Row[] = [];
  for (let i = 1; i <= 22 + (seed % 7); i++) {
    messages.push({ ...base, id: uuid(2 * i - 1), unread_seq: 2 * i - 1, room_slug: "social", member_id: uuid(900002), reply_to_id: null, removed: true, deleted_at: null });
    messages.push({ ...base, id: uuid(2 * i), unread_seq: 2 * i, room_slug: "social", member_id: uuid(900003), reply_to_id: uuid(2 * i - 1), removed: false, deleted_at: null });
  }
  return { tables: { reads: null, messages, reactions: [] }, known: "ids=" };
}

/** What the browser did before: ask where to land, then ask for the page around that message. */
async function twoRequests(known: string) {
  const db = state.db as SupabaseClient;
  const opening = await readRoomOpening(db, ACCOUNT, ME, "social");
  if (!opening.ok) return { opening, page: undefined, status: undefined };
  if (!opening.body.messageId) return { opening, page: undefined, status: undefined };
  const response = await readHistory(new NextRequest(`https://chat.test/api/chat/history?room=social&${known}&around=${opening.body.messageId}`), auth);
  return { opening, page: response.ok ? await response.json() : undefined, status: response.status };
}

/** The first made-up room from `seed` on that opens at an unread message. */
async function roomWithLanding(seed: number) {
  for (; ; seed++) {
    const made = room(seed);
    state.db = fakeDb(made.tables);
    const opening = await readRoomOpening(state.db as SupabaseClient, ACCOUNT, ME, "social");
    if (opening.ok && opening.body.messageId) return { made, opening: opening.body, messageId: opening.body.messageId };
  }
}

/** What the browser did next: ask for the reply counts of the page's messages (its ids, order and batches of 80: readReplyThreads). */
async function countsRequests(page: { messages: Row[] }) {
  const ids = replyCountIds(page.messages.map((m) => m.id).join(","));
  const counts: Record<string, number> = {},
    threads: Record<string, unknown> = {};
  let batches = 0;
  for (let at = 0; at < ids.length; at += REPLY_COUNT_BATCH_SIZE, batches++) {
    const response = await readCounts(new NextRequest(`https://chat.test/api/chat/thread-counts?room=social&ids=${ids.slice(at, at + REPLY_COUNT_BATCH_SIZE).join(",")}`), auth);
    expect(response.status).toBe(200);
    const body = await response.json();
    Object.assign(counts, body.counts);
    Object.assign(threads, body.threads ?? {});
  }
  return { batches, body: { counts, ...(Object.keys(threads).length ? { threads } : {}) } };
}

const ask = async (query: string) => {
  const response = await openingRoute(new NextRequest(`https://chat.test/api/chat/opening?${query}`));
  return { status: response.status, body: await response.json() };
};

afterEach(() => {
  delete process.env.CHAT_ROOM_SWITCH_ONE_REQUEST;
});

describe("room switch in one request", () => {
  it("answers, for 400 made-up rooms, exactly what the two requests answered", async () => {
    const seen = { landed: 0, latest: 0, reply: 0, olderThanPage: 0, unavailable: 0, withReplies: 0, withSummaries: 0, twoBatches: 0 };
    for (let seed = 1; seed <= 400; seed++) {
      const made = seed % 40 === 0 ? hiddenBranches(seed) : room(seed);
      state.db = fakeDb(made.tables);
      const before = await twoRequests(made.known);
      const one = await ask(`room=social&page=1&${made.known}`);
      if (!before.opening.ok) {
        seen.unavailable++;
        expect(one, `room ${seed}`).toEqual({ status: before.opening.status, body: { error: before.opening.error } });
        continue;
      }
      const expected = before.opening.body;
      expect(one.status, `room ${seed}`).toBe(200);
      const { page, pageError, combined, replies, ...landing } = one.body;
      expect(combined, `room ${seed}`).toBe(true);
      expect(landing, `room ${seed}`).toEqual(expected);
      expect(pageError, `room ${seed}`).toBeUndefined();
      // Through JSON, as the browser receives both.
      expect(page, `room ${seed}`).toEqual(before.page === undefined ? undefined : JSON.parse(JSON.stringify(before.page)));
      if (!expected.messageId) seen.latest++;
      else {
        seen.landed++;
        if (expected.parentId) seen.reply++;
        const newest = made.tables.messages.filter((m) => m.room_slug === "social" && !m.removed && !m.reply_to_id).slice(-80);
        if (!newest.some((m) => m.id === expected.messageId)) seen.olderThanPage++;
        // The page is the one around the landing message, and holds it.
        expect(page.messages.some((m: Row) => m.id === expected.messageId), `room ${seed}`).toBe(true);
        expect(page.range, `room ${seed}`).toBe(before.page.range);
        // The reply counts are the ones the browser's own request for this page's messages gets.
        const counts = await countsRequests(before.page);
        expect(replies, `room ${seed}`).toEqual(counts.body);
        if (counts.batches > 1) seen.twoBatches++;
        const pageIds = new Set(page.messages.map((m: Row) => m.id));
        expect(Object.keys(replies.counts).every((id) => pageIds.has(id)), `room ${seed}`).toBe(true);
        expect(replies.counts[expected.messageId], `room ${seed}`).toBeGreaterThanOrEqual(0);
        if (Object.values(replies.counts).some((n) => Number(n) > 0)) seen.withReplies++;
        if (replies.threads && Object.keys(replies.threads).length) seen.withSummaries++;
      }
      if (!page) expect(replies, `room ${seed}`).toBeUndefined();
    }
    // The made-up rooms really cover the cases that matter.
    expect(seen.landed).toBeGreaterThan(100);
    expect(seen.latest).toBeGreaterThan(30);
    expect(seen.reply).toBeGreaterThan(10);
    expect(seen.olderThanPage).toBeGreaterThan(30);
    expect(seen.withReplies).toBeGreaterThan(100);
    expect(seen.withSummaries).toBeGreaterThan(100);
    expect(seen.twoBatches).toBeGreaterThan(0);
    // More unread replies than the landing lookup follows (its limit of parents): refused both ways.
    expect(seen.unavailable).toBeGreaterThanOrEqual(10);
  });

  it("makes the same database reads as the two requests did, apart from the sign-in", async () => {
    for (const seed of [3, 7, 19, 42]) {
      const made = room(seed);
      state.db = fakeDb(made.tables);
      state.queries = [];
      await twoRequests(made.known);
      const before = [...state.queries].sort();
      state.queries = [];
      await ask(`room=social&page=1&${made.known}`);
      // One read more: the page's reply counts (the browser's own counts request, saved or made sooner).
      const counts = state.queries.filter((q) => q.startsWith("rpc:"));
      expect([...state.queries].sort(), `room ${seed}`).toEqual([...before, ...counts].sort());
      expect(state.queries.filter((q) => q.startsWith("rpc:")).length, `room ${seed}`).toBeLessThanOrEqual(2);
    }
  });

  it("reads the read marker while the member is looked up", async () => {
    const { made } = await roomWithLanding(11);
    const order: string[] = [];
    const db = fakeDb(made.tables);
    state.db = {
      from: (table: string) => {
        if (table === "chat_room_reads") order.push("marker asked");
        return (db as unknown as { from: (t: string) => unknown }).from(table);
      },
    };
    member.find = async () => {
      order.push("member asked");
      await new Promise((done) => setTimeout(done, 5));
      order.push("member answered");
      return { id: ME, display_name: "Me", accepts_requests: true };
    };
    try {
      expect((await ask(`room=social&page=1&${made.known}`)).body.combined).toBe(true);
      expect(order.slice(0, 3)).toEqual(["marker asked", "member asked", "member answered"]);
      expect(order.filter((step) => step === "marker asked")).toHaveLength(1);
      // With the switch off the marker is read after the member, as it was.
      order.length = 0;
      process.env.CHAT_ROOM_SWITCH_ONE_REQUEST = "off";
      await ask(`room=social&page=1&${made.known}`);
      expect(order.slice(0, 3)).toEqual(["member asked", "member answered", "marker asked"]);
      delete process.env.CHAT_ROOM_SWITCH_ONE_REQUEST;
      // No member: the answer is the refusal it always was.
      member.find = async () => null;
      expect(await ask(`room=social&page=1&${made.known}`)).toEqual({ status: 403, body: { error: "member_required" } });
    } finally {
      member.find = async () => ({ id: ME, display_name: "Me", accepts_requests: true });
    }
  });

  it("sends the history reader the query the browser sent", () => {
    const id = uuid(5);
    expect(openingPageQuery("social", id, new URLSearchParams("room=social&page=1&known=3-90")).toString()).toBe(`room=social&known=3-90&around=${id}`);
    expect(openingPageQuery("social", id, new URLSearchParams("room=main&page=1&ids=&around=x&latest=1")).toString()).toBe(`room=social&ids=&around=${id}`);
  });

  it("reports a page that could not be read instead of failing the landing spot", async () => {
    const { made, opening, messageId } = await roomWithLanding(11);
    // The landing message is removed between the two reads: the page answers "gone", as it did.
    const gone = made.tables.messages.find((m) => m.id === messageId)!;
    gone.removed = true;
    const answer = await openingWithPage(opening, "social", new URLSearchParams(made.known), auth);
    expect(answer).toEqual({ ...opening, combined: true, pageError: 404 });
    // A query the history reader refuses is its answer too (400), not a failure of the landing spot.
    gone.removed = false;
    const refused = await openingWithPage(opening, "social", new URLSearchParams("ids=not-an-id"), auth);
    expect(refused).toEqual({ ...opening, combined: true, pageError: 400 });
  });

  it("leaves the reply counts out when they can not be read; the landing spot and page still answer", async () => {
    const { made, opening } = await roomWithLanding(11);
    const whole = await openingWithPage(opening, "social", new URLSearchParams(made.known), auth);
    expect(whole.replies).toBeDefined();
    state.countsFail = true;
    try {
      const answer = await openingWithPage(opening, "social", new URLSearchParams(made.known), auth);
      expect(answer).not.toHaveProperty("replies");
      expect(answer.page).toEqual(whole.page);
    } finally {
      state.countsFail = false;
    }
  });

  it("keeps the plain answer without page=1, for a thread, and with the kill switch off", async () => {
    const { made, opening } = await roomWithLanding(11);
    expect(await ask("room=social")).toEqual({ status: 200, body: opening });
    process.env.CHAT_ROOM_SWITCH_ONE_REQUEST = "off";
    expect(await ask(`room=social&page=1&${made.known}`)).toEqual({ status: 200, body: opening });
    process.env.CHAT_ROOM_SWITCH_ONE_REQUEST = "on";
    const on = (await ask(`room=social&page=1&${made.known}`)).body;
    expect(on.combined).toBe(true);
    expect(on.page.messages.length).toBeGreaterThan(0);
    delete process.env.CHAT_ROOM_SWITCH_ONE_REQUEST;
    const parent = made.tables.messages.find((m) => !m.removed && !m.reply_to_id && m.room_slug === "social")!;
    const thread = await ask(`room=social&thread=${parent.id}&page=1`);
    expect(thread.status).toBe(200);
    expect(thread.body).not.toHaveProperty("combined");
    expect(thread.body).not.toHaveProperty("page");
  });
});
