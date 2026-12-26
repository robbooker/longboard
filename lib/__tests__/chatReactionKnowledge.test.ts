import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  REACTION_ARRIVAL_MEMORY_MS,
  REACTION_NEW_MESSAGE_MAX_AGE_MS,
  REACTION_READ_DELAY_MS,
  REACTION_READ_SPREAD_MS,
  ReactionKnowledge,
  reactionReadDelay,
} from "@/lib/chatReactionKnowledge";
import { ChatUpdateCoordinator } from "@/lib/chatUpdateCoordinator";
import { ChatEventStream, type ChatStreamEvent } from "@/lib/chatEventStream";
import { ablyRoomEventActions } from "@/lib/chatRealtimeChannels";
import type { ChatRoom } from "@/lib/publicChat";

// Speed A1: which reactions a window may keep without reading again, and which signal brings each
// change it did not read. The rules are in lib/chatReactionKnowledge.ts; the provider that uses
// them is components/chat/MessageReactions.tsx (its wiring is checked at the end, and end to end
// by scripts/tests/chat-event-stream-browser.mjs).
const ERA = 7;
const A = "room:social:a";
const B = "room:social:b";
const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("a row that comes back on screen", () => {
  it("is not read again once its reactions were read while the stream covers the room", () => {
    const k = new ReactionKnowledge();
    expect(k.knows(A, ERA, true)).toBe(false); // never read: it is read
    const read = k.readStarted([A, B], ERA);
    k.readAnswered(read, [A, B], ERA);
    k.readEnded(read);
    expect(k.knows(A, ERA, true)).toBe(true);
    expect(k.knows(B, ERA, true)).toBe(true);
  });
  it("is read again when its room is not covered now, or was not when the read was answered", () => {
    const k = new ReactionKnowledge();
    const read = k.readStarted([A, B], ERA);
    k.readAnswered(read, [A], ERA); // the provider passes only the messages of covered rooms
    expect(k.knows(A, ERA, false)).toBe(false);
    expect(k.knows(B, ERA, true)).toBe(false);
  });
  it("a reaction added while the row was off screen: its signal forgets the answer, so the row reads again", () => {
    const k = new ReactionKnowledge();
    const read = k.readStarted([A, B], ERA);
    k.readAnswered(read, [A, B], ERA);
    k.readEnded(read);
    k.signal(A); // the row is off screen: nothing is read now
    expect(k.knows(A, ERA, true)).toBe(false);
    expect(k.knows(B, ERA, true)).toBe(true); // only the signalled message
  });
  it("a signal that arrives while the read is on its way spoils that read (it may hold the older answer)", () => {
    const k = new ReactionKnowledge();
    const read = k.readStarted([A, B], ERA);
    k.signal(A);
    k.readAnswered(read, [A, B], ERA);
    k.readEnded(read);
    expect(k.knows(A, ERA, true)).toBe(false);
    expect(k.knows(B, ERA, true)).toBe(true);
    // The read the signal itself starts settles it again.
    const again = k.readStarted([A], ERA);
    k.readAnswered(again, [A], ERA);
    expect(k.knows(A, ERA, true)).toBe(true);
  });
  it("forgets everything when a signal may have been missed, and a read begun before that settles nothing", () => {
    const k = new ReactionKnowledge();
    const first = k.readStarted([A], ERA);
    k.readAnswered(first, [A], ERA);
    const slow = k.readStarted([B], ERA);
    k.forgetAll(); // hidden tab, offline, a full reload, a signal naming no message
    k.readAnswered(slow, [B], ERA);
    expect(k.knows(A, ERA, true)).toBe(false);
    expect(k.knows(B, ERA, true)).toBe(false);
    const after = k.readStarted([B], ERA);
    k.readAnswered(after, [B], ERA);
    expect(k.knows(B, ERA, true)).toBe(true);
  });
  it("an answer from another stream era is never relied on", () => {
    const k = new ReactionKnowledge();
    const read = k.readStarted([A], ERA);
    k.readAnswered(read, [A], ERA);
    expect(k.knows(A, ERA + 1, true)).toBe(false); // the stream left step (or changed) since
    const across = k.readStarted([B], ERA);
    k.readAnswered(across, [B], ERA + 1); // the era moved while the read was on its way
    expect(k.knows(B, ERA + 1, true)).toBe(false);
    expect(k.knows(B, ERA, true)).toBe(false);
  });
  it("a read never settles a message it did not ask for", () => {
    const k = new ReactionKnowledge();
    const read = k.readStarted([A], ERA);
    k.readAnswered(read, [A, B], ERA);
    expect(k.knows(B, ERA, true)).toBe(false);
  });
});

