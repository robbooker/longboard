"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  addToOutbox,
  browserOutboxStore,
  flushOutbox,
  outboxKey,
  readOutbox,
  removeFromOutbox,
  withOutboxLock,
  type OutboxItem,
} from "@/lib/chatOutbox";
import {
  canRetryNow,
  classifySendFailure,
  nextRetryDelayMs,
  retryDelayForFailureMs,
} from "@/lib/chatOutboxRetry";
import type { ChatRoom, PublicChatMessage } from "@/lib/publicChat";

/** Rendered rows for queued room messages use this id prefix; it never collides with server ids. */
export const OUTBOX_ROW_PREFIX = "outbox-";
/** Rooms accept one message per member every 1.5s. */
const SPACING = 1600;

type TargetBackoff = {
  attempts: number;
  nextRetryAt: number;
  clientId: string;
};

type FailedOutboxRow = {
  item: OutboxItem;
  reason: string;
  authRequired: boolean;
};

type FlushOptions = {
  target?: string;
  manual?: boolean;
  respectBackoff?: boolean;
};

/**
 * Room messages waiting on this device. They retry automatically with backoff when online and
 * visible, preserve per-room order, keep different rooms independent, and let permanent failures
 * move on without blocking later messages. Nothing runs while the outbox is empty.
 */
