import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readRoomOpening, type RoomOpening, type RoomOpeningResult } from "@/lib/chatRoomOpening";

// Speed: the reply parents of a room's opening are read together, not one query each. These tests
// run the new search and the one it replaced (kept below, word for word) over the same made-up
// rooms and require the same answer every time, with fewer reads.
type Row = { id: string; room_slug: string; removed: boolean; deleted_at: string | null; member_id: string | null; reply_to_id: string | null; unread_seq: number };
type Tables = { reads: { through_seq: number } | null; messages: Row[] };

/** A small stand-in for the database client: it really filters, orders and limits the rows. */
function fakeDb(tables: Tables, fail?: (query: { table: string; ids: string[] }) => boolean) {
  const queries: Array<{ table: string; ids: string[] }> = [];
  const from = (table: string) => {
    let rows: Array<Record<string, unknown>> = table === "chat_room_reads" ? (tables.reads ? [tables.reads] : []) : tables.messages;
    let single = false;
    let ids: string[] = [];
    let columns = "*";
    const query = {
      select(list: string) {
        columns = list;
        return query;
      },
      eq(column: string, value: unknown) {
        if (table === "chat_room_reads") return query; // one member, one room in these tests
        if (column === "id") ids = [String(value)];
        rows = rows.filter((row) => row[column] === value);
        return query;
      },
      in(column: string, values: string[]) {
        if (column === "id") ids = [...values];
        rows = rows.filter((row) => values.includes(String(row[column])));
        return query;
      },
      is(column: string, value: null) {
        rows = rows.filter((row) => row[column] === value);
        return query;
      },
      or(filter: string) {
        const mine = /^member_id\.is\.null,member_id\.neq\.(.+)$/.exec(filter)?.[1];
        if (!mine) throw Error(`unexpected or(): ${filter}`);
        rows = rows.filter((row) => row.member_id === null || row.member_id !== mine);
        return query;
      },
      gt(column: string, value: number) {
        rows = rows.filter((row) => (row[column] as number) > value);
        return query;
      },
      order(column: string, { ascending }: { ascending: boolean }) {
        rows = [...rows].sort((a, b) => ((a[column] as number) - (b[column] as number)) * (ascending ? 1 : -1));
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
        const entry = { table, ids };
        queries.push(entry);
        const picked = rows.map((row) => (columns === "*" ? row : Object.fromEntries(columns.split(",").map((name) => [name, row[name]]))));
        const result = fail?.(entry) ? { data: null, error: { message: "failure" } } : { data: single ? (picked[0] ?? null) : picked, error: null };
        return Promise.resolve(result).then(resolve, reject);
      },
    };
    return query;
  };
  return { db: { from } as unknown as SupabaseClient, queries };
}

/** The search as it was before this change (parents looked up one at a time), for comparison. */
async function serialOpening(db: SupabaseClient, accountId: string, memberId: string, room: string): Promise<RoomOpeningResult<RoomOpening>> {
  const read = await db.from("chat_room_reads").select("through_seq").eq("account_id", accountId).eq("room_slug", room).maybeSingle();
  if (read.error) throw read.error;
  const eligible = () =>
    db
      .from("longboard_chat_messages")
      .select("id,reply_to_id,unread_seq")
      .eq("room_slug", room)
      .eq("removed", false)
      .is("deleted_at", null)
      .or(`member_id.is.null,member_id.neq.${memberId}`)
      .gt("unread_seq", read.data?.through_seq ?? 0);
  const [oldest, latest] = await Promise.all([
    eligible().order("unread_seq", { ascending: true }).limit(80),
    eligible().order("unread_seq", { ascending: false }).limit(1),
  ]);
  if (oldest.error || latest.error) throw oldest.error || latest.error;
  const latestThrough: number = latest.data?.[0]?.unread_seq ?? 0;
  type Ancestor = { id: string; reply_to_id: string | null };
  const parents = new Map<string, Ancestor | null>();
  let lookups = 0;
  for (const candidate of oldest.data ?? []) {
    let message: Ancestor | null = candidate;
    const seen = new Set<string>();
    while (message?.reply_to_id) {
      if (seen.has(message.id)) {
        message = null;
        break;
      }
      seen.add(message.id);
      const parentId: string = message.reply_to_id;
      if (!parents.has(parentId)) {
        if (++lookups > 20) return { ok: false, status: 503, error: "opening_unavailable" };
        const parent: { data: Ancestor | null; error: unknown } = await db
          .from("longboard_chat_messages")
          .select("id,reply_to_id")
          .eq("room_slug", room)
          .eq("removed", false)
          .eq("id", parentId)
          .maybeSingle();
        if (parent.error) throw parent.error;
        parents.set(parentId, parent.data);
      }
      message = parents.get(parentId) ?? null;
    }
    if (message)
      return {
        ok: true,
        body: { messageId: message.id, unreadMessageId: candidate.id, parentId: candidate.reply_to_id, readThrough: candidate.unread_seq ?? 0, latestThrough },
      };
  }
  if (oldest.data?.length) return { ok: false, status: 503, error: "opening_unavailable" };
  return { ok: true, body: { messageId: null, unreadMessageId: null, parentId: null, readThrough: 0, latestThrough: 0 } };
}

