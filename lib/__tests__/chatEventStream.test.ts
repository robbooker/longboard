import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CHAT_EVENT_AHEAD_LIMIT,
  CHAT_EVENT_CURSOR_MAX_AGE_MS,
  CHAT_EVENT_GAP_GRACE_MS,
  CHAT_EVENT_RETRY_MS,
  CHAT_STREAM_RECONCILE_MS,
  ChatEventStream,
  RoomEventCursor,
  chatEventStreamKilled,
  chatEventStreamRollout,
  liveEventIsNewMessage,
  liveEventNumbers,
  parseCatchUp,
  type ChatCatchUp,
} from "../chatEventStream";
import { ChatUpdateCoordinator } from "../chatUpdateCoordinator";

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const row = (n: number, seq: number) => ({ id: ID(n), body: `m${n}`, event_seq: seq });

describe("RoomEventCursor", () => {
  it("advances only on the next number of its own row", () => {
    const c = new RoomEventCursor();
    expect(c.live(5)).toBe(false); // not synced yet: nothing to compare with
    c.caughtUp(4, 0);
    expect(c.head).toBe(4);
    expect(c.behind()).toBe(true); // 5 was heard before the snapshot: read again
  });
  it("detects gaps, ignores duplicates and stale numbers, and honours published heads", () => {
    const c = new RoomEventCursor();
    c.caughtUp(10, 0);
    expect(c.live(11)).toBe(false);
    expect(c.head).toBe(11);
    expect(c.live(11)).toBe(false); // duplicate
    expect(c.live(7)).toBe(false); // older change, already counted
    expect(c.head).toBe(11);
    expect(c.live(13)).toBe(true); // 12 missing
    expect(c.head).toBe(11);
    expect(c.behind()).toBe(true);
    c.caughtUp(13, 0);
    expect(c.behind()).toBe(false);
    // An edit's own number arrives in order, but its head says another row changed too.
    expect(c.live(14, 15)).toBe(true);
    expect(c.head).toBe(14);
    // A "changed" signal with only a head.
    c.caughtUp(15, 0);
    expect(c.live(undefined, 15)).toBe(false);
    expect(c.live(undefined, 16)).toBe(true);
  });
  it("#625: moves over a new message that arrived early once the missing number arrives", () => {
    const c = new RoomEventCursor();
    c.caughtUp(10, 0);
    expect(c.live(12, undefined, true)).toBe(true); // 11 is missing
    expect(c.head).toBe(10);
    expect(c.gapMayClose()).toBe(true);
    expect(c.live(14, undefined, true)).toBe(true);
    expect(c.live(11)).toBe(true); // the late one: over 11 and 12, 13 still missing
    expect(c.head).toBe(12);
    expect(c.gapMayClose()).toBe(true);
    expect(c.live(13, 14)).toBe(false); // an edit, in order now: over 13 and the remembered 14
    expect(c.head).toBe(14);
    expect(c.gapMayClose()).toBe(false);
    expect(c.live(12, undefined, true)).toBe(false); // a duplicate of a counted number
    expect(c.head).toBe(14);
  });
  it("#625: remembers only new messages, never an edit, a reaction or a head claim", () => {
    const c = new RoomEventCursor();
    c.caughtUp(10, 0);
    expect(c.live(12)).toBe(true); // an edit or reaction ahead: not remembered
    expect(c.gapMayClose()).toBe(false);
    expect(c.live(11)).toBe(true);
    expect(c.head).toBe(11); // 12 must come from a catch-up
    c.caughtUp(12, 0);
    expect(c.live(14, undefined, true)).toBe(true);
    expect(c.live(undefined, 15)).toBe(true); // a signal's head: something unseen changed
    expect(c.gapMayClose()).toBe(false);
  });
  it("#625: a catch-up keeps what arrived after its snapshot, and a full repair keeps nothing", () => {
    const c = new RoomEventCursor();
    c.caughtUp(10, 0);
    c.live(12, undefined, true);
    c.live(14, undefined, true);
    c.caughtUp(13, 0); // listed 11..13; 14 was applied live meanwhile
    expect(c.head).toBe(14);
    expect(c.behind()).toBe(false);
    c.live(16, undefined, true);
    c.caughtUp(15, 0, false); // repaired by a full read: as before, 16 is asked for again
    expect(c.head).toBe(15);
    expect(c.behind()).toBe(true);
    expect(c.gapMayClose()).toBe(false);
    c.caughtUp(16, 0);
    expect(c.live(17)).toBe(false);
    expect(c.head).toBe(17);
  });
  it("#625: remembers a bounded number of early messages and nothing before the first sync", () => {
    const c = new RoomEventCursor();
    expect(c.live(5, undefined, true)).toBe(false);
    c.caughtUp(4, 0);
    expect(c.behind()).toBe(true); // heard before the snapshot: read again, as before
    expect(c.gapMayClose()).toBe(false);
    c.caughtUp(5, 0);
    for (let n = 0; n < CHAT_EVENT_AHEAD_LIMIT + 5; n++) c.live(7 + n, undefined, true);
    expect(c.gapMayClose()).toBe(false); // the newest was not remembered: a catch-up settles it
    expect(c.live(6)).toBe(true);
    expect(c.head).toBe(6 + CHAT_EVENT_AHEAD_LIMIT);
  });
  it("#625: does not wait for a number that already went by and was not remembered", () => {
    const c = new RoomEventCursor();
    c.caughtUp(10, 0);
    c.live(13); // a reaction heard ahead (say during a read): dropped, only a catch-up brings it
    c.caughtUp(12, 0);
    expect(c.live(14, undefined, true)).toBe(true);
    expect(c.gapMayClose()).toBe(false); // 13 will not arrive again
    c.caughtUp(14, 0);
    expect(c.live(16, undefined, true)).toBe(true);
    expect(c.gapMayClose()).toBe(true); // past it: an early message waits again
  });
  it("never moves backwards on an older snapshot", () => {
    const c = new RoomEventCursor();
    c.caughtUp(20, 0);
    c.caughtUp(18, 0);
    expect(c.head).toBe(20);
  });
});

