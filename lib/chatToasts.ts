import type { ChatActivity } from "./chatActivity";
import { isStageNoticeStoredAuthor, stageLiveNotice } from "./chatStageNotice";
import { CHAT_ROOMS, type ChatRoom } from "./publicChat";
import { classifyTier, type SuperstarCard, type SuperstarResponse } from "./superstarShorts";

export const TOAST_KINDS = ["mentions", "webinar", "superstar"] as const;
export type ToastKind = (typeof TOAST_KINDS)[number];
export type ToastPreferences = Record<ToastKind, boolean>;

export const DEFAULT_TOAST_PREFERENCES: ToastPreferences = {
  mentions: false,
  webinar: true,
  superstar: true,
};

export const MAX_VISIBLE_TOASTS = 3;
export const TOAST_DURATION_MS = 6000;
/** The pop-up's own poll, only for accounts that cannot see the Stock Club room (see superstarToastPollMs). */
export const SUPERSTAR_TOAST_POLL_MS = 30_000;
/**
 * After a new Stock Club message the pop-up looks once at once and once more this much later: the
 * server's shared answer may be up to 15 seconds old, so the second look is sure to include the alert.
 */
export const SUPERSTAR_TOAST_FOLLOW_UP_MS = 16_000;
export const SUPERSTAR_TOAST_SEEN_STORAGE_KEY = "longboard-superstar-toast-seen-v1";
const SUPERSTAR_SEEN_MAX_IDS = 200;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const KNOWN_KEYS: ReadonlySet<string> = new Set(TOAST_KINDS);
const ROOM_LABELS: Readonly<Record<string, string>> = Object.fromEntries(
  CHAT_ROOMS.map((room) => [room.slug, room.label]),
);

function roomLabel(room: ChatRoom): string {
  return ROOM_LABELS[room] ?? room;
}

/**
 * Validates a partial toast preference update.
 * Accepts a plain object with one or more known keys, each strictly boolean; rejects anything else.
 */
export function validToastPreferencePatch(input: unknown): Partial<ToastPreferences> | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length === 0) return null;
  const patch: Partial<ToastPreferences> = {};
  for (const [key, value] of entries) {
    if (!KNOWN_KEYS.has(key) || typeof value !== "boolean") return null;
    patch[key as ToastKind] = value;
  }
  return patch;
}

export function resolveToastPreferences(
  prefs?: Partial<Record<string, unknown>> | null,
): ToastPreferences {
  const resolved: ToastPreferences = { ...DEFAULT_TOAST_PREFERENCES };
  if (!prefs || typeof prefs !== "object") return resolved;
  for (const key of TOAST_KINDS) {
    if (typeof prefs[key] === "boolean") resolved[key] = prefs[key] as boolean;
  }
  return resolved;
}