describe("a message that has just arrived live", () => {
  let now = 1_000_000;
  const k = () => new ReactionKnowledge(() => now);
  beforeEach(() => {
    now = 1_000_000;
  });
  it("is taken as having no reactions (no read) when it arrives live and in step", () => {
    const known = k();
    expect(known.newMessage(A, ERA, true, now - 300)).toBe(true);
    expect(known.knows(A, ERA, true)).toBe(true);
  });
  it("is read as before when the stream is not in step, or the message is not recent", () => {
    const known = k();
    expect(known.newMessage(A, ERA, false, now)).toBe(false);
    expect(known.knows(A, ERA, true)).toBe(false);
    expect(known.newMessage(B, ERA, true, now - REACTION_NEW_MESSAGE_MAX_AGE_MS - 1)).toBe(false);
    expect(known.newMessage("c", ERA, true, Number.NaN)).toBe(false); // no usable timestamp
    expect(known.knows(B, ERA, true)).toBe(false);
  });
  it("a reaction in the same instant, signal after the message: the signal forgets 'none', the row reads", () => {
    const known = k();
    expect(known.newMessage(A, ERA, true, now)).toBe(true);
    known.signal(A); // before the row is even on screen
    expect(known.knows(A, ERA, true)).toBe(false);
  });
  it("a reaction in the same instant, signal BEFORE the message (it overtook the publish): never taken as none", () => {
    const known = k();
    known.signal(A);
    expect(known.newMessage(A, ERA, true, now)).toBe(false);
    expect(known.knows(A, ERA, true)).toBe(false);
    // Still so a good while later, and after everything else was forgotten.
    now += 10 * 60 * 1000;
    known.forgetAll();
    expect(known.newMessage(A, ERA, true, now)).toBe(false);
  });
  it("keeps the signals of many other messages without forgetting a recent one", () => {
    const known = k();
    known.signal(A);
    for (let i = 0; i < 2000; i++) known.signal(`other:${i}`);
    expect(known.newMessage(A, ERA, true, now)).toBe(false);
  });
  it("the same message arriving twice does not undo what a read found", () => {
    const known = k();
    expect(known.newMessage(A, ERA, true, now)).toBe(true);
    expect(known.newMessage(A, ERA, true, now)).toBe(false); // already known: the provider writes nothing
    expect(known.knows(A, ERA, true)).toBe(true);
  });
  it("is remembered as just arrived for a short while, so a first read every window makes is spread", () => {
    const known = k();
    expect(known.justArrived(A)).toBe(false);
    known.newMessage(A, ERA, false, now);
    expect(known.justArrived(A)).toBe(true);
    now += REACTION_ARRIVAL_MEMORY_MS + 1;
    expect(known.justArrived(A)).toBe(false);
  });
});

