// One presence channel per room for the whole window.
//
// Card stacks let the same room be on screen in two panes at once. The Supabase client hands back
// the channel it already has when asked for the same name again, so two panes each "opening" the
// room's presence channel were really sharing one without knowing it: the second could not add its
// listener to a channel that was already subscribed, and whichever pane closed first took the
// channel away from the other. Here every pane showing a room joins the one channel, and it is
// closed when the last of them leaves.
import { countChatters } from "./publicChat";

export type RoomPresenceView = { chatterCount: number; presenceReady: boolean; onlineMemberIds: Set<string> };
export const NO_ROOM_PRESENCE: RoomPresenceView = { chatterCount: 0, presenceReady: false, onlineMemberIds: new Set() };

/** The little of a Supabase realtime channel this needs (so it can be tested without one). */
export type PresenceChannel = {
  on: (type: "presence", filter: { event: "sync" }, callback: () => void) => PresenceChannel;
  subscribe: (callback: (status: string) => void) => unknown;
  presenceState: () => Record<string, Array<{ guestId?: string }>>;
  track: (payload: { guestId: string; onlineAt: string }) => Promise<unknown>;
};
export type PresenceClient<C extends PresenceChannel = PresenceChannel> = {
  channel: (name: string, options: { config: { presence: { key: string } } }) => C;
  removeChannel: (channel: C) => unknown;
};

type Entry = {
  channel: PresenceChannel;
  remove: () => void;
  listeners: Map<(view: RoomPresenceView) => void, boolean>;
  view: RoomPresenceView;
  subscribed: boolean;
  tracked: boolean;
};
const rooms = new Map<string, Entry>();

export const roomPresenceChannelName = (room: string) => `longboard-public-chat-presence-${room}`;

/**
 * Joins a room's presence. `listener` is told who is there now and on every change. `canTrack`:
 * this pane's member is known, so they count as present. Returns the way to leave.
 */
export function joinRoomPresence<C extends PresenceChannel>(client: PresenceClient<C>, room: string, guestId: string, canTrack: boolean, listener: (view: RoomPresenceView) => void): () => void {
  const key = `${room}\n${guestId}`;
  let entry = rooms.get(key);
  if (!entry) {
    const channel = client.channel(roomPresenceChannelName(room), {
      config: { presence: { key: guestId || `observer-${crypto.randomUUID()}` } },
    });
    const made: Entry = { channel, remove: () => void client.removeChannel(channel), listeners: new Map(), view: NO_ROOM_PRESENCE, subscribed: false, tracked: false };
    entry = made;
    rooms.set(key, made);
    const tell = (view: RoomPresenceView) => {
      made.view = view;
      for (const each of [...made.listeners.keys()]) each(view);
    };
    channel
      .on("presence", { event: "sync" }, () => {
        const presence = channel.presenceState() ?? {};
        tell({
          chatterCount: countChatters(presence),
          presenceReady: true,
          onlineMemberIds: new Set(
            Object.values(presence)
              .flat()
              .map((item) => item.guestId)
              .filter((id): id is string => typeof id === "string"),
          ),
        });
      })
      .subscribe((status) => {
        if (rooms.get(key) !== made) return;
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          made.subscribed = false;
          made.tracked = false;
          tell({ ...made.view, presenceReady: false });
          return;
        }
        if (status !== "SUBSCRIBED") return;
        made.subscribed = true;
        track(made, guestId);
      });
  }
  entry.listeners.set(listener, canTrack);
  listener(entry.view);
  track(entry, guestId);
  const joined = entry;
  return () => {
    joined.listeners.delete(listener);
    if (joined.listeners.size || rooms.get(key) !== joined) return;
    rooms.delete(key);
    joined.remove();
  };
}

function track(entry: Entry, guestId: string) {
  if (!entry.subscribed || entry.tracked || !guestId || ![...entry.listeners.values()].some(Boolean)) return;
  entry.tracked = true;
  void entry.channel.track({ guestId, onlineAt: new Date().toISOString() }).catch(() => {
    entry.tracked = false;
  });
}

/** For tests: how many room presence channels are open in this window. */
export const openRoomPresenceChannels = () => rooms.size;
