// One presence channel per room for the whole window.
//
// Card stacks let the same room be on screen in two panes at once. The Supabase client hands back
// the channel it already has when asked for the same name again, so two panes each "opening" the
// room's presence channel were really sharing one without knowing it: the second could not add its
// listener to a channel that was already subscribed, and whichever pane closed first took the
// channel away from the other. Here every pane showing a room joins the one channel, and it is
// closed a few seconds after the last of them leaves (sooner would close and reopen it on every flip
// between two cards, and a channel reopened while it is still closing never comes up).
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
  /** Null until the channel is opened: a channel of the same name was still closing (see `closing`). */
  channel: PresenceChannel | null;
  remove: () => Promise<unknown>;
  listeners: Map<(view: RoomPresenceView) => void, boolean>;
  view: RoomPresenceView;
  subscribed: boolean;
  tracked: boolean;
  /** Set while nobody is listening: the channel is kept this long in case a pane comes straight back. */
  linger: ReturnType<typeof setTimeout> | null;
  name: string;
};
const rooms = new Map<string, Entry>();
/**
 * Channels being closed, by name. Closing takes a round trip to the server, and until it is done
 * the Supabase client still hands the closing channel back for that name, where subscribing does
 * nothing. So a channel of the same name is opened only after the old one has really gone.
 */
const closing = new Map<string, Promise<unknown>>();

/**
 * How long a room's channel is kept after the last pane showing it has gone. Flipping to another
 * card and back, or taking a room off one pane and putting it on another, reuses the open channel
 * instead of closing it and opening it again.
 */
export const ROOM_PRESENCE_LINGER_MS = 4_000;

export const roomPresenceChannelName = (room: string) => `longboard-public-chat-presence-${room}`;

function close(key: string, entry: Entry) {
  if (entry.linger !== null) clearTimeout(entry.linger);
  entry.linger = null;
  if (rooms.get(key) === entry) rooms.delete(key);
  if (!entry.channel) return;
  entry.channel = null;
  const gone: Promise<unknown> = entry
    .remove()
    .catch(() => undefined)
    .then(() => {
      if (closing.get(entry.name) === gone) closing.delete(entry.name);
    });
  closing.set(entry.name, gone);
}

/**
 * Joins a room's presence. `listener` is told who is there now and on every change. `canTrack`:
 * this pane's member is known, so they count as present. Returns the way to leave.
 */
export function joinRoomPresence<C extends PresenceChannel>(client: PresenceClient<C>, room: string, guestId: string, canTrack: boolean, listener: (view: RoomPresenceView) => void): () => void {
  const key = `${room}\n${guestId}`,
    name = roomPresenceChannelName(room);
  let entry = rooms.get(key);
  if (entry && entry.linger !== null) {
    clearTimeout(entry.linger);
    entry.linger = null;
  }
  if (!entry) {
    // The same room kept open for another identity (the member has just signed in or out) and no
    // longer shown anywhere: it is closed first, since both would be the one channel by name.
    for (const [otherKey, other] of rooms) if (other.name === name && !other.listeners.size) close(otherKey, other);
    const made: Entry = { channel: null, remove: async () => undefined, listeners: new Map(), view: NO_ROOM_PRESENCE, subscribed: false, tracked: false, linger: null, name };
    entry = made;
    rooms.set(key, made);
    const tell = (view: RoomPresenceView) => {
      made.view = view;
      for (const each of [...made.listeners.keys()]) each(view);
    };
    const open = () => {
      // Everyone left while the old channel was closing: nothing to open.
      if (rooms.get(key) !== made) return;
      const channel = client.channel(name, { config: { presence: { key: guestId || `observer-${crypto.randomUUID()}` } } });
      made.channel = channel;
      made.remove = async () => client.removeChannel(channel);
      channel
        .on("presence", { event: "sync" }, () => {
          if (made.channel !== channel) return;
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
          if (rooms.get(key) !== made || made.channel !== channel) return;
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
    };
    const wait = closing.get(name);
    if (wait) void wait.then(open);
    else open();
  }
  entry.listeners.set(listener, canTrack);
  listener(entry.view);
  track(entry, guestId);
  const joined = entry;
  return () => {
    if (!joined.listeners.delete(listener)) return;
    if (joined.listeners.size || rooms.get(key) !== joined || joined.linger !== null) return;
    joined.linger = setTimeout(() => {
      joined.linger = null;
      if (!joined.listeners.size) close(key, joined);
    }, ROOM_PRESENCE_LINGER_MS);
  };
}

function track(entry: Entry, guestId: string) {
  if (!entry.channel || !entry.subscribed || entry.tracked || !guestId || ![...entry.listeners.values()].some(Boolean)) return;
  entry.tracked = true;
  void entry.channel.track({ guestId, onlineAt: new Date().toISOString() }).catch(() => {
    entry.tracked = false;
  });
}

/** For tests: how many room presence channels are open (or kept for a moment) in this window. */
export const openRoomPresenceChannels = () => rooms.size;
/** For tests: forgets every channel, open, kept or closing, without touching the client. */
export function forgetRoomPresenceForTests() {
  for (const entry of rooms.values()) if (entry.linger !== null) clearTimeout(entry.linger);
  rooms.clear();
  closing.clear();
}
