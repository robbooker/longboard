"use client";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { ChatLook } from "@/lib/chatTheme";
import { handleChatKeyDown } from "@/lib/chatKeyboard";
import {
  UNREAD_STORAGE_PREFIX,
  chatPollDelayMs,
  chatWaitingMode,
  mergeChatMessages,
  nextListCursor,
  nextSendClientId,
  oldestWaitingDraftAfter,
  parseAiMessageText,
  replaceMessageDraft,
  shouldScheduleKnock,
  type YourAiChatDraft,
  type YourAiChatList,
  type YourAiChatMessage,
  type YourAiDelivery,
  type YourAiStatus,
  type YourAiWake,
} from "@/lib/bringAi/yourAiState";
import { useChatTheme } from "../room/useChatTheme";
import publicStyles from "../PublicChat.module.css";
import { BUSY_MSG, postYourAi } from "./request";
import YourAiDraftCard from "./YourAiDraftCard";
import styles from "./YourAiChat.module.css";

const POLL_TIMEOUT_MS = 15_000;
const RETRY_COOLDOWN_MS = 5_000;
const CHAT_FORBIDDEN = "Your AI is unavailable right now.";

type Props = {
  initialTheme: ChatLook | null;
  accountId: string;
  fontVariableClass: string;
};

function storeUnread(accountId: string, unread: number) {
  try {
    window.sessionStorage.setItem(UNREAD_STORAGE_PREFIX + accountId, String(Math.max(0, unread)));
  } catch {
    // ignore storage errors
  }
}

function formatClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export default function YourAiChatClient({ initialTheme, accountId, fontVariableClass }: Props) {
  const { theme, palette } = useChatTheme(initialTheme, accountId);
  const [loaded, setLoaded] = useState(false);
  const [fatal, setFatal] = useState<{ kind: "signed_out" | "forbidden" | "unavailable" | "error"; message: string } | null>(null);
  const [status, setStatus] = useState<YourAiStatus | null>(null);
  const [messages, setMessages] = useState<YourAiChatMessage[]>([]);
  const [wake, setWake] = useState<YourAiWake | null>(null);
  const [open, setOpen] = useState(true);
  const [closedOverride, setClosedOverride] = useState("");
  const [waiting, setWaiting] = useState(false);
  const [timedOut, setTimedOut] = useState(false);
  const [lastDelivery, setLastDelivery] = useState<YourAiDelivery | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [retryCool, setRetryCool] = useState(false);
  const [sendError, setSendError] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [draftBusyIds, setDraftBusyIds] = useState<Record<string, boolean>>({});
  const [draftNotes, setDraftNotes] = useState<Record<string, string>>({});

  const mountedRef = useRef(true);
  const draftBusyRef = useRef(new Set<string>());
  const pendingSendRef = useRef<{ text: string; id: string } | null>(null);
  const messagesRef = useRef<YourAiChatMessage[]>([]);
  const listCursorRef = useRef(0);
  // Counts sends, retries and clears: a list asked for before one of them no longer says who is waiting.
  const actionRef = useRef(0);
  const lastReadSeqRef = useRef(0);
  const lastAnnouncedSeqRef = useRef<number | null>(null);
  const botNameRef = useRef("Your AI");
  const openRef = useRef(true);
  const knockTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const retryCoolTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const footerRef = useRef<HTMLFormElement>(null);
  const listEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const confirmCancelRef = useRef<HTMLButtonElement>(null);
  const prevClearRef = useRef(false);
  const confirmHeadingId = useId();

  botNameRef.current = status?.name?.trim() || "Your AI";

  const scrollToBottom = useCallback(() => {
    requestAnimationFrame(() => {
      if (!mountedRef.current) return;
      const box = scrollContainerRef.current;
      if (box) {
        box.scrollTop = box.scrollHeight;
      } else {
        listEndRef.current?.scrollIntoView({ block: "end" });
      }
    });
  }, []);

  const cancelKnock = useCallback(() => {
    if (knockTimerRef.current !== undefined) {
      clearTimeout(knockTimerRef.current);
      knockTimerRef.current = undefined;
    }
  }, []);

  const refreshStatusOnce = useCallback(() => {
    void postYourAi<YourAiStatus>("/api/ai/settings", { status: true }).then((res) => {
      if (!mountedRef.current) return;
      if (res.kind === "ok") setStatus(res.data);
    });
  }, []);

  const markReadIfNeeded = useCallback(
    (list: YourAiChatMessage[], unread: number) => {
      const maxSeq = list.reduce((max, m) => (m.seq > max ? m.seq : max), 0);
      if (maxSeq <= 0) {
        storeUnread(accountId, 0);
        return;
      }
      if (unread > 0 || maxSeq > lastReadSeqRef.current) {
        lastReadSeqRef.current = maxSeq;
        storeUnread(accountId, 0);
        void postYourAi<{ unread: number }>("/api/ai/chat", { read: maxSeq }, undefined, CHAT_FORBIDDEN).then((r) => {
          if (mountedRef.current && r.kind === "ok") storeUnread(accountId, r.data.unread);
        });
      }
    },
    [accountId],
  );

  const scheduleKnock = useCallback(
    (knockIn: unknown) => {
      if (!mountedRef.current || !shouldScheduleKnock(knockIn)) return;
      cancelKnock();
      knockTimerRef.current = setTimeout(() => {
        knockTimerRef.current = undefined;
        if (!mountedRef.current) return;
        void postYourAi<{ delivery: YourAiDelivery; knockIn?: number }>(
          "/api/ai/chat",
          { retry: true },
          undefined,
          CHAT_FORBIDDEN,
        ).then((res) => {
          if (!mountedRef.current || res.kind !== "ok") return;
          setLastDelivery(res.data.delivery);
          if (res.data.delivery === "none") {
            cancelKnock();
          } else if (shouldScheduleKnock(res.data.knockIn)) {
            scheduleKnock(res.data.knockIn);
          }
        });
      }, knockIn);
    },
    [cancelKnock],
  );

  const applyList = useCallback(
    (data: YourAiChatList, initial: boolean) => {
      if (!mountedRef.current) return;
      const wasOpen = openRef.current;
      openRef.current = data.open;
      setWake(data.wake);
      setOpen(data.open);
      setWaiting(data.waiting);
      setTimedOut(data.timedOut);
      if (data.open) setClosedOverride("");
      else if (wasOpen) refreshStatusOnce();
      if (!data.waiting) {
        cancelKnock();
        setLastDelivery(null);
      } else if (shouldScheduleKnock(data.knockIn)) {
        scheduleKnock(data.knockIn);
      }

      // Compute outside setMessages so React Strict Mode double-invocations never double-post or double-announce.
      const merged = initial
        ? mergeChatMessages([], data.messages)
        : mergeChatMessages(messagesRef.current, data.messages);
      messagesRef.current = merged;
      listCursorRef.current = nextListCursor(listCursorRef.current, data.messages);
      const maxSeq = merged.reduce((m, item) => (item.seq > m ? item.seq : m), 0);
      if (initial) {
        lastAnnouncedSeqRef.current = maxSeq;
      } else {
        const newestAi = [...merged]
          .reverse()
          .find((m) => m.author === "ai" && m.seq > (lastAnnouncedSeqRef.current ?? 0));
        if (newestAi) {
          lastAnnouncedSeqRef.current = newestAi.seq;
          setAnnouncement(`New reply from ${botNameRef.current}: ${newestAi.text.slice(0, 160)}`);
        }
      }
      markReadIfNeeded(merged, data.unread);
      setMessages(merged);
    },
    [cancelKnock, markReadIfNeeded, refreshStatusOnce, scheduleKnock],
  );

  // Initial load: settings status (for bot name/owner/paused/lapsed) + full chat list (paging through all pages)
  useEffect(() => {
    mountedRef.current = true;
    const controller = new AbortController();
    (async () => {
      const [statusRes, firstList] = await Promise.all([
        postYourAi<YourAiStatus>("/api/ai/settings", { status: true }, controller.signal),
        postYourAi<YourAiChatList>("/api/ai/chat", { list: { after: 0 } }, controller.signal, CHAT_FORBIDDEN),
      ]);
      if (controller.signal.aborted || !mountedRef.current) return;
      if (statusRes.kind === "ok") setStatus(statusRes.data);

      if (firstList.kind === "unauthorized") {
        setFatal({ kind: "signed_out", message: firstList.message });
        setLoaded(true);
        return;
      }
      if (firstList.kind === "forbidden") {
        setFatal({ kind: "forbidden", message: firstList.message });
        setLoaded(true);
        return;
      }
      if (firstList.kind === "not_found") {
        setFatal({ kind: "unavailable", message: "This page is not available right now." });
        setLoaded(true);
        return;
      }
      if (firstList.kind === "error") {
        setFatal({ kind: "error", message: firstList.message || BUSY_MSG });
        setLoaded(true);
        return;
      }

      let combined = firstList.data;
      let page = firstList.data;
      while (page.messages.length === 50 && !controller.signal.aborted) {
        const lastSeq = page.messages[page.messages.length - 1].seq;
        const nextRes = await postYourAi<YourAiChatList>(
          "/api/ai/chat",
          { list: { after: lastSeq } },
          controller.signal,
          CHAT_FORBIDDEN,
        );
        if (nextRes.kind !== "ok" || nextRes.data.messages.length === 0) break;
        page = nextRes.data;
        combined = {
          ...page,
          messages: mergeChatMessages(combined.messages, page.messages),
        };
      }
      if (controller.signal.aborted || !mountedRef.current) return;
      applyList(combined, true);
      setLoaded(true);
    })();
    return () => {
      mountedRef.current = false;
      controller.abort();
      cancelKnock();
      clearTimeout(retryCoolTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Poll while visible and waiting (4s normally, 30s after timeout).
  // Also refresh once on visibilitychange even when not waiting (second device / late second answer).
  useEffect(() => {
    if (!loaded || fatal) return;
    let cancelled = false;
    let nextTimer: ReturnType<typeof setTimeout> | undefined;
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | null = null;
    let inFlight = false;

    const clearTimers = () => {
      if (nextTimer !== undefined) {
        clearTimeout(nextTimer);
        nextTimer = undefined;
      }
      if (timeoutTimer !== undefined) {
        clearTimeout(timeoutTimer);
        timeoutTimer = undefined;
      }
    };

    const scheduleNext = () => {
      if (cancelled || !waiting || document.visibilityState !== "visible") return;
      if (nextTimer !== undefined) return;
      nextTimer = setTimeout(() => {
        nextTimer = undefined;
        void runOnce();
      }, chatPollDelayMs(timedOut));
    };

    const runOnce = async (refreshOpenDrafts = false) => {
      if (cancelled || inFlight || document.visibilityState !== "visible") return;
      inFlight = true;
      const action = actionRef.current;
      const reqController = new AbortController();
      controller = reqController;
      timeoutTimer = setTimeout(() => reqController.abort(), POLL_TIMEOUT_MS);
      const draftAfter = refreshOpenDrafts ? oldestWaitingDraftAfter(messagesRef.current) : null;
      const after = draftAfter !== null ? Math.min(listCursorRef.current, draftAfter) : listCursorRef.current;
      try {
        const res = await postYourAi<YourAiChatList>(
          "/api/ai/chat",
          { list: { after } },
          reqController.signal,
          CHAT_FORBIDDEN,
        );
        if (cancelled || !mountedRef.current) return;
        if (res.kind === "ok" && action !== actionRef.current) {
          // Asked before the last send or clear: ask again instead of believing it.
        } else if (res.kind === "ok") {
          applyList(res.data, false);
          if (!res.data.waiting) return;
        } else if (res.kind === "unauthorized") {
          setFatal({ kind: "signed_out", message: res.message });
          return;
        } else if (res.kind === "forbidden") {
          // Stop polling, keep history, ask status once, and replace composer with the sentence.
          cancelKnock();
          setWaiting(false);
          setOpen(false);
          openRef.current = false;
          setClosedOverride(res.message);
          refreshStatusOnce();
          return;
        } else if (res.kind === "not_found") {
          setFatal({ kind: "unavailable", message: "This page is not available right now." });
          return;
        }
      } finally {
        if (timeoutTimer !== undefined) {
          clearTimeout(timeoutTimer);
          timeoutTimer = undefined;
        }
        if (controller === reqController) controller = null;
        inFlight = false;
      }
      scheduleNext();
    };

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void runOnce(true);
      } else {
        clearTimers();
        controller?.abort();
      }
    };

    if (waiting && document.visibilityState === "visible") scheduleNext();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      clearTimers();
      controller?.abort();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [loaded, fatal, waiting, timedOut, applyList, cancelKnock, refreshStatusOnce]);

  // Keep newest message/card in view on load, new content, text scale changes, or composer growth
  useEffect(() => {
    scrollToBottom();
  }, [loaded, messages.length, waiting, timedOut, open, confirmClear, scrollToBottom]);

  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => scrollToBottom());
    if (scrollContainerRef.current) ro.observe(scrollContainerRef.current);
    if (footerRef.current) ro.observe(footerRef.current);
    return () => ro.disconnect();
  }, [loaded, open, scrollToBottom]);

  // Escape closes clear confirmation and returns focus
  useEffect(() => {
    if (confirmClear) {
      prevClearRef.current = true;
      confirmCancelRef.current?.focus({ preventScroll: true });
      const onKey = (e: globalThis.KeyboardEvent) => {
        if (e.key === "Escape") {
          e.preventDefault();
          setConfirmClear(false);
        }
      };
      window.addEventListener("keydown", onKey);
      return () => window.removeEventListener("keydown", onKey);
    }
    if (prevClearRef.current) {
      prevClearRef.current = false;
      menuTriggerRef.current?.focus({ preventScroll: true });
    }
  }, [confirmClear]);

  // Close menu on Escape
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenuOpen(false);
        menuTriggerRef.current?.focus({ preventScroll: true });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  // Auto-grow textarea and keep bottom in view when it grows
  const resizeTextarea = (el: HTMLTextAreaElement | null) => {
    if (!el) return;
    const before = el.style.height;
    el.style.height = "auto";
    const next = Math.min(140, Math.max(44, el.scrollHeight)) + "px";
    el.style.height = next;
    if (before !== next) scrollToBottom();
  };

  async function sendText(raw: string, fromSuggestion = false) {
    const trimmed = raw.trim();
    if (!trimmed || sending || !open) return;
    const pair = nextSendClientId(pendingSendRef.current, trimmed, () => crypto.randomUUID());
    pendingSendRef.current = pair;
    setSending(true);
    setSendError("");
    const res = await postYourAi<{
      message?: YourAiChatMessage;
      delivery?: YourAiDelivery;
      knockIn?: number;
    }>("/api/ai/chat", { send: { text: trimmed, clientId: pair.id } }, undefined, CHAT_FORBIDDEN);
    actionRef.current += 1;
    if (!mountedRef.current) return;
    setSending(false);
    if (res.kind === "ok") {
      pendingSendRef.current = null;
      setDraft("");
      if (textareaRef.current) textareaRef.current.style.height = "44px";
      if (res.data.message) {
        // Never move listCursorRef here: only list responses advance it so an answer arriving between sends is never skipped.
        const merged = mergeChatMessages(messagesRef.current, [res.data.message]);
        messagesRef.current = merged;
        setMessages(merged);
      }
      if (res.data.delivery) setLastDelivery(res.data.delivery);
      setTimedOut(false);
      if (res.data.delivery !== "duplicate") {
        setWaiting(true);
      }
      if (shouldScheduleKnock(res.data.knockIn)) {
        scheduleKnock(res.data.knockIn);
      }
    } else if (res.kind === "unauthorized") {
      setFatal({ kind: "signed_out", message: res.message });
    } else if (res.kind === "not_found") {
      setFatal({ kind: "unavailable", message: "This page is not available right now." });
    } else {
      // Keep draft and pendingSendRef intact so member can retry without losing text or double-sending
      if (fromSuggestion) {
        setDraft(trimmed);
        requestAnimationFrame(() => resizeTextarea(textareaRef.current));
      }
      setSendError(res.message || "Could not send that message. Try again.");
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    void sendText(draft, false);
  }

  async function handleRetry() {
    if (retrying || retryCool) return;
    setRetrying(true);
    setSendError("");
    const res = await postYourAi<{ delivery: YourAiDelivery; knockIn?: number }>(
      "/api/ai/chat",
      { retry: true },
      undefined,
      CHAT_FORBIDDEN,
    );
    actionRef.current += 1;
    if (!mountedRef.current) return;
    setRetrying(false);
    setRetryCool(true);
    clearTimeout(retryCoolTimerRef.current);
    retryCoolTimerRef.current = setTimeout(() => setRetryCool(false), RETRY_COOLDOWN_MS);
    if (res.kind === "ok") {
      setLastDelivery(res.data.delivery);
      if (res.data.delivery === "none") {
        cancelKnock();
        const refreshed = await postYourAi<YourAiChatList>(
          "/api/ai/chat",
          { list: { after: listCursorRef.current } },
          undefined,
          CHAT_FORBIDDEN,
        );
        if (mountedRef.current && refreshed.kind === "ok") applyList(refreshed.data, false);
      } else {
        setTimedOut(false);
        setWaiting(true);
        if (shouldScheduleKnock(res.data.knockIn)) {
          scheduleKnock(res.data.knockIn);
        }
      }
    } else if (res.kind === "unauthorized") {
      setFatal({ kind: "signed_out", message: res.message });
    } else if (res.kind === "not_found") {
      setFatal({ kind: "unavailable", message: "This page is not available right now." });
    } else {
      setSendError(res.message || BUSY_MSG);
    }
  }

  async function handleDraftAction(messageId: string, action: "post" | "discard") {
    if (draftBusyRef.current.has(messageId)) return;
    draftBusyRef.current.add(messageId);
    setDraftBusyIds((cur) => ({ ...cur, [messageId]: true }));
    setDraftNotes((cur) => {
      if (!cur[messageId]) return cur;
      const next = { ...cur };
      delete next[messageId];
      return next;
    });
    const res = await postYourAi<YourAiChatDraft>(
      "/api/ai/chat",
      { draft: { id: messageId, action } },
      undefined,
      CHAT_FORBIDDEN,
    );
    draftBusyRef.current.delete(messageId);
    if (!mountedRef.current) return;
    setDraftBusyIds((cur) => {
      const next = { ...cur };
      delete next[messageId];
      return next;
    });
    if (res.kind === "ok") {
      const updated = replaceMessageDraft(messagesRef.current, messageId, res.data);
      messagesRef.current = updated;
      setMessages(updated);
    } else if (res.kind === "unauthorized") {
      setFatal({ kind: "signed_out", message: res.message });
    } else if (res.kind === "not_found") {
      setFatal({ kind: "unavailable", message: "This page is not available right now." });
    } else {
      setDraftNotes((cur) => ({ ...cur, [messageId]: res.message || BUSY_MSG }));
    }
  }

  async function handleClear() {
    if (clearing) return;
    setClearing(true);
    setSendError("");
    const res = await postYourAi<{ unread: number; wake: YourAiWake | null }>(
      "/api/ai/chat",
      { clear: true },
      undefined,
      CHAT_FORBIDDEN,
    );
    actionRef.current += 1;
    if (!mountedRef.current) return;
    setClearing(false);
    if (res.kind === "ok") {
      cancelKnock();
      setConfirmClear(false);
      messagesRef.current = [];
      setMessages([]);
      setWaiting(false);
      setTimedOut(false);
      setLastDelivery(null);
      setWake(res.data.wake);
      storeUnread(accountId, res.data.unread);
    } else if (res.kind === "unauthorized") {
      setConfirmClear(false);
      setFatal({ kind: "signed_out", message: res.message });
    } else if (res.kind === "not_found") {
      setConfirmClear(false);
      setFatal({ kind: "unavailable", message: "This page is not available right now." });
    } else {
      setSendError(res.message || BUSY_MSG);
    }
  }

  const botName = status?.name?.trim() || "Your AI";
  const botInitial = botName.charAt(0).toUpperCase() || "A";
  const ownerName = status?.owner?.trim() || "You";
  const ownerInitial = ownerName.charAt(0).toUpperCase() || "Y";
  const waitMode = chatWaitingMode({ waiting, timedOut, hasWake: Boolean(wake), lastDelivery });
  const closedNote =
    closedOverride ||
    (status?.lapsed
      ? "Your access is not active right now, so your AI can't read anything."
      : status?.adminPaused
        ? "An admin paused your AI. History stays readable here."
        : status?.paused
          ? `${botName} is paused. Resume it in Your AI settings to send new messages.`
          : "Connect your AI in Your AI settings to send new messages.");

  return (
    <main
      className={`${publicStyles.page} ${styles.page} ${fontVariableClass}`}
      data-theme={theme}
      data-palette={palette}
      data-your-ai-chat={loaded ? (fatal ? fatal.kind : "ready") : "loading"}
    >
      <div className={styles.srOnly} aria-live="polite" aria-atomic="true">
        {announcement}
      </div>

      <div className={styles.shell}>
        <header className={styles.header}>
          <div className={styles.headerLeft}>
            <a href="/chat/your-ai" className={`${styles.iconBtn} ${styles.iconBtnGhost}`} aria-label="Back to Your AI">
              &larr;
            </a>
            <div className={`${styles.avatar} ${styles.avatarBot}`} aria-hidden="true">
              {botInitial}
            </div>
            <div className={styles.titleGroup}>
              <div className={styles.titleRow}>
                <h1 className={styles.heading}>{botName}</h1>
                <span className={styles.aiMark}>AI</span>
              </div>
              <p className={styles.sub} data-chat-sub>
                {waitMode === "reading" ? (
                  <>
                    <span className={styles.dot} aria-hidden="true" />
                    <span>Reading</span>
                  </>
                ) : (
                  <span>Private to you</span>
                )}
              </p>
            </div>
          </div>

          {loaded && !fatal && (
            <div className={styles.menuWrap}>
              <button
                ref={menuTriggerRef}
                type="button"
                className={styles.iconBtn}
                aria-label="Chat menu"
                aria-expanded={menuOpen}
                aria-haspopup="menu"
                onClick={() => setMenuOpen((v) => !v)}
              >
                &hellip;
              </button>
              {menuOpen && (
                <div className={styles.menuPanel} role="menu">
                  <a href="/chat/your-ai" className={styles.menuItem} role="menuitem">
                    Your AI settings
                  </a>
                  <button
                    type="button"
                    className={`${styles.menuItem} ${styles.menuItemDanger}`}
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      setConfirmClear(true);
                    }}
                  >
                    Clear conversation
                  </button>
                </div>
              )}
            </div>
          )}
        </header>

        <div ref={scrollContainerRef} className={styles.messages}>
          {!loaded && (
            <div className={styles.card}>
              <p className={styles.muted}>Loading conversation...</p>
            </div>
          )}

          {loaded && fatal && (
            <div className={styles.card}>
              <h2>
                {fatal.kind === "signed_out"
                  ? "Sign in to chat"
                  : fatal.kind === "unavailable"
                    ? "Not found"
                    : "Your AI chat"}
              </h2>
              <p className={styles.text} role="alert">
                {fatal.message}
              </p>
              {fatal.kind === "signed_out" ? (
                <a href="/chat/login" className={`${styles.btn} ${styles.btnPrimary}`}>
                  Sign in to chat
                </a>
              ) : (
                <a href="/chat/your-ai" className={styles.btn}>
                  Back to Your AI
                </a>
              )}
            </div>
          )}

          {/* First visit: 3 suggestions */}
          {loaded && !fatal && messages.length === 0 && !confirmClear && (
            <>
              <div className={styles.card}>
                <h2>Welcome to your chat with {botName}</h2>
                <p className={styles.text}>
                  {botName} reads only the rooms you allow. Never private messages between members. Answers usually take a couple of minutes, and you can leave while you wait.
                </p>
              </div>
              {open && (
                <>
                  <p className={styles.smallLabel}>Try asking</p>
                  <div className={styles.suggestions} data-chat-suggestions>
                    <button
                      type="button"
                      className={styles.suggestionBtn}
                      disabled={sending}
                      onClick={() => void sendText("Catch me up", true)}
                    >
                      <span>Catch me up</span>
                      <span className={styles.suggestionArrow} aria-hidden="true">
                        &rarr;
                      </span>
                    </button>
                    <button
                      type="button"
                      className={styles.suggestionBtn}
                      disabled={sending}
                      onClick={() => {
                        setDraft("What did the rooms say about ");
                        requestAnimationFrame(() => {
                          textareaRef.current?.focus();
                          resizeTextarea(textareaRef.current);
                        });
                      }}
                    >
                      <span>What did the rooms say about ...</span>
                      <span className={styles.suggestionArrow} aria-hidden="true">
                        &rarr;
                      </span>
                    </button>
                    <button
                      type="button"
                      className={styles.suggestionBtn}
                      disabled={sending}
                      onClick={() => void sendText("Which stocks made the Gainers list today", true)}
                    >
                      <span>Which stocks made the Gainers list today</span>
                      <span className={styles.suggestionArrow} aria-hidden="true">
                        &rarr;
                      </span>
                    </button>
                  </div>
                </>
              )}
            </>
          )}

          {/* Message history */}
          {loaded &&
            !fatal &&
            messages.map((msg) => {
              const isAi = msg.author === "ai";
              const parts = isAi ? parseAiMessageText(msg.text) : [{ kind: "text" as const, text: msg.text }];
              return (
                <article key={msg.id} className={styles.msg} data-chat-msg={msg.author}>
                  <div
                    className={`${styles.avatar} ${isAi ? styles.avatarBot : styles.avatarOwner}`}
                    aria-hidden="true"
                  >
                    {isAi ? botInitial : ownerInitial}
                  </div>
                  <div className={styles.msgHead}>
                    <span className={styles.msgName}>{isAi ? botName : ownerName}</span>
                    {isAi && <span className={styles.aiMark}>AI</span>}
                    <time className={styles.msgTime} dateTime={msg.createdAt}>
                      {formatClock(msg.createdAt)}
                    </time>
                  </div>
                  <p className={styles.msgBody}>
                    {parts.map((part, idx) =>
                      part.kind === "link" ? (
                        <a key={idx} href={part.href} className={styles.msgLink}>
                          {part.label}
                        </a>
                      ) : (
                        <span key={idx}>{part.text}</span>
                      ),
                    )}
                  </p>
                  {isAi && msg.draft && (
                    <YourAiDraftCard
                      messageId={msg.id}
                      createdAt={msg.createdAt}
                      draft={msg.draft}
                      busy={Boolean(draftBusyIds[msg.id])}
                      note={draftNotes[msg.id] ?? ""}
                      onAction={(id, action) => void handleDraftAction(id, action)}
                    />
                  )}
                </article>
              );
            })}

          {/* Waiting / No wake-up / Wake failed / Timeout states */}
          {loaded && !fatal && waitMode === "reading" && (
            <div className={styles.statusCard} data-chat-waiting>
              <div className={styles.waitingTitle}>
                <span className={styles.dots} aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </span>
                <span>
                  {botName} is reading. Usually answers in a couple of minutes. You can leave, the answer will be here.
                </span>
              </div>
            </div>
          )}

          {loaded && !fatal && waitMode === "wake_failed" && (
            <div className={styles.statusCard} data-chat-waiting data-wake-failed>
              <p className={styles.text}>
                Could not wake {botName}. It will see this the next time it checks the Booker App.
              </p>
              <div className={styles.btnRow}>
                <button
                  type="button"
                  className={styles.btn}
                  disabled={retrying || retryCool}
                  onClick={handleRetry}
                >
                  {retrying ? "Trying..." : "Try again"}
                </button>
              </div>
            </div>
          )}

          {loaded && !fatal && waitMode === "no_wake" && (
            <div className={styles.statusCard} data-chat-waiting>
              <p className={styles.text}>
                {botName} will see this the next time it checks the Booker App.
              </p>
              <a href="/chat/your-ai?wake=1" className={styles.quietLink}>
                Let the app wake {botName}
              </a>
            </div>
          )}

          {loaded && !fatal && waitMode === "timeout" && (
            <div className={styles.statusCard} data-chat-timeout>
              <p className={styles.text}>
                <strong>{botName} did not answer after ten minutes.</strong>
              </p>
              <p className={styles.muted}>
                Your AI app may be busy or paused. You can try again here or check Your AI settings.
              </p>
              <div className={styles.btnRow}>
                <button
                  type="button"
                  className={`${styles.btn} ${styles.btnPrimary}`}
                  disabled={retrying || retryCool}
                  onClick={handleRetry}
                >
                  {retrying ? "Trying..." : "Try again"}
                </button>
                <a href="/chat/your-ai" className={styles.btn}>
                  Check Your AI
                </a>
              </div>
            </div>
          )}

          {/* Last in the list, so the scroll to the newest item also brings this question into view */}
          {loaded && !fatal && confirmClear && (
            <div
              className={styles.confirmCard}
              role="dialog"
              aria-modal="true"
              aria-labelledby={confirmHeadingId}
              data-clear-confirm
            >
              <h2 id={confirmHeadingId}>Clear this conversation?</h2>
              <p className={styles.text}>
                Every message in this private chat with {botName} will be removed. Your room messages are not affected.
              </p>
              {sendError && !open && (
                <p className={styles.errorLine} role="alert">
                  {sendError}
                </p>
              )}
              <div className={styles.btnRow}>
                <button
                  ref={confirmCancelRef}
                  type="button"
                  className={styles.btn}
                  disabled={clearing}
                  onClick={() => setConfirmClear(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className={`${styles.btn} ${styles.btnDangerFill}`}
                  disabled={clearing}
                  onClick={handleClear}
                >
                  {clearing ? "Clearing..." : "Clear"}
                </button>
              </div>
            </div>
          )}

          <div ref={listEndRef} />
        </div>

        {/* Composer or read-only bar */}
        {loaded && !fatal && (
          open ? (
            <form ref={footerRef} className={styles.footer} onSubmit={handleSubmit}>
              {sendError && (
                <p className={styles.errorLine} role="alert">
                  {sendError}
                </p>
              )}
              <div className={styles.composerRow}>
                <textarea
                  ref={textareaRef}
                  className={styles.textarea}
                  rows={1}
                  value={draft}
                  placeholder={`Message ${botName}...`}
                  aria-label={`Message ${botName}`}
                  maxLength={4000}
                  disabled={sending}
                  onChange={(e) => {
                    setDraft(e.target.value);
                    if (sendError) setSendError("");
                    resizeTextarea(e.target);
                  }}
                  onKeyDown={handleChatKeyDown}
                />
                <button
                  type="submit"
                  className={styles.sendBtn}
                  disabled={sending || !draft.trim()}
                >
                  {sending ? "Sending..." : "Send"}
                </button>
              </div>
            </form>
          ) : (
            <div className={styles.closedBar} data-chat-closed>
              {closedNote}
            </div>
          )
        )}
      </div>
    </main>
  );
}
