"use client";
import { useCallback, useEffect, useRef, useState, type FocusEvent, type MouseEvent } from "react";
import { emptyChatActivity } from "@/lib/chatActivity";
import { stageOpensInPlace, stageWatchClick, stageWatchLink } from "@/lib/chatStageWindow";
import {
  SUPERSTAR_TOAST_FOLLOW_UP_MS,
  TOAST_DURATION_MS,
  diffChatToasts,
  diffSuperstarToasts,
  enqueueToasts,
  initialSuperstarToastSeenState,
  initialToastSeenState,
  mergeSuperstarToastSeen,
  readSuperstarToastSeen,
  resolveToastPreferences,
  superstarToastPollMs,
  writeSuperstarToastSeen,
  type ChatToastItem,
  type SuperstarToastSeenState,
  type SuperstarToastStorageLike,
  type ToastSeenState,
} from "@/lib/chatToasts";
import type { ChatRoom } from "@/lib/publicChat";
import type { SuperstarResponse } from "@/lib/superstarShorts";
import { useSharedChatActivity } from "./ChatActivityContext";
import styles from "./ChatToasts.module.css";

function getBrowserStorage(): SuperstarToastStorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export type ChatToastsProps = {
  memberId?: string;
  accountId?: string;
  currentRoom: ChatRoom | null;
  currentDmId: string | null;
  allowedRooms?: readonly ChatRoom[];
  canAccessSuperstar?: boolean;
  onOpenMention: (room: ChatRoom, messageId: string) => void;
  onOpenDm: (conversationId: string) => void;
  onOpenStage: (room: ChatRoom, messageId: string) => void;
  onOpenSuperstar?: () => void;
};

type ToastCardProps = {
  toast: ChatToastItem;
  onDismiss: (id: string) => void;
  onActivate: (toast: ChatToastItem, event?: MouseEvent<HTMLAnchorElement>) => void;
};

function ToastCard({ toast, onDismiss, onActivate }: ToastCardProps) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const paused = hovered || focused;
  const remainingRef = useRef(TOAST_DURATION_MS);
  const startedAtRef = useRef<number | null>(null);
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  useEffect(() => {
    if (paused) {
      if (startedAtRef.current !== null) {
        remainingRef.current = Math.max(0, remainingRef.current - (Date.now() - startedAtRef.current));
        startedAtRef.current = null;
      }
      return;
    }
    if (remainingRef.current <= 0) {
      onDismissRef.current(toast.id);
      return;
    }
    startedAtRef.current = Date.now();
    const timer = window.setTimeout(() => {
      startedAtRef.current = null;
      remainingRef.current = 0;
      onDismissRef.current(toast.id);
    }, remainingRef.current);
    return () => {
      window.clearTimeout(timer);
      if (startedAtRef.current !== null) {
        remainingRef.current = Math.max(0, remainingRef.current - (Date.now() - startedAtRef.current));
        startedAtRef.current = null;
      }
    };
  }, [paused, toast.id]);

  const handleBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
  };

  return (
    <div
      className={styles.toast}
      data-chat-toast={toast.kind}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={handleBlur}
    >
      {toast.target.type === "webinar" ? (
        <a
          {...stageWatchLink(toast.target.room)}
          className={styles.body}
          onClick={(event) => onActivate(toast, event)}
        >
          <strong className={styles.title}>{toast.title}</strong>
          <span className={styles.text}>{toast.text}</span>
        </a>
      ) : (
        <button type="button" className={styles.body} onClick={() => onActivate(toast)}>
          <strong className={styles.title}>{toast.title}</strong>
          <span className={styles.text}>{toast.text}</span>
        </button>
      )}
      <button
        type="button"
        className={styles.close}
        aria-label="Dismiss notification"
        onClick={() => onDismiss(toast.id)}
      >
        ×
      </button>
    </div>
  );
}

const LIST_REFRESH_MIN_DELAY_MS = 2000;
const LIST_REFRESH_MAX_DELAY_MS = 12000;