describe("parsing", () => {
  it("reads the numbers a live event carries and nothing else", () => {
    expect(liveEventNumbers({ kind: "message", row: { event_seq: 4 }, head: 6 })).toEqual({ seq: 4, head: 6 });
    expect(liveEventNumbers({ kind: "message", row: { event_seq: "4" } })).toEqual({ seq: undefined, head: undefined });
    expect(liveEventNumbers({ kind: "changed", topics: ["room"], head: -1 })).toEqual({ seq: undefined, head: undefined });
    expect(liveEventNumbers(null)).toEqual({ seq: undefined, head: undefined });
    expect(liveEventIsNewMessage({ kind: "message", eventType: "INSERT", row: row(1, 4) })).toBe(true);
    expect(liveEventIsNewMessage({ kind: "message", eventType: "INSERT", row: row(1, 4) }, "message")).toBe(true);
    // What ablyRoomEventActions would not dispatch is never remembered: another name, no row id.
    expect(liveEventIsNewMessage({ kind: "message", eventType: "INSERT", row: row(1, 4) }, "changed")).toBe(false);
    expect(liveEventIsNewMessage({ kind: "message", eventType: "INSERT", row: row(1, 4) }, "")).toBe(false);
    expect(liveEventIsNewMessage({ kind: "message", eventType: "INSERT", row: { event_seq: 4 } })).toBe(false);
    expect(liveEventIsNewMessage({ kind: "message", eventType: "UPDATE", row: row(1, 4) })).toBe(false);
    expect(liveEventIsNewMessage({ kind: "message", eventType: "INSERT", row: { id: ID(1) } })).toBe(false);
    expect(liveEventIsNewMessage({ kind: "changed", topics: ["reactions"], seq: 4 })).toBe(false);
    expect(liveEventIsNewMessage({ row: { event_seq: 4 } })).toBe(false);
    expect(liveEventIsNewMessage(null)).toBe(false);
  });
  it("accepts only well-formed catch-ups and orders their events", () => {
    const ok = parseCatchUp({
      head: 9,
      complete: true,
      events: [{ seq: 9, deletedId: ID(2) }, { seq: 8, row: row(1, 8) }],
    });
    expect(ok?.events.map((e) => e.seq)).toEqual([8, 9]);
    expect(parseCatchUp({ head: 3, complete: true, events: [{ seq: 4, row: row(1, 4) }] })).toBeNull(); // beyond head
    expect(parseCatchUp({ head: 3, complete: true, events: [{ seq: 2, deletedId: "nope" }] })).toBeNull();
    expect(parseCatchUp({ head: "3", complete: true, events: [] })).toBeNull();
    expect(parseCatchUp({ head: 3, events: [] })).toBeNull();
  });
  it("reads the flag and the per-session kill switch", () => {
    expect(chatEventStreamRollout(undefined)).toBe("off");
    expect(chatEventStreamRollout("all")).toBe("all");
    expect(chatEventStreamRollout("yes")).toBe("off");
    const store = new Map<string, string>();
    const s = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
    expect(chatEventStreamKilled(s, "")).toBe(false);
    expect(chatEventStreamKilled(s, "?eventStream=off")).toBe(true);
    expect(chatEventStreamKilled(s, "")).toBe(true); // kept for the session
    expect(chatEventStreamKilled(s, "?eventStream=on")).toBe(false);
    expect(chatEventStreamKilled(s, "")).toBe(false);
    expect(chatEventStreamKilled(null, "")).toBe(false);
  });
});

