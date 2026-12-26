import { describe, it, expect, vi } from "vitest";
import { NO_ROOM_PRESENCE, joinRoomPresence, openRoomPresenceChannels, roomPresenceChannelName, type PresenceChannel, type RoomPresenceView } from "../chatSharedPresence";

/**
 * The Supabase client's own rules, which is what made the same room on two panes unsafe: the same
 * name gives the same channel back, a channel is subscribed once, listeners go on before that, and
 * removing it removes it for everyone.
 */
function fakeClient() {
  type Fake = PresenceChannel & { name: string; key: string; sync?: () => void; status?: (status: string) => void; state: Record<string, Array<{ guestId?: string }>>; tracked: string[] };
  const live = new Map<string, Fake>(), opened: string[] = [], removed: string[] = [];
  const client = {
    channel: (name: string, options: { config: { presence: { key: string } } }) => {
      const existing = live.get(name);
      if (existing) return existing;
      const channel: Fake = {
        name,
        key: options.config.presence.key,
        state: {},
        tracked: [],
        on(_type, _filter, callback) {
          if (channel.status) throw Error("listener added after subscribe");
          channel.sync = callback;
          return channel;
        },
        subscribe(callback) {
          if (channel.status) throw Error("subscribed twice");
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
      removed.push(channel.name);
      live.delete(channel.name);
    },
  };
  return { client, live, opened, removed };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("one presence channel per room for the whole window", () => {
  it("lets two panes show the same room on one channel, and closes it when the last one leaves", async () => {
    const { client, live, opened, removed } = fakeClient();
    const left: RoomPresenceView[] = [], right: RoomPresenceView[] = [];
    const leaveLeft = joinRoomPresence(client, "main", "alice", true, (view) => left.push(view));
    const leaveRight = joinRoomPresence(client, "main", "alice", true, (view) => right.push(view));
    expect(opened).toEqual([roomPresenceChannelName("main")]);
    expect(openRoomPresenceChannels()).toBe(1);
    const channel = live.get(roomPresenceChannelName("main"))!;
    expect(channel.key).toBe("alice");
    channel.status!("SUBSCRIBED");
    await settle();
    expect(channel.tracked).toEqual(["alice"]);
    channel.state = { alice: [{ guestId: "alice" }], bob: [{ guestId: "bob" }] };
    channel.sync!();
    for (const seen of [left, right]) expect(seen.at(-1)).toMatchObject({ chatterCount: 2, presenceReady: true });
    expect([...left.at(-1)!.onlineMemberIds].sort()).toEqual(["alice", "bob"]);
    // One pane goes (swiped to another card): the other keeps its channel and its updates.
    leaveLeft();
    expect(removed).toEqual([]);
    channel.state = { alice: [{ guestId: "alice" }] };
    channel.sync!();
    expect(right.at(-1)!.chatterCount).toBe(1);
    expect(left.at(-1)!.chatterCount).toBe(2);
    leaveRight();
    expect(removed).toEqual([roomPresenceChannelName("main")]);
    expect(openRoomPresenceChannels()).toBe(0);
    // Leaving twice does nothing more.
    leaveRight();
    expect(removed).toHaveLength(1);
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

  it("opens a separate channel for each room, and a fresh one after everyone has left", () => {
    const { client, opened, removed } = fakeClient();
    const leaveMain = joinRoomPresence(client, "main", "alice", true, () => {});
    const leaveSocial = joinRoomPresence(client, "social", "alice", true, () => {});
    expect(opened).toEqual([roomPresenceChannelName("main"), roomPresenceChannelName("social")]);
    leaveMain();
    expect(removed).toEqual([roomPresenceChannelName("main")]);
    const leaveAgain = joinRoomPresence(client, "main", "alice", true, () => {});
    expect(opened).toHaveLength(3);
    leaveSocial(); leaveAgain();
    expect(openRoomPresenceChannels()).toBe(0);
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
