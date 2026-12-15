"use client";
import { useCallback, useEffect, useRef, useState, type FocusEvent, type MouseEvent } from "react";
import { emptyChatActivity } from "@/lib/chatActivity";
import { stageOpensInPlace, stageWatchClick, stageWatchLink } from "@/lib/chatStageWindow";
import {
  TOAST_DURATION_MS,
  diffChatToasts,
  enqueueToasts,
  initialToastSeenState,
  resolveToastPreferences,
  type ChatToastItem,
  type ToastSeenState,
} from "@/lib/chatToasts";
import type { ChatRoom } from "@/lib/publicChat";
import { useSharedChatActivity } from "./ChatActivityContext";
import styles from "./ChatToasts.module.css";

export type ChatToastsProps = {
  memberId?: string;
  currentRoom: ChatRoom | null;
  currentDmId: string | null;
  allowedRooms?: readonly ChatRoom[];
  onOpenMention: (room: ChatRoom, messageId: string) => void;
  onOpenDm: (conversationId: string) => void;
  onOpenStage: (room: ChatRoom, messageId: string) => void;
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
  currentRoom,
  currentDmId,
  allowedRooms,
  onOpenMention,
  onOpenDm,
  onOpenStage,
}: ChatToastsProps) {
  const { data, read, wantLists } = useSharedChatActivity();
  const [toasts, setToasts] = useState<ChatToastItem[]>([]);
  const seenRef = useRef<ToastSeenState>(initialToastSeenState());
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
      lastThroughRef.current = null;
      cancelPendingLists();
      setToasts([]);
    }
  }, [memberId, cancelPendingLists]);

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
    [dismiss, onOpenDm, onOpenMention, onOpenStage, read],
  );

  return (
    <div className={styles.container} role="status" aria-live="polite" data-chat-toasts="">
      {toasts.map((toast) => (
        <ToastCard key={toast.id} toast={toast} onDismiss={dismiss} onActivate={activate} />
      ))}
    </div>
  );
}