describe("ChatEventStream", () => {
  let now = 0;
  let answers: Array<ChatCatchUp | number>;
  let paths: string[];
  let applied: Array<{ room: string; seqs: number[] }>;
  let reconciled: string[];
  let ready: Map<string, boolean>;
  let pending: Array<() => void>;
  let hold = false;
  const flush = () => vi.advanceTimersByTimeAsync(0);
  function make() {
    return new ChatEventStream({
      read: (path) => {
        paths.push(path);
        const answer = answers.shift() ?? { head: 0, complete: true, events: [] };
        const response = () =>
          typeof answer === "number" ? new Response("{}", { status: answer }) : Response.json(answer);
        if (!hold) return Promise.resolve(response());
        return new Promise<Response>((resolve) => pending.push(() => resolve(response())));
      },
      apply: (room, events) => applied.push({ room, seqs: events.map((e) => e.seq) }),
      reconcile: (room) => reconciled.push(room),
      ready: (room, inStep) => ready.set(room, inStep),
      now: () => now,
    });
  }
  it("is confirmed only once the server has answered, and only while connected", async () => {
    const stream = make();
    stream.setRooms(["main"]);
    stream.setLive(true);
    expect(stream.confirmed).toBe(false);
    answers = [404];
    stream.attached("main");
    await flush();
    expect(stream.confirmed).toBe(false); // the flag leaves this account out
    const on = make();
    on.setRooms(["main"]);
    on.setLive(true);
    answers = [{ head: 1, complete: true, events: [] }];
    on.attached("main");
    await flush();
    expect(on.confirmed).toBe(true);
    on.setLive(false);
    expect(on.confirmed).toBe(false);
  });
  beforeEach(() => {
    vi.useFakeTimers();
    now = 1_000_000;
    answers = [];
    paths = [];
    applied = [];
    reconciled = [];
    ready = new Map();
    pending = [];
    hold = false;
  });
  afterEach(() => vi.useRealTimers());

  async function synced(head = 10) {
    const s = make();
    s.setRooms(["main"]);
    s.setLive(true);
    expect(paths).toEqual([]); // nothing before the channel attaches
    answers.push({ head, complete: true, events: [] });
    s.attached("main");
    await flush();
    expect(paths).toEqual(["/api/chat/events?room=main"]);
    expect(reconciled).toEqual(["main"]); // a fresh cursor is confirmed by one full read
    expect(ready.get("main")).toBe(true);
    paths.length = 0;
    reconciled.length = 0;
    return s;
  }

  it("applies in-order events without any read and catches up a gap from the cursor", async () => {
    const s = await synced(10);
    s.event("main", { kind: "message", eventType: "INSERT", row: row(1, 11) });
    s.event("main", { kind: "message", eventType: "INSERT", row: row(1, 11) }); // duplicate
    s.event("main", { kind: "message", eventType: "INSERT", row: row(2, 12) });
    await flush();
    expect(paths).toEqual([]);
    expect(s.head("main")).toBe(12);
    answers.push({ head: 15, complete: true, events: [{ seq: 15, row: row(4, 15) }, { seq: 13, deletedId: ID(3) }] });
    s.event("main", { kind: "message", eventType: "INSERT", row: row(4, 15) });
    expect(s.inStep("main")).toBe(false);
    await flush();
    expect(paths).toEqual([]); // #625: a new message ahead of the cursor waits a moment for the late one
    await vi.advanceTimersByTimeAsync(CHAT_EVENT_GAP_GRACE_MS);
    expect(paths).toEqual(["/api/chat/events?room=main&after=12"]);
    expect(applied).toEqual([{ room: "main", seqs: [13, 15] }]);
    expect(s.head("main")).toBe(15);
    expect(ready.get("main")).toBe(true);
    expect(reconciled).toEqual([]);
  });

  it("asks once for a burst of gaps and once more for numbers heard during the read", async () => {
    const s = await synced(10);
    hold = true;
    answers.push({ head: 13, complete: true, events: [] }, { head: 14, complete: true, events: [] });
    s.event("main", { row: row(1, 12) });
    s.event("main", { row: row(2, 13) });
    await flush();
    expect(paths).toHaveLength(1);
    s.event("main", { row: row(3, 14) }); // after the snapshot was taken
    pending.shift()!();
    await flush();
    expect(paths).toEqual(["/api/chat/events?room=main&after=10", "/api/chat/events?room=main&after=13"]);
    pending.shift()!();
    await flush();
    expect(s.head("main")).toBe(14);
    expect(paths).toHaveLength(2);
  });

  const sent = (n: number, seq: number) => ({ kind: "message", eventType: "INSERT", row: row(n, seq) });
  it("#625: two sends published out of order need no catch-up", async () => {
    const s = await synced(10);
    s.event("main", sent(2, 12)); // the later send's publish won the race
    expect(s.inStep("main")).toBe(false);
    await vi.advanceTimersByTimeAsync(CHAT_EVENT_GAP_GRACE_MS - 1);
    expect(paths).toEqual([]);
    s.event("main", sent(1, 11));
    expect(s.head("main")).toBe(12);
    expect(s.inStep("main")).toBe(true);
    await vi.advanceTimersByTimeAsync(CHAT_EVENT_GAP_GRACE_MS * 2);
    expect(paths).toEqual([]);
    expect(applied).toEqual([]);
  });
  it("#625: a publish that never arrives is caught up once, after the wait, from the cursor", async () => {
    const s = await synced(10);
    answers.push({ head: 13, complete: true, events: [{ seq: 11, row: row(1, 11) }, { seq: 12, row: row(2, 12) }, { seq: 13, row: row(3, 13) }] });
    s.event("main", sent(2, 12));
    await vi.advanceTimersByTimeAsync(CHAT_EVENT_GAP_GRACE_MS / 2);
    s.event("main", sent(3, 13)); // does not restart the wait
    await vi.advanceTimersByTimeAsync(CHAT_EVENT_GAP_GRACE_MS / 2);
    expect(paths).toEqual(["/api/chat/events?room=main&after=10"]);
    expect(applied).toEqual([{ room: "main", seqs: [11, 12, 13] }]);
    expect(s.head("main")).toBe(13);
    expect(s.inStep("main")).toBe(true);
    await vi.advanceTimersByTimeAsync(CHAT_EVENT_GAP_GRACE_MS * 2);
    expect(paths).toHaveLength(1);
  });
  it("#625: an edit, a reaction or a signal ahead of the cursor still catches up at once", async () => {
    const s = await synced(10);
    answers.push({ head: 12, complete: true, events: [] }, { head: 14, complete: true, events: [] }, { head: 16, complete: true, events: [] });
    s.event("main", { kind: "message", eventType: "UPDATE", row: row(1, 12), head: 12 });
    await flush();
    expect(paths).toEqual(["/api/chat/events?room=main&after=10"]);
    s.event("main", { kind: "changed", topics: ["reactions"], messageId: ID(1), seq: 14 });
    await flush();
    expect(paths).toHaveLength(2);
    // A new message early, then a signal saying something unseen changed: no waiting.
    s.event("main", sent(2, 16));
    s.event("main", { kind: "changed", topics: ["history"], head: 16 });
    await flush();
    expect(paths).toEqual(["/api/chat/events?room=main&after=10", "/api/chat/events?room=main&after=12", "/api/chat/events?room=main&after=14"]);
    await vi.advanceTimersByTimeAsync(CHAT_EVENT_GAP_GRACE_MS * 2);
    expect(paths).toHaveLength(3);
  });
  it("#625: a new message that arrives during a catch-up is not asked for again", async () => {
    const s = await synced(10);
    hold = true;
    answers.push({ head: 12, complete: true, events: [{ seq: 11, row: row(1, 11) }, { seq: 12, row: row(2, 12) }] });
    s.event("main", { kind: "changed", topics: ["history"], head: 12 });
    await flush();
    expect(paths).toHaveLength(1);
    s.event("main", sent(3, 13)); // written after the snapshot, applied live
    pending.shift()!();
    await flush();
    expect(s.head("main")).toBe(13);
    expect(s.inStep("main")).toBe(true);
    await vi.advanceTimersByTimeAsync(CHAT_EVENT_GAP_GRACE_MS * 2);
    expect(paths).toHaveLength(1);
  });
  it("#625: the wait ends with the connection, and the reconnect catches up from the cursor", async () => {
    const s = await synced(10);
    s.event("main", sent(2, 12));
    s.setLive(false);
    await vi.advanceTimersByTimeAsync(CHAT_EVENT_GAP_GRACE_MS * 2);
    expect(paths).toEqual([]);
    s.setLive(true);
    answers.push({ head: 12, complete: true, events: [{ seq: 11, row: row(1, 11) }, { seq: 12, row: row(2, 12) }] });
    s.attached("main");
    await flush();
    expect(paths).toEqual(["/api/chat/events?room=main&after=10"]);
    expect(s.head("main")).toBe(12);
    s.event("main", sent(4, 14));
    s.setRooms([]); // the room left the screen during the wait
    await vi.advanceTimersByTimeAsync(CHAT_EVENT_GAP_GRACE_MS * 2);
    expect(paths).toHaveLength(1);
  });

  it("#625: reports the room back in step when a gap left by a read closes by itself", async () => {
    const s = await synced(10);
    hold = true;
    answers.push({ head: 12, complete: true, events: [{ seq: 11, row: row(1, 11) }, { seq: 12, row: row(2, 12) }] });
    s.event("main", { kind: "changed", topics: ["history"], head: 12 }, "changed");
    await flush();
    s.event("main", sent(4, 14), "message"); // live during the read; 13 is late
    pending.shift()!();
    await flush();
    expect(s.head("main")).toBe(12);
    expect(ready.get("main")).toBe(false); // the read ended behind
    expect(paths).toHaveLength(1); // and waits for 13 instead of reading again
    s.event("main", sent(3, 13), "message");
    expect(s.head("main")).toBe(14);
    expect(s.inStep("main")).toBe(true);
    expect(ready.get("main")).toBe(true);
    await vi.advanceTimersByTimeAsync(CHAT_EVENT_GAP_GRACE_MS * 2);
    expect(paths).toHaveLength(1);
  });
  it("#625: a number heard during a read and not remembered is read at once, not waited for", async () => {
    const s = await synced(10);
    hold = true;
    answers.push({ head: 12, complete: true, events: [] }, { head: 14, complete: true, events: [] });
    s.event("main", { kind: "changed", topics: ["history"], head: 12 }, "changed");
    await flush();
    s.event("main", { kind: "changed", topics: ["reactions"], messageId: ID(1), seq: 13 }, "changed");
    s.event("main", sent(4, 14), "message");
    pending.shift()!();
    await flush();
    expect(paths).toEqual(["/api/chat/events?room=main&after=10", "/api/chat/events?room=main&after=12"]);
    pending.shift()!();
    await flush();
    expect(s.head("main")).toBe(14);
    expect(ready.get("main")).toBe(true);
  });
  it("#625: an event the window would not dispatch is not remembered", async () => {
    const s = await synced(10);
    answers.push({ head: 12, complete: true, events: [] });
    s.event("main", sent(2, 12), "changed"); // a row under another message name: read at once
    await flush();
    expect(paths).toEqual(["/api/chat/events?room=main&after=10"]);
  });
  it("#625: stop() during the wait reads nothing and reports the room out of step", async () => {
    const s = await synced(10);
    s.event("main", sent(2, 12));
    s.stop();
    expect(ready.get("main")).toBe(false);
    await vi.advanceTimersByTimeAsync(CHAT_EVENT_GAP_GRACE_MS * 2);
    expect(paths).toEqual([]);
    s.event("main", sent(1, 11)); // nothing left to move or report
    expect(ready.get("main")).toBe(false);
  });
  it("#625: no wait starts beside a pending retry, and the retry reads from the cursor", async () => {
    const s = await synced(10);
    answers.push(503, { head: 14, complete: true, events: [] });
    s.event("main", { kind: "changed", topics: ["history"], head: 12 });
    await flush();
    expect(paths).toHaveLength(1);
    expect(ready.get("main")).toBe(false); // failed: a retry is due in CHAT_EVENT_RETRY_MS
    s.event("main", sent(4, 14));
    await vi.advanceTimersByTimeAsync(CHAT_EVENT_GAP_GRACE_MS * 2);
    expect(paths).toHaveLength(1); // neither a wait's read nor an early one
    // A late message that leaves the cursor behind does not report in step under a retry either.
    s.event("main", sent(1, 11));
    expect(ready.get("main")).toBe(false);
    await vi.advanceTimersByTimeAsync(CHAT_EVENT_RETRY_MS);
    expect(paths).toEqual(["/api/chat/events?room=main&after=10", "/api/chat/events?room=main&after=11"]);
    expect(s.head("main")).toBe(14);
    expect(ready.get("main")).toBe(true);
  });

  it("does not loop on a head claim the database never reaches", async () => {
    const s = await synced(10);
    answers.push({ head: 10, complete: true, events: [] });
    s.event("main", { kind: "changed", topics: ["history"], head: 99 });
    await flush();
    await flush();
    expect(paths).toEqual(["/api/chat/events?room=main&after=10"]);
    expect(s.inStep("main")).toBe(true);
  });

  it("repairs a gap too long to list with one full history read", async () => {
    const s = await synced(10);
    answers.push({ head: 400, complete: false, events: [] });
    s.event("main", { row: row(1, 400) });
    await flush();
    expect(reconciled).toEqual(["main"]);
    expect(s.head("main")).toBe(400);
    expect(ready.get("main")).toBe(true);
  });

  it("keeps the cursor across a disconnect and asks only for what came after it", async () => {
    const s = await synced(10);
    s.setLive(false);
    expect(ready.get("main")).toBe(false);
    s.event("main", { row: row(1, 99) }); // nothing reads while down
    expect(paths).toEqual([]);
    s.setLive(true);
    await flush();
    expect(paths).toEqual([]);
    answers.push({ head: 99, complete: true, events: [{ seq: 11, row: row(1, 11) }, { seq: 99, row: row(2, 99) }] });
    s.attached("main");
    await flush();
    expect(paths).toEqual(["/api/chat/events?room=main&after=10"]);
    expect(applied.at(-1)).toEqual({ room: "main", seqs: [11, 99] });
    expect(reconciled).toEqual([]);
    expect(ready.get("main")).toBe(true);
  });

  it("ignores an answer that arrives after the connection dropped", async () => {
    const s = await synced(10);
    hold = true;
    answers.push({ head: 12, complete: true, events: [{ seq: 12, row: row(2, 12) }] });
    s.event("main", { row: row(2, 12) });
    await flush();
    s.setLive(false);
    pending.shift()!();
    await flush();
    expect(applied).toEqual([]);
    expect(s.head("main")).toBe(10);
    expect(ready.get("main")).toBe(false);
  });

  it("re-syncs a cursor older than a day from scratch", async () => {
    const s = await synced(10);
    now += CHAT_EVENT_CURSOR_MAX_AGE_MS + 1;
    answers.push({ head: 50, complete: true, events: [] });
    s.event("main", { row: row(1, 12) });
    await flush();
    expect(paths).toEqual(["/api/chat/events?room=main"]);
    expect(reconciled).toEqual(["main"]);
  });

  it("stops for the session when the server has the stream off", async () => {
    const s = make();
    s.setRooms(["main", "social"]);
    s.setLive(true);
    answers.push(404);
    s.attached("main");
    s.attached("social");
    await flush();
    expect(s.enabled).toBe(false);
    expect(ready.get("main")).toBe(false);
    s.event("main", { row: row(1, 99) });
    s.attached("main");
    await flush();
    expect(paths).toHaveLength(2); // the two first syncs, then nothing
  });

  it("retries a failed read with backoff and stays out of step meanwhile", async () => {
    const s = make();
    s.setRooms(["main"]);
    s.setLive(true);
    answers.push(503, 503, { head: 3, complete: true, events: [] });
    s.attached("main");
    await flush();
    expect(ready.get("main")).toBe(false);
    await vi.advanceTimersByTimeAsync(CHAT_EVENT_RETRY_MS);
    expect(paths).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(CHAT_EVENT_RETRY_MS);
    expect(paths).toHaveLength(2); // doubled
    await vi.advanceTimersByTimeAsync(CHAT_EVENT_RETRY_MS);
    expect(paths).toHaveLength(3);
    expect(ready.get("main")).toBe(true);
  });

  it("follows the rooms on screen", async () => {
    const s = make();
    s.setLive(true);
    s.attached("main");
    s.attached("social");
    s.setRooms(["main"]);
    await flush();
    expect(paths).toEqual(["/api/chat/events?room=main"]);
    s.setRooms(["social"]);
    await flush();
    expect(ready.get("main")).toBe(false);
    expect(paths).toEqual(["/api/chat/events?room=main", "/api/chat/events?room=social"]);
  });
});