const row = (id: string, unread_seq: number, reply_to_id: string | null = null, extra: Partial<Row> = {}): Row => ({ id, room_slug: "main", removed: false, deleted_at: null, member_id: "other", reply_to_id, unread_seq, ...extra });
const parentReads = (queries: Array<{ table: string; ids: string[] }>) => queries.filter((query) => query.ids.length > 0);
const both = async (tables: Tables) => {
  const before = fakeDb(tables);
  const after = fakeDb(tables);
  const expected = await serialOpening(before.db, "account", "me", "main");
  const got = await readRoomOpening(after.db, "account", "me", "main");
  return { expected, got, before: parentReads(before.queries), after: parentReads(after.queries) };
};
/** A small seeded generator, so a failure can be run again. */
const seeded = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

describe("room opening: reply parents are read together", () => {
  it("a top-level unread needs no parent read at all (as before)", async () => {
    const run = await both({ reads: { through_seq: 3 }, messages: [row("a", 4), row("b", 5, "a")] });
    expect(run.got).toEqual(run.expected);
    expect(run.got).toEqual({ ok: true, body: { messageId: "a", unreadMessageId: "a", parentId: null, readThrough: 4, latestThrough: 5 } });
    expect(run.after).toHaveLength(0);
  });
  it("twenty unread replies whose parents were removed: 20 reads before, one now, same answer", async () => {
    const messages = [
      ...Array.from({ length: 20 }, (_, i) => row(`reply${i}`, 10 + i, `gone${i}`)),
      ...Array.from({ length: 20 }, (_, i) => row(`gone${i}`, 1, null, { removed: true })),
      row("root", 40),
    ];
    const run = await both({ reads: null, messages });
    expect(run.got).toEqual(run.expected);
    expect(run.got).toEqual({ ok: true, body: { messageId: "root", unreadMessageId: "root", parentId: null, readThrough: 40, latestThrough: 40 } });
    expect(run.before).toHaveLength(20);
    expect(run.after).toHaveLength(1);
    expect(run.after[0].ids).toEqual(Array.from({ length: 20 }, (_, i) => `gone${i}`));
  });
  it("still stops at 20 parents: a 21st hidden branch answers 503, and never asks for more than 20", async () => {
    const messages = [...Array.from({ length: 21 }, (_, i) => row(`reply${i}`, 10 + i, `gone${i}`)), row("root", 40)];
    const run = await both({ reads: null, messages });
    expect(run.expected).toEqual({ ok: false, status: 503, error: "opening_unavailable" });
    expect(run.got).toEqual(run.expected);
    expect(run.after).toHaveLength(1);
    expect(run.after[0].ids).toHaveLength(20);
  });
  it("a reply to a reply: one read per level, the root found, the branch named", async () => {
    const run = await both({ reads: { through_seq: 50 }, messages: [row("root", 1), row("parent", 2, "root"), row("reply", 51, "parent")] });
    expect(run.got).toEqual(run.expected);
    expect(run.got).toEqual({ ok: true, body: { messageId: "root", unreadMessageId: "reply", parentId: "parent", readThrough: 51, latestThrough: 51 } });
    expect(run.after.map((query) => query.ids)).toEqual([["parent"], ["root"]]);
  });
  it("a parent in another room, a deleted parent row and a parent that points at itself are all treated as before", async () => {
    for (const messages of [
      [row("reply", 5, "elsewhere"), row("elsewhere", 1, null, { room_slug: "social" }), row("next", 6)],
      [row("reply", 5, "nowhere"), row("next", 6)],
      [row("reply", 5, "reply")],
      [row("a", 5, "b"), row("b", 6, "a")],
      // A deleted (not removed) parent is still a visible root, exactly as before.
      [row("reply", 5, "deleted"), row("deleted", 1, null, { deleted_at: "2026-01-01" })],
    ]) {
      const run = await both({ reads: null, messages });
      expect(run.got).toEqual(run.expected);
    }
  });
  it("shares a parent between replies and counts it once", async () => {
    const messages = [row("r1", 5, "gone"), row("r2", 6, "gone"), row("r3", 7, "p"), row("p", 1, null, { member_id: "me" })];
    const run = await both({ reads: null, messages });
    expect(run.got).toEqual(run.expected);
    expect(run.got).toMatchObject({ ok: true, body: { messageId: "p", unreadMessageId: "r3", parentId: "p", readThrough: 7 } });
    expect(run.after.map((query) => query.ids)).toEqual([["gone", "p"]]);
  });
  it("a failed parent read still throws (the route answers 503)", async () => {
    const { db } = fakeDb({ reads: null, messages: [row("reply", 5, "p"), row("p", 1, null, { member_id: "me" })] }, (query) => query.ids.length > 0);
    await expect(readRoomOpening(db, "account", "me", "main")).rejects.toEqual({ message: "failure" });
  });
  it("gives the same answer as the one-at-a-time search over 3,000 made-up rooms, never with more reads", async () => {
    const random = seeded(20261224);
    const pick = (n: number) => Math.floor(random() * n);
    let fewer = 0;
    const outcomes = new Map<string, number>();
    for (let round = 0; round < 3000; round++) {
      const size = 1 + pick(round % 3 === 0 ? 90 : 30);
      const hostile = round % 4 === 0; // mostly broken branches: reaches the 20-parent limit
      const messages: Row[] = [];
      for (let i = 0; i < size; i++) {
        const kind = random();
        const reply_to_id =
          kind < (hostile ? 0.1 : 0.45) ? null
          : kind < (hostile ? 0.3 : 0.8) ? `m${pick(Math.max(1, i))}` // an earlier message (itself, for the first)
          : kind < (hostile ? 0.4 : 0.9) ? `m${pick(size)}` // any message: loops happen
          : `missing${pick(hostile ? 40 : 6)}`;
        messages.push(row(`m${i}`, i + 1, reply_to_id, {
          removed: random() < (hostile ? 0.4 : 0.15),
          deleted_at: random() < 0.1 ? "2026-01-01" : null,
          member_id: random() < 0.2 ? "me" : random() < 0.1 ? null : "other",
          room_slug: random() < 0.05 ? "social" : "main",
        }));
      }
      const run = await both({ reads: random() < 0.3 ? null : { through_seq: pick(size) }, messages });
      expect(run.got, `round ${round}`).toEqual(run.expected);
      expect(run.after.length, `round ${round}`).toBeLessThanOrEqual(run.before.length);
      if (run.after.length < run.before.length) fewer++;
      const outcome = run.got.ok ? (run.got.body.messageId ? (run.got.body.parentId ? "reply" : "root") : "nothing unread") : String(run.got.status);
      outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1);
    }
    // The made-up rooms really do cover every kind of answer, and the saving is real.
    for (const outcome of ["reply", "root", "nothing unread", "503"]) expect(outcomes.get(outcome) ?? 0, outcome).toBeGreaterThan(20);
    expect(fewer).toBeGreaterThan(300);
  });
});