export async function saveToastPreference(
  kind: ToastKind,
  on: boolean,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  try {
    const response = await fetchImpl("/api/chat/activity", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "toastPreferences", [kind]: on }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export type ChatToastTarget =
  | { type: "mention"; id: string; seq: number; room: ChatRoom; messageId: string }
  | { type: "dm"; id: string; throughSeq: number }
  | { type: "webinar"; id: string; seq: number; room: ChatRoom; messageId: string }
  | { type: "superstar"; id: string; ticker: string };

export type ChatToastItem = {
  id: string;
  kind: ToastKind;
  title: string;
  text: string;
  target: ChatToastTarget;
};

export type ToastSeenState = {
  initialized: boolean;
  maxSeq: { mentions: number; webinar: number };
  dmThroughSeq: Record<string, number>;
};

export function initialToastSeenState(): ToastSeenState {
  return {
    initialized: false,
    maxSeq: { mentions: 0, webinar: 0 },
    dmThroughSeq: {},
  };
}

export type ToastDiffContext = {
  preferences: ToastPreferences;
  currentRoom: ChatRoom | null;
  currentDmId: string | null;
  allowedRooms?: readonly ChatRoom[];
};

export function diffChatToasts(
  seen: ToastSeenState,
  activity: ChatActivity,
  context: ToastDiffContext,
): { nextSeen: ToastSeenState; toasts: ChatToastItem[] } {
  const mentions = activity.mentions ?? [];
  const dms = activity.dms ?? [];
  const nextDmThroughSeq: Record<string, number> = { ...seen.dmThroughSeq };
  for (const dm of dms) {
    nextDmThroughSeq[dm.id] = Math.max(nextDmThroughSeq[dm.id] ?? 0, dm.throughSeq);
  }

  if (!seen.initialized) {
    let highestSeq = Math.max(0, activity.mentionThrough ?? 0);
    for (const item of mentions) {
      if (item.seq > highestSeq) highestSeq = item.seq;
    }
    return {
      nextSeen: {
        initialized: true,
        maxSeq: { mentions: highestSeq, webinar: highestSeq },
        dmThroughSeq: nextDmThroughSeq,
      },
      toasts: [],
    };
  }

  let nextMentionsSeq = seen.maxSeq.mentions;
  let nextWebinarSeq = seen.maxSeq.webinar;
  const toasts: ChatToastItem[] = [];

  const orderedMentions = [...mentions].sort((a, b) => a.seq - b.seq);
  for (const item of orderedMentions) {
    if (isStageNoticeStoredAuthor(item.author)) {
      if (item.seq > seen.maxSeq.webinar) {
        if (item.seq > nextWebinarSeq) nextWebinarSeq = item.seq;
        const live = item.category !== "reply" ? stageLiveNotice(item.preview) : null;
        if (live) {
          const allowed = !context.allowedRooms || context.allowedRooms.includes(item.room);
          if (context.preferences.webinar && item.read !== true && item.room !== context.currentRoom && allowed) {
            const name = live.roomName || roomLabel(item.room);
            toasts.push({
              id: `webinar:${item.id}`,
              kind: "webinar",
              title: "Live now",
              text: `${name} webinar has started`,
              target: {
                type: "webinar",
                id: item.id,
                seq: item.seq,
                room: item.room,
                messageId: item.messageId,
              },
            });
          }
        }
      }
      continue;
    }

    if (item.seq > seen.maxSeq.mentions) {
      if (item.seq > nextMentionsSeq) nextMentionsSeq = item.seq;
      if (context.preferences.mentions && item.read !== true && item.room !== context.currentRoom) {
        toasts.push({
          id: `mention:${item.id}`,
          kind: "mentions",
          title: `${item.author} in ${roomLabel(item.room)}`,
          text: item.preview || "Shared an attachment",
          target: {
            type: "mention",
            id: item.id,
            seq: item.seq,
            room: item.room,
            messageId: item.messageId,
          },
        });
      }
    }
  }

  for (const dm of [...dms].reverse()) {
    const previousThroughSeq = seen.dmThroughSeq[dm.id] ?? 0;
    if (
      dm.throughSeq > previousThroughSeq &&
      dm.unread > 0 &&
      context.preferences.mentions &&
      dm.id !== context.currentDmId
    ) {
      toasts.push({
        id: `dm:${dm.id}:${dm.throughSeq}`,
        kind: "mentions",
        title: dm.name,
        text: dm.preview || "Open conversation",
        target: {
          type: "dm",
          id: dm.id,
          throughSeq: dm.throughSeq,
        },
      });
    }
  }

  return {
    nextSeen: {
      initialized: true,
      maxSeq: { mentions: nextMentionsSeq, webinar: nextWebinarSeq },
      dmThroughSeq: nextDmThroughSeq,
    },
    toasts,
  };
}

export function enqueueToasts(
  current: readonly ChatToastItem[],
  incoming: readonly ChatToastItem[],
  max = MAX_VISIBLE_TOASTS,
): ChatToastItem[] {
  if (!incoming.length) return current.slice(-max);
  const existingIds = new Set(current.map((t) => t.id));
  const merged = [...current];
  for (const toast of incoming) {
    if (!existingIds.has(toast.id)) {
      existingIds.add(toast.id);
      merged.push(toast);
    }
  }
  return merged.slice(-max);
}

/**
 * How often the Superstar Shorts pop-up asks the server on its own, or null for never.
 * Every alert is a message in the Stock Club room, and a member who can open that room already
 * hears of each new message there (roomMessageThrough.club in the bell's activity). Those members
 * need no poll: the pop-up looks when a new Stock Club message arrives. Accounts with the page but
 * not the room (for example IC-only or Rockwell-only) get no such signal, so they poll slowly.
 */
export function superstarToastPollMs(allowedRooms: readonly string[] | null | undefined): number | null {
  return Array.isArray(allowedRooms) && allowedRooms.includes("club") ? null : SUPERSTAR_TOAST_POLL_MS;
}

export type SuperstarToastSeenState = {
  initialized: boolean;
  day: string | null;
  seenIds: string[];
};

export type SuperstarToastStorageLike = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

export type SuperstarToastDiffOptions = {
  enabled: boolean;
};

export function initialSuperstarToastSeenState(): SuperstarToastSeenState {
  return {
    initialized: false,
    day: null,
    seenIds: [],
  };
}

/** Stable identifier for one Superstar Short alert card, preferring its database id. */
export function superstarAlertId(card: Pick<SuperstarCard, "id" | "ticker" | "alertAt">): string {
  const id = typeof card.id === "string" ? card.id.trim() : "";
  if (id) return id;
  return `${card.ticker}:${card.alertAt ?? ""}`;
}

function superstarSeenStorageKey(scopeKey?: string): string {
  const trimmed = typeof scopeKey === "string" ? scopeKey.trim() : "";
  return trimmed ? `${SUPERSTAR_TOAST_SEEN_STORAGE_KEY}:${trimmed}` : SUPERSTAR_TOAST_SEEN_STORAGE_KEY;
}

function uniqueCappedIds(ids: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (typeof id !== "string" || !id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out.length > SUPERSTAR_SEEN_MAX_IDS ? out.slice(-SUPERSTAR_SEEN_MAX_IDS) : out;
}

/** Read previously seen Superstar Short alert ids from storage (day-scoped). Never throws. */
export function readSuperstarToastSeen(
  storage: SuperstarToastStorageLike | null | undefined,
  scopeKey?: string,
): SuperstarToastSeenState {
  if (!storage) return initialSuperstarToastSeenState();
  try {
    const raw = storage.getItem(superstarSeenStorageKey(scopeKey));
    if (!raw) return initialSuperstarToastSeenState();
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return initialSuperstarToastSeenState();
    }
    const rec = parsed as Record<string, unknown>;
    const day = typeof rec.day === "string" && DAY_RE.test(rec.day) ? rec.day : null;
    const rawIds = Array.isArray(rec.seenIds) ? rec.seenIds : [];
    const seenIds = uniqueCappedIds(rawIds.filter((item): item is string => typeof item === "string"));
    if (!day) return initialSuperstarToastSeenState();
    return { initialized: false, day, seenIds };
  } catch {
    return initialSuperstarToastSeenState();
  }
}

/** Persist seen Superstar Short alert ids keyed by trading day. Never throws. */
export function writeSuperstarToastSeen(
  storage: SuperstarToastStorageLike | null | undefined,
  state: Pick<SuperstarToastSeenState, "day" | "seenIds">,
  scopeKey?: string,
): void {
  if (!storage || !state.day || !DAY_RE.test(state.day)) return;
  try {
    storage.setItem(
      superstarSeenStorageKey(scopeKey),
      JSON.stringify({ day: state.day, seenIds: uniqueCappedIds(state.seenIds) }),
    );
  } catch {
    // Storage may be unavailable or full; in-memory state still prevents repeats in this tab.
  }
}

/** Merge in-memory seen state with ids saved in storage for the same day (e.g. across tabs). */
export function mergeSuperstarToastSeen(
  memory: SuperstarToastSeenState,
  persisted: SuperstarToastSeenState,
): SuperstarToastSeenState {
  if (!persisted.day) return memory;
  if (memory.day === null) {
    return {
      initialized: memory.initialized,
      day: persisted.day,
      seenIds: uniqueCappedIds(persisted.seenIds),
    };
  }
  if (persisted.day === memory.day) {
    return {
      initialized: memory.initialized,
      day: memory.day,
      seenIds: uniqueCappedIds([...memory.seenIds, ...persisted.seenIds]),
    };
  }
  return memory;
}

function isSuperstarTierAlert(card: SuperstarCard): boolean {
  return (
    card.tier === "superstar" &&
    typeof card.upAtAlertPct === "number" &&
    Number.isFinite(card.upAtAlertPct) &&
    classifyTier(card.upAtAlertPct) === "superstar"
  );
}

/**
 * Pure diff for Superstar Shorts pop-up alerts.
 * - Never fires on the first load (baselines existing alerts instead).
 * - Never fires for prior-day fallback responses (isToday === false).
 * - Fires ONLY for superstar tier alerts (200% or more), never watch or other.
 * - Fires at most once per alert id on a given day; resets seen ids on day rollover.
 */
export function diffSuperstarToasts(
  seen: SuperstarToastSeenState,
  response: Pick<SuperstarResponse, "day" | "isToday" | "cards">,
  options: SuperstarToastDiffOptions,
): { nextSeen: SuperstarToastSeenState; toasts: ChatToastItem[] } {
  if (!response.isToday) {
    return {
      nextSeen: {
        initialized: true,
        day: seen.day,
        seenIds: seen.seenIds,
      },
      toasts: [],
    };
  }

  const responseDay = response.day;
  const sameDay = seen.day === responseDay;
  const known = new Set<string>(sameDay ? seen.seenIds : []);

  const superstarCards = response.cards.filter(isSuperstarTierAlert);
  const orderedCards = [...superstarCards].sort((a, b) => {
    const aMs = a.alertAt ? Date.parse(a.alertAt) : Number.NEGATIVE_INFINITY;
    const bMs = b.alertAt ? Date.parse(b.alertAt) : Number.NEGATIVE_INFINITY;
    const safeAMs = Number.isFinite(aMs) ? aMs : Number.NEGATIVE_INFINITY;
    const safeBMs = Number.isFinite(bMs) ? bMs : Number.NEGATIVE_INFINITY;
    if (safeAMs !== safeBMs) return safeAMs - safeBMs;
    return a.ticker.localeCompare(b.ticker);
  });

  if (!seen.initialized) {
    for (const card of orderedCards) {
      known.add(superstarAlertId(card));
    }
    return {
      nextSeen: {
        initialized: true,
        day: responseDay,
        seenIds: uniqueCappedIds([...known]),
      },
      toasts: [],
    };
  }

  const toasts: ChatToastItem[] = [];
  for (const card of orderedCards) {
    const alertId = superstarAlertId(card);
    if (known.has(alertId)) continue;
    known.add(alertId);
    if (options.enabled) {
      const pct = Math.round(card.upAtAlertPct!);
      toasts.push({
        id: `superstar:${alertId}`,
        kind: "superstar",
        title: `Superstar Short: ${card.ticker}`,
        text: `Up ${pct}% at the alert`,
        target: {
          type: "superstar",
          id: alertId,
          ticker: card.ticker,
        },
      });
    }
  }

  return {
    nextSeen: {
      initialized: true,
      day: responseDay,
      seenIds: uniqueCappedIds([...known]),
    },
    toasts,
  };
}
