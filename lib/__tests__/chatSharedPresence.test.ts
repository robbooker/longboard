import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NO_ROOM_PRESENCE, ROOM_PRESENCE_LINGER_MS, forgetRoomPresenceForTests, joinRoomPresence, openRoomPresenceChannels, roomPresenceChannelName, type PresenceChannel, type RoomPresenceView } from "../chatSharedPresence";

/**
 * The Supabase client's own rules, which is what made the same room on two panes unsafe: the same
 * name gives the same channel back, listeners go on before subscribing, removing a channel removes
 * it for everyone, and removal takes a round trip to the server. Until that round trip is over the
 * leaving channel is still the one handed back for its name, and subscribing to it does nothing.
 */
function fakeClient() {
  type Fake = PresenceChannel & { name: string; key: string; state: Record<string, Array<{ guestId?: string }>>; tracked: string[]; phase: "closed" | "joined" | "leaving"; sync?: () => void; status?: (status: string) => void; subscribes: number };
  const live = new Map<string, Fake>(), opened: string[] = [], removed: string[] = [];
  /** Removals waiting for the server: call one to let it finish. */
  const acks: Array<() => void> = [];
  const client = {
    channel: (name: string, options: { config: { presence: { key: string } } }) => {
      const existing = live.get(name);
      if (existing) return existing;
      const channel: Fake = {
        name,
        key: options.config.presence.key,
        state: {},
        tracked: [],
        phase: "closed",
        subscribes: 0,
        on(_type, _filter, callback) {
          if (channel.phase !== "closed") throw Error("listener added after subscribe");
          channel.sync = callback;
          return channel;
        },
        subscribe(callback) {
          channel.subscribes += 1;
          // As the real client: only a closed channel joins. Anything else is silently ignored.
          if (channel.phase !== "closed") return channel;
          channel.phase = "joined";
          channel.status = callback;
          return channel;
        },
        presenceState: () => channel.state,
        track: async (payload) => void channel.tracked.push(payload.guestId),
      };
      live.set(name, channel);
      opened.push(name);
      return channel;
    },
    removeChannel: (channel: Fake) => {
      channel.phase = "leaving";
      return new Promise<string>((resolve) =>
        acks.push(() => {
          removed.push(channel.name);
          if (live.get(channel.name) === channel) live.delete(channel.name);
          resolve("ok");
        }),
      );
    },
  };
  const ack = async () => {
    acks.shift()?.();
    await settle();
  };
  return { client, live, opened, removed, acks, ack };
}
const settle = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};
const main = roomPresenceChannelName("main");
const waitOut = () => vi.advanceTimersByTime(ROOM_PRESENCE_LINGER_MS + 1);

