// #668 Go Live alerts: a red alert at the top of the chat, on a computer, while a webinar is live in
// a room the member can open and is not looking at. The rules only; no React, no server code.
//
// Where the list comes from: the bell's own read (/api/chat/activity) carries `live`, the open
// broadcasts (rows of chat_stage_broadcasts) in the rooms THIS account may open. The server leaves
// out every other room, so an account without a room never receives that room's broadcast at all.
// The page already re-reads the bell when a room's "live now" notice is posted or marked ended, so
// a start and an end both arrive without a new signal or a new request.
import { CHAT_ROOMS, type ChatRoom } from "./publicChat";

/**
 * One open broadcast, as the server lists it: its id (the room's "live now" message), its room and,
 * when the server knows who started it in the Studio, that person's chat display name (the name on
 * their messages; never an email or an account id).
 */
export type LiveBroadcast = { id: string; room: ChatRoom; host?: string };

/** A chat display name is 2 to 28 characters (lib/chatMemberName.ts); anything else is no name. */
export function goLiveHostName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim();
  return name.length >= 2 && name.length <= 28 ? name : null;
}

/** One alert on screen. Its id is the broadcast's, so each broadcast has exactly one. */
export type GoLiveAlert = { id: string; room: ChatRoom; roomName: string; title: string; text: string };

export const GO_LIVE_DISMISSED_STORAGE_KEY = "longboard-go-live-dismissed-v1";
/** A broadcast counts as live only while it was seen live this recently (as the Helper's live list does). */
export const GO_LIVE_SEEN_WITHIN_MS = 15 * 60_000;
const DISMISSED_MAX_IDS = 50;
const BROADCAST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ROOM_LABELS: Readonly<Record<string, string>> = Object.fromEntries(CHAT_ROOMS.map((room) => [room.slug, room.label]));

/**
 * What the server said is live, checked: null when it said nothing (an older server, or its read
 * failed), so the alerts on screen are left as they are rather than cleared by a missing answer.
 * Anything malformed, a room this app does not know, and a second entry for one broadcast are dropped;
 * a host that is not a display name is left out and the broadcast kept.
 */
export function parseLiveBroadcasts(value: unknown): LiveBroadcast[] | null {
  if (!Array.isArray(value)) return null;
  const out: LiveBroadcast[] = [];
  const ids = new Set<string>();
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const { id, room, host } = entry as { id?: unknown; room?: unknown; host?: unknown };
    if (typeof id !== "string" || !BROADCAST_ID.test(id) || typeof room !== "string" || !(room in ROOM_LABELS)) continue;
    const key = id.toLowerCase();
    if (ids.has(key)) continue;
    ids.add(key);
    const name = goLiveHostName(host);
    out.push(name ? { id: key, room: room as ChatRoom, host: name } : { id: key, room: room as ChatRoom });
  }
  return out;
}

export type GoLiveContext = {
  /** The member's "A webinar going live" pop-up switch, on a computer. */
  enabled: boolean;
  /** The rooms on screen now: the open room, or every room on a Dual, Quad or Six view card. */
  viewingRooms: readonly string[];
  /** The rooms this account may open, as the server sent them with the page. */
  allowedRooms: readonly string[];
  /** Broadcasts this member already closed, clicked or watched on this device. */
  dismissed: readonly string[];
};

/**
 * The alerts to show, in the server's order (the broadcast that started first on top), and `seen`:
 * broadcasts in a room the member is looking at right now. Those get no alert, and the caller
 * remembers them like a closed alert, so leaving the room does not raise one for a webinar the
 * member has already seen is on.
 *  - a broadcast that is no longer listed has no alert: it goes by itself when the webinar ends;
 *  - one alert per broadcast, however often the list is read;
 *  - a room the account may not open never gets one (the server already leaves it out; this is the
 *    page's own second check against the rooms the server sent with it);
 *  - the room's own notification setting (All, Mentions only, Muted) plays no part: muting a busy
 *    room is not asking to miss its webinars, so a muted room alerts like any other;
 *  - with the switch off nothing shows, and nothing is remembered as seen.
 */