describe("when the reads are sent", () => {
  it("a row scrolled into view is read after the same short delay as before", () => {
    expect(REACTION_READ_DELAY_MS).toBe(50);
    expect(reactionReadDelay(false, () => 0.99)).toBe(50);
  });
  it("a read every window makes at once waits a random extra moment, never long", () => {
    expect(reactionReadDelay(true, () => 0)).toBe(50);
    expect(reactionReadDelay(true, () => 0.5)).toBe(50 + REACTION_READ_SPREAD_MS / 2);
    expect(reactionReadDelay(true, () => 0.999999)).toBeLessThan(50 + REACTION_READ_SPREAD_MS);
    expect(REACTION_READ_SPREAD_MS).toBeLessThanOrEqual(1000);
  });
  it("300 windows no longer ask in the same instant: no 50 ms holds more than a tenth of them", () => {
    let seed = 42;
    const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
    const slots = new Map<number, number>();
    for (let i = 0; i < 300; i++) {
      const slot = Math.floor(reactionReadDelay(true, random) / 50);
      slots.set(slot, (slots.get(slot) ?? 0) + 1);
    }
    expect(Math.max(...slots.values())).toBeLessThanOrEqual(36); // before: all 300 in one
    expect(slots.size).toBeGreaterThanOrEqual(12);
  });
});

describe("the stream era (ChatUpdateCoordinator)", () => {
  let coordinator: ChatUpdateCoordinator;
  beforeEach(() => {
    vi.useFakeTimers();
    coordinator = new ChatUpdateCoordinator({ fetch: vi.fn() as unknown as typeof fetch, active: () => true, now: () => Date.now() });
    coordinator.start();
    coordinator.setHealthy(true);
    coordinator.setStreamCover(() => true);
    coordinator.setStreamRoom("social", true, { pins: true, reactions: true, state: true });
  });
  afterEach(() => {
    coordinator.stop();
    vi.useRealTimers();
  });
  it("stands still while nothing about the stream changes", () => {
    const era = coordinator.streamEra();
    coordinator.setStreamRoom("social", true, { pins: true, reactions: true, state: true }); // the same again
    coordinator.setHealthy(true);
    coordinator.setPollingRoom(false);
    coordinator.invalidate("reactions");
    expect(coordinator.streamEra()).toBe(era);
    expect(coordinator.streamInStep("social")).toBe(true);
  });
  it.each([
    ["a room leaves step", (c: ChatUpdateCoordinator) => c.setStreamRoom("social", false)],
    ["another room enters step", (c: ChatUpdateCoordinator) => c.setStreamRoom("main", true, true)],
    ["what is numbered in a room changes", (c: ChatUpdateCoordinator) => c.setStreamRoom("social", true, { pins: true })],
    ["the live connection drops", (c: ChatUpdateCoordinator) => c.setHealthy(false)],
    ["the room starts being polled", (c: ChatUpdateCoordinator) => c.setPollingRoom(true)],
    ["the stream is replaced", (c: ChatUpdateCoordinator) => c.setStreamCover(undefined)],
    ["the coordinator stops", (c: ChatUpdateCoordinator) => c.stop()],
  ])("moves when %s", (_name, change) => {
    const era = coordinator.streamEra();
    change(coordinator);
    expect(coordinator.streamEra()).toBeGreaterThan(era);
  });
  it("leaving step and coming back is a new era: an answer kept across it is read again", () => {
    const k = new ReactionKnowledge();
    const read = k.readStarted([A], coordinator.streamEra());
    k.readAnswered(read, [A], coordinator.streamEra());
    expect(k.knows(A, coordinator.streamEra(), coordinator.streamInStep("social"))).toBe(true);
    coordinator.setStreamRoom("social", false); // the connection dropped, or the room left the screen
    expect(k.knows(A, coordinator.streamEra(), coordinator.streamInStep("social"))).toBe(false);
    coordinator.setStreamRoom("social", true, { pins: true, reactions: true, state: true });
    expect(coordinator.streamInStep("social")).toBe(true);
    expect(k.knows(A, coordinator.streamEra(), true)).toBe(false);
  });
});

