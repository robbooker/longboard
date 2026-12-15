import type { ChatActivity } from "./chatActivity";
import { isStageNoticeStoredAuthor, stageLiveNotice } from "./chatStageNotice";
import { CHAT_ROOMS, type ChatRoom } from "./publicChat";

export const TOAST_KINDS = ["mentions", "webinar"] as const;
export type ToastKind = (typeof TOAST_KINDS)[number];
export type ToastPreferences = Record<ToastKind, boolean>;

export const DEFAULT_TOAST_PREFERENCES: ToastPreferences = {
  mentions: false,
  webinar: true,
};

export const MAX_VISIBLE_TOASTS = 3;
export const TOAST_DURATION_MS = 6000;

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
  | { type: "webinar"; id: string; seq: number; room: ChatRoom; messageId: string };

export type ChatToastItem = {
  id: string;
  kind: ToastKind;
  title: string;
  text: string;
  target: ChatToastTarget;
};

export type ToastSeenState = {
  initialized: boolean;
  maxSeq: Record<ToastKind, number>;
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
