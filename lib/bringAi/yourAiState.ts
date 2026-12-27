import { CHAT_ROOMS } from "@/lib/publicChat";

export type YourAiStatus = {
  name: string | null;
  owner: string | null;
  rooms: string[];
  disabledRooms: string[];
  paused: boolean;
  adminPaused: boolean;
  connected: boolean;
  lastSeen: string | null;
  connectedApp?: string | null;
  lapsed?: boolean;
};

export type YourAiScreen = "intro" | "name" | "waiting" | "connected" | "settings" | "ineligible" | "unavailable";

const ROOM_LABELS = new Map<string, string>(CHAT_ROOMS.map((room) => [room.slug, room.label]));

/** Display name for a room slug from CHAT_ROOMS; never returns a raw slug when known. */
export function roomLabelForSlug(slug: string): string | null {
  return ROOM_LABELS.get(slug) ?? null;
}

/** Lists only rooms that have a known display name in CHAT_ROOMS. */
export function displayRooms(slugs: string[]): Array<{ slug: string; label: string }> {
  const out: Array<{ slug: string; label: string }> = [];
  for (const slug of slugs) {
    const label = ROOM_LABELS.get(slug);
    if (label) out.push({ slug, label });
  }
  return out;
}

const hasSettings = (status: YourAiStatus) =>
  Boolean(status.connected || status.lapsed || status.paused || status.adminPaused);

/**
 * Decides which screen to show from a settings status payload.
 * - Initial load (current === null): connected or paused -> settings (7, the only place with Resume),
 *   named but never connected -> waiting (2b), else -> intro (1).
 * - While waiting (2b): connected turning true advances to connected (2c).
 * - On connected (2c): stays on 2c until the member taps Done.
 * - On settings (7): if disconnected remotely, returns to intro (1).
 */
export function resolveYourAiScreen(status: YourAiStatus, current: YourAiScreen | null): YourAiScreen {
  if (current === null) {
    if (hasSettings(status)) return "settings";
    if (status.name?.trim() && !status.lastSeen) return "waiting";
    return "intro";
  }
  if (current === "waiting") {
    return status.connected ? "connected" : "waiting";
  }
  if (current === "connected") {
    return status.connected ? "connected" : "intro";
  }
  if (current === "settings") {
    return hasSettings(status) ? "settings" : "intro";
  }
  return current;
}

export function formatLastSeen(lastSeen: string | null, now = Date.now()): string {
  if (!lastSeen) return "Not seen yet";
  const time = Date.parse(lastSeen);
  if (Number.isNaN(time)) return "Not seen yet";
  const diffSec = Math.max(0, Math.floor((now - time) / 1000));
  if (diffSec < 60) return "Last seen just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin === 1) return "Last seen 1 minute ago";
  if (diffMin < 60) return `Last seen ${diffMin} minutes ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr === 1) return "Last seen 1 hour ago";
  if (diffHr < 24) return `Last seen ${diffHr} hours ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays === 1) return "Last seen yesterday";
  return `Last seen ${diffDays} days ago`;
}

export type RoomSwitchUpdate = {
  disabledRooms: string[];
  error: string | null;
  saving: boolean;
};

export type RoomSwitchSend = (disabledRooms: string[]) => Promise<{ ok: true; disabledRooms?: string[] } | { ok: false; error: string }>;

/**
 * Serialized optimistic room switch queue.
 * Toggling a room updates the list immediately and sends the full current disabledRooms list,
 * one request at a time. Rapid taps while a request is in flight are coalesced into one follow-up
 * request so no tap is ever lost. If a save fails with no newer tap pending, the list is restored
 * to the last server-confirmed state with a short error message.
 */
export function createRoomSwitchQueue(
  initialDisabled: string[],
  send: RoomSwitchSend,
  onUpdate: (update: RoomSwitchUpdate) => void,
) {
  let committed = [...initialDisabled];
  let desired = [...initialDisabled];
  let inFlight = false;
  let dirty = false;

  async function flush() {
    if (inFlight || !dirty) return;
    inFlight = true;
    dirty = false;
    const sending = [...desired];
    try {
      const result = await send(sending);
      if (result.ok) {
        committed = result.disabledRooms ? [...result.disabledRooms] : sending;
        if (!dirty) {
          desired = [...committed];
          inFlight = false;
          onUpdate({ disabledRooms: [...desired], error: null, saving: false });
          return;
        }
      } else {
        if (!dirty) {
          desired = [...committed];
          inFlight = false;
          onUpdate({ disabledRooms: [...desired], error: result.error, saving: false });
          return;
        }
      }
    } catch {
      if (!dirty) {
        desired = [...committed];
        inFlight = false;
        onUpdate({
          disabledRooms: [...desired],
          error: "Could not save room setting. Try again.",
          saving: false,
        });
        return;
      }
    }
    inFlight = false;
    if (dirty) {
      void flush();
    }
  }

  return {
    toggle(slug: string) {
      if (desired.includes(slug)) {
        desired = desired.filter((item) => item !== slug);
      } else {
        desired = [...desired, slug];
      }
      dirty = true;
      onUpdate({ disabledRooms: [...desired], error: null, saving: true });
      void flush();
    },
    sync(serverDisabled: string[]) {
      committed = [...serverDisabled];
      if (!inFlight && !dirty) {
        desired = [...serverDisabled];
      }
    },
    current() {
      return [...desired];
    },
    isBusy() {
      return inFlight || dirty;
    },
  };
}