export function goLiveAlerts(live: readonly LiveBroadcast[], context: GoLiveContext): { alerts: GoLiveAlert[]; seen: string[] } {
  const dismissed = new Set(context.dismissed);
  const alerts: GoLiveAlert[] = [];
  const seen: string[] = [];
  const listed = new Set<string>();
  for (const broadcast of live) {
    if (listed.has(broadcast.id) || !context.allowedRooms.includes(broadcast.room)) continue;
    listed.add(broadcast.id);
    if (!context.enabled || dismissed.has(broadcast.id)) continue;
    if (context.viewingRooms.includes(broadcast.room)) {
      seen.push(broadcast.id);
      continue;
    }
    const roomName = ROOM_LABELS[broadcast.room] ?? broadcast.room;
    // The host's name when the server knows it; otherwise the room alone, as before.
    const title = broadcast.host ? `${broadcast.host} is live in ${roomName}` : `${roomName} is live now`;
    alerts.push({ id: broadcast.id, room: broadcast.room, roomName, title, text: "Watch live" });
  }
  return { alerts, seen };
}

export type GoLiveStorageLike = { getItem(key: string): string | null; setItem(key: string, value: string): void };

const storageKey = (scope?: string) => {
  const trimmed = typeof scope === "string" ? scope.trim() : "";
  return trimmed ? `${GO_LIVE_DISMISSED_STORAGE_KEY}:${trimmed}` : GO_LIVE_DISMISSED_STORAGE_KEY;
};

/** The broadcasts already closed on this device, for this account. Never throws. */
export function readGoLiveDismissed(storage: GoLiveStorageLike | null | undefined, scope?: string): string[] {
  if (!storage) return [];
  try {
    const parsed: unknown = JSON.parse(storage.getItem(storageKey(scope)) || "[]");
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string" && BROADCAST_ID.test(id)).slice(-DISMISSED_MAX_IDS) : [];
  } catch {
    return [];
  }
}

/**
 * Remembers closed broadcasts on this device (the newest 50), together with what another tab has
 * saved since. Returns the full list. Never throws: without storage the list still holds for this tab.
 */
export function noteGoLiveDismissed(
  storage: GoLiveStorageLike | null | undefined,
  known: readonly string[],
  ids: readonly string[],
  scope?: string,
): string[] {
  const next = [...new Set([...readGoLiveDismissed(storage, scope), ...known, ...ids])].slice(-DISMISSED_MAX_IDS);
  try {
    storage?.setItem(storageKey(scope), JSON.stringify(next));
  } catch {
    // Storage may be unavailable or full.
  }
  return next;
}

// #669: how many Go Live alerts are showing now, for the browser tab's count. Whoever draws the
// alerts (useGoLiveAlerts) says so here, so the tab counts exactly the alerts on screen: one that
// was clicked or closed, or whose webinar ended, has already left this number.
const showing = new Map<symbol, number>();
const showingListeners = new Set<() => void>();

/** The selector: alerts showing now. Several drawers on one page show the same alerts, so not a sum. */
export function readGoLiveShowing(): number {
  return Math.max(0, ...showing.values());
}

/** Called by the alerts' drawer with its own key whenever its number changes; null when it goes away. */
export function publishGoLiveShowing(owner: symbol, count: number | null) {
  const before = readGoLiveShowing();
  if (count === null) showing.delete(owner);
  else showing.set(owner, Math.max(0, Math.floor(count) || 0));
  if (readGoLiveShowing() !== before) for (const listener of showingListeners) listener();
}

export function subscribeGoLiveShowing(listener: () => void) {
  showingListeners.add(listener);
  return () => {
    showingListeners.delete(listener);
  };
}

/**
 * #669: the rooms that count as "on screen" for the alerts: the rooms the page shows, sorted, and
 * none at all while its tab is hidden (nobody is looking at a hidden tab, so a webinar in its room
 * is not "seen": it gets its alert and is not remembered, until the tab is shown).
 */
export function goLiveViewingRooms(viewingRooms: readonly string[], hidden: boolean): string[] {
  return hidden ? [] : [...new Set(viewingRooms)].sort();
}
