"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  addToOutbox,
  browserOutboxStore,
  flushOutbox,
  markOutboxFailed,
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
  PAUSED_ROOM_NOTE,
  retryDelayForFailureMs,
  SIGNED_OUT_REASON,
  type SendFailureClassification,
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

type FlushOptions = {
  target?: string;
  manual?: boolean;
  respectBackoff?: boolean;
  /** One attempt while signed out, to find out whether the member is back (never by timer). */
  probe?: boolean;
};

/**
 * Room messages waiting on this device. They retry automatically with backoff when online and
 * visible, preserve per-room order, and keep different rooms independent. Nothing is ever dropped
 * from the device except a message that was sent or that the member deleted:
 * - a message the server refused stays stored as "Not sent" (never sent again, never in the way);
 * - when the member is signed out (401) every message stays stored and nothing more is tried
 *   until they press "Try again" or the chat is loaded again.
 * Nothing runs while the outbox is empty.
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
  const [sending, setSending] = useState<{ clientId: string; target: string } | null>(null);
  /** Signed out: every stored message shows "Not sent. Sign in again to send." */
  const [signedOut, setSignedOut] = useState(false);
  /** Why a waiting message waits, when it is not the connection (a paused room), by clientId. */
  const [waitNotes, setWaitNotes] = useState<Record<string, string>>({});

  const latest = useRef({ memberId, room, send, onSent });
  latest.current = { memberId, room, send, onSent };
  const signedOutRef = useRef(false);
  const mounted = useRef(true);

  const running = useRef(false);
  const inFlight = useRef(new Set<string>());
  /** The room whose message is being sent right now (set at once, not on the next render). */
  const sendingTarget = useRef<string | null>(null);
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

  const markSignedOut = useCallback((value: boolean) => {
    signedOutRef.current = value;
    if (mounted.current) setSignedOut(value);
  }, []);

  const noteWait = useCallback((clientId: string, note: string | null) => {
    if (!mounted.current) return;
    setWaitNotes((current) => {
      if ((current[clientId] ?? null) === note) return current;
      const next = { ...current };
      if (note) next[clientId] = note;
      else delete next[clientId];
      return next;
    });
  }, []);

  const reload = useCallback(() => {
    if (!mounted.current) return;
    const store = browserOutboxStore();
    const id = latest.current.memberId;
    setItems(store && id ? readOutbox(store, id).filter((item) => item.kind === "room") : []);
  }, []);

  const flushRef = useRef<(options?: FlushOptions) => Promise<void>>(async () => {});

  const scheduleRetry = useCallback(
    (minimumDelayMs = 0) => {
      clearTimer();
      // Never after the chat has gone from the page, and never while signed out.
      if (!mounted.current || signedOutRef.current) return;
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
      const queued = readOutbox(store, id).filter((item) => item.kind === "room" && !item.failedReason);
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
      if (!store || !id || !mounted.current) return;
      const online = typeof navigator === "undefined" ? true : navigator.onLine;
      const hidden = typeof document === "undefined" ? false : document.hidden;
      if (
        !options.manual &&
        ((signedOutRef.current && !options.probe) || !canRetryNow({ online, hidden, inFlight: false }))
      ) {
        clearTimer();
        return;
      }
      if (running.current) {
        if (options.manual) {
          // If the requested room already has an attempt in flight, respect one-in-flight.
          if (options.target && sendingTarget.current === options.target) return;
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
          // Each failure is judged once, when it happens, so a row can never be both "refused" and
          // "waiting" because the connection changed in between.
          const verdicts = new Map<string, SendFailureClassification>();
          const locked = await withOutboxLock(`longboard-chat-outbox:${id}:room`, async () => {
            const result = await flushOutbox({
              store,
              memberId: id,
              kind: "room",
              target: currentOptions.target,
              skipTargets: skipTargets.size ? skipTargets : undefined,
              inFlight: inFlight.current,
              isAuthError: (_error, item) => verdicts.get(item.clientId)?.kind === "auth",
              isPermanentError: (_error, item) => verdicts.get(item.clientId)?.kind === "permanent",
              failureReason: (_error, item) => verdicts.get(item.clientId)?.reason,
              send: async (item) => {
                sendingTarget.current = item.target;
                if (mounted.current) setSending({ clientId: item.clientId, target: item.target });
                // Space queued sends out so the server's one-per-1.5s limit doesn't refuse them.
                const wait = lastSent.current + SPACING - Date.now();
                if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
                let message: PublicChatMessage | null = null;
                try {
                  message = await latest.current.send(item);
                } catch (error) {
                  const verdict = classifySendFailure(error);
                  // Any answer but "signed out" means the member is signed in: carry on as normal.
                  if (verdict.kind !== "auth" && verdict.status !== null && signedOutRef.current) markSignedOut(false);
                  if (verdict.kind !== "delivered") {
                    verdicts.set(item.clientId, verdict);
                    throw error;
                  }
                  // The server already holds a message with this client id: the first send arrived.
                }
                if (signedOutRef.current) markSignedOut(false);
                noteWait(item.clientId, null);
                lastSent.current = Date.now();
                backoff.current.delete(item.target);
                if (!mounted.current) return;
                // Swap the queued row for the real message in one render, so it never shows twice.
                setItems((current) => current.filter((row) => row.clientId !== item.clientId));
                if (message) latest.current.onSent(item, message);
                else if (item.target === latest.current.room) window.dispatchEvent(new Event("chat-room-refresh"));
              },
            });
            sendingTarget.current = null;
            if (mounted.current) setSending(null);
            for (const entry of result.failed ?? []) {
              const verdict = verdicts.get(entry.item.clientId);
              if (entry.auth) {
                // Signed out: nothing was removed. Stop everything until the member comes back.
                backoff.current.clear();
                pendingManualTargets.current.clear();
                pendingAutoFlush.current = false;
                markSignedOut(true);
              } else if (entry.permanent) {
                if (backoff.current.get(entry.item.target)?.clientId === entry.item.clientId) {
                  backoff.current.delete(entry.item.target);
                }
              } else {
                const prev = backoff.current.get(entry.item.target);
                const attempt = prev && prev.clientId === entry.item.clientId ? prev.attempts : 0;
                noteWait(entry.item.clientId, verdict?.status === 423 ? PAUSED_ROOM_NOTE : null);
                const delay = verdict ? retryDelayForFailureMs(attempt, verdict) : nextRetryDelayMs(attempt);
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
          if (latest.current.memberId !== id || signedOutRef.current) break;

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
        sendingTarget.current = null;
        if (mounted.current) {
          setSending(null);
          scheduleRetry(lockBusy ? nextRetryDelayMs(0) : 0);
        }
      }
    },
    [clearTimer, reload, scheduleRetry, markSignedOut],
  );
  flushRef.current = flush;

  /** "Retry now" and "Try again": one immediate attempt for a room's queue. */
  const retryRoomNow = useCallback(
    (targetRoom: string) => {
      if (sendingTarget.current === targetRoom) return;
      // "Try again" after signing back in: everything may be tried again.
      if (signedOutRef.current) markSignedOut(false);
      backoff.current.delete(targetRoom);
      void flush({ target: targetRoom, manual: true });
    },
    [flush, markSignedOut],
  );

  // Nothing may be scheduled or shown once the chat has left the page.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimer();
    };
  }, [clearTimer]);

  // Load this member's queue, watch lifecycle events, and schedule automatic retries.
  useEffect(() => {
    clearTimer();
    backoff.current.clear();
    pendingManualTargets.current.clear();
    pendingAutoFlush.current = false;
    // A fresh start for this member: what is stored on the device comes back as waiting rows.
    markSignedOut(false);
    if (!memberId) {
      setItems([]);
      return;
    }
    reload();
    const store = browserOutboxStore();
    if (
      store &&
      readOutbox(store, memberId).some((item) => item.kind === "room" && !item.failedReason) &&
      canRetryNow({ online: navigator.onLine, hidden: document.hidden, inFlight: false })
    ) {
      void flush();
    }
    const key = outboxKey(memberId);
    const resumeNow = (resetAttempts: boolean) => {
      if (
        signedOutRef.current ||
        !canRetryNow({
          online: navigator.onLine,
          hidden: document.hidden,
          inFlight: running.current || inFlight.current.size > 0,
        })
      ) {
        return;
      }
      const current = browserOutboxStore();
      if (!current || !readOutbox(current, memberId).some((item) => item.kind === "room" && !item.failedReason))
        return;
      if (resetAttempts) {
        backoff.current.clear();
      } else {
        for (const entry of backoff.current.values()) {
          entry.nextRetryAt = 0;
        }
      }
      void flush();
    };
    // Signed out here, but perhaps signed in again elsewhere: ONE attempt finds out. A 401 leaves
    // everything stopped as it was; any other answer resumes. Never called by a timer.
    const probe = () => {
      if (!signedOutRef.current || running.current || inFlight.current.size > 0) return;
      const current = browserOutboxStore();
      if (!current) return;
      if (!readOutbox(current, memberId).some((item) => item.kind === "room" && !item.failedReason)) {
        // Nothing is held any more (another tab sent or removed it): there is nothing to protect.
        markSignedOut(false);
        return;
      }
      if (!canRetryNow({ online: navigator.onLine, hidden: document.hidden, inFlight: false })) return;
      void flush({ probe: true });
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === key || event.key === null) {
        reload();
        if (signedOutRef.current) probe();
        else scheduleRetry();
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
      else if (signedOutRef.current) probe();
      else resumeNow(false);
    };
    const onFocus = () => {
      if (signedOutRef.current) probe();
      else resumeNow(false);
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
  }, [memberId, reload, flush, clearTimer, scheduleRetry, markSignedOut]);

  /** Queues a text message typed with no connection. Returns false when it couldn't be stored on this device. */
  const queue = useCallback(
    (body: string, clientId: string) => {
      const store = browserOutboxStore();
      const id = latest.current.memberId;
      if (!store || !id) return false;
      const stored = addToOutbox(store, {
        kind: "room",
        target: room,
        body,
        clientId,
        createdAt: new Date().toISOString(),
        memberId: id,
      });
      if (!stored) return false;
      reload();
      if (
        !signedOutRef.current &&
        canRetryNow({ online: navigator.onLine, hidden: document.hidden, inFlight: false })
      ) {
        if (running.current) pendingAutoFlush.current = true;
        else void flush({ target: room, respectBackoff: true });
      } else {
        scheduleRetry();
      }
      return true;
    },
    [room, reload, flush, scheduleRetry],
  );

  /**
   * The server answered a send as a signed-in member (the caller saw it): leave signed-out mode and
   * let the timer run again.
   */
  const resume = useCallback(() => {
    if (!signedOutRef.current) return;
    markSignedOut(false);
    scheduleRetry();
  }, [markSignedOut, scheduleRetry]);

  /**
   * Keeps a message whose first, direct send just failed (same clientId), so its text is never
   * lost: waiting for a retry, "Not sent" for a refusal, or held until the member signs in again.
   * Returns false when it couldn't be stored on this device.
   */
  const park = useCallback(
    (
      body: string,
      clientId: string,
      createdAt: string,
      failure: Pick<SendFailureClassification, "kind" | "reason" | "retryAfterMs" | "status">,
    ) => {
      const store = browserOutboxStore();
      const id = latest.current.memberId;
      if (!store || !id || failure.kind === "delivered") return false;
      if (!addToOutbox(store, { kind: "room", target: room, body, clientId, createdAt, memberId: id }))
        return false;
      if (failure.kind === "permanent") {
        markOutboxFailed(store, id, clientId, failure.reason);
        if (signedOutRef.current) resume();
        reload();
        return true;
      }
      reload();
      noteWait(clientId, failure.status === 423 ? PAUSED_ROOM_NOTE : null);
      if (failure.kind !== "auth" && failure.status !== null && signedOutRef.current) resume();
      if (failure.kind === "auth") {
        backoff.current.clear();
        clearTimer();
        markSignedOut(true);
        return true;
      }
      // Attempt 1 just failed for now (e.g. mid-send drop or 5xx): wait on backoff first.
      const existing = backoff.current.get(room);
      if (!existing || existing.clientId === clientId) {
        const attempt = existing?.clientId === clientId ? existing.attempts : 0;
        backoff.current.set(room, {
          attempts: attempt + 1,
          // A 429 that said how long to wait (Retry-After, already capped) is taken at its word.
          nextRetryAt: Date.now() + (failure.retryAfterMs ?? nextRetryDelayMs(attempt)),
          clientId,
        });
      }
      scheduleRetry();
      return true;
    },
    [room, reload, scheduleRetry, clearTimer, markSignedOut, noteWait, resume],
  );

  const retry = useCallback(() => retryRoomNow(latest.current.room), [retryRoomNow]);

  const discard = useCallback(
    (clientId: string) => {
      // Not while its send is on the way: it may still post, so "deleted" would be untrue.
      if (inFlight.current.has(clientId)) return;
      const store = browserOutboxStore();
      const id = latest.current.memberId;
      if (store && id) removeFromOutbox(store, id, clientId);
      for (const [target, entry] of backoff.current) {
        if (entry.clientId === clientId) backoff.current.delete(target);
      }
      reload();
      if (store && id && signedOutRef.current && !readOutbox(store, id).some((item) => item.kind === "room" && !item.failedReason))
        markSignedOut(false);
      scheduleRetry();
    },
    [reload, scheduleRetry, markSignedOut],
  );

  const rows = useMemo<PublicChatMessage[]>(() => {
    const roomBusy = sending?.target === room;
    return items
      .filter((item) => item.target === room)
      .map((item) => {
        const base = {
          id: `${OUTBOX_ROW_PREFIX}${item.clientId}`,
          guest_id: author.guestId,
          member_id: item.memberId,
          author_label: author.label,
          body: item.body,
          created_at: item.createdAt,
          pending: true,
          send_client_id: item.clientId,
        };
        // Exactly one of: refused ("Not sent"), signed out ("Not sent"), sending, waiting.
        if (item.failedReason) return { ...base, send_error: item.failedReason, send_error_permanent: true };
        if (sending?.clientId === item.clientId) return { ...base, send_retrying: true };
        if (signedOut) return { ...base, send_error: SIGNED_OUT_REASON, send_error_auth: true };
        return {
          ...base,
          send_queued: true,
          ...(roomBusy ? { send_queue_busy: true } : {}),
          ...(waitNotes[item.clientId] ? { send_wait_note: waitNotes[item.clientId] } : {}),
        };
      })
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
  }, [items, room, author.guestId, author.label, sending, signedOut, waitNotes]);

  return {
    rows,
    /** New sends in this room wait behind queued ones in this room (refused messages and other rooms do not block). */
    queueFirst: items.some((item) => item.target === room && !item.failedReason),
    queue,
    park,
    resume,
    retry,
    discard,
  };
}

export function isOutboxRow(id: string) {
  return id.startsWith(OUTBOX_ROW_PREFIX);
}
