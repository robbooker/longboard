import { chatPreviewText } from "./chatTextStyle";
import type { ChatActivity } from "./chatActivity";
import { changeLabel, priceLabel } from "./chatGainersFacts";
import { isStageNoticeStoredAuthor, stageLiveNotice } from "./chatStageNotice";
import { CHAT_ROOMS, type ChatRoom } from "./publicChat";
import { classifyTier, type SuperstarCard, type SuperstarResponse } from "./superstarShorts";

export const TOAST_KINDS = ["mentions", "webinar", "superstar", "club"] as const;
export type ToastKind = (typeof TOAST_KINDS)[number];
export type ToastPreferences = Record<ToastKind, boolean>;

/**
 * The "Booker Stock Club alerts" pop-up (kind "club": one for every new stock pick in the Stock Club
 * room) starts OFF. To start it on for everyone who has not chosen, change this one value and the
 * column default in supabase/migrations/20270130120000_chat_toast_club.sql.
 */
export const CLUB_ALERT_TOAST_DEFAULT = false;

export const DEFAULT_TOAST_PREFERENCES: ToastPreferences = {
  mentions: false,
  webinar: true,
  superstar: true,
  club: CLUB_ALERT_TOAST_DEFAULT,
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
export const CLUB_ALERT_TOAST_SEEN_STORAGE_KEY = "longboard-club-alert-toast-seen-v1";
export const CLUB_ALERT_OWN_STORAGE_KEY = "longboard-club-alert-own-v1";
/** Sent on this window by the admin's "set today's pick" form: detail { ticker?, messageId? }. */
export const CLUB_ALERT_OWN_EVENT = "chat-club-alert-own";
/** A pick the member is posting right now counts as their own for this long, by ticker, until its id is known. */
export const CLUB_ALERT_OWN_TICKER_MS = 120_000;
/** Sent on this window by the bell's "Show me an example" button. Nothing leaves the device. */
export const TOAST_EXAMPLE_EVENT = "chat-toast-example";
const CLUB_OWN_MAX_IDS = 50;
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
  | { type: "superstar"; id: string; ticker: string }
  | { type: "club"; id: string; ticker: string; messageId: string | null }
  | { type: "example" };

export type ChatToastItem = {
  id: string;
  kind: ToastKind | "example";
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
  /**
   * #668: true where a webinar going live is shown as the red Go Live alert (a computer, and the
   * bell's answer listed the live rooms): the short "Live now" pop-up is then left out, so one
   * webinar never raises two alerts. False when the list is missing, so the pop-up still shows.
   */
  goLiveAlerts?: boolean;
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
          if (!context.goLiveAlerts && context.preferences.webinar && item.read !== true && item.room !== context.currentRoom && allowed) {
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
          text: chatPreviewText(item.preview || "") || "Shared an attachment",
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
        text: chatPreviewText(dm.preview || "") || "Open conversation",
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

function superstarSeenStorageKey(scopeKey?: string, baseKey: string = SUPERSTAR_TOAST_SEEN_STORAGE_KEY): string {
  const trimmed = typeof scopeKey === "string" ? scopeKey.trim() : "";
  return trimmed ? `${baseKey}:${trimmed}` : baseKey;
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

/**
 * Read previously seen Superstar Short alert ids from storage (day-scoped). Never throws.
 * `baseKey` picks the list: the Superstar one, or CLUB_ALERT_TOAST_SEEN_STORAGE_KEY for the Stock Club pop-up.
 */
export function readSuperstarToastSeen(
  storage: SuperstarToastStorageLike | null | undefined,
  scopeKey?: string,
  baseKey: string = SUPERSTAR_TOAST_SEEN_STORAGE_KEY,
): SuperstarToastSeenState {
  if (!storage) return initialSuperstarToastSeenState();
  try {
    const raw = storage.getItem(superstarSeenStorageKey(scopeKey, baseKey));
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
  baseKey: string = SUPERSTAR_TOAST_SEEN_STORAGE_KEY,
): void {
  if (!storage || !state.day || !DAY_RE.test(state.day)) return;
  try {
    storage.setItem(
      superstarSeenStorageKey(scopeKey, baseKey),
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

// --- Booker Stock Club alerts: a pop-up for every new stock pick in the Stock Club room.

/**
 * Who is offered the Stock Club pop-up: only an account whose rooms include the Stock Club room
 * (`allowedRooms` is the app's own answer, allowedChatRooms on the server). Everyone else gets no
 * switch, no pop-up and no look at the alerts for it.
 */
export function canSeeClubAlertToasts(allowedRooms: readonly string[] | null | undefined): boolean {
  return Array.isArray(allowedRooms) && allowedRooms.includes("club");
}

export type ClubAlertToastDiffOptions = {
  /** The member's "Booker Stock Club alerts" switch, and only for an account that can open the room. */
  enabled: boolean;
  /** True while the Superstar Shorts pop-up is on for this member: a 200%+ alert is then its pop-up alone. */
  superstarShown: boolean;
  /** True for a pick this member posted (by hand, as an admin): no pop-up for it. */
  isOwn?: (card: SuperstarCard) => boolean;
};

/** The pop-up's second line: the alert card's own headline facts (price, percent today), from what was saved at the alert. */
export function clubAlertToastText(card: Pick<SuperstarCard, "alertPrice" | "upAtAlertPct">): string {
  const parts: string[] = [];
  if (typeof card.alertPrice === "number" && Number.isFinite(card.alertPrice) && card.alertPrice > 0) {
    parts.push(priceLabel({ price: card.alertPrice, changePct: null, volume: null }));
  }
  if (typeof card.upAtAlertPct === "number" && Number.isFinite(card.upAtAlertPct)) {
    parts.push(`${changeLabel({ price: null, changePct: card.upAtAlertPct, volume: null })} today`);
  }
  return parts.length ? parts.join(" · ") : "New stock pick";
}

/**
 * Pure diff for the Booker Stock Club pop-up: one for every new alert, whatever its percent.
 * - Never fires on the first load (alerts posted before the page was opened are the baseline).
 * - Never fires for a prior day's alerts (isToday === false).
 * - Never fires twice for one alert (ids are remembered for the day, shared across tabs by the caller).
 * - Never fires for the member's own pick.
 * - A 200%+ alert while the Superstar Shorts pop-up is on is left to that pop-up: one pop-up per alert.
 */
export function diffClubAlertToasts(
  seen: SuperstarToastSeenState,
  response: Pick<SuperstarResponse, "day" | "isToday" | "cards">,
  options: ClubAlertToastDiffOptions,
): { nextSeen: SuperstarToastSeenState; toasts: ChatToastItem[] } {
  if (!response.isToday) {
    return { nextSeen: { initialized: true, day: seen.day, seenIds: seen.seenIds }, toasts: [] };
  }
  const known = new Set<string>(seen.day === response.day ? seen.seenIds : []);
  const ms = (card: SuperstarCard) => {
    const value = card.alertAt ? Date.parse(card.alertAt) : Number.NEGATIVE_INFINITY;
    return Number.isFinite(value) ? value : Number.NEGATIVE_INFINITY;
  };
  const ordered = [...response.cards].sort((a, b) => ms(a) - ms(b) || a.ticker.localeCompare(b.ticker));
  const toasts: ChatToastItem[] = [];
  for (const card of ordered) {
    const alertId = superstarAlertId(card);
    if (known.has(alertId)) continue;
    known.add(alertId);
    if (!seen.initialized || !options.enabled) continue;
    if (options.superstarShown && isSuperstarTierAlert(card)) continue;
    if (options.isOwn?.(card)) continue;
    const messageId = typeof card.messageId === "string" && card.messageId.trim() ? card.messageId.trim() : null;
    toasts.push({
      id: `club:${alertId}`,
      kind: "club",
      title: `Booker Stock Club: ${card.ticker}`,
      text: clubAlertToastText(card),
      target: { type: "club", id: alertId, ticker: card.ticker, messageId },
    });
  }
  return {
    nextSeen: { initialized: true, day: response.day, seenIds: uniqueCappedIds([...known]) },
    toasts,
  };
}

function clubOwnStorageKey(scopeKey?: string): string {
  return superstarSeenStorageKey(scopeKey, CLUB_ALERT_OWN_STORAGE_KEY);
}

/** Message ids of Stock Club picks this member posted from this browser. Never throws. */
export function readOwnClubAlerts(storage: SuperstarToastStorageLike | null | undefined, scopeKey?: string): string[] {
  if (!storage) return [];
  try {
    const parsed: unknown = JSON.parse(storage.getItem(clubOwnStorageKey(scopeKey)) || "[]");
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string" && !!item) : [];
  } catch {
    return [];
  }
}

/** Remember a pick's message id as this member's own, for this browser's other tabs too. Never throws. */
export function noteOwnClubAlert(storage: SuperstarToastStorageLike | null | undefined, messageId: string, scopeKey?: string): void {
  if (!storage || typeof messageId !== "string" || !messageId.trim()) return;
  try {
    const ids = [...new Set([...readOwnClubAlerts(storage, scopeKey), messageId.trim()])].slice(-CLUB_OWN_MAX_IDS);
    storage.setItem(clubOwnStorageKey(scopeKey), JSON.stringify(ids));
  } catch {
    // Storage may be unavailable or full; the tab that posted still knows by ticker.
  }
}

/** A sample pop-up for the bell's "Show me an example" button: made on this device, sent nowhere. */
export function exampleToast(serial: number): ChatToastItem {
  return {
    id: `example:${serial}`,
    kind: "example",
    title: "Example",
    text: "Example: this is what a pop-up looks like",
    target: { type: "example" },
  };
}

/** Puts the newest example in place of any earlier one, so the button can be clicked again and again. */
export function showExampleToast(current: readonly ChatToastItem[], example: ChatToastItem, max = MAX_VISIBLE_TOASTS): ChatToastItem[] {
  return enqueueToasts(current.filter((toast) => toast.kind !== "example"), [example], max);
}
