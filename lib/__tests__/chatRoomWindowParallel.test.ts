// SWITCH-FAST: the window reader runs its independent reads together (both sides of the anchor;
// both "is there more?" checks). These tests run it and the reader it replaced (kept below, word
// for word) over the same made-up rooms and require the same answer every time, in fewer steps.
import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ChatWindowError, readRoomWindow, roomWindowQuery, type ChatWindow } from "@/lib/chatReads/window";
import type { ChatRoom, PublicChatMessage } from "@/lib/publicChat";

const uuid = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
type Row = { id: string; room_slug: string; removed: boolean; reply_to_id: string | null; unread_seq: number };

/** A stand-in for the database client that really filters, orders and limits, and counts its reads. */
function fakeDb(all: Row[]) {
  const reads = { total: 0, running: 0, mostAtOnce: 0, steps: 0, limits: [] as number[] };
  const from = () => {
    let rows = all,
      single = false;
    const q = {
      select: () => q,
      eq: (key: keyof Row, value: unknown) => ((rows = rows.filter((row) => row[key] === value)), q),
      is: (key: keyof Row, value: unknown) => q.eq(key, value),
      lt: (key: keyof Row, value: unknown) => ((rows = rows.filter((row) => Number(row[key]) < Number(value))), q),
      gt: (key: keyof Row, value: unknown) => ((rows = rows.filter((row) => Number(row[key]) > Number(value))), q),
      gte: (key: keyof Row, value: unknown) => ((rows = rows.filter((row) => Number(row[key]) >= Number(value))), q),
      lte: (key: keyof Row, value: unknown) => ((rows = rows.filter((row) => Number(row[key]) <= Number(value))), q),
      order: (key: keyof Row, { ascending }: { ascending: boolean }) => ((rows = [...rows].sort((a, b) => (Number(a[key]) - Number(b[key])) * (ascending ? 1 : -1))), q),
      limit: (n: number) => (reads.limits.push(n), (rows = rows.slice(0, n)), q),
      maybeSingle: () => ((single = true), q),
      then(resolve: (result: unknown) => unknown) {
        reads.total++;
        // A read that starts while none is running begins a new step (a wait the caller sits through).
        if (reads.running++ === 0) reads.steps++;
        reads.mostAtOnce = Math.max(reads.mostAtOnce, reads.running);
        return new Promise((done) => setImmediate(done)).then(() => {
          reads.running--;
          return resolve({ data: single ? (rows[0] ?? null) : rows, error: null });
        });
      },
    };
    return q;
  };
  return { db: { from } as unknown as SupabaseClient, reads };
}

/** The reader as it was before this change, for comparison. */
async function serialWindow(db: SupabaseClient, room: ChatRoom, parentId: string | null, params: URLSearchParams, fields: string, limit: number): Promise<ChatWindow> {
  const window = roomWindowQuery(params);
  const query = (columns = fields) => {
    const q = db.from("longboard_chat_messages").select(columns).eq("room_slug", room).eq("removed", false);
    return parentId ? q.eq("reply_to_id", parentId) : q.is("reply_to_id", null);
  };
  const rows = async (q: ReturnType<typeof query>) => {
    const result = await q;
    if (result.error) throw new ChatWindowError("window_unavailable", 503);
    return (result.data ?? []) as unknown as PublicChatMessage[];
  };
  let messages: PublicChatMessage[] = [];
  if (window.around) {
    const result = await query().eq("id", window.around).maybeSingle();
    if (result.error) throw new ChatWindowError("window_unavailable", 503);
    if (!result.data) throw new ChatWindowError("anchor_not_found", 404);
    const anchor = result.data as unknown as PublicChatMessage,
      seq = anchor.unread_seq!;
    const left = await rows(
      query()
        .lt("unread_seq", seq)
        .order("unread_seq", { ascending: false })
        .limit(Math.floor(limit / 2)),
    );
    const right = await rows(
      query()
        .gt("unread_seq", seq)
        .order("unread_seq", { ascending: true })
        .limit(limit - left.length - 1),
    );
    messages = [...left.reverse(), anchor, ...right];
  } else {
    let q = query()
      .order("unread_seq", { ascending: !!window.after || !!window.range })
      .limit(limit);
    if (window.before) q = q.lt("unread_seq", window.before);
    if (window.after) q = q.gt("unread_seq", window.after);
    if (window.range) {
      const [first, last] = window.range.split(",");
      q = q.gte("unread_seq", first).lte("unread_seq", last);
    }
    messages = await rows(q);
    if (!window.after && !window.range) messages.reverse();
  }
  const retained = window.range?.split(",").map(Number);
  const first = messages[0]?.unread_seq ?? retained?.[0],
    last = messages.at(-1)?.unread_seq ?? retained?.[1];
  const hasMore = first
    ? !!(await rows(query("id,unread_seq").lt("unread_seq", first).limit(1))).length
    : false;
  const hasNewer = last
    ? !!(await rows(query("id,unread_seq").gt("unread_seq", last).limit(1))).length
    : false;
  return { messages, hasMore, hasNewer, range: first && last ? `${first},${last}` : null };
}

