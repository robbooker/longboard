/**
 * Offline outbox: text messages typed with no connection wait on this device and are sent, in
 * order, when the signal returns. Each item keeps the clientId it was given when typed, so every
 * attempt is the same idempotent send on the server and nothing can post twice.
 *
 * Stored in localStorage under one key per signed-in member; cleared on sign-out.
 */
import { CHAT_MESSAGE_MAX_LENGTH } from "./chatMessageLimit";

export type OutboxKind = "room" | "dm";
export type OutboxItem = {
  kind: OutboxKind;
  /** Room slug, or DM conversation id. */
  target: string;
  body: string;
  clientId: string;
  createdAt: string;
  memberId: string;
  /**
   * Set when the server refused this message for good. It stays stored, so "Not sent" survives a
   * reload, but it is never sent again and never holds up the messages after it.
   */
  failedReason?: string;
  /** When it was marked refused; a refused item is kept for OUTBOX_KEEP_REFUSED from then. */
  failedAt?: string;
};
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

export const OUTBOX_PREFIX = "longboard-chat-outbox-v1:";
export const OUTBOX_LIMIT = 50;
/** A waiting message is retried for this long; after that it stops, and stays as "Not sent". */
export const OUTBOX_TTL = 24 * 60 * 60 * 1000;
/** A "Not sent" message stays on the device this long, unless the member deletes it first. */
export const OUTBOX_KEEP_REFUSED = 7 * 24 * 60 * 60 * 1000;
export const OUTBOX_EXPIRED_REASON = "This message was not sent.";
/** A queued text is one message, so it fits the message limit (#367). */
const BODY_LIMIT = CHAT_MESSAGE_MAX_LENGTH;

export const outboxKey = (memberId: string) => `${OUTBOX_PREFIX}${encodeURIComponent(memberId)}`;

function valid(row: unknown, memberId: string, now: number): row is OutboxItem {
  if (!row || typeof row !== "object") return false;
  const item = row as Partial<OutboxItem>;
  const at = typeof item.createdAt === "string" ? Date.parse(item.createdAt) : NaN;
  return (
    (item.kind === "room" || item.kind === "dm") &&
    typeof item.target === "string" &&
    !!item.target &&
    typeof item.body === "string" &&
    !!item.body &&
    item.body.length <= BODY_LIMIT &&
    typeof item.clientId === "string" &&
    !!item.clientId &&
    item.memberId === memberId &&
    (item.failedReason === undefined || typeof item.failedReason === "string") &&
    Number.isFinite(at) &&
    // A waiting message is never dropped for its age (readOutbox turns it into "Not sent" instead);
    // a "Not sent" one goes a week after it was marked.
    (item.failedReason === undefined || now - refusedAt(item as OutboxItem) < OUTBOX_KEEP_REFUSED)
  );
}

function refusedAt(item: OutboxItem) {
  const at = typeof item.failedAt === "string" ? Date.parse(item.failedAt) : NaN;
  return Number.isFinite(at) ? at : Date.parse(item.createdAt);
}

/**
 * Keeps the list within the cap without ever dropping a message that is still waiting: "Not sent"
 * items give way first, oldest first. Returns null when only waiting items are left over the cap.
 */
function withinCap(items: OutboxItem[]): OutboxItem[] | null {
  const kept = [...items];
  while (kept.length > OUTBOX_LIMIT) {
    const refused = kept.findIndex((row) => row.failedReason !== undefined);
    if (refused < 0) return null;
    kept.splice(refused, 1);
  }
  return kept;
}

function write(store: Store, memberId: string, items: OutboxItem[]) {
  try {
    if (items.length) store.setItem(outboxKey(memberId), JSON.stringify(items));
    else store.removeItem(outboxKey(memberId));
    return true;
  } catch {
    return false;
  }
}

/**
 * This member's stored items, oldest first. Malformed and duplicate rows are dropped. A message
 * that has waited 24 hours is not dropped: it becomes "Not sent" (kept, never sent again).
 */
export function readOutbox(store: Store, memberId: string, now = Date.now()): OutboxItem[] {
  if (!memberId) return [];
  let raw: string | null = null;
  try {
    raw = store.getItem(outboxKey(memberId));
  } catch {
    return [];
  }
  if (!raw) return [];
  let rows: unknown;
  try {
    rows = JSON.parse(raw);
  } catch {
    write(store, memberId, []);
    return [];
  }
  const seen = new Set<string>();
  const items = (Array.isArray(rows) ? rows : []).filter((row): row is OutboxItem => {
    if (!valid(row, memberId, now) || seen.has(row.clientId)) return false;
    seen.add(row.clientId);
    return true;
  });
  let expired = false;
  const aged = items.map((row) => {
    if (row.failedReason !== undefined || now - Date.parse(row.createdAt) < OUTBOX_TTL) return row;
    expired = true;
    return { ...row, failedReason: OUTBOX_EXPIRED_REASON, failedAt: new Date(now).toISOString() };
  });
  const kept = withinCap(aged) ?? aged;
  if (!Array.isArray(rows) || expired || kept.length !== rows.length) write(store, memberId, kept);
  return kept;
}