describe("which signal brings a reaction this window did not read", () => {
  const room: ChatRoom = "social";
  const message = (seq: number) => ({ kind: "message", eventType: "INSERT", row: { id: id(seq), room_slug: room, event_seq: seq } });
  const reaction = (messageId: string, seq: number) => ({ kind: "changed", topics: ["reactions"], messageId, seq });
  /** What the page does with one live Ably event (useAblyRoomEvents): the window events it dispatches. */
  const live = (name: string, data: unknown, numbered = true) => ablyRoomEventActions(room, [room], name, data, { numbered, pins: true, state: true });

  it("live, in order: the message's row event, then a reaction event naming that message", () => {
    const row = live("message", message(10));
    expect(row.detail).toMatchObject({ eventType: "INSERT", numbered: true, via: "ably", new: { id: id(10), room_slug: room } });
    expect(row.detail?.caughtUp).toBeUndefined();
    expect(live("changed", reaction(id(10), 11)).reaction).toEqual({ room, messageId: id(10) });
  });
  it("a reaction to a message of a room not on screen is not signalled (so nothing of that room is ever kept)", () => {
    expect(ablyRoomEventActions(room, ["main"], "changed", reaction(id(10), 11), { numbered: false, pins: false }).reaction).toBeUndefined();
  });
  it("a row that reaches the window through a catch-up is not a live arrival", () => {
    const row = ablyRoomEventActions(room, [room], "message", message(10), { numbered: true, pins: true, state: true, caughtUp: true });
    expect(row.detail).toMatchObject({ caughtUp: true, via: "catchup" });
  });
  it("a reaction signal that never arrived: the next numbered event shows the gap and the catch-up names the message", async () => {
    const applied: ChatStreamEvent[] = [];
    const reconciled: boolean[] = [];
    const answers = [
      { head: 10, complete: true, events: [], pins: 0, state: 0 }, // first sync
      { head: 12, complete: true, events: [{ seq: 11, reactionsId: id(10) }, { seq: 12, row: { id: id(12), room_slug: room, event_seq: 12 } }], pins: 0, state: 0 },
    ];
    const stream = new ChatEventStream({
      read: async () => Response.json(answers.shift()),
      apply: (_room, events) => void applied.push(...events),
      reconcile: (_room, fresh) => void reconciled.push(fresh),
      ready: () => undefined,
      now: () => Date.now(),
    });
    stream.setRooms([room]);
    stream.setLive(true);
    stream.attached(room);
    await vi.waitFor(() => expect(stream.inStep(room)).toBe(true));
    expect(reconciled).toEqual([true]); // a fresh cursor: every reader reads once (the provider forgets all)
    // Message 10's reaction (number 11) is lost on the way. Message 12 arrives: the cursor is behind.
    stream.event(room, message(12), "message");
    await vi.waitFor(() => expect(applied.length).toBe(2), { timeout: 2000 });
    expect(applied[0]).toEqual({ seq: 11, reactionsId: id(10) }); // dispatched as a reaction event for message 10
    expect(stream.inStep(room)).toBe(true);
    stream.stop();
  });
  it("a gap too long to list asks every reader of the room to read again (the provider then forgets all)", async () => {
    const reconciled: boolean[] = [];
    const answers = [
      { head: 10, complete: true, events: [], pins: 0, state: 0 },
      { head: 500, complete: false, events: [], pins: 0, state: 0 },
    ];
    const stream = new ChatEventStream({
      read: async () => Response.json(answers.shift()),
      apply: () => undefined,
      reconcile: (_room, fresh) => void reconciled.push(fresh),
      ready: () => undefined,
      now: () => Date.now(),
    });
    stream.setRooms([room]);
    stream.setLive(true);
    stream.attached(room);
    await vi.waitFor(() => expect(stream.inStep(room)).toBe(true));
    stream.event(room, reaction(id(3), 499), "changed");
    await vi.waitFor(() => expect(reconciled).toEqual([true, false]));
    stream.stop();
  });
});

