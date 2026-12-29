"use client";
import { tidyTextStyles } from "@/lib/chatTextStyleEdit";
import { StyleTextarea, textStyleExtra } from "./TextStyleTools";
import { plainChatText } from "@/lib/chatTextStyle";
import StyledText from "./StyledText";
// The member's private chat with their own bot, drawn as one more conversation: the direct messages'
// own rows and message box, inside the chat screen or a direct messages card.
import { Fragment, useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { handleChatKeyDown } from "@/lib/chatKeyboard";
import { chatMessagePlacement, chatTimestamp, chatTimestampTitle } from "@/lib/chatTimestamp";
import {
  chatPollDelayMs,
  chatWaitingMode,
  draftAfterSend,
  draftStorageKey,
  pageBotId,
  botSettingsHref,
  isMuseCheckLate,
  isMuseConnectedApp,
  fetchChatPagesFrom,
  isOpenMessageExpired,
  mergeChatMessages,
  nextListCursor,
  nextSendClientId,
  MUSE_LATE_MS,
  noWakeWaitingLine,
  oldestWaitingDraftAfter,
  parseAiMessageText,
  parseStoredDraft,
  replaceMessageDraft,
  shouldScheduleKnock,
  storedDraftArrived,
  storedDraftValue,
  type StoredDraft,
  type YourAiChatDraft,
  type YourAiChatList,
  type YourAiChatMessage,
  type YourAiDelivery,
  type YourAiStatus,
  type YourAiWake,
} from "@/lib/bringAi/yourAiState";
import { AvatarBadge } from "./ChatAvatar";
import composer from "./ChatComposer.module.css";
import { useChatSelfName, useChatTimeZone } from "./ChatUpdates";
import ComposerSend from "./ComposerSend";
import DirectAiFace from "./DirectAiFace";
import { setDirectAiUnread, useDirectAi, useDirectBots } from "./yourAi/useDirectBots";
import dm from "./DirectInbox.module.css";
import { BUSY_MSG, SEND_TIMEOUT_MS, postYourAi } from "./yourAi/request";
import YourAiDraftCard from "./yourAi/YourAiDraftCard";
import styles from "./DirectAiChat.module.css";

const RETRY_COOLDOWN_MS = 5_000;
const CHAT_FORBIDDEN = "Your bot is unavailable right now.";

type Props = {
  accountId: string;
  page?: string;
  /** The signed-in member, for the name and picture on their own messages. */
  member: { id: string; display_name: string };
  /** False while something covers it (a phone's list, another card): nothing is asked for or marked read. */
  visible?: boolean;
};

function readStoredDraft(accountId: string): StoredDraft | null {
  try {
    return parseStoredDraft(window.sessionStorage.getItem(draftStorageKey(accountId)));
  } catch {
    return null;
  }
}

function writeStoredDraft(accountId: string, value: string) {
  try {
    const key = draftStorageKey(accountId);
    if (value) window.sessionStorage.setItem(key, value);
    else window.sessionStorage.removeItem(key);
  } catch {
    // ignore storage errors
  }
}

export default function DirectAiChat(props: Props) {
  const bots = useDirectBots(props.accountId);
  const explicit = pageBotId(props.page);
  if (!explicit && !bots) return <p className={styles.muted}>Loading conversation...</p>;
  const botId = explicit ?? bots?.[0]?.id;
  return <Conversation key={botId ?? "legacy"} {...props} botId={botId} />;
}

function Conversation({ accountId, member, visible = true, page, botId }: Props & { botId?: string }) {
  const draftAccount = botId ? accountId + ":" + botId : accountId;
  const timeZone = useChatTimeZone();
  const selfName = useChatSelfName(member.id) ?? member.display_name;
  const waitingAnswers = useDirectAi(accountId, page)?.unread ?? 0;
  const [loaded, setLoaded] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [fatal, setFatal] = useState<{ kind: "replaced" | "signed_out" | "forbidden" | "unavailable" | "error"; message: string } | null>(null);
  const [status, setStatus] = useState<YourAiStatus | null>(null);
  const [messages, setMessages] = useState<YourAiChatMessage[]>([]);
  const [historyIncomplete, setHistoryIncomplete] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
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
  const [draftBusyActions, setDraftBusyActions] = useState<Record<string, "post" | "discard">>({});
  const [draftNotes, setDraftNotes] = useState<Record<string, string>>({});

  const mountedRef = useRef(true);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const draftBusyRef = useRef(new Set<string>());
  const pollInFlightRef = useRef(false);
  const pollControllerRef = useRef<AbortController | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const shouldPollRef = useRef(false);
  const timedOutRef = useRef(false);
  const draftHydratedRef = useRef(false);
  const draftRef = useRef("");
  const pendingSendRef = useRef<{ text: string; id: string; after: number } | null>(null);
  const restoredDraftRef = useRef<StoredDraft | null>(null);
  const messagesRef = useRef<YourAiChatMessage[]>([]);
  const listCursorRef = useRef(0);
  // Counts sends, retries and clears: a list asked for before one of them no longer says who is waiting.
  const actionRef = useRef(0);
  const lastReadSeqRef = useRef(0);
  const lastAnnouncedSeqRef = useRef<number | null>(null);
  const lastAnnouncedModeRef = useRef<string>("none");
  const botNameRef = useRef("Your Bot");
  const openRef = useRef(true);
  const knockTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const retryCoolTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const footerRef = useRef<HTMLFormElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const confirmCancelRef = useRef<HTMLButtonElement>(null);
  const prevClearRef = useRef(false);
  const confirmHeadingId = useId();

  botNameRef.current = status?.name?.trim() || "Your Bot";
  draftRef.current = draft;

  // An unsent message survives signing in again: kept per account in this tab only.
  useEffect(() => {
    const saved = readStoredDraft(draftAccount);
    draftHydratedRef.current = true;
    if (saved) {
      // Left while sending: the same text keeps its clientId, so it can never arrive twice.
      if (saved.id && saved.after !== undefined) {
        pendingSendRef.current = { text: saved.text.trim(), id: saved.id, after: saved.after };
      }
      restoredDraftRef.current = saved;
      setDraft(saved.text);
    }
  }, [draftAccount]);

  useEffect(() => {
    if (!draftHydratedRef.current) return;
    writeStoredDraft(draftAccount, storedDraftValue(draft, pendingSendRef.current));
  }, [draftAccount, draft]);

  const scrollToBottom = useCallback(() => {
    requestAnimationFrame(() => {
      if (!mountedRef.current) return;
      const box = scrollContainerRef.current;
      if (box) box.scrollTop = box.scrollHeight;
    });
  }, []);

  const cancelKnock = useCallback(() => {
    if (knockTimerRef.current !== undefined) {
      clearTimeout(knockTimerRef.current);
      knockTimerRef.current = undefined;
    }
  }, []);

  const refreshStatusOnce = useCallback(() => {
    void postYourAi<YourAiStatus>("/api/ai/settings", { botId, status: true }).then((res) => {
      if (!mountedRef.current) return;
      if (res.kind === "ok") setStatus(res.data);
    });
  }, [botId]);

  const markReadIfNeeded = useCallback(
    (list: YourAiChatMessage[], unread: number) => {
      // Answers that came while the conversation was covered stay unread until it is seen.
      if (!visibleRef.current) return;
      const maxSeq = list.reduce((max, m) => (m.seq > max ? m.seq : max), 0);
      if (maxSeq <= 0) {
        setDirectAiUnread(accountId, 0, botId);
        return;
      }
      if (unread > 0 || maxSeq > lastReadSeqRef.current) {
        lastReadSeqRef.current = maxSeq;
        setDirectAiUnread(accountId, 0, botId);
        void postYourAi<{ unread: number }>("/api/ai/chat", { botId, read: maxSeq }, undefined, CHAT_FORBIDDEN).then((r) => {
          if (mountedRef.current && r.kind === "ok") setDirectAiUnread(accountId, r.data.unread, botId);
        });
      } else {
        // The list's check can answer after the messages were read here.
        setDirectAiUnread(accountId, 0, botId);
      }
    },
    [accountId, botId],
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
          { botId, retry: true },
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
    [cancelKnock, botId],
  );

  const applyList = useCallback(
    (data: YourAiChatList, initial: boolean, complete = data.messages.length < 50) => {
      if (!mountedRef.current) return;
      const wasOpen = openRef.current;
      openRef.current = data.open;
      setWake(data.wake);
      setOpen(data.open);
      setWaiting(data.waiting);
      setTimedOut(data.timedOut);
      if (data.open) setClosedOverride("");
      else if (wasOpen) refreshStatusOnce();
      // Compute outside setMessages so React Strict Mode double-invocations never double-post or double-announce.
      const merged = initial
        ? mergeChatMessages([], data.messages)
        : mergeChatMessages(messagesRef.current, data.messages);
      messagesRef.current = merged;
      listCursorRef.current = nextListCursor(listCursorRef.current, data.messages);

      if (!data.open || !data.waiting) {
        cancelKnock();
        if (!data.waiting) setLastDelivery(null);
      } else if (shouldScheduleKnock(data.knockIn)) {
        scheduleKnock(data.knockIn);
      }

      const maxSeq = merged.reduce((m, item) => (item.seq > m ? item.seq : m), 0);
      // Every later list starts at the cursor: a page that is not full means nothing is missing any more.
      if (!initial && complete) setHistoryIncomplete(false);
      const restored = restoredDraftRef.current;
      if (restored && storedDraftArrived(restored, merged)) {
        restoredDraftRef.current = null;
        pendingSendRef.current = null;
        setDraft((cur) => draftAfterSend(cur, restored.text));
      }
      if (initial) {
        lastAnnouncedSeqRef.current = maxSeq;
      } else {
        const newestAi = [...merged]
          .reverse()
          .find((m) => m.author === "ai" && m.seq > (lastAnnouncedSeqRef.current ?? 0));
        if (newestAi) {
          lastAnnouncedSeqRef.current = newestAi.seq;
          setAnnouncement(`New reply from ${botNameRef.current}: ${plainChatText(newestAi.text).slice(0, 160)}`);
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
    setLoaded(false);
    setFatal(null);
    setHistoryIncomplete(false);
    (async () => {
      const [statusRes, firstList] = await Promise.all([
        postYourAi<YourAiStatus>("/api/ai/settings", { botId, status: true }, controller.signal),
        postYourAi<YourAiChatList>("/api/ai/chat", { botId, list: { after: 0 } }, controller.signal, CHAT_FORBIDDEN),
      ]);
      if (controller.signal.aborted || !mountedRef.current) return;
      if (statusRes.kind === "error" && statusRes.status === 410) {
        setFatal({ kind: "replaced", message: statusRes.message });
        setLoaded(true);
        return;
      }
      if (statusRes.kind === "ok") {
        setStatus(statusRes.data);
        // Only the original bot can inherit the pre-upgrade draft for this tab.
        if (botId && statusRes.data.originalBot && !draftRef.current && !restoredDraftRef.current) {
          const saved = readStoredDraft(accountId);
          if (saved) {
            if (saved.id && saved.after !== undefined)
              pendingSendRef.current = { text: saved.text.trim(), id: saved.id, after: saved.after };
            restoredDraftRef.current = saved;
            setDraft(saved.text);
            writeStoredDraft(draftAccount, storedDraftValue(saved.text, pendingSendRef.current));
            if (readStoredDraft(draftAccount)?.text === saved.text) writeStoredDraft(accountId, "");
          }
        }
      }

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
      let incomplete = false;
      while (page.messages.length === 50 && !controller.signal.aborted) {
        const lastSeq = page.messages[page.messages.length - 1].seq;
        let nextRes = await postYourAi<YourAiChatList>(
          "/api/ai/chat",
          { botId, list: { after: lastSeq } },
          controller.signal,
          CHAT_FORBIDDEN,
        );
        if (nextRes.kind !== "ok" && !controller.signal.aborted) {
          // Try once more if a later page fails.
          nextRes = await postYourAi<YourAiChatList>(
            "/api/ai/chat",
            { botId, list: { after: lastSeq } },
            controller.signal,
            CHAT_FORBIDDEN,
          );
        }
        if (controller.signal.aborted || !mountedRef.current) return;
        if (nextRes.kind === "unauthorized") {
          setFatal({ kind: "signed_out", message: nextRes.message });
          setLoaded(true);
          return;
        }
        if (nextRes.kind !== "ok") {
          incomplete = true;
          break;
        }
        if (nextRes.data.messages.length === 0) break;
        page = nextRes.data;
        combined = {
          ...page,
          messages: mergeChatMessages(combined.messages, page.messages),
        };
      }
      if (controller.signal.aborted || !mountedRef.current) return;
      setHistoryIncomplete(incomplete);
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
  }, [loadAttempt]);

  // With part of the history missing the newest message may be missing too: then nothing is called expired.
  const expired = !historyIncomplete && isOpenMessageExpired(messages, waiting);
  const shouldPoll = open && waiting && !expired;
  shouldPollRef.current = shouldPoll;
  timedOutRef.current = timedOut;

  const scheduleNextPoll = useCallback((run: (refreshOpenDrafts?: boolean, retriedStale?: boolean) => Promise<void>) => {
    if (!mountedRef.current || !shouldPollRef.current || document.visibilityState !== "visible") return;
    if (pollTimerRef.current !== undefined) return;
    pollTimerRef.current = setTimeout(() => {
      pollTimerRef.current = undefined;
      void run(false, false);
    }, chatPollDelayMs(timedOutRef.current));
  }, []);

  const runPollOnce = useCallback(
    async (refreshOpenDrafts = false, retriedStale = false) => {
      if (!mountedRef.current || pollInFlightRef.current || !visibleRef.current || document.visibilityState !== "visible") return;
      pollInFlightRef.current = true;
      const action = actionRef.current;
      const reqController = new AbortController();
      pollControllerRef.current = reqController;
      const draftAfter = refreshOpenDrafts ? oldestWaitingDraftAfter(messagesRef.current) : null;
      const cursor = listCursorRef.current;
      const after = draftAfter === null ? cursor : Math.min(cursor, draftAfter);
      let retryStaleNow = false;
      try {
        const res = await fetchChatPagesFrom(
          after,
          (pageAfter) =>
            postYourAi<YourAiChatList>(
              "/api/ai/chat",
              { botId, list: { after: pageAfter } },
              reqController.signal,
              CHAT_FORBIDDEN,
            ),
          10,
        );
        if (!mountedRef.current || reqController.signal.aborted) return;
        if (res.kind === "ok" && action !== actionRef.current) {
          // Asked before the last send, draft tap, or clear: ask again once right away even when not waiting.
          retryStaleNow = !retriedStale;
        } else if (res.kind === "ok") {
          applyList(res.data, false, res.complete);
          if (!res.data.open || !res.data.waiting) return;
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
        if (pollControllerRef.current === reqController) pollControllerRef.current = null;
        pollInFlightRef.current = false;
      }
      if (retryStaleNow) {
        void runPollOnce(refreshOpenDrafts, true);
        return;
      }
      scheduleNextPoll(runPollOnce);
    },
    [botId, applyList, cancelKnock, refreshStatusOnce, scheduleNextPoll],
  );

  // Start or adjust polling cadence without aborting an in-flight multi-page load.
  useEffect(() => {
    if (!loaded || fatal) return;
    // Always a new timer: one set after a timeout waits 30 s, too long once a new message is sent.
    clearTimeout(pollTimerRef.current);
    pollTimerRef.current = undefined;
    if (shouldPoll && visible) scheduleNextPoll(runPollOnce);
  }, [loaded, fatal, shouldPoll, visible, timedOut, runPollOnce, scheduleNextPoll]);

  // The list's own check found an answer while this conversation is on screen: show it.
  useEffect(() => {
    if (loaded && !fatal && visible && waitingAnswers > 0) void runPollOnce();
  }, [loaded, fatal, visible, waitingAnswers, runPollOnce]);

  // Back on screen (a phone's list, or another card, was over it): catch up at once.
  const wasVisibleRef = useRef(visible);
  useEffect(() => {
    const returned = visible && !wasVisibleRef.current;
    wasVisibleRef.current = visible;
    if (returned && loaded && !fatal) void runPollOnce(true, false);
  }, [visible, loaded, fatal, runPollOnce]);

  // Visibility refresh + unmount cleanup only (never aborts pages on shouldPoll/timedOut state flips).
  useEffect(() => {
    if (!loaded || fatal) return;
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void runPollOnce(true, false);
      } else {
        if (pollTimerRef.current !== undefined) {
          clearTimeout(pollTimerRef.current);
          pollTimerRef.current = undefined;
        }
        pollControllerRef.current?.abort();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      if (pollTimerRef.current !== undefined) {
        clearTimeout(pollTimerRef.current);
        pollTimerRef.current = undefined;
      }
      pollControllerRef.current?.abort();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [loaded, fatal, runPollOnce]);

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

  async function handleLoadRemaining() {
    if (loadingMore) return;
    setLoadingMore(true);
    const action = actionRef.current;
    let cursor = listCursorRef.current;
    let incomplete = false;
    while (mountedRef.current) {
      let nextRes = await postYourAi<YourAiChatList>(
        "/api/ai/chat",
        { botId, list: { after: cursor } },
        undefined,
        CHAT_FORBIDDEN,
      );
      if (nextRes.kind !== "ok" && mountedRef.current) {
        nextRes = await postYourAi<YourAiChatList>(
          "/api/ai/chat",
          { botId, list: { after: cursor } },
          undefined,
          CHAT_FORBIDDEN,
        );
      }
      if (!mountedRef.current) return;
      if (action !== actionRef.current) {
        // Sent or cleared meanwhile: the list is asked for again by that action or by the next tap.
        setLoadingMore(false);
        return;
      }
      if (nextRes.kind === "unauthorized") {
        setLoadingMore(false);
        setFatal({ kind: "signed_out", message: nextRes.message });
        return;
      }
      if (nextRes.kind !== "ok") {
        incomplete = true;
        break;
      }
      applyList(nextRes.data, false);
      if (nextRes.data.messages.length < 50) break;
      cursor = nextRes.data.messages[nextRes.data.messages.length - 1].seq;
    }
    if (mountedRef.current) {
      setHistoryIncomplete(incomplete);
      setLoadingMore(false);
    }
  }

  async function sendText(raw: string, fromSuggestion = false) {
    const trimmed = tidyTextStyles(raw.trim());
    if (!trimmed || sending || !open) return;
    // The Send button is disabled while sending, so the box takes the focus for every kind of send.
    textareaRef.current?.focus();
    const previous = pendingSendRef.current;
    const pair = nextSendClientId(previous, trimmed, () => crypto.randomUUID());
    const after = previous && previous.id === pair.id ? previous.after : nextListCursor(listCursorRef.current, messagesRef.current);
    pendingSendRef.current = { ...pair, after };
    restoredDraftRef.current = null;
    writeStoredDraft(draftAccount, storedDraftValue(draftRef.current, pendingSendRef.current));
    setSending(true);
    setSendError("");
    const res = await postYourAi<{
      message?: YourAiChatMessage;
      delivery?: YourAiDelivery;
      knockIn?: number;
    }>("/api/ai/chat", { botId, send: { text: trimmed, clientId: pair.id } }, undefined, CHAT_FORBIDDEN, SEND_TIMEOUT_MS);
    actionRef.current += 1;
    if (!mountedRef.current) return;
    setSending(false);
    if (res.kind === "ok") {
      pendingSendRef.current = null;
      setDraft((cur) => {
        const next = draftAfterSend(cur, trimmed);
        if (!next) writeStoredDraft(draftAccount, "");
        return next;
      });
      if (res.data.message) {
        // Never move listCursorRef here: only list responses advance it so an answer arriving between sends is never skipped.
        const merged = mergeChatMessages(messagesRef.current, [res.data.message]);
        messagesRef.current = merged;
        setMessages(merged);
      }
      if (res.data.delivery) setLastDelivery(res.data.delivery);
      setTimedOut(false);
      if (res.data.delivery === "duplicate") {
        // The message had arrived before: ask for the list at once, the answer may be there already.
        const action = actionRef.current;
        void postYourAi<YourAiChatList>(
          "/api/ai/chat",
          { botId, list: { after: listCursorRef.current } },
          undefined,
          CHAT_FORBIDDEN,
        ).then((r) => {
          if (mountedRef.current && action === actionRef.current && r.kind === "ok") applyList(r.data, false);
        });
      } else {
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
      // Keep draft and pendingSendRef intact so member can retry without losing text or double-sending.
      // It may have arrived all the same: then the next list empties the box.
      restoredDraftRef.current = { text: trimmed, id: pair.id, after };
      // A tapped suggestion never overwrites text the member already typed.
      if (fromSuggestion && draftRef.current.trim() === "") {
        setDraft(trimmed);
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
      { botId, retry: true },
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
          { botId, list: { after: listCursorRef.current } },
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
    setDraftBusyActions((cur) => ({ ...cur, [messageId]: action }));
    setDraftNotes((cur) => {
      if (!cur[messageId]) return cur;
      const next = { ...cur };
      delete next[messageId];
      return next;
    });
    const res = await postYourAi<YourAiChatDraft>(
      "/api/ai/chat",
      { botId, draft: { id: messageId, action } },
      undefined,
      CHAT_FORBIDDEN,
      SEND_TIMEOUT_MS,
    );
    // A list asked for before this tap still shows the draft as waiting.
    actionRef.current += 1;
    draftBusyRef.current.delete(messageId);
    if (!mountedRef.current) return;
    setDraftBusyActions((cur) => {
      const next = { ...cur };
      delete next[messageId];
      return next;
    });
    if (res.kind === "ok") {
      const updated = replaceMessageDraft(messagesRef.current, messageId, res.data);
      messagesRef.current = updated;
      setMessages(updated);
      if (res.data.state === "posted") setAnnouncement("Posted under your post.");
      else if (res.data.state === "discarded") setAnnouncement("Discarded.");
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
      { botId, clear: true },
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
      setHistoryIncomplete(false);
      setDraft("");
      writeStoredDraft(draftAccount, "");
      setWaiting(false);
      setTimedOut(false);
      setLastDelivery(null);
      setWake(res.data.wake);
      setDirectAiUnread(accountId, res.data.unread, botId);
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

  const botName = status?.name?.trim() || "Your Bot";
  const askedAt = waiting ? messages.reduce((at, m) => (m.author === "owner" ? m.createdAt : at), "") : "";
  const museLate = isMuseCheckLate(status?.connectedApp, askedAt, status?.lastSeen);
  const noWakeLine = noWakeWaitingLine(botName, status?.connectedApp, museLate ? { lastSeen: status?.lastSeen ?? null } : null);
  const waitMode = chatWaitingMode({
    open,
    waiting,
    timedOut,
    expired,
    hasWake: Boolean(wake),
    wakeOk: wake?.ok ?? null,
    lastDelivery,
  });

  // From the moment Muse's check is due, ask every minute whether it came, so the line below says what is true.
  const waitsForMuse = loaded && !fatal && waitMode === "no_wake" && isMuseConnectedApp(status?.connectedApp);
  useEffect(() => {
    const due = Date.parse(askedAt) + MUSE_LATE_MS;
    if (!waitsForMuse || Number.isNaN(due)) return;
    let timer = setTimeout(function check() {
      if (document.visibilityState === "visible") refreshStatusOnce();
      timer = setTimeout(check, 60_000);
    }, Math.max(0, due - Date.now()));
    return () => clearTimeout(timer);
  }, [waitsForMuse, askedAt, refreshStatusOnce]);

  // The longer line can push its link out of view.
  useEffect(() => {
    if (museLate) scrollToBottom();
  }, [museLate, scrollToBottom]);

  // One polite announcement each when the waiting state changes, not on every check.
  const waitState = museLate ? `${waitMode} late` : waitMode;
  useEffect(() => {
    if (!loaded || fatal) return;
    if (waitState === lastAnnouncedModeRef.current) return;
    lastAnnouncedModeRef.current = waitState;
    if (waitMode === "reading") {
      setAnnouncement(`${botName} is reading.`);
    } else if (waitMode === "no_wake") {
      setAnnouncement(noWakeLine);
    } else if (waitMode === "wake_failed") {
      setAnnouncement(`Could not wake ${botName}.`);
    } else if (waitMode === "timeout") {
      setAnnouncement(`${botName} did not answer after ten minutes.`);
    }
  }, [loaded, fatal, waitMode, waitState, botName, noWakeLine]);
  const closedNote =
    closedOverride ||
    (status?.lapsed
      ? "Your access is not active right now, so your bot can't read anything."
      : status?.adminPaused
        ? "An admin paused your bot. History stays readable here."
        : status?.paused
          ? `${botName} is paused. Resume it in Your Bot settings to send new messages.`
          : "Connect your bot in Your Bot settings to send new messages.");

  // Where the other conversations have their + button.
  const menu = (
    <div className={styles.menuWrap}>
      <button
        ref={menuTriggerRef}
        type="button"
        className={`${composer.add} ${styles.menuBtn}`}
        aria-label="Chat menu"
        aria-expanded={menuOpen}
        aria-haspopup="menu"
        onClick={() => setMenuOpen((v) => !v)}
      >
        &hellip;
      </button>
      {menuOpen && (
        <div className={styles.menuPanel} role="menu">
          {open && (
            <button type="button" role="menuitem" className={styles.menuItem} onClick={() => {
              setMenuOpen(false);
              textStyleExtra(textareaRef).onSelect();
            }}>
              {textStyleExtra(textareaRef).label}
            </button>
          )}
          <a href={botSettingsHref(botId)} className={styles.menuItem} role="menuitem">
            Your Bot settings
          </a>
          {status?.botId && (
            <>
              {!status.lapsed && status.rooms.length > 0 && (
                <>
                  <a href={botSettingsHref(botId) + "#picture"} className={styles.menuItem} role="menuitem">Name and picture</a>
                  <a href={botSettingsHref(botId) + "#replies"} className={styles.menuItem} role="menuitem">Replies</a>
                  <a href={botSettingsHref(botId, true)} className={styles.menuItem} role="menuitem">
                    {isMuseConnectedApp(status.connectedApp) ? "How Muse checks in" : "Wake-up"}
                  </a>
                </>
              )}
              <a href={botSettingsHref(botId) + "#connection"} className={styles.menuItem} role="menuitem">
                {status.paused ? "Resume or disconnect" : "Pause or disconnect"}
              </a>
            </>
          )}
          {status?.bots && (status.bots.length < 2 ? (
            <a href={`/chat/your-bot?add=${botId ?? ""}`} className={styles.menuItem} role="menuitem">
              Add another bot
            </a>
          ) : (
            <span className={styles.muted}>You have two bots. Disconnect one to add another.</span>
          ))}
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
  );

  return (
    <section
      className={`${dm.embedded} ${styles.chat}`}
      aria-label={`Private conversation with ${botName}`}
      data-your-ai-chat={loaded ? (fatal ? fatal.kind : "ready") : "loading"}
    >
      <div className={styles.srOnly} aria-live="polite" aria-atomic="true">
        {announcement}
      </div>

      <div className={dm.conversation}>
        <div ref={scrollContainerRef} className={dm.messages}>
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
                    : "Your Bot chat"}
              </h2>
              <p className={styles.text} role="alert">
                {fatal.message}
              </p>
              {fatal.kind === "signed_out" && draft.trim().length > 0 && (
                <>
                  <p className={styles.muted}>Your unsent message is saved here so you can copy it or send it after signing in:</p>
                  <textarea
                    readOnly
                    className={styles.savedDraft}
                    value={draft}
                    aria-label="Your unsent message"
                    data-saved-draft
                  />
                </>
              )}
              {fatal.kind === "signed_out" ? (
                <a href="/chat/login" className={`${styles.btn} ${styles.btnPrimary}`}>
                  Sign in to chat
                </a>
              ) : fatal.kind === "replaced" ? (
                <a href={botSettingsHref()} className={styles.btn}>Your Bot settings</a>
              ) : fatal.kind === "error" ? (
                <div className={styles.btnRow}>
                  <button
                    type="button"
                    className={`${styles.btn} ${styles.btnPrimary}`}
                    onClick={() => setLoadAttempt((n) => n + 1)}
                  >
                    Try again
                  </button>
                  <a href={botSettingsHref(botId)} className={styles.btn}>
                    Back to Your Bot
                  </a>
                </div>
              ) : (
                <a href={botSettingsHref(botId)} className={styles.btn}>
                  Back to Your Bot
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
                        if (draftRef.current.trim() === "") {
                          setDraft("What did the rooms say about ");
                        }
                        requestAnimationFrame(() => textareaRef.current?.focus());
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
            messages.map((msg, index) => {
              const isAi = msg.author === "ai";
              const before = messages[index - 1];
              // The same day lines and grouping as every other conversation.
              const { day, continued } = chatMessagePlacement(
                before && { created_at: before.createdAt, member_id: before.author },
                { created_at: msg.createdAt, member_id: msg.author },
                { timeZone },
              );
              return (
                <Fragment key={msg.id}>
                {day && (
                  <div className={dm.dayDivider} role="separator" aria-label={day}>
                    {day}
                  </div>
                )}
                <article
                  className={dm.message}
                  data-chat-msg={msg.author}
                  data-own={isAi ? undefined : "true"}
                  data-continued={continued || undefined}
                >
                  <div className={dm.messageIdentity}>
                    <span className={`${dm.senderName} ${styles.who}`}>
                      {isAi ? <DirectAiFace picture={status?.picture} px={24} /> : <AvatarBadge memberId={member.id} px={24} />}
                      <span>{isAi ? botName : selfName}</span>
                      {isAi && <span className={styles.aiMark}>AI</span>}
                    </span>
                    <time dateTime={msg.createdAt} title={chatTimestampTitle(msg.createdAt, timeZone)}>
                      {chatTimestamp(msg.createdAt, undefined, timeZone ? { timeZone } : undefined)}
                    </time>
                  </div>
                  <div className={dm.messageBody}>
                  <p>
                    <StyledText text={msg.text}>{text => isAi ? parseAiMessageText(text).map((part, idx) =>
                      part.kind === "link" ? (
                        <a key={idx} href={part.href} className={styles.msgLink}>
                          {part.label}
                        </a>
                      ) : (
                        <span key={idx}>{part.text}</span>
                      ),
                    ) : text}</StyledText>
                  </p>
                  {isAi && msg.draft && (
                    <YourAiDraftCard
                      messageId={msg.id}
                      createdAt={msg.createdAt}
                      draft={msg.draft}
                      busyAction={draftBusyActions[msg.id] ?? null}
                      note={draftNotes[msg.id] ?? ""}
                      onAction={(id, action) => void handleDraftAction(id, action)}
                    />
                  )}
                  </div>
                </article>
                </Fragment>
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
              <p className={styles.text}>{noWakeLine}</p>
              <a href={botSettingsHref(botId, true)} className={styles.quietLink}>
                {isMuseConnectedApp(status?.connectedApp) ? "How Muse checks in" : `Let the app wake ${botName}`}
              </a>
            </div>
          )}

          {loaded && !fatal && historyIncomplete && (
            <div className={styles.statusCard} data-history-incomplete>
              <p className={styles.text} role="alert">
                Some newer messages could not be loaded.
              </p>
              <div className={styles.btnRow}>
                <button
                  type="button"
                  className={styles.btn}
                  disabled={loadingMore}
                  onClick={handleLoadRemaining}
                >
                  {loadingMore ? "Loading..." : "Try again"}
                </button>
              </div>
            </div>
          )}

          {loaded && !fatal && waitMode === "expired" && (
            <div className={styles.statusCard} data-chat-expired>
              <p className={styles.text}>
                {botName} did not answer. Send a new message to ask again.
              </p>
            </div>
          )}

          {loaded && !fatal && waitMode === "timeout" && (
            <div className={styles.statusCard} data-chat-timeout>
              <p className={styles.text}>
                <strong>{botName} did not answer after ten minutes.</strong>
              </p>
              <p className={styles.muted}>
                Your bot app may be busy or paused. You can try again here or check Your Bot settings.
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
                <a href={botSettingsHref(botId)} className={styles.btn}>
                  Check Your Bot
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

        </div>

        {/* Composer or read-only bar */}
        {loaded && !fatal && (
          open ? (
            <form ref={footerRef} className={dm.composer} onSubmit={handleSubmit}>
              {sendError && (
                <p className={styles.errorLine} role="alert">
                  {sendError}
                </p>
              )}
              <div className={composer.bar}>
                {menu}
                <div className={composer.field}>
                  <StyleTextarea
                    inputRef={textareaRef}
                    className={composer.input}
                    rows={1}
                    value={draft}
                    placeholder="Write a private message…"
                    aria-label={`Message ${botName}`}
                    maxLength={4000}
                    readOnly={sending}
                    onValue={(next) => {
                      if (sending) return;
                      setDraft(next);
                      if (sendError) setSendError("");
                    }}
                    onKeyDown={(e) => {
                      if (sending) return;
                      handleChatKeyDown(e);
                    }}
                  />
                  <ComposerSend label="Send" name="Send message" hidden={!draft.trim()} disabled={sending || !draft.trim()} />
                </div>
              </div>
              <small className={dm.composerNote}>
                <span className={dm.enterHint}>Enter to send · Shift+Enter for a new line</span>
              </small>
            </form>
          ) : (
            <div className={styles.closedBar} data-chat-closed>
              {menu}
              <span>{closedNote}</span>
            </div>
          )
        )}
      </div>
    </section>
  );
}