/**
 * Stores an item, in the order typed (by createdAt). A clientId already stored is left where it is.
 * Returns false when it could not be stored; the caller must then keep the text on screen itself.
 * At the cap a "Not sent" item gives way (oldest first), never one that is still waiting: when
 * only waiting items are left, the new one is not accepted.
 */
export function addToOutbox(store: Store, item: OutboxItem, now = Date.now()): boolean {
  if (!valid(item, item.memberId, now) || now - Date.parse(item.createdAt) >= OUTBOX_TTL) return false;
  const items = readOutbox(store, item.memberId, now);
  if (items.some((row) => row.clientId === item.clientId)) return true;
  const after = items.findIndex((row) => row.createdAt > item.createdAt);
  const next = after < 0 ? [...items, item] : [...items.slice(0, after), item, ...items.slice(after)];
  // The item itself is never the one evicted here (it has no failedReason yet).
  const kept = withinCap(next);
  return kept ? write(store, item.memberId, kept) : false;
}

export function removeFromOutbox(store: Store, memberId: string, clientId: string, now = Date.now()) {
  const items = readOutbox(store, memberId, now);
  const kept = items.filter((row) => row.clientId !== clientId);
  if (kept.length !== items.length) write(store, memberId, kept);
}

/** Marks a stored item as refused for good ("Not sent"): kept, never sent again. */
export function markOutboxFailed(
  store: Store,
  memberId: string,
  clientId: string,
  reason: string,
  now = Date.now(),
) {
  const items = readOutbox(store, memberId, now);
  if (!items.some((row) => row.clientId === clientId)) return false;
  return write(
    store,
    memberId,
    items.map((row) =>
      row.clientId === clientId
        ? {
            ...row,
            failedReason: reason || "This message could not be sent.",
            failedAt: row.failedAt ?? new Date(now).toISOString(),
          }
        : row,
    ),
  );
}

/** Sign-out: forgets one member's outbox, or every member's when none is given. */
export function clearChatOutbox(store: Store, memberId?: string) {
  try {
    if (memberId) {
      store.removeItem(outboxKey(memberId));
      return;
    }
    for (let i = store.length - 1; i >= 0; i--) {
      const key = store.key(i);
      if (key?.startsWith(OUTBOX_PREFIX)) store.removeItem(key);
    }
  } catch {
    /* Storage can be disabled. */
  }
}

export type FlushFailure = {
  item: OutboxItem;
  error: unknown;
  permanent: boolean;
  /** Signed out (401): the run stopped here and nothing was changed on the device. */
  auth?: boolean;
};

export type FlushResult = {
  sent: string[];
  /** First failure encountered, if any (kept for compatibility). */
  stopped?: { item: OutboxItem; error: unknown };
  /** Every temporary or permanent failure encountered during this run. */
  failed?: FlushFailure[];
  /** True when the run stopped because the member is signed out; every item is still stored. */
  authStopped?: boolean;
};

/**
 * Sends queued items of one kind in order per conversation/room (`target`).
 *
 * - Messages to the same target stay strictly ordered: a temporary failure or an in-flight attempt
 *   for target T holds later items for T, while other targets remain independent and continue.
 * - A permanent failure (when `isPermanentError` returns true) keeps the item stored, marked as
 *   refused (`failedReason`): it is never sent again and does NOT block later items for the same
 *   target or for other targets. Items already marked are skipped the same way.
 * - Signed out (when `isAuthError` returns true): the run stops at once. Nothing is removed or
 *   marked, and no other item is tried.
 * - Nothing is ever removed here except an item that was sent.
 * - The store is re-read before every send, so items sent by another tab are skipped and items
 *   queued mid-run are still delivered in order.
 */