export function useRoomOutbox({
  memberId,
  room,
  author,
  send,
  onSent,
}: {
  memberId: string | null;
  room: ChatRoom;
  author: { guestId: string | null; label: string };
  /** Posts one queued message (same clientId every time). Throws on failure. */
  send: (item: OutboxItem) => Promise<PublicChatMessage>;
  onSent: (item: OutboxItem, message: PublicChatMessage) => void;
}) {
  const [items, setItems] = useState<OutboxItem[]>([]);
  const [failed, setFailed] = useState<FailedOutboxRow[]>([]);
  const [sending, setSending] = useState<{ clientId: string; target: string } | null>(null);

  const latest = useRef({ memberId, room, send, onSent });
  latest.current = { memberId, room, send, onSent };
  const failedRef = useRef<FailedOutboxRow[]>(failed);
  failedRef.current = failed;
  const sendingRef = useRef<{ clientId: string; target: string } | null>(sending);
  sendingRef.current = sending;

  const running = useRef(false);
  const inFlight = useRef(new Set<string>());
  const backoff = useRef(new Map<string, TargetBackoff>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSent = useRef(0);
  const pendingManualTargets = useRef(new Set<string>());
  const pendingAutoFlush = useRef(false);

  const clearTimer = useCallback(() => {
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);

  const reload = useCallback(() => {
    const store = browserOutboxStore();
    const id = latest.current.memberId;
    setItems(store && id ? readOutbox(store, id).filter((item) => item.kind === "room") : []);
  }, []);

  const flushRef = useRef<(options?: FlushOptions) => Promise<void>>(async () => {});

  const scheduleRetry = useCallback(
    (minimumDelayMs = 0) => {
      clearTimer();
      const store = browserOutboxStore();
      const id = latest.current.memberId;
      if (!store || !id) return;
      if (
        !canRetryNow({
          online: typeof navigator === "undefined" ? true : navigator.onLine,
          hidden: typeof document === "undefined" ? false : document.hidden,
          inFlight: false,
        })
      ) {
        return;
      }
      const queued = readOutbox(store, id).filter((item) => item.kind === "room");
      const heads = new Map<string, OutboxItem>();
      for (const item of queued) {
        if (!heads.has(item.target)) heads.set(item.target, item);
      }
      // Prune stale backoff entries for targets whose queue emptied or advanced.
      for (const [target, entry] of backoff.current) {
        const head = heads.get(target);
        if (!head || head.clientId !== entry.clientId) backoff.current.delete(target);
      }
      if (!heads.size) return;

      const now = Date.now();
      let earliestDue = Infinity;
      for (const [target, head] of heads) {
        if (inFlight.current.has(head.clientId)) continue;
        const entry = backoff.current.get(target);
        const due = entry ? entry.nextRetryAt : now + minimumDelayMs;
        if (due < earliestDue) earliestDue = due;
      }
      if (!Number.isFinite(earliestDue)) return;
      const delay = Math.max(minimumDelayMs, earliestDue - now);
      timer.current = setTimeout(() => {
        timer.current = null;
        void flushRef.current({ respectBackoff: true });
      }, delay);
    },
    [clearTimer],
  );

  const flush = useCallback(
    async (options: FlushOptions = {}) => {
      const store = browserOutboxStore();
      const id = latest.current.memberId;
      if (!store || !id) return;
      const online = typeof navigator === "undefined" ? true : navigator.onLine;
      const hidden = typeof document === "undefined" ? false : document.hidden;
      if (!options.manual && !canRetryNow({ online, hidden, inFlight: false })) {
        clearTimer();
        return;
      }
      if (running.current) {
        if (options.manual) {
          // If the requested room already has an attempt in flight, respect one-in-flight.
          if (options.target && sendingRef.current?.target === options.target) return;
          pendingManualTargets.current.add(options.target ?? "*");
        }
        return;
      }
      clearTimer();
      running.current = true;
      let nextOptions: FlushOptions | null = options;
      let lockBusy = false;
      try {
        while (nextOptions) {
          const currentOptions = nextOptions;
          nextOptions = null;
          const now = Date.now();
          const skipTargets = new Set<string>();
          if (currentOptions.respectBackoff) {
            for (const [target, entry] of backoff.current) {
              if (entry.nextRetryAt > now) skipTargets.add(target);
            }
          }
          const locked = await withOutboxLock(`longboard-chat-outbox:${id}:room`, async () => {
            const result = await flushOutbox({
              store,
              memberId: id,
              kind: "room",
              target: currentOptions.target,
              skipTargets: skipTargets.size ? skipTargets : undefined,
              inFlight: inFlight.current,
              isPermanentError: (error) =>
                classifySendFailure(error, {
                  online: typeof navigator === "undefined" ? true : navigator.onLine,
                }).kind === "permanent",
              send: async (item) => {
                setSending({ clientId: item.clientId, target: item.target });
                // Space queued sends out so the server's one-per-1.5s limit doesn't refuse them.
                const wait = lastSent.current + SPACING - Date.now();
                if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
                const message = await latest.current.send(item);
                lastSent.current = Date.now();
                backoff.current.delete(item.target);
                // Swap the queued row for the real message in one render, so it never shows twice.
                setItems((current) => current.filter((row) => row.clientId !== item.clientId));
                setFailed((current) => current.filter((row) => row.item.clientId !== item.clientId));
                latest.current.onSent(item, message);
              },
            });
            setSending(null);
            for (const entry of result.failed ?? []) {
              const classification = classifySendFailure(entry.error, {
                online: typeof navigator === "undefined" ? true : navigator.onLine,
              });
              if (entry.permanent || classification.kind === "permanent") {
                if (backoff.current.get(entry.item.target)?.clientId === entry.item.clientId) {
                  backoff.current.delete(entry.item.target);
                }
                setFailed((current) => [
                  ...current.filter((row) => row.item.clientId !== entry.item.clientId),
                  {
                    item: entry.item,
                    reason: classification.reason,
                    authRequired: classification.authRequired,
                  },
                ]);
              } else {
                const prev = backoff.current.get(entry.item.target);
                const attempt = prev && prev.clientId === entry.item.clientId ? prev.attempts : 0;
                const delay = retryDelayForFailureMs(attempt, classification);
                backoff.current.set(entry.item.target, {
                  attempts: attempt + 1,
                  nextRetryAt: Date.now() + delay,
                  clientId: entry.item.clientId,
                });
              }
            }
          });
          if (!locked) lockBusy = true;
          if (latest.current.memberId === id) reload();
          if (latest.current.memberId !== id) break;

          if (pendingManualTargets.current.size) {
            const first = pendingManualTargets.current.values().next().value as string;
            pendingManualTargets.current.delete(first);
            nextOptions = { target: first === "*" ? undefined : first, manual: true };
          } else if (pendingAutoFlush.current) {
            pendingAutoFlush.current = false;
            const stillReady = canRetryNow({
              online: typeof navigator === "undefined" ? true : navigator.onLine,
              hidden: typeof document === "undefined" ? false : document.hidden,
              inFlight: false,
            });
            if (stillReady) nextOptions = { respectBackoff: true };
          }
        }
      } finally {
        running.current = false;
        setSending(null);
        scheduleRetry(lockBusy ? nextRetryDelayMs(0) : 0);
      }
    },
    [clearTimer, reload, scheduleRetry],
  );
  flushRef.current = flush;

  const retryRoomNow = useCallback(
    (targetRoom: string) => {
      if (sendingRef.current?.target === targetRoom) return;
      backoff.current.delete(targetRoom);
      void flush({ target: targetRoom, manual: true });
    },
    [flush],
  );

  const retryAuthFailed = useCallback(
    (clientId?: string) => {
      const store = browserOutboxStore();
      const id = latest.current.memberId;
      const targetRoom = latest.current.room;
      if (!store || !id) return;
      const matches = failedRef.current.filter(
        (row) =>
          row.authRequired &&
          row.item.target === targetRoom &&
          (!clientId || row.item.clientId === clientId) &&
          !inFlight.current.has(row.item.clientId),
      );
      if (!matches.length) return;
      for (const row of matches) {
        addToOutbox(store, row.item);
      }
      const requeued = new Set(matches.map((row) => row.item.clientId));
      setFailed((current) => current.filter((row) => !requeued.has(row.item.clientId)));
      backoff.current.delete(targetRoom);
      reload();
      void flush({ target: targetRoom, manual: true });
    },
    [reload, flush],
  );

  // Load this member's queue, watch lifecycle events, and schedule automatic retries.
  useEffect(() => {
    clearTimer();
    backoff.current.clear();
    pendingManualTargets.current.clear();
    pendingAutoFlush.current = false;
    setFailed([]);
    if (!memberId) {
      setItems([]);
      return;
    }
    reload();
    const store = browserOutboxStore();
    if (
      store &&
      readOutbox(store, memberId).some((item) => item.kind === "room") &&
      canRetryNow({ online: navigator.onLine, hidden: document.hidden, inFlight: false })
    ) {
      void flush();
    }
    const key = outboxKey(memberId);
    const resumeNow = (resetAttempts: boolean) => {
      if (
        !canRetryNow({
          online: navigator.onLine,
          hidden: document.hidden,
          inFlight: running.current || inFlight.current.size > 0,
        })
      ) {
        return;
      }
      const current = browserOutboxStore();
      if (!current || !readOutbox(current, memberId).some((item) => item.kind === "room")) return;
      if (resetAttempts) {
        backoff.current.clear();
      } else {
        for (const entry of backoff.current.values()) {
          entry.nextRetryAt = 0;
        }
      }
      void flush();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === key || event.key === null) {
        reload();
        scheduleRetry();
      }
    };
    const onOffline = () => {
      clearTimer();
    };
    const onOnline = () => {
      resumeNow(true);
    };
    const onVisible = () => {
      if (document.hidden) clearTimer();
      else resumeNow(false);
    };
    const onFocus = () => {
      resumeNow(false);
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimer();
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [memberId, reload, flush, clearTimer, scheduleRetry]);

  /** Queues a text message for later. Returns false when it couldn't be stored on this device. */
  const queue = useCallback(
    (body: string, clientId: string, createdAt?: string, retryAfterMs?: number | null) => {
      const store = browserOutboxStore();
      const id = latest.current.memberId;
      if (!store || !id) return false;
      const alreadyAttempted = createdAt !== undefined;
      const stored = addToOutbox(store, {
        kind: "room",
        target: room,
        body,
        clientId,
        createdAt: createdAt ?? new Date().toISOString(),
        memberId: id,
      });
      if (!stored) return false;
      reload();
      if (alreadyAttempted) {
        // Attempt 1 just failed temporarily (e.g. mid-send drop or 5xx): wait on backoff first.
        const existing = backoff.current.get(room);
        if (!existing || existing.clientId === clientId) {
          const attempt = existing?.clientId === clientId ? existing.attempts : 0;
          backoff.current.set(room, {
            attempts: attempt + 1,
            // A 429 that said how long to wait (Retry-After, already capped) is taken at its word.
            nextRetryAt: Date.now() + (retryAfterMs ?? nextRetryDelayMs(attempt)),
            clientId,
          });
        }
        scheduleRetry();
      } else if (canRetryNow({ online: navigator.onLine, hidden: document.hidden, inFlight: false })) {
        if (running.current) pendingAutoFlush.current = true;
        else void flush({ target: room, respectBackoff: true });
      } else {
        scheduleRetry();
      }
      return true;
    },
    [room, reload, flush, scheduleRetry],
  );

  const retry = useCallback(() => {
    const targetRoom = latest.current.room;
    const hasAuthFailed = failedRef.current.some(
      (row) => row.authRequired && row.item.target === targetRoom,
    );
    if (hasAuthFailed) {
      retryAuthFailed();
      return;
    }
    retryRoomNow(targetRoom);
  }, [retryAuthFailed, retryRoomNow]);

  const discard = useCallback(
    (clientId: string) => {
      const store = browserOutboxStore();
      const id = latest.current.memberId;
      if (store && id) removeFromOutbox(store, id, clientId);
      for (const [target, entry] of backoff.current) {
        if (entry.clientId === clientId) backoff.current.delete(target);
      }
      setFailed((current) => current.filter((row) => row.item.clientId !== clientId));
      reload();
      scheduleRetry();
    },
    [reload, scheduleRetry],
  );

  const rows = useMemo<PublicChatMessage[]>(() => {
    const roomBusy = sending?.target === room;
    const queuedRows: PublicChatMessage[] = items
      .filter((item) => item.target === room)
      .map((item) => {
        const isThisSending = sending?.clientId === item.clientId;
        return {
          id: `${OUTBOX_ROW_PREFIX}${item.clientId}`,
          guest_id: author.guestId,
          member_id: item.memberId,
          author_label: author.label,
          body: item.body,
          created_at: item.createdAt,
          pending: true,
          send_client_id: item.clientId,
          ...(isThisSending
            ? { send_retrying: true }
            : { send_queued: true, ...(roomBusy ? { send_queue_busy: true } : {}) }),
        };
      });
    const queuedIds = new Set(queuedRows.map((row) => row.send_client_id));
    const failedRows: PublicChatMessage[] = failed
      .filter((entry) => entry.item.target === room && !queuedIds.has(entry.item.clientId))
      .map((entry) => ({
        id: `${OUTBOX_ROW_PREFIX}${entry.item.clientId}`,
        guest_id: author.guestId,
        member_id: entry.item.memberId,
        author_label: author.label,
        body: entry.item.body,
        created_at: entry.item.createdAt,
        pending: true,
        send_client_id: entry.item.clientId,
        send_error: entry.reason,
        send_error_permanent: !entry.authRequired,
        send_error_auth: entry.authRequired || undefined,
      }));
    return [...queuedRows, ...failedRows].sort((a, b) => a.created_at.localeCompare(b.created_at));
  }, [items, failed, room, author.guestId, author.label, sending]);

  return {
    rows,
    /** New sends in this room wait behind queued ones in this room (permanent failures and other rooms do not block). */
    queueFirst: items.some((item) => item.target === room),
    queue,
    retry,
    discard,
  };
}

export function isOutboxRow(id: string) {
  return id.startsWith(OUTBOX_ROW_PREFIX);
}

/**
 * Used by PublicChat.tsx to decide whether a failed online room send should move into the
 * device outbox for automatic retries (network error, timeout, 408, 425, 429, 500-599).
 */
export function isNetworkError(error: unknown) {
  return (
    classifySendFailure(error, {
      online: typeof navigator === "undefined" ? true : navigator.onLine,
    }).kind === "temporary"
  );
}