describe("one presence channel per room for the whole window", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    forgetRoomPresenceForTests();
    vi.useRealTimers();
  });

  it("lets two panes show the same room on one channel, and closes it a little after the last one leaves", async () => {
    const { client, live, opened, removed, acks, ack } = fakeClient();
    const left: RoomPresenceView[] = [], right: RoomPresenceView[] = [];
    const leaveLeft = joinRoomPresence(client, "main", "alice", true, (view) => left.push(view));
    const leaveRight = joinRoomPresence(client, "main", "alice", true, (view) => right.push(view));
    expect(opened).toEqual([main]);
    expect(openRoomPresenceChannels()).toBe(1);
    const channel = live.get(main)!;
    expect(channel.key).toBe("alice");
    expect(channel.subscribes).toBe(1);
    channel.status!("SUBSCRIBED");
    await settle();
    expect(channel.tracked).toEqual(["alice"]);
    channel.state = { alice: [{ guestId: "alice" }], bob: [{ guestId: "bob" }] };
    channel.sync!();
    for (const seen of [left, right]) expect(seen.at(-1)).toMatchObject({ chatterCount: 2, presenceReady: true });
    expect([...left.at(-1)!.onlineMemberIds].sort()).toEqual(["alice", "bob"]);
    // One pane goes (swiped to another card): the other keeps its channel and its updates.
    leaveLeft();
    waitOut();
    expect(acks).toHaveLength(0);
    channel.state = { alice: [{ guestId: "alice" }] };
    channel.sync!();
    expect(right.at(-1)!.chatterCount).toBe(1);
    expect(left.at(-1)!.chatterCount).toBe(2);
    // The last one goes: still open for a moment, then closed.
    leaveRight();
    expect(acks).toHaveLength(0);
    vi.advanceTimersByTime(ROOM_PRESENCE_LINGER_MS - 1);
    expect(acks).toHaveLength(0);
    vi.advanceTimersByTime(2);
    expect(acks).toHaveLength(1);
    expect(openRoomPresenceChannels()).toBe(0);
    await ack();
    expect(removed).toEqual([main]);
    // Leaving twice does nothing more.
    leaveRight();
    waitOut();
    expect(acks).toHaveLength(0);
  });

  it("a quick flip away and back keeps the open channel: nothing is closed, the count stays, the member stays tracked", async () => {
    const { client, live, opened, acks } = fakeClient();
    const first: RoomPresenceView[] = [], back: RoomPresenceView[] = [];
    const leave = joinRoomPresence(client, "main", "alice", true, (view) => first.push(view));
    const channel = live.get(main)!;
    channel.status!("SUBSCRIBED");
    await settle();
    channel.state = { alice: [{ guestId: "alice" }], bob: [{ guestId: "bob" }] };
    channel.sync!();
    leave();
    vi.advanceTimersByTime(ROOM_PRESENCE_LINGER_MS / 2);
    const leaveBack = joinRoomPresence(client, "main", "alice", true, (view) => back.push(view));
    // Known at once, from the channel that never closed.
    expect(back).toHaveLength(1);
    expect(back[0]).toMatchObject({ chatterCount: 2, presenceReady: true });
    waitOut();
    expect(acks).toHaveLength(0);
    expect(opened).toEqual([main]);
    expect(channel.subscribes).toBe(1);
    expect(channel.tracked).toEqual(["alice"]);
    channel.state = { alice: [{ guestId: "alice" }] };
    channel.sync!();
    expect(back.at(-1)!.chatterCount).toBe(1);
    leaveBack();
  });

  it("coming back while the old channel is still closing waits for it, then opens a fresh one that works", async () => {
    const { client, live, opened, acks, ack } = fakeClient();
    const leave = joinRoomPresence(client, "main", "alice", true, () => {});
    const old = live.get(main)!;
    old.status!("SUBSCRIBED");
    await settle();
    leave();
    waitOut();
    // The removal is on its way to the server; the client still hands the leaving channel back.
    expect(acks).toHaveLength(1);
    expect(old.phase).toBe("leaving");
    const seen: RoomPresenceView[] = [];
    const leaveBack = joinRoomPresence(client, "main", "alice", true, (view) => seen.push(view));
    await settle();
    // Not subscribed to the leaving channel (that would do nothing, and the room would stay blank).
    expect(old.subscribes).toBe(1);
    expect(opened).toEqual([main]);
    expect(seen).toEqual([NO_ROOM_PRESENCE]);
    await ack();
    expect(opened).toEqual([main, main]);
    const fresh = live.get(main)!;
    expect(fresh).not.toBe(old);
    expect(fresh.phase).toBe("joined");
    fresh.status!("SUBSCRIBED");
    await settle();
    expect(fresh.tracked).toEqual(["alice"]);
    fresh.state = { alice: [{ guestId: "alice" }], bob: [{ guestId: "bob" }] };
    fresh.sync!();
    expect(seen.at(-1)).toMatchObject({ chatterCount: 2, presenceReady: true });
    // A late word from the old channel changes nothing.
    old.status!("CLOSED");
    old.sync!();
    expect(seen.at(-1)).toMatchObject({ chatterCount: 2, presenceReady: true });
    leaveBack();
  });

  it("leaving again before the old channel has closed opens nothing", async () => {
    const { client, opened, acks, ack } = fakeClient();
    joinRoomPresence(client, "main", "alice", true, () => {})();
    waitOut();
    expect(acks).toHaveLength(1);
    const leave = joinRoomPresence(client, "main", "alice", true, () => {});
    leave();
    waitOut();
    await ack();
    expect(opened).toEqual([main]);
    expect(acks).toHaveLength(0);
    expect(openRoomPresenceChannels()).toBe(0);
  });

  it("gives a pane that joins late what is already known", () => {
    const { client, live } = fakeClient();
    const first = vi.fn(), late = vi.fn();
    const leaveFirst = joinRoomPresence(client, "social", "alice", true, first);
    expect(first).toHaveBeenLastCalledWith(NO_ROOM_PRESENCE);
    const channel = live.get(roomPresenceChannelName("social"))!;
    channel.status!("SUBSCRIBED");
    channel.state = { alice: [{ guestId: "alice" }] };
    channel.sync!();
    const leaveLate = joinRoomPresence(client, "social", "alice", true, late);
    expect(late).toHaveBeenCalledTimes(1);
    expect(late.mock.calls[0][0]).toMatchObject({ chatterCount: 1, presenceReady: true });
    leaveFirst(); leaveLate();
  });

  it("opens a separate channel for each room, and a fresh one once the old one has closed", async () => {
    const { client, opened, removed, ack } = fakeClient();
    const leaveMain = joinRoomPresence(client, "main", "alice", true, () => {});
    const leaveSocial = joinRoomPresence(client, "social", "alice", true, () => {});
    expect(opened).toEqual([main, roomPresenceChannelName("social")]);
    leaveMain();
    waitOut();
    await ack();
    expect(removed).toEqual([main]);
    const leaveAgain = joinRoomPresence(client, "main", "alice", true, () => {});
    expect(opened).toHaveLength(3);
    leaveSocial(); leaveAgain();
    waitOut();
    expect(openRoomPresenceChannels()).toBe(0);
  });

  it("a room kept for a moment under another identity is closed before the new identity opens it", async () => {
    const { client, live, opened, ack } = fakeClient();
    joinRoomPresence(client, "main", "", false, () => {})();
    const guest = live.get(main)!;
    // Signed in a moment later: the same room, a different identity, so a different channel is needed.
    const leave = joinRoomPresence(client, "main", "alice", true, () => {});
    await settle();
    expect(guest.phase).toBe("leaving");
    expect(opened).toEqual([main]);
    await ack();
    expect(live.get(main)).not.toBe(guest);
    expect(live.get(main)!.key).toBe("alice");
    leave();
  });

  it("counts the member as present only once their identity is known, and says when the channel drops", async () => {
    const { client, live } = fakeClient();
    const seen: RoomPresenceView[] = [];
    const leaveWatcher = joinRoomPresence(client, "gainers", "alice", false, (view) => seen.push(view));
    const channel = live.get(roomPresenceChannelName("gainers"))!;
    channel.status!("SUBSCRIBED");
    await settle();
    expect(channel.tracked).toEqual([]);
    // A second pane whose member is known: now they are tracked, once.
    const leaveKnown = joinRoomPresence(client, "gainers", "alice", true, () => {});
    await settle();
    expect(channel.tracked).toEqual(["alice"]);
    channel.state = { alice: [{ guestId: "alice" }] };
    channel.sync!();
    expect(seen.at(-1)!.presenceReady).toBe(true);
    channel.status!("CHANNEL_ERROR");
    expect(seen.at(-1)).toMatchObject({ presenceReady: false, chatterCount: 1 });
    // Back again: tracked again.
    channel.status!("SUBSCRIBED");
    await settle();
    expect(channel.tracked).toEqual(["alice", "alice"]);
    leaveWatcher(); leaveKnown();
  });

  it("a visitor with no identity watches under a key of their own and is never tracked", async () => {
    const { client, live } = fakeClient();
    const leave = joinRoomPresence(client, "social", "", false, () => {});
    const channel = live.get(roomPresenceChannelName("social"))!;
    expect(channel.key).toMatch(/^observer-/);
    channel.status!("SUBSCRIBED");
    await settle();
    expect(channel.tracked).toEqual([]);
    leave();
  });
});