describe("the provider uses these rules (components/chat/MessageReactions.tsx)", () => {
  const source = readFileSync("components/chat/MessageReactions.tsx", "utf8");
  const part = (from: string, to: string) => {
    const start = source.indexOf(from);
    expect(start, from).toBeGreaterThan(-1);
    const end = source.indexOf(to, start);
    expect(end, to).toBeGreaterThan(start);
    return source.slice(start, end);
  };
  it("relies on an answer only for a room whose stream is in step with reactions numbered", () => {
    const covered = part("const covered = useCallback(", "const read = useCallback(");
    expect(covered).toContain('target.kind === "room"');
    expect(covered).toContain("updates.streamInStep(target.room)");
    expect(covered).toContain('updates.streamCovers(target.room, "reactions")');
  });
  it("a row skips its read only when the answer is on screen and still known", () => {
    const register = part("const register = useCallback(", "useEffect(() => {");
    expect(register).toContain("key in store.get() && knowledge.knows(key, updates?.streamEra() ?? 0, covered(target))");
    expect(register).toContain("if (!item && !known) queue(key, knowledge.justArrived(key));");
  });
  it("only an answered read settles anything; a failed one does not", () => {
    const read = part("const read = useCallback(", "// Everything on screen");
    expect(read).toContain("knowledge.readStarted(list.map(keyOf), updates?.streamEra() ?? 0)");
    expect(read).toContain("apply(batch, {}, false);");
    expect(read).toMatch(/if \(answered\)\s+knowledge\.readAnswered\(mark, batch\.filter\(covered\)\.map\(keyOf\)/);
    expect(read).toContain("knowledge.readEnded(mark);");
  });
  it("every reaction signal is taken off screen too, and one naming no message forgets everything", () => {
    const signal = part("const signal = (event: Event) => {", "const arrival = (event: Event) => {");
    expect(signal).toContain("if (!room || !messageId) return knowledge.forgetAll();");
    expect(signal.indexOf("knowledge.signal(key);")).toBeLessThan(signal.indexOf("if (targets.current.has(key)) queue(key, true);"));
    expect(signal.indexOf("knowledge.signal(key);")).toBeGreaterThan(-1);
  });
  it("forgets everything on a full reload, a hidden tab and going offline", () => {
    expect(part("const load = useCallback(", "if (document.hidden) return;")).toContain("knowledge.forgetAll();");
    expect(part("const visibility = () => {", "reading.current?.abort();")).toMatch(/if \(document\.hidden\) \{[^}]*knowledge\.forgetAll\(\);/);
    expect(source).toContain("const offline = () => knowledge.forgetAll();");
    expect(source).toContain('window.addEventListener("offline", offline);');
  });
  it("takes a new message as 'no reactions' only when it is live, numbered, not caught up, covered and not on screen yet", () => {
    const arrival = part("const arrival = (event: Event) => {", "const offline = ");
    expect(arrival).toContain('if (detail?.eventType !== "INSERT" || !room || typeof messageId !== "string") return;');
    expect(arrival).toContain('const live = detail.via === "ably" && detail.numbered === true && !detail.caughtUp;');
    expect(arrival).toContain("const fresh = live && covered(target) && !targets.current.has(key) && !(key in store.get());");
    expect(arrival).toContain("if (knowledge.newMessage(key, updates?.streamEra() ?? 0, fresh, created))");
    expect(source).toContain('window.addEventListener("chat-room-event", arrival);');
  });
  it("a read waiting when the tab is hidden is kept and sent when the tab is shown", () => {
    const queue = part("const queue = useCallback(", "const register = useCallback(");
    expect(queue.indexOf("if (document.hidden) return;")).toBeLessThan(queue.indexOf("pending.current.clear();"));
    expect(queue.indexOf("if (document.hidden) return;")).toBeGreaterThan(-1);
    expect(source).toContain("if (pending.current.size) queue();");
  });
});