export function ChatToasts({
  memberId,
  accountId,
  currentRoom,
  currentDmId,
  allowedRooms,
  canAccessSuperstar = false,
  onOpenMention,
  onOpenDm,
  onOpenStage,
  onOpenSuperstar,
}: ChatToastsProps) {
  const { data, read, wantLists } = useSharedChatActivity();
  const [toasts, setToasts] = useState<ChatToastItem[]>([]);
  const seenRef = useRef<ToastSeenState>(initialToastSeenState());
  const superstarSeenRef = useRef<SuperstarToastSeenState>(initialSuperstarToastSeenState());
  const superstarClubMessageRef = useRef<(() => void) | null>(null);
  const lastClubThroughRef = useRef<number | null>(null);
  const ownerRef = useRef<string | undefined>(memberId);
  const lastThroughRef = useRef<{ mentionThrough: number; dmThrough: number } | null>(null);
  const pendingListsTimerRef = useRef<number | null>(null);

  const contextRef = useRef({ currentRoom, currentDmId, allowedRooms });
  contextRef.current = { currentRoom, currentDmId, allowedRooms };

  const cancelPendingLists = useCallback(() => {
    if (pendingListsTimerRef.current !== null) {
      window.clearTimeout(pendingListsTimerRef.current);
      pendingListsTimerRef.current = null;
    }
  }, []);

  useEffect(() => cancelPendingLists, [cancelPendingLists]);

  useEffect(() => {
    if (ownerRef.current !== memberId) {
      ownerRef.current = memberId;
      seenRef.current = initialToastSeenState();
      superstarSeenRef.current = initialSuperstarToastSeenState();
      lastClubThroughRef.current = null;
      lastThroughRef.current = null;
      cancelPendingLists();
      setToasts([]);
    }
  }, [memberId, cancelPendingLists]);

  const activityReady = Boolean(memberId && data !== emptyChatActivity);
  const resolvedPreferences = resolveToastPreferences(data.toastPreferences);
  const superstarPollingEnabled = Boolean(canAccessSuperstar && activityReady && resolvedPreferences.superstar);
  // null: no poll of its own, the pop-up looks when a new Stock Club message arrives.
  const superstarPollMs = superstarToastPollMs(allowedRooms);

  useEffect(() => {
    if (!superstarPollingEnabled) {
      superstarSeenRef.current = { ...superstarSeenRef.current, initialized: false };
      superstarClubMessageRef.current = null;
      return;
    }

    const storage = getBrowserStorage();
    const storageScope = accountId || memberId || "";
    const persisted = readSuperstarToastSeen(storage, storageScope);
    superstarSeenRef.current = {
      initialized: false,
      day: persisted.day,
      seenIds: persisted.seenIds,
    };

    const controller = new AbortController();
    let timer: number | null = null;
    let followUp: number | null = null;
    let activeFetch = false;
    let queued = false;
    let stopped = false;

    const scheduleNext = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      if (superstarPollMs === null) return;
      if (stopped || controller.signal.aborted || document.visibilityState !== "visible") return;
      timer = window.setTimeout(() => {
        timer = null;
        void poll();
      }, superstarPollMs);
    };
    const clearFollowUp = () => {
      if (followUp !== null) {
        window.clearTimeout(followUp);
        followUp = null;
      }
    };

    const poll = async () => {
      if (stopped || controller.signal.aborted) return;
      if (activeFetch) {
        queued = true;
        return;
      }
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      activeFetch = true;
      try {
        const res = await fetch("/api/chat/superstar", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (res.status === 401 || res.status === 403) {
          stopped = true;
          return;
        }
        if (!res.ok) return;
        const body = (await res.json()) as Partial<SuperstarResponse>;
        if (controller.signal.aborted) return;
        if (!body || body.ok !== true || !Array.isArray(body.cards) || typeof body.day !== "string") {
          return;
        }
        const response: SuperstarResponse = {
          ok: true,
          day: body.day,
          isToday: body.isToday === true,
          asOf: typeof body.asOf === "string" ? body.asOf : "",
          cards: body.cards,
        };
        const mergedSeen = mergeSuperstarToastSeen(
          superstarSeenRef.current,
          readSuperstarToastSeen(storage, storageScope),
        );
        const { nextSeen, toasts: incoming } = diffSuperstarToasts(mergedSeen, response, {
          enabled: true,
        });
        superstarSeenRef.current = nextSeen;
        writeSuperstarToastSeen(storage, nextSeen, storageScope);
        if (incoming.length > 0) {
          setToasts((previous) => enqueueToasts(previous, incoming));
        }
      } catch {
        // Keep current seen state and retry on the next tick.
      } finally {
        activeFetch = false;
        if (!controller.signal.aborted && !stopped) {
          if (queued && document.visibilityState === "visible") {
            queued = false;
            void poll();
          } else {
            queued = false;
            scheduleNext();
          }
        }
      }
    };

    // A new Stock Club message: look now, and once more when the server's shared answer has
    // certainly been rebuilt since the message.
    superstarClubMessageRef.current = () => {
      if (stopped || controller.signal.aborted || document.visibilityState !== "visible") return;
      void poll();
      clearFollowUp();
      followUp = window.setTimeout(() => {
        followUp = null;
        if (document.visibilityState === "visible") void poll();
      }, SUPERSTAR_TOAST_FOLLOW_UP_MS);
    };

    const onVisibility = () => {
      if (stopped) return;
      if (document.visibilityState === "visible") {
        void poll();
      } else {
        // A hidden tab asks nothing; it looks once when it is shown again.
        clearFollowUp();
        if (timer !== null) {
          window.clearTimeout(timer);
          timer = null;
        }
      }
    };

    const onRefresh = () => {
      if (!stopped && document.visibilityState === "visible") {
        void poll();
      }
    };

    if (document.visibilityState === "visible") {
      void poll();
    }

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("chat-superstar-refresh", onRefresh);
    return () => {
      superstarClubMessageRef.current = null;
      controller.abort();
      if (timer !== null) window.clearTimeout(timer);
      clearFollowUp();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("chat-superstar-refresh", onRefresh);
    };
  }, [superstarPollingEnabled, superstarPollMs, accountId, memberId]);

  useEffect(() => {
    if (!activityReady) return;
    const clubThrough = data.roomMessageThrough?.club;
    if (typeof clubThrough === "number") {
      const prev = lastClubThroughRef.current;
      lastClubThroughRef.current = clubThrough;
      if (
        prev !== null &&
        clubThrough > prev &&
        superstarPollingEnabled &&
        document.visibilityState === "visible"
      ) {
        superstarClubMessageRef.current?.();
      }
    }
  }, [activityReady, data.roomMessageThrough, superstarPollingEnabled]);

  useEffect(() => {
    if (!memberId || data === emptyChatActivity) return;
    const preferences = resolveToastPreferences(data.toastPreferences);

    if (data.lists === false) {
      const anyPrefOn = preferences.mentions || preferences.webinar;
      if (!anyPrefOn) {
        cancelPendingLists();
        return;
      }
      const previous = lastThroughRef.current;
      const mentionAdvanced = !!previous && data.mentionThrough > previous.mentionThrough;
      const dmAdvanced = !!previous && data.dmThrough > previous.dmThrough;
      if (
        ((mentionAdvanced && anyPrefOn) || (dmAdvanced && preferences.mentions)) &&
        pendingListsTimerRef.current === null
      ) {
        const delay =
          LIST_REFRESH_MIN_DELAY_MS +
          Math.floor(Math.random() * (LIST_REFRESH_MAX_DELAY_MS - LIST_REFRESH_MIN_DELAY_MS + 1));
        pendingListsTimerRef.current = window.setTimeout(() => {
          pendingListsTimerRef.current = null;
          wantLists(true);
          wantLists(false);
        }, delay);
      }
      return;
    }

    cancelPendingLists();
    lastThroughRef.current = { mentionThrough: data.mentionThrough, dmThrough: data.dmThrough };
    const { nextSeen, toasts: incoming } = diffChatToasts(seenRef.current, data, {
      preferences,
      currentRoom: contextRef.current.currentRoom,
      currentDmId: contextRef.current.currentDmId,
      allowedRooms: contextRef.current.allowedRooms,
    });
    seenRef.current = nextSeen;
    if (incoming.length > 0) {
      setToasts((previous) => enqueueToasts(previous, incoming));
    }
  }, [data, memberId, wantLists, cancelPendingLists]);

  const dismiss = useCallback((id: string) => {
    setToasts((previous) => previous.filter((toast) => toast.id !== id));
  }, []);

  const activate = useCallback(
    (toast: ChatToastItem, event?: MouseEvent<HTMLAnchorElement>) => {
      dismiss(toast.id);
      const { target } = toast;
      if (target.type === "mention") {
        void read({ kind: "mention", id: target.id, mentionThrough: target.seq })
          .catch(() => {})
          .finally(() => onOpenMention(target.room, target.messageId));
        return;
      }
      if (target.type === "dm") {
        void read({ kind: "dm", id: target.id, dmThrough: target.throughSeq })
          .catch(() => {})
          .finally(() => onOpenDm(target.id));
        return;
      }
      if (target.type === "superstar") {
        onOpenSuperstar?.();
        return;
      }
      const mark = { kind: "mention", id: target.id, mentionThrough: target.seq };
      if (stageOpensInPlace()) {
        event?.preventDefault();
        void read(mark)
          .catch(() => {})
          .finally(() => onOpenStage(target.room, target.messageId));
        return;
      }
      if (event) stageWatchClick(event, target.room);
      void read(mark).catch(() => {});
    },
    [dismiss, onOpenDm, onOpenMention, onOpenStage, onOpenSuperstar, read],
  );

  return (
    <div className={styles.container} role="status" aria-live="polite" data-chat-toasts="">
      {toasts.map((toast) => (
        <ToastCard key={toast.id} toast={toast} onDismiss={dismiss} onActivate={activate} />
      ))}
    </div>
  );
}