describe("ChatUpdateCoordinator with an in-step room", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });
  afterEach(() => vi.useRealTimers());
  it("relaxes only that room's history reader to five minutes, and only while live", async () => {
    const transport = vi.fn(async (_url: unknown, init?: RequestInit) =>
      Response.json({
        results: (JSON.parse(init!.body as string).paths as string[]).map((path) => ({ path, status: 200, data: {} })),
      }),
    );
    const c = new ChatUpdateCoordinator({ fetch: transport as typeof fetch, active: () => true, now: () => Date.now() });
    c.start();
    c.setHealthy(true);
    const seen: string[][] = [];
    c.onStreamRooms((rooms) => seen.push(rooms));
    const history = vi.fn(() => c.read("/api/chat/history?room=main"));
    const other = vi.fn(() => c.read("/api/chat/history?room=social"));
    c.watch(history, ["history"], true, 60000, undefined, "rooms", "main");
    c.watch(other, ["history"], true, 60000, undefined, "rooms", "social");
    expect(seen.at(-1)).toEqual(["main", "social"]);
    await vi.advanceTimersByTimeAsync(25);
    c.setStreamRoom("main", true);
    history.mockClear();
    other.mockClear();
    await vi.advanceTimersByTimeAsync(CHAT_STREAM_RECONCILE_MS - 1000);
    expect(history).toHaveBeenCalledTimes(0);
    expect(other.mock.calls.length).toBeGreaterThanOrEqual(4);
    await vi.advanceTimersByTimeAsync(2000);
    expect(history).toHaveBeenCalledTimes(1);
    // Ably drops: back to the fast fallback at once.
    c.setHealthy(false);
    history.mockClear();
    await vi.advanceTimersByTimeAsync(4100);
    expect(history.mock.calls.length).toBeGreaterThanOrEqual(2);
    // Out of step again: back to the minute.
    c.setHealthy(true);
    c.setStreamRoom("main", false);
    history.mockClear();
    await vi.advanceTimersByTimeAsync(61000);
    expect(history.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(history.mock.calls.length).toBeLessThanOrEqual(2);
    c.stop();
  });
});