function random(seed: number) {
  let s = seed >>> 0 || 1;
  const next = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  return { int: (n: number) => Math.floor(next() * n), chance: (p: number) => next() < p };
}
const parent = uuid(999999);
function room(seed: number) {
  const r = random(seed);
  const rows: Row[] = [];
  const count = r.int(5) === 0 ? r.int(6) : 1 + r.int(300);
  let seq = 0;
  for (let i = 0; i < count; i++) {
    seq += 1 + (r.chance(0.1) ? r.int(3) : 0);
    rows.push({ id: uuid(seq), room_slug: r.chance(0.05) ? "main" : "social", removed: r.chance(0.07), reply_to_id: r.chance(0.3) ? parent : null, unread_seq: seq });
  }
  return { rows, last: seq, r };
}
const outcome = async (run: () => Promise<ChatWindow>) => {
  try {
    return await run();
  } catch (e) {
    if (e instanceof ChatWindowError) return { error: e.message, status: e.status };
    throw e;
  }
};

describe("the window reader, reading side by side", () => {
  it("returns, for 300 made-up rooms and every kind of window, what the reader before it returned", async () => {
    // Pages returned (not errors) per kind of window, and those that returned rows: every kind is really compared.
    const pages: Record<string, number> = {},
      filled: Record<string, number> = {};
    let arounds = 0;
    for (let seed = 1; seed <= 300; seed++) {
      const { rows, last, r } = room(seed);
      const any = rows.length ? rows[r.int(rows.length)] : null;
      const a = 1 + r.int(last + 2),
        b = a + r.int(120);
      const windows = [`around=${any?.id ?? uuid(1)}`, `around=${uuid(700000)}`, `before=${a}`, `after=${a}`, `range=${a},${b}`];
      for (const thread of [null, parent])
        for (const limit of [80, 100, 240, 3])
          for (const window of windows) {
            const params = new URLSearchParams(window);
            const now = await outcome(() => readRoomWindow(fakeDb(rows).db, "social", thread, params, "*", limit));
            const before = await outcome(() => serialWindow(fakeDb(rows).db, "social", thread, params, "*", limit));
            expect(now, `room ${seed} ${thread ? "thread " : ""}${window} limit ${limit}`).toEqual(before);
            if (window.startsWith("around") && "messages" in now) arounds++;
            if ("messages" in now) {
              const kind = window.split("=")[0];
              pages[kind] = (pages[kind] ?? 0) + 1;
              if (now.messages.length) filled[kind] = (filled[kind] ?? 0) + 1;
            }
          }
    }
    expect(arounds).toBeGreaterThan(300);
    for (const kind of ["around", "before", "after", "range"]) {
      expect(pages[kind], `${kind} pages compared`).toBeGreaterThan(300);
      expect(filled[kind], `${kind} pages with rows compared`).toBeGreaterThan(300);
    }
  });

  it("waits three times for a page around a message where it waited five, with the same five reads", async () => {
    const rows = Array.from({ length: 250 }, (_, i) => ({ id: uuid(i + 1), room_slug: "social", removed: false, reply_to_id: null, unread_seq: i + 1 }));
    const params = new URLSearchParams(`around=${uuid(120)}`);
    const before = fakeDb(rows);
    await serialWindow(before.db, "social", null, params, "*", 80);
    expect(before.reads).toMatchObject({ total: 5, steps: 5, mostAtOnce: 1 });
    const now = fakeDb(rows);
    const page = await readRoomWindow(now.db, "social", null, params, "*", 80);
    expect(now.reads).toMatchObject({ total: 5, steps: 3, mostAtOnce: 2 });
    expect(page.messages.map((row) => row.unread_seq)).toEqual(Array.from({ length: 80 }, (_, i) => i + 80));
    // The other windows: one page read, then both checks together (two steps where there were three).
    const range = fakeDb(rows);
    await readRoomWindow(range.db, "social", null, new URLSearchParams("range=50,120"), "*", 240);
    expect(range.reads).toMatchObject({ total: 3, steps: 2 });
  });

  it("gives the newer side only the room the older side leaves, near the start of a room", async () => {
    const rows = Array.from({ length: 250 }, (_, i) => ({ id: uuid(i + 1), room_slug: "social", removed: false, reply_to_id: null, unread_seq: i + 1 }));
    const page = await readRoomWindow(fakeDb(rows).db, "social", null, new URLSearchParams(`around=${uuid(11)}`), "*", 80);
    expect(page.messages.map((row) => row.unread_seq)).toEqual(Array.from({ length: 80 }, (_, i) => i + 1));
    expect(page).toMatchObject({ hasMore: false, hasNewer: true, range: "1,80" });
  });
});