export async function flushOutbox({
  store,
  memberId,
  kind,
  target,
  skipTargets,
  skipClientIds,
  inFlight,
  isPermanentError,
  isAuthError,
  failureReason,
  send,
  now = () => Date.now(),
}: {
  store: Store;
  memberId: string;
  kind: OutboxKind;
  /** Optional target (room slug or DM conversation id) to limit this run to one conversation. */
  target?: string;
  /** Targets to skip in this run (e.g. currently waiting on backoff). */
  skipTargets?: ReadonlySet<string>;
  /** Client IDs to skip (also blocks later items in the same target to preserve order). */
  skipClientIds?: ReadonlySet<string>;
  /** Shared in-flight set to enforce at most one send attempt per message at a time. */
  inFlight?: Set<string>;
  /** Returns true when an error is permanent and should not be retried or block later messages. */
  isPermanentError?: (error: unknown, item: OutboxItem) => boolean;
  /** Returns true when the member is signed out (401): stop, keep everything. Checked first. */
  isAuthError?: (error: unknown, item: OutboxItem) => boolean;
  /** The plain reason stored with a permanently refused item. */
  failureReason?: (error: unknown, item: OutboxItem) => string | undefined;
  send: (item: OutboxItem) => Promise<void>;
  now?: () => number;
}): Promise<FlushResult> {
  const sent: string[] = [];
  const failed: FlushFailure[] = [];
  const attempted = new Set<string>();
  const blockedTargets = new Set<string>();
  let stopped: { item: OutboxItem; error: unknown } | undefined;

  for (;;) {
    const rows = readOutbox(store, memberId, now());
    const busyTargets = new Set<string>(blockedTargets);
    let next: OutboxItem | undefined;
    for (const row of rows) {
      if (row.kind !== kind || row.failedReason !== undefined) continue;
      if (target !== undefined && row.target !== target) continue;
      if (skipTargets?.has(row.target) || busyTargets.has(row.target)) continue;
      if (inFlight?.has(row.clientId) || skipClientIds?.has(row.clientId)) {
        // An earlier message in this conversation is unresolved; do not overtake it.
        busyTargets.add(row.target);
        continue;
      }
      if (attempted.has(row.clientId)) continue;
      next = row;
      break;
    }
    if (!next) {
      return failed.length ? { sent, stopped, failed } : { sent };
    }
    attempted.add(next.clientId);
    inFlight?.add(next.clientId);
    try {
      await send(next);
    } catch (error) {
      if (isAuthError?.(error, next)) {
        failed.push({ item: next, error, permanent: false, auth: true });
        return { sent, stopped: stopped ?? { item: next, error }, failed, authStopped: true };
      }
      const permanent = isPermanentError ? isPermanentError(error, next) : false;
      if (permanent) {
        markOutboxFailed(store, memberId, next.clientId, failureReason?.(error, next) ?? "", now());
      } else {
        blockedTargets.add(next.target);
      }
      failed.push({ item: next, error, permanent });
      if (!stopped) stopped = { item: next, error };
      continue;
    } finally {
      inFlight?.delete(next.clientId);
    }
    removeFromOutbox(store, memberId, next.clientId, now());
    sent.push(next.clientId);
  }
}

type LockManager = {
  request: (
    name: string,
    options: { ifAvailable: boolean },
    callback: (lock: unknown) => Promise<boolean>,
  ) => Promise<boolean>;
};
const LOCK_TTL = 30_000;

/**
 * Runs `task` only if no other tab (or call in this tab) holds the flush lock for `name`.
 * Uses the Web Locks API where available; otherwise a short-lived localStorage lease.
 * Returns false when the lock was busy and `task` did not run.
 */
export async function withOutboxLock(
  name: string,
  task: () => Promise<void>,
  env: { locks?: LockManager | null; store?: Store | null; now?: () => number } = {},
): Promise<boolean> {
  const locks =
    env.locks !== undefined
      ? env.locks
      : typeof navigator !== "undefined"
        ? ((navigator as unknown as { locks?: LockManager }).locks ?? null)
        : null;
  if (locks)
    return locks.request(name, { ifAvailable: true }, async (lock) => {
      if (!lock) return false;
      await task();
      return true;
    });
  const store =
    env.store !== undefined ? env.store : typeof localStorage !== "undefined" ? localStorage : null;
  const now = env.now ?? Date.now;
  if (!store) {
    await task();
    return true;
  }
  const key = `${OUTBOX_PREFIX}lock:${name}`;
  const token = `${now()}:${Math.random()}`;
  try {
    const held = JSON.parse(store.getItem(key) || "null") as { at?: number } | null;
    if (held && typeof held.at === "number" && now() - held.at < LOCK_TTL) return false;
    store.setItem(key, JSON.stringify({ at: now(), token }));
    if (JSON.parse(store.getItem(key) || "null")?.token !== token) return false;
  } catch {
    /* Storage disabled: nothing else can share it either. */
  }
  try {
    await task();
    return true;
  } finally {
    try {
      if (JSON.parse(store.getItem(key) || "null")?.token === token) store.removeItem(key);
    } catch {
      /* ignore */
    }
  }
}

/** A send that never reached the server (no connection), as opposed to an HTTP error reply. */
export function isNetworkError(
  error: unknown,
  online = typeof navigator === "undefined" || navigator.onLine,
) {
  // fetch() rejects with a TypeError: "Failed to fetch" (Chrome), "Load failed" (Safari),
  // "NetworkError when attempting to fetch resource." (Firefox).
  return !online || (error instanceof TypeError && /fetch|network|load failed/i.test(error.message));
}

export function browserOutboxStore(): Store | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}
