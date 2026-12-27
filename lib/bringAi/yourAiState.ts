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

export type YourAiScreen =
  | "intro"
  | "name"
  | "waiting"
  | "connected"
  | "settings"
  | "ineligible"
  | "signed_out"
  | "unavailable";

export const WAITING_STORAGE_KEY = "your-ai-waiting";
export const WAITING_TTL_MS = 60 * 60 * 1000;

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

/** Returns true when a sessionStorage timestamp for the waiting screen is still within 1 hour. */
export function isWaitingActive(raw: string | null, now = Date.now()): boolean {
  if (!raw) return false;
  const ts = Number(raw);
  if (!Number.isFinite(ts)) return false;
  return now - ts >= 0 && now - ts < WAITING_TTL_MS;
}

/** True when a Longboard member signed in via a limited session (ShortScout) so rooms cannot be listed. */
export function isLimitedSignIn(status: YourAiStatus): boolean {
  return Boolean(status.connected && !status.lapsed && displayRooms(status.rooms).length === 0);
}

/** Formats connectedApp for members: hides raw ai_... ids, turning "ai_... (host)" into "an app at <host>". */
export function formatConnectedApp(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const unnamedWithHost = /^ai_[\w-]+\s*\(([^)]+)\)$/.exec(trimmed);
  if (unnamedWithHost) {
    const host = unnamedWithHost[1].trim();
    return host ? `an app at ${host}` : null;
  }
  if (/^ai_[\w-]+$/.test(trimmed)) return null;
  return trimmed;
}

const hasSettings = (status: YourAiStatus) =>
  Boolean(status.connected || status.lapsed || status.paused || status.adminPaused);

/**
 * Decides which screen to show from a settings status payload.
 * - Initial load (current === null): connected/lapsed/paused -> settings (7),
 *   active sessionStorage waiting note -> waiting (2b), else -> intro (1).
 * - While waiting (2b): connected -> connected (2c), paused/adminPaused/lapsed -> settings (7).
 * - On connected (2c): stays on 2c until the member taps Done.
 * - On settings (7): if disconnected remotely, returns to intro (1).
 */
export function resolveYourAiScreen(
  status: YourAiStatus,
  current: YourAiScreen | null,
  waitingActive = false,
): YourAiScreen {
  if (current === null) {
    if (hasSettings(status)) return "settings";
    if (waitingActive) return "waiting";
    return "intro";
  }
  if (current === "waiting") {
    if (status.connected) return "connected";
    if (status.lapsed || status.paused || status.adminPaused) return "settings";
    return "waiting";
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
  uncertain?: boolean;
};

export type RoomSwitchOps = {
  fetchStatus: () => Promise<{ ok: true; disabledRooms: string[] } | { ok: false; error: string }>;
  send: (disabledRooms: string[]) => Promise<{ ok: true; disabledRooms?: string[] } | { ok: false; error: string }>;
};

function applyChanges(base: string[], changes: Map<string, boolean>): string[] {
  const next = new Set(base);
  for (const [slug, disabled] of changes) {
    if (disabled) next.add(slug);
    else next.delete(slug);
  }
  return [...next];
}

/**
 * Change-based serialized room switch queue.
 * Holds per-room pending changes (slug -> disabled) instead of a stale full list.
 * Before each save, fetches fresh status from the server, merges pending changes onto it,
 * sends the merged list (one request at a time), and shows what the server answered.
 * On failure, re-fetches truth from the server; if that also fails, marks switches uncertain
 * ("Could not check. Try again.") so a switch never shows off while a room is readable.
 */
export function createRoomSwitchQueue(
  initialDisabled: string[],
  ops: RoomSwitchOps,
  onUpdate: (update: RoomSwitchUpdate) => void,
) {
  let committed = [...initialDisabled];
  let pending = new Map<string, boolean>();
  let inflightChanges = new Map<string, boolean>();
  let inFlight = false;
  let uncertain = false;
  // A failed change must be told even when a later tap is saved right after it.
  let lost: string | null = null;

  const displayed = () => {
    const merged = new Map(inflightChanges);
    for (const [k, v] of pending) merged.set(k, v);
    return applyChanges(committed, merged);
  };

  async function recoverWithTruth(saveError: string) {
    try {
      const truth = await ops.fetchStatus();
      if (truth.ok) {
        committed = [...truth.disabledRooms];
        uncertain = false;
        if (pending.size === 0) {
          onUpdate({ disabledRooms: [...committed], error: saveError, saving: false, uncertain: false });
        }
        return;
      }
    } catch {
      // fall through to uncertain state
    }
    uncertain = true;
    onUpdate({
      disabledRooms: [...committed],
      error: "Could not check. Try again.",
      saving: false,
      uncertain: true,
    });
  }

  async function flush() {
    if (inFlight || pending.size === 0) return;
    inFlight = true;
    inflightChanges = pending;
    pending = new Map();

    try {
      const fresh = await ops.fetchStatus();
      if (!fresh.ok) {
        inflightChanges = new Map();
        inFlight = false;
        if (pending.size > 0) {
          lost = fresh.error;
          void flush();
        } else {
          await recoverWithTruth(fresh.error || "Could not check. Try again.");
        }
        return;
      }
      committed = [...fresh.disabledRooms];
      const merged = applyChanges(committed, inflightChanges);
      const result = await ops.send(merged);
      if (result.ok) {
        committed = result.disabledRooms ? [...result.disabledRooms] : merged;
        inflightChanges = new Map();
        uncertain = false;
        if (pending.size === 0) {
          inFlight = false;
          onUpdate({ disabledRooms: [...committed], error: lost, saving: false, uncertain: false });
          lost = null;
          return;
        }
      } else {
        inflightChanges = new Map();
        inFlight = false;
        if (pending.size > 0) {
          lost = result.error;
          void flush();
        } else {
          await recoverWithTruth(result.error);
        }
        return;
      }
    } catch {
      inflightChanges = new Map();
      inFlight = false;
      if (pending.size > 0) {
        lost = "Could not save room setting. Try again.";
        void flush();
      } else {
        await recoverWithTruth("Could not save room setting. Try again.");
      }
      return;
    }

    inFlight = false;
    if (pending.size > 0) {
      void flush();
    }
  }

  return {
    toggle(slug: string) {
      const nowDisabled = displayed().includes(slug);
      pending.set(slug, !nowDisabled);
      uncertain = false;
      onUpdate({ disabledRooms: displayed(), error: null, saving: true, uncertain: false });
      void flush();
    },
    sync(serverDisabled: string[]) {
      committed = [...serverDisabled];
      uncertain = false;
      if (!inFlight && pending.size === 0) {
        onUpdate({ disabledRooms: [...committed], error: null, saving: false, uncertain: false });
      }
    },
    flushOnUnload(sendKeepalive: (disabledRooms: string[]) => void) {
      if (!inFlight && pending.size === 0) return;
      sendKeepalive(displayed());
    },
    current() {
      return displayed();
    },
    isBusy() {
      return inFlight || pending.size > 0;
    },
    isUncertain() {
      return uncertain;
    },
  };
}
