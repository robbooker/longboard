"use client";
import { tidyTextStyles } from "@/lib/chatTextStyleEdit";
import { StyleTextarea, textStyleExtra } from "./TextStyleTools";
import { chatTypingDmChannel } from "@/lib/chatTyping";
import TypingIndicator from "./TypingIndicator";
import { useTypingSender } from "./room/useTyping";
import { useVisibleChatNotifications } from "./hooks/useVisibleChatNotifications";
import { useChatScrollIntent } from "./hooks/useChatScrollIntent";
import { useNewestRowVisible } from "./hooks/useNewestRowVisible";
import ComposerLinkPreview from "./ComposerLinkPreview";
import ComposerSend from "./ComposerSend";
import composerStyles from "./ChatComposer.module.css";
import {
  chatPaneVisible,
  chatPaneFollowingScroll,
  chatPaneHeldIntent,
  chatPaneScrollIntent,
  chatPaneTail,
  type ChatPaneTail,
  keepChatPaneTail,
  chatPaneWheelIntent,
  chatScrollPointer,
  chatScrollKey,
  type ChatScrollIntent,
  watchChatPaneLayout,
} from "@/lib/chatScrollFollow";
import ChatFavorite from "./ChatFavorite";
import ChatPins from "./ChatPins";
import {
  mergeConfirmedMessages,
  pendingForScope,
  reconcilePendingMessages,
  type PendingChatMessage,
} from "@/lib/chatPendingMessages";
import { ChatDmCache, DmReadOrder, dmReadRefused } from "@/lib/chatDmCache";
import { chatDeviceStore, type DeviceContents } from "@/lib/chatDeviceStore";
import MessageReactions, { openRowReactionPicker } from "./MessageReactions";

import { beginMobileSend } from "@/lib/chatMobileSend";
import { waitForAttachments } from "@/lib/chatAttachmentWaits";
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
  retryDelayForFailureMs,
  SIGNED_OUT_REASON,
  UNSURE_ATTEMPT_LIMIT,
  unreadableAnswerError,
  withSendTimeout,
} from "@/lib/chatOutboxRetry";
import { useChatRefreshGuard } from "./hooks/useChatRefreshGuard";
import VoiceRecorder from "./VoiceRecorder";
import {
  canReply,
  DM_ERRORS,
  type ChatMember,
  type DirectConversation,
  type DirectMessage,
} from "@/lib/chatDirectMessages";
import { handleChatKeyDown } from "@/lib/chatKeyboard";
import { chatTimestamp, chatTimestampTitle } from "@/lib/chatTimestamp";
import type { ChatUpdateCoordinator } from "@/lib/chatUpdateCoordinator";
import {
  FormEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useId,
  Fragment,
} from "react";
import { createPortal } from "react-dom";
import { readChatDraft } from "@/lib/chatRefreshDrafts";
import { AttachmentPicker } from "./ChatAttachments";
import { GifComposer } from "./ChatGif";
import ChatMessageBody from "./ChatMessageBody";
import PanelErrorBoundary from "./PanelErrorBoundary";
import { noteChatDmSignalExpected } from "@/lib/chatRealtimeDm";
import { useChatUpdates, useChatSelfName, useChatTimeZone } from "./ChatUpdates";
import DirectAttachments from "./DirectAttachments";
import styles from "./DirectInbox.module.css";
import { AvatarBadge, AvatarTile } from "./ChatAvatar";
import { BotBadge } from "./MembershipBadges";
import { PictureName } from "./MemberPictureView";
import SendingMark from "./SendingMark";
import ChatIcon from "./ChatIcon";
import { chatMessagePlacement } from "@/lib/chatTimestamp";
import { chatGroupActions } from "@/lib/chatGroupActions";
import { captureChatScrollAnchor, restoreChatScrollAnchor, type ChatScrollAnchor } from "@/lib/chatScrollAnchor";
import { useRevealGroupedActions } from "./hooks/useRevealGroupedActions";
import { resetChatRowWindow, watchChatRowWindow } from "@/lib/chatRowWindow";
import DirectMessageActions from "./DirectMessageActions";
import MessageLengthNotice from "./MessageLengthNotice";
import { appendToDraft, isOverMessageLimit } from "@/lib/chatMessageLimit";
import UnreadStart from "./UnreadStart";
import { watchPinnedMessageIntent } from "@/lib/chatPinnedMessageJump";
import DirectMessageCopy from "./DirectMessageCopy";
import { ClarityComposerTools, ClarityOriginalNote, useClarity, type ClarityDictateHandle } from "./ClarityComposer";
import { useDmSound } from "./hooks/useDmSound";
import { isDmChoice } from "@/lib/dmSound";
import { useAttachments } from "./hooks/useAttachments";
import { FoldHeading, useSidebarFolds } from "./SidebarFold";
import { CHAT_SHOW_DMS_EVENT, publishUnreadDms, unreadDmsTotal } from "@/lib/chatUnreadDms";
import DirectConversationList from "./DirectConversationList";
import { pageBotId } from "@/lib/bringAi/yourAiState";
import DirectAiRow from "./DirectAiRow";
import { useDirectBots } from "./yourAi/useDirectBots";
import { SendWaitText } from "./room/SendWaitText";

const EMPTY_DIRECT_MESSAGES: DirectMessage[] = [];
type Target = { id: string; name: string };
type InboxResult = {
  conversations?: DirectConversation[];
  messages?: DirectMessage[];
  hasMore?: boolean;
  hasNewer?: boolean;
  conversationId?: string;
  message?: DirectMessage | null;
};
class InboxError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfter: string | null = null,
    /** False when the body is not the chat's own error (a firewall or challenge page, say). */
    readonly appError: boolean = true,
  ) {
    super(message);
  }
}
async function requestInbox(
  body?: Record<string, unknown>,
  query = "",
  updates?: ChatUpdateCoordinator | null,
): Promise<InboxResult> {
  const ask = async (signal?: AbortSignal) => {
    const response = await (!body && updates
      ? updates.read(`/api/chat/inbox${query}`)
      : fetch(
          `/api/chat/inbox${query}`,
          body
            ? {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body),
                signal,
              }
            : { cache: "no-store" },
        ));
    return { response, parsed: (await response.json().catch(() => null)) as (InboxResult & { error?: string }) | null };
  };
  // A send that hangs is given up after 30s (a temporary failure), so it cannot stay "in flight".
  const sending = body?.action === "send" || body?.action === "request";
  const { response, parsed } = sending ? await withSendTimeout(ask) : await ask();
  // An OK answer to a send that is not ours (a sign-in or proxy page) is not a sent message.
  if (sending && response.ok && !parsed) throw unreadableAnswerError(response);
  const result = parsed ?? {};
  if (!response.ok)
    throw new InboxError(
      result.error || "Your inbox could not load. Please try again.",
      response.status,
      response.headers.get("retry-after"),
      typeof result.error === "string",
    );
  // Live DMs: the server published a signal for this change; this window expects its own copy.
  if (body) noteChatDmSignalExpected(result);
  return result;
}

function waitingRow(ownerId: string, item: OutboxItem): PendingChatMessage {
  // A message the server refused is kept on the device too: it comes back as "Not sent".
  if (item.failedReason)
    return {
      ownerId,
      scope: `conversation:${item.target}`,
      clientId: item.clientId,
      action: "send",
      targetId: item.target,
      body: item.body,
      attachmentIds: [],
      createdAt: item.createdAt,
      status: "failed",
      stored: true,
      permanent: true,
      error: item.failedReason,
    };
  return {
    ownerId,
    scope: `conversation:${item.target}`,
    clientId: item.clientId,
    action: "send",
    targetId: item.target,
    body: item.body,
    attachmentIds: [],
    createdAt: item.createdAt,
    status: "waiting",
    stored: true,
  };
}

export default function DirectInbox({
  juniper,
  notificationActive = true,
  skipLatestRef,
  onAtLatestChange,
  controlledConversation,
  member,
  isAdmin = false,
  target,
  onTargetClosed,
  fallbackFocus,
  sidebarHost,
  conversationHost,
  conversationVisible = true,
  roomSelection = 0,
  onViewChange,
  onActiveConversation,
  onLinkedConversation,
  onConversations,
  settingsHost,
  globalSettingsHost,
  showDrafts = false,
  deviceOwner = "",
  deviceContents = null,
  foldable = false,
  yourAiAccount = null,
  yourAiOpen = false,
  onOpenYourAi,
}: {
  /** The signed-in account when it may use Your Bot: its AI is the first row of the list. */
  juniper?: boolean;
  yourAiAccount?: string | null;
  /** The private chat with that bot is on screen. */
  yourAiOpen?: string | false;
  onOpenYourAi?: (page: string) => void;
  /** D-324: the list's "Direct messages" heading folds the list (the chat's left column only). */
  foldable?: boolean;
  /** DEVICE-STORE: this member's device copy (account:member), or "" when not kept. */
  deviceOwner?: string;
  /** The conversation list this device kept (no message text), once read (lib/chatDeviceStore.ts). */
  deviceContents?: DeviceContents | null;
  /** SIDEBAR-REST: sounds and message requests for all DMs render in the DM settings sheet
   * (null: the sheet is closed); undefined keeps them in the list. */
  globalSettingsHost?: HTMLElement | null;
  /** UI-PHONE-NAV: a phone shows the open conversation's settings in its info sheet (null: closed). */
  settingsHost?: HTMLElement | null;
  /** UI-PHONE-NAV: list rows show an unsent draft ("Draft: …") before the last message. */
  showDrafts?: boolean;
  /** The current DM list, for the quick switcher; reuses what this inbox already loaded. */
  onConversations?: (rows: Array<{ id: string; name: string; unread: number }>) => void;
  notificationActive?: boolean;
  skipLatestRef?: RefObject<(() => void) | null>;
  /** #477: told whether the open conversation's newest message is on screen. */
  onAtLatestChange?: (atLatest: boolean) => void;
  controlledConversation?: string;
  member: ChatMember;
  isAdmin?: boolean;
  target: Target | null;
  onTargetClosed: () => void;
  fallbackFocus?: RefObject<HTMLButtonElement | null>;
  sidebarHost?: HTMLElement | null;
  conversationHost?: HTMLElement | null;
  conversationVisible?: boolean;
  roomSelection?: number;
  onViewChange?: (name: string | null) => void;
  /** #438: the id of the conversation on screen (null: none), so the chat can pop out that DM. */
  onActiveConversation?: (id: string | null) => void;
  /** The ?dm= link (if any) was checked against the loaded list: whether it opened a conversation. */
  onLinkedConversation?: (opened: boolean) => void;
}) {
  const generatedId = useId();
  const inputId = controlledConversation ? `dm-${generatedId}` : "dm-body";
  const sounds = useDmSound(member.id, !controlledConversation);
  const observeSounds = sounds.observe;
  const updates = useChatUpdates();
  const timeZone = useChatTimeZone();
  const selfName = useChatSelfName(member.id, member) ?? member.display_name;
  const inbox = useCallback(
    (body?: Record<string, unknown>, query = "") => requestInbox(body, query, updates),
    [updates],
  );
  const [open, setOpen] = useState(false);
  const [stateOwner, setStateOwner] = useState(member.id);
  const [conversationRows, setConversations] = useState<DirectConversation[]>([]);
  const conversations = useMemo(() => stateOwner === member.id ? conversationRows : [], [stateOwner, member.id, conversationRows]);
  const [activeId, setActiveId] = useState<string | null>(null);
  // #663: the list starts folded; it shows open while one of its conversations is on screen.
  const dmOnScreen = foldable && open && !!activeId;
  const sidebarFolds = useSidebarFolds(member.id, dmOnScreen || (foldable && yourAiOpen) ? "dms" : null);
  const listFolded = foldable && sidebarFolds.folded.has("dms");
  const [recipientState, setRecipient] = useState<Target | null>(null);
  const recipient = stateOwner === member.id ? recipientState : null;
  const [messageRows, setMessages] = useState<DirectMessage[]>([]);
  const messages = stateOwner === member.id ? messageRows : EMPTY_DIRECT_MESSAGES;
  const messagesRef = useRef<DirectMessage[]>([]);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);
  const [hasMore, setHasMore] = useState(false);
  const [draft, setDraftState] = useState("");
  const draftRef = useRef("");
  const setDraft = useCallback((value: string) => {
    draftRef.current = value;
    setDraftState(value);
  }, []);
  const cache = useRef(new ChatDmCache(member.id));
  const readOrder = useRef(new DmReadOrder());
  // DEVICE-STORE: only this member's copy is ever used (the owner names account and member).
  // Only the conversation list is kept, never message text: a DM deleted on either side must not
  // draw again from this device before the server answers.
  const deviceKeep = deviceOwner && deviceOwner.endsWith(`:${member.id}`) ? deviceOwner : "";
  const keptList = deviceKeep && deviceContents?.owner === deviceKeep ? deviceContents.dms : null;
  const hasMoreRef = useRef(hasMore);
  hasMoreRef.current = hasMore;
  const [unreadStart, setUnreadStart] = useState<string | null>(null);
  const opening = useRef(false),
    openingTarget = useRef<string | null>(null),
    openingCancelled = useRef(false);
  const hasNewerRef = useRef(false),
    gapCursor = useRef<number | null>(null);
  const [hasNewer, setHasNewer] = useState(false);
  const [readVisibility, setReadVisibility] = useState(0);
  const cancelOpening = () => {
    if (openingTarget.current) setUnreadStart(null);
    // A gesture alone is not reading: only real upward movement (onScroll) stops following,
    // so a no-op wheel/touch while the pane is still opening keeps it at the newest message.
    openingCancelled.current = true;
    openingTarget.current = null;
  };
  const nearBottom = useRef(true);
  const scrollIntent = useRef<ChatScrollIntent | null>(null);
  useChatScrollIntent(scrollIntent);
  // Where the list stood before the phone was turned (keepChatPaneTail).
  const tail = useRef<ChatPaneTail | null>(null);
  const skipIntentCleanup = useRef<(() => void) | null>(null),
    skipReveal = useRef(false);
  useEffect(() => () => skipIntentCleanup.current?.(), []);
  const skipPending = useRef<{ id: string; selection: number } | null>(null),
    skipFailure = useRef("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [report, setReport] = useState<string | null>(null);
  const [acceptsRequests, setAcceptsRequests] = useState(member.accepts_requests);
  const [listReady, setListReady] = useState(false);
  const openRef = useRef(false);
  const composer = useRef<HTMLTextAreaElement>(null);
  const voiceStart = useRef<(() => void) | null>(null);
  const focusedConversation = useRef<string | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  // #473: the message being read while Earlier/Newer messages load; it stays where it is until
  // the reader scrolls again (see lib/chatScrollAnchor).
  const pageAnchor = useRef<ChatScrollAnchor | null>(null);
  const holdPage = () => {
    pageAnchor.current = scroll.current ? captureChatScrollAnchor(scroll.current, "[data-message-id]") : null;
  };
  const selected = useRef<string | null>(null);
  const readId = useRef("");
  const loadVersion = useRef(0);
  // #478: orders background refreshes among themselves (see refreshMessages).
  const refreshVersion = useRef(0);
  const historyLoaded = useRef(false);
  // Opening belongs to a selection, not to message refresh/edit/ACK revisions.
  const openingVersion = useRef(0);
  const openingUpdates = useRef<DirectMessage[]>([]);
  const listVersion = useRef(0);
  /** When the conversation list last arrived from the server (0: not yet in this window). */
  const listLoadedAt = useRef(0);
  const [outbox, setOutbox] = useState<PendingChatMessage[]>([]);
  const outboxRef = useRef<PendingChatMessage[]>([]);
  const inFlight = useRef(new Set<string>());
  const owner = useRef(member.id);
  owner.current = member.id;
  const scopeRef = useRef<string | null>(null);
  const draftVersion = useRef(0),
    consumedDraft = useRef("");
  const scope =
    stateOwner !== member.id
      ? null
      : recipient
        ? `request:${recipient.id}`
        : activeId
          ? `conversation:${activeId}`
          : null;
  scopeRef.current = scope;
  const localRows = pendingForScope(outbox, member.id, scope);
  const requestQueued = Boolean(recipient && localRows.length);
  const updateOutbox = useCallback((change: (rows: PendingChatMessage[]) => PendingChatMessage[]) => {
    outboxRef.current = change(outboxRef.current);
    setOutbox(outboxRef.current);
  }, []);
  const alive = useRef(true);
  const active = conversations.find((c) => c.id === activeId);
  // #477: the header's Latest grays out while this DM's newest message (a sending one included)
  // is on screen; a page that stops short of the newest messages never counts.
  const newestRowVisible = useNewestRowVisible(
    scroll,
    "article[data-message-id], article[data-client-id]",
    `${activeId}:${!!recipient}:${messages.at(-1)?.id}:${localRows.length}:${loading}:${open}:${conversationVisible}`,
  );
  const atLatest = newestRowVisible && !!active && !recipient && !loading && !hasNewer;
  useEffect(() => {
    onAtLatestChange?.(atLatest);
  }, [onAtLatestChange, atLatest]);
  useEffect(() => () => onAtLatestChange?.(false), [onAtLatestChange]);
  const uploads = useAttachments({ conversationId: activeId }, isAdmin);
  const dmTypingChannel = !recipient && active && canReply(active) ? chatTypingDmChannel(active.id) : null;
  const onDmTyping = useTypingSender(dmTypingChannel);
  // Liz <-> Rob "Make clearer": the server decides availability (404 for every other DM).
  const dictation = useRef<ClarityDictateHandle>(null);
  const [dictating, setDictating] = useState(false);
  const clarity = useClarity(
    active && !active.system && !active.otherBot && active.status === "accepted" && !recipient
      ? active.id
      : null,
    draft,
  );
  useChatRefreshGuard(
    member.id,
    scope,
    draft,
    setDraft,
    uploads.blocked ||
      uploads.files.length > 0 ||
      busy ||
      // An open or running "Make clearer" review isn't saved across a reload.
      !!clarity.review ||
      clarity.busy ||
      // Waiting (offline) rows are kept on the device, so a reload doesn't lose them.
      outbox.some((row) => row.status !== "sent" && row.status !== "waiting") ||
      report !== null,
    () => {
      if (controlledConversation || !open || !activeId) return;
      const url = new URL(window.location.href);
      url.searchParams.set("dm", activeId);
      url.searchParams.delete("thread");
      window.history.replaceState(window.history.state, "", url);
    },
  );
  const badge = unreadDmsTotal(conversations);
  const bots = useDirectBots(yourAiAccount);
  const activeBot = yourAiOpen && (pageBotId(yourAiOpen) ?? bots?.[0]?.id);
  const aiUnread = bots?.reduce((sum, row) => sum + (yourAiOpen && row.id === activeBot ? 0 : row.unread), 0) ?? 0;
  // #453: the header's Unread DMs button shows this same total (the sidebar's inbox only). The answers of
  // the member's own bot count on the heading alone: that button opens members' conversations.
  useEffect(() => {
    if (!foldable) return;
    publishUnreadDms(badge);
  }, [foldable, badge]);
  useEffect(() => (foldable ? () => publishUnreadDms(0) : undefined), [foldable]);
  const dmListRef = useRef<HTMLElement>(null);
  const listFoldedNow = useRef(listFolded);
  listFoldedNow.current = listFolded;
  const setSidebarFolded = sidebarFolds.setFolded;
  useEffect(() => {
    if (!foldable) return;
    let frame = 0;
    const show = () => {
      if (listFoldedNow.current) setSidebarFolded("dms", false);
      cancelAnimationFrame(frame);
      // The list may be hidden for a moment (a phone going back to its list, the compact
      // layout's navigation opening): wait until it is on screen, then bring it into view.
      let tries = 0;
      const reveal = () => {
        const list = dmListRef.current;
        const shown =
          list?.checkVisibility?.({ visibilityProperty: true }) ?? Boolean(list?.getClientRects().length);
        if (!list || !shown) {
          if (++tries < 120) frame = requestAnimationFrame(reveal);
          return;
        }
        const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        list.scrollIntoView({ block: "start", behavior: still ? "auto" : "smooth" });
        list.querySelector<HTMLElement>("h2 button")?.focus({ preventScroll: true });
      };
      // One frame first, so a fold opened just now has drawn its rows.
      frame = requestAnimationFrame(reveal);
    };
    window.addEventListener(CHAT_SHOW_DMS_EVENT, show);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener(CHAT_SHOW_DMS_EVENT, show);
    };
  }, [foldable, setSidebarFolded]);
  useEffect(() => {
    onConversations?.(
      conversations
        .filter((c) => !c.unavailable && c.status !== "declined")
        .map((c) => ({ id: c.id, name: c.otherName, unread: c.unread })),
    );
  }, [conversations, onConversations]);

  useEffect(() => {
    openRef.current = open;
  }, [open]);
  useEffect(() => {
    onViewChange?.(open ? (recipient?.name ?? active?.otherName ?? "Direct messages") : null);
  }, [open, recipient?.name, active?.otherName, onViewChange]);
  useEffect(() => {
    onActiveConversation?.(open && active ? active.id : null);
  }, [open, active, onActiveConversation]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    cache.current.reset(member.id);
    readOrder.current.reset();
    setStateOwner(member.id);
    outboxRef.current = [];
    setOutbox([]);
    setMessages([]);
    messagesRef.current = [];
    setConversations([]);
    setActiveId(null);
    selected.current = null;
    setRecipient(null);
    setDraft("");
    setListReady(false);
    loadVersion.current++;
    openingVersion.current++;
    listVersion.current++;
    draftVersion.current++;
  }, [member.id, setDraft]);
  useEffect(() => {
    // The kept list draws until the server's arrives; it is replaced, never merged.
    if (!keptList?.length || listReady) return;
    setConversations((current) => (current.length ? current : keptList));
  }, [keptList, listReady]);
  const observedNames = useRef(new Map<string, string>());
  useEffect(() => {
    observedNames.current.clear();
  }, [member.id]);
  const latestList = useRef<Promise<DirectConversation[]> | null>(null);
  /**
   * The server refused this member's read of one conversation (signed out, access removed, or the
   * conversation is gone): its kept copy goes and, when it is the one on screen, its rows leave at
   * once. A superseded answer counts too (it used to leave the rows up beside the error until the
   * next refresh), and whatever else was in flight for the conversation is dropped. Not a refusal
   * (lib/chatDmCache.ts dmReadRefused): a firewall or proxy page, or one missing message. A refusal
   * that started before the latest good read of the conversation is out of date and does nothing.
   * `started` is the read's number from readOrder. Returns true for that out-of-date refusal, so a
   * background refresh can stay quiet about it instead of showing its error beside good rows.
   */
  const dropRefused = useCallback(
    (id: string, e: unknown, started: number) => {
      if (!(e instanceof InboxError) || !dmReadRefused(e.status, e.appError, e.message)) return false;
      if (!alive.current || owner.current !== member.id) return false;
      if (readOrder.current.outdated(id, started)) return true;
      if (e.status === 401) cache.current.reset(member.id);
      else cache.current.delete(id);
      if (selected.current !== id) return false;
      loadVersion.current++;
      messagesRef.current = [];
      setMessages([]);
      setDraft("");
      setLoading(false);
      // If access returns, the next read starts clean: "Earlier messages" is offered again.
      historyLoaded.current = false;
      setHasMore(false);
      hasNewerRef.current = false;
      gapCursor.current = null;
      setHasNewer(false);
      return false;
    },
    [member.id, setDraft],
  );
  const loadList = useCallback(
    async (run: { promise?: Promise<DirectConversation[]> }) => {
      const version = ++listVersion.current;
      let result: InboxResult;
      try {
        result = await inbox();
      } catch (e) {
        if (e instanceof InboxError && [401, 403].includes(e.status) && owner.current === member.id) {
          cache.current.reset(member.id);
          messagesRef.current = [];
          setMessages([]);
          setConversations([]);
          setDraft("");
          loadVersion.current++;
          openingVersion.current++;
        }
        throw e;
      }
      if (!alive.current || owner.current !== member.id) return [];
      if (version !== listVersion.current) {
        const newer = latestList.current;
        return newer && newer !== run.promise ? newer : [];
      }
      const rows = result.conversations ?? [];
      const namesChanged = rows.some(
        (row) =>
          observedNames.current.has(row.otherId) && observedNames.current.get(row.otherId) !== row.otherName,
      );
      observedNames.current = new Map(rows.map((row) => [row.otherId, row.otherName]));
      if (namesChanged) {
        window.dispatchEvent(new Event("chat-pins-changed"));
        window.dispatchEvent(new Event("chat-favorite-changed"));
        window.dispatchEvent(new CustomEvent("chat-peer-names-changed", { detail: { memberId: member.id } }));
      }
      observeSounds(rows);
      const allowed = new Set(
        rows.filter((c) => !c.unavailable && !c.blockedByMe && c.status !== "declined").map((c) => c.id),
      );
      cache.current.retain(allowed);
      if (deviceKeep) chatDeviceStore()?.putDms(deviceKeep, rows);
      if (selected.current && !allowed.has(selected.current)) {
        messagesRef.current = [];
        setMessages([]);
        setDraft("");
        loadVersion.current++;
        openingVersion.current++;
        setLoading(false);
      }
      setConversations(rows);
      listLoadedAt.current = Date.now();
      setListReady(true);
      return rows;
    },
    [inbox, observeSounds, member.id, setDraft, deviceKeep],
  );
  const refreshList = useCallback(() => {
    // A newer refresh supersedes this one; its callers get that newer list rather than an
    // empty one, so a lookup (e.g. "Message Bob privately") never mistakes "superseded" for
    // "no conversation" and falls back to a duplicate request.
    const run: { promise?: Promise<DirectConversation[]> } = {};
    const promise = loadList(run);
    run.promise = promise;
    latestList.current = promise;
    return promise;
  }, [loadList]);
  const refreshMessages = useCallback(
    async (id: string) => {
      if (opening.current || skipPending.current?.id === id) return;
      // #478: a refresh only merges rows, so it no longer advances loadVersion: it did, and a
      // "Load newer messages" page that arrived while a background refresh was out was thrown away
      // (the click did nothing). Refreshes still drop each other's late results (refreshVersion),
      // and a selection, skip to latest or send still drops a refresh (loadVersion).
      const version = loadVersion.current,
        refresh = ++refreshVersion.current,
        latest = () => version === loadVersion.current && refresh === refreshVersion.current,
        started = readOrder.current.start();
      let result: InboxResult;
      try {
        // An old context page is not contiguous with the newest page. Refresh its exact IDs
        // until explicit forward pagination closes that gap.
        const ids = hasNewerRef.current ? messagesRef.current.map((row) => row.id) : [];
        if (ids.length) {
          const pages: InboxResult[] = [];
          for (let i = 0; i < ids.length; i += 100)
            pages.push(await inbox(undefined, `?conversation=${id}&ids=${ids.slice(i, i + 100).join(",")}`));
          result = { messages: pages.flatMap((page) => page.messages ?? []) };
        } else {
          const after = id !== "room-summaries" ? messagesRef.current.at(-1)?.seq : undefined;
          result = await inbox(undefined, `?conversation=${id}${after ? `&after=${after}` : ""}`);
        }
      } catch (e) {
        if (dropRefused(id, e, started)) return;
        throw e;
      }
      readOrder.current.answered(id, started);
      if (!alive.current || owner.current !== member.id || selected.current !== id || !latest()) return;
      // Refresh previously paged messages too; edits/deletes must not leave old text on screen.
      const newestIds = new Set((result.messages ?? []).map((message) => message.id));
      const olderIds =
        id === "room-summaries"
          ? []
          : messagesRef.current.filter((message) => !newestIds.has(message.id)).map((message) => message.id);
      // These start after the first answer, so they take their own number: a refusal here is newer
      // than that answer and must not be mistaken for an out-of-date one.
      const startedOlder = readOrder.current.start();
      const pages: Promise<InboxResult>[] = [];
      for (let i = 0; i < olderIds.length; i += 100)
        pages.push(inbox(undefined, `?conversation=${id}&ids=${olderIds.slice(i, i + 100).join(",")}`));
      let olderPages: InboxResult[];
      try {
        olderPages = await Promise.all(pages);
        if (pages.length) readOrder.current.answered(id, startedOlder);
      } catch (e) {
        if (dropRefused(id, e, startedOlder)) return;
        throw e;
      }
      if (!alive.current || owner.current !== member.id || selected.current !== id || !latest()) return;
      const confirmed = [...(result.messages ?? []), ...olderPages.flatMap((page) => page.messages ?? [])];
      if (result.hasNewer !== undefined) {
        hasNewerRef.current = Boolean(result.hasNewer);
        setHasNewer(Boolean(result.hasNewer));
        gapCursor.current = result.hasNewer ? (result.messages?.at(-1)?.seq ?? null) : null;
      }
      setMessages((current) => {
        if (owner.current !== member.id || selected.current !== id) return current;
        const merged = mergeConfirmedMessages(current, confirmed).sort((a, b) => a.seq - b.seq);
        // Nothing changed: keep the list as it is, so its rows do not render again.
        const next =
          merged.length === current.length && merged.every((message, index) => message === current[index])
            ? current
            : merged;
        messagesRef.current = next;
        return next;
      });
      updateOutbox((rows) => reconcilePendingMessages(rows, member.id, `conversation:${id}`, confirmed));
      if (!historyLoaded.current) {
        setHasMore(Boolean(result.hasMore));
        historyLoaded.current = true;
      }
      setLoading(false);
    },
    [inbox, member.id, updateOutbox, dropRefused],
  );

  useEffect(() => {
    let cancelled = false;
    const refresh = async () => {
      try {
        await refreshList();
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Inbox unavailable.");
      }
    };
    const stop = updates?.watch(refresh, ["inbox"], false, 10000, 60000, "direct");
    if (!updates) void refresh();
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [updates, refreshList]);
  useEffect(() => {
    if (!activeId || !open || !conversationVisible) return;
    let cancelled = false;
    const refresh = async () => {
      try {
        await refreshMessages(activeId);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Messages unavailable.");
      }
    };
    const stop = updates?.watch(refresh, ["inbox"], false, 10000, 60000, "direct");
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [updates, activeId, open, conversationVisible, refreshMessages]);

  const snapshotState = useRef({ conversations, loading });
  snapshotState.current = { conversations, loading };
  const saveSnapshot = useCallback(() => {
    const id = selected.current;
    if (
      id &&
      owner.current === member.id &&
      (!snapshotState.current.loading || messagesRef.current.length > 0)
    ) {
      const row = snapshotState.current.conversations.find((c) => c.id === id);
      if (row && !row.unavailable && !row.blockedByMe && row.status !== "declined")
        cache.current.put(member.id, id, {
          messages: messagesRef.current,
          hasMore: hasMoreRef.current,
          draft: draftRef.current,
          scrollTop: scroll.current?.scrollTop ?? 0,
        });
    }
  }, [member.id]);
  useEffect(() => {
    if (!controlledConversation) {
      saveSnapshot();
      setOpen(false);
    }
  }, [roomSelection, saveSnapshot, controlledConversation]);
  const selectConversation = useCallback(
    (id: string | null) => {
      if (id && id === selected.current && openRef.current) {
        void refreshMessages(id).catch((e) => setError(e.message));
        return;
      }
      saveSnapshot();
      skipIntentCleanup.current?.();
      skipReveal.current = false;
      skipPending.current = null;
      const warm = id ? cache.current.get(member.id, id) : undefined;
      focusedConversation.current = null;
      messagesRef.current = warm?.messages ?? [];
      opening.current = Boolean(id);
      openingTarget.current = null;
      setUnreadStart(null);
      openingCancelled.current = false;
      hasNewerRef.current = false;
      gapCursor.current = null;
      setHasNewer(false);
      nearBottom.current = true;
      scrollIntent.current = null;
      scopeRef.current = id ? `conversation:${id}` : null;
      draftVersion.current++;
      selected.current = id;
      loadVersion.current++;
      openingVersion.current++;
      openingUpdates.current = [];
      readId.current = "";
      readSeq.current = 0;
      historyLoaded.current = false;
      setActiveId(id);
      setMessages(warm?.messages ?? []);
      setHasMore(warm?.hasMore ?? false);
      setRecipient(null);
      setDraft(warm?.draft ?? "");
      setReport(null);
      setError("");
      setNotice("");
      setLoading(Boolean(id));
      if (id) {
        const version = openingVersion.current,
          started = readOrder.current.start();
        void (async () => {
          let anchor: string | null = null;
          if (id !== "room-summaries") {
            const response = await fetch(`/api/chat/opening?conversation=${id}`, { cache: "no-store" });
            if (!response.ok) {
              // Only the chat's own JSON error is a refusal; a firewall or proxy page is a failed load.
              const answer = (await response.json().catch(() => null)) as { error?: unknown } | null;
              throw new InboxError(
                "Could not find your unread messages. Reopen this conversation to retry.",
                response.status,
                null,
                typeof answer?.error === "string",
              );
            }
            anchor = (await response.json()).messageId;
          }
          // Fetch fresh history after the marker snapshot, bypassing coordinator caches.
          const page = await requestInbox(
            undefined,
            `?conversation=${id}${anchor ? `&around=${anchor}` : ""}`,
          );
          readOrder.current.answered(id, started);
          if (
            !alive.current ||
            owner.current !== member.id ||
            selected.current !== id ||
            openingVersion.current !== version
          )
            return;
          if (anchor && !page.messages?.some((row) => row.id === anchor)) anchor = null;
          openingTarget.current = openingCancelled.current ? null : anchor;
          setUnreadStart(openingTarget.current);
          // Once the reader cancels the unread jump, real movement alone decides following.
          nearBottom.current = openingCancelled.current ? nearBottom.current : !anchor;
          const confirmed = mergeConfirmedMessages(page.messages ?? [], openingUpdates.current).sort(
            (a, b) => a.seq - b.seq,
          );
          openingUpdates.current = [];
          messagesRef.current = confirmed;
          setMessages(confirmed);
          hasNewerRef.current = Boolean(page.hasNewer);
          gapCursor.current = page.hasNewer ? (page.messages?.at(-1)?.seq ?? null) : null;
          setHasNewer(Boolean(page.hasNewer));
          setHasMore(Boolean(page.hasMore));
          historyLoaded.current = true;
          opening.current = false;
          setLoading(false);
        })().catch((e) => {
          // A refused open must not leave the kept rows (drawn above while it loaded) on screen.
          dropRefused(id, e, started);
          if (selected.current === id && openingVersion.current === version) {
            setError(e.message);
            setLoading(false); /* Keep reads paused on a failed snapshot. */
          }
        });
      }
    },
    [refreshMessages, saveSnapshot, member.id, setDraft, dropRefused],
  );
  useEffect(() => {
    if (!target) return;
    let cancelled = false;
    setOpen(true);
    selectConversation(null);
    // Refresh before composing, so an existing request cannot become a second one.
    void refreshList()
      .then((rows) => {
        if (!alive.current || cancelled) return;
        const existing = rows.find((c) => c.otherId === target.id);
        if (existing) selectConversation(existing.id);
        else setRecipient(target);
      })
      .catch((e) => {
        if (alive.current && !cancelled) setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [target, refreshList, selectConversation]);
  useEffect(() => {
    let cancelled = false;
    if (controlledConversation) return;
    const openFromNotification = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      const known = snapshotState.current.conversations.find(
        (c) => c.id === id && !c.unavailable && !c.blockedByMe && c.status !== "declined",
      );
      if (known) {
        setOpen(true);
        selectConversation(id);
        void refreshList().catch((e) => setError(e.message));
      } else
        void refreshList()
          .then((rows) => {
            if (!cancelled && rows.some((c) => c.id === id)) {
              setOpen(true);
              selectConversation(id);
            }
          })
          .catch((e) => setError(e.message));
    };
    window.addEventListener("chat-open-dm", openFromNotification);
    return () => {
      cancelled = true;
      window.removeEventListener("chat-open-dm", openFromNotification);
    };
  }, [refreshList, selectConversation, controlledConversation]);
  useEffect(() => {
    if (controlledConversation) return;
    const show = () => {
      setOpen(true);
      void refreshList()
        .then(() => selectConversation("room-summaries"))
        .catch((e) => setError(e.message));
    };
    window.addEventListener("chat-summary-delivered", show);
    return () => window.removeEventListener("chat-summary-delivered", show);
  }, [refreshList, selectConversation, controlledConversation]);
  const linkedDm = useRef(false);
  useEffect(() => {
    if (linkedDm.current || !listReady) return;
    linkedDm.current = true;
    const id = controlledConversation ?? new URL(window.location.href).searchParams.get("dm");
    if (
      id &&
      snapshotState.current.conversations.some(
        (row) => row.id === id && !row.unavailable && !row.blockedByMe && row.status !== "declined",
      )
    ) {
      setOpen(true);
      selectConversation(id);
      onLinkedConversation?.(true);
    } else onLinkedConversation?.(false);
  }, [listReady, selectConversation, controlledConversation, onLinkedConversation]);
  const composerKey = recipient
    ? `request:${recipient.id}`
    : active && canReply(active)
      ? `conversation:${active.id}`
      : null;
  useEffect(() => {
    if (!open) {
      focusedConversation.current = null;
      return;
    }
    if (
      controlledConversation ||
      !conversationVisible ||
      !composerKey ||
      report !== null ||
      busy ||
      focusedConversation.current === composerKey ||
      document.querySelector('dialog[open],[role="dialog"][aria-modal="true"]')
    )
      return;
    const frame = requestAnimationFrame(() => {
      if (composer.current && !composer.current.disabled) {
        composer.current.focus({ preventScroll: true });
        focusedConversation.current = composerKey;
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [open, composerKey, busy, report, conversationVisible, controlledConversation]);
  useVisibleChatNotifications({
    container: scroll,
    enabled:
      notificationActive &&
      open &&
      conversationVisible &&
      !!activeId &&
      activeId !== "room-summaries" &&
      !loading &&
      !opening.current &&
      !report,
    scope: { kind: "dm", conversationId: activeId ?? "" },
    canonicalIds: messages.filter((message) => !message.deleted_at).map((message) => message.id),
    selector: "[data-message-id]",
    attribute: "data-message-id",
  });
  const lastMessage = messages[messages.length - 1];
  // LIST-ANCHOR: only rows near the screen render; the scroller remounts with the conversation.
  const rowWindow = useRef<{ node: HTMLElement; stop: () => void } | null>(null);
  useEffect(() => {
    const node = scroll.current;
    if (rowWindow.current?.node === node) return;
    rowWindow.current?.stop();
    rowWindow.current = node ? { node, stop: watchChatRowWindow(node) } : null;
  });
  // Showing or hiding every row's reactions changes every row's height, far rows included.
  useLayoutEffect(() => {
    if (scroll.current) resetChatRowWindow(scroll.current);
  }, [open, conversationVisible]);
  useEffect(
    () => () => {
      rowWindow.current?.stop();
      rowWindow.current = null;
    },
    [],
  );
  // Reads only move forward (the server keeps the greatest), so a row older than the last one
  // read sends nothing: scrolling back through history no longer posts a read per row.
  const readSeq = useRef(0);
  const seqById = useRef(new Map<string, number>());
  seqById.current = useMemo(() => new Map(messages.map((message) => [message.id, message.seq])), [messages]);
  const newerRead = useCallback((id: string) => {
    const seq = seqById.current.get(id);
    return id !== readId.current && !(seq !== undefined && seq <= readSeq.current);
  }, []);
  const lastReadableRow = useCallback((pane: HTMLElement) => {
    // Direct children only: searching every row's whole subtree cost more than the rest.
    const bounds = pane.getBoundingClientRect(),
      rows = Array.prototype.filter.call(pane.children, (child: Element) =>
        child.hasAttribute("data-message-id"),
      ) as HTMLElement[];
    let low = 0,
      high = rows.length - 1,
      last = -1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      if (rows[middle].getBoundingClientRect().top < bounds.bottom) {
        last = middle;
        low = middle + 1;
      } else high = middle - 1;
    }
    for (let index = last; index >= 0; index--) {
      const node = rows[index];
      if (node.getBoundingClientRect().bottom <= bounds.top) break;
      const row = hasNewerRef.current
        ? messagesRef.current.find((message) => message.id === node.dataset.messageId)
        : null;
      if (!hasNewerRef.current || (row && gapCursor.current !== null && row.seq <= gapCursor.current))
        return node.dataset.messageId;
    }
    return undefined;
  }, []);
  useEffect(() => {
    if (
      !open ||
      !conversationVisible ||
      !activeId ||
      !lastMessage ||
      document.hidden ||
      opening.current ||
      openingTarget.current ||
      skipReveal.current ||
      loading
    )
      return;
    const pane = scroll.current;
    if (!pane) return;
    const id = lastReadableRow(pane);
    if (!id || !newerRead(id)) return;
    const before = readSeq.current;
    readId.current = id;
    readSeq.current = Math.max(before, seqById.current.get(id) ?? 0);
    void inbox({ action: "read", target: activeId, clientId: id })
      .then(() => {
        window.dispatchEvent(new Event("chat-activity-refresh"));
        return refreshList();
      })
      .catch(() => {
        if (readId.current === id) {
          readId.current = "";
          readSeq.current = before;
        }
      });
  }, [
    open,
    conversationVisible,
    activeId,
    lastMessage,
    refreshList,
    inbox,
    loading,
    readVisibility,
    lastReadableRow,
    newerRead,
  ]);
  useLayoutEffect(() => {
    const pane = scroll.current;
    // Another conversation, or the latest messages loading: no page to hold.
    pageAnchor.current = null;
    if (!pane || !open || !conversationVisible || opening.current || loading) {
      // Nobody looks after the list from here on: what was noted about it must not be used later.
      tail.current = null;
      return;
    }
    return watchChatPaneLayout(pane, () => {
      if (pageAnchor.current) {
        if (restoreChatScrollAnchor(pane, pageAnchor.current)) {
          tail.current = chatPaneTail(pane, activeId ?? "");
          setReadVisibility((value) => value + 1);
          return;
        }
        pageAnchor.current = null;
      }
      const target = openingTarget.current;
      if (target) {
        const row = pane.querySelector<HTMLElement>(`[data-message-id="${target}"]`);
        if (row) {
          resetChatRowWindow(pane);
          pane.scrollTop += row.getBoundingClientRect().top - pane.getBoundingClientRect().top;
          openingTarget.current = null;
          nearBottom.current = false;
          scrollIntent.current = null;
        }
      } else if (nearBottom.current && !hasNewerRef.current) {
        pane.scrollTop = pane.scrollHeight;
        scrollIntent.current = chatPaneHeldIntent(scrollIntent.current, pane);
        skipReveal.current = false;
        skipPending.current = null;
        skipIntentCleanup.current?.();
      } else if (keepChatPaneTail(pane, activeId ?? "", tail.current) && !hasNewerRef.current) {
        // Brought to the very end: follow from here, as for a reader who scrolled there.
        if (pane.scrollHeight - pane.scrollTop - pane.clientHeight <= 2) nearBottom.current = true;
      }
      tail.current = chatPaneTail(pane, activeId ?? "");
      setReadVisibility((value) => value + 1);
    });
  }, [activeId, open, loading, conversationVisible]);

  const skipLatest = useCallback(async () => {
    if (!activeId || !open || !conversationVisible || loading || busy || opening.current) return;
    const id = activeId,
      request = { id, selection: openingVersion.current };
    const current = () =>
      alive.current &&
      owner.current === member.id &&
      selected.current === id &&
      openingVersion.current === request.selection &&
      skipPending.current === request;
    // Request ownership is independent of message revisions advanced by send acknowledgements.
    loadVersion.current++;
    skipPending.current = request;
    setLoading(true);
    skipIntentCleanup.current?.();
    skipIntentCleanup.current = watchPinnedMessageIntent(() => {
      if (skipPending.current === request) {
        skipPending.current = null;
        skipReveal.current = false;
        loadVersion.current++;
        nearBottom.current = false;
        setLoading(false);
        skipIntentCleanup.current?.();
      }
    });
    let started = 0;
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const version = loadVersion.current;
        started = readOrder.current.start();
        const page = await requestInbox(undefined, `?conversation=${id}`);
        readOrder.current.answered(id, started);
        if (!current()) return;
        if (version !== loadVersion.current) continue;
        const previousFailure = skipFailure.current;
        setError((value) => (value === previousFailure ? "" : value));
        skipFailure.current = "";
        openingCancelled.current = true;
        openingTarget.current = null;
        setUnreadStart(null);
        hasNewerRef.current = false;
        gapCursor.current = null;
        setHasNewer(false);
        nearBottom.current = true;
        scrollIntent.current = null;
        skipReveal.current = true;
        messagesRef.current = page.messages ?? [];
        setMessages(page.messages ?? []);
        setHasMore(Boolean(page.hasMore));
        historyLoaded.current = true;
        setReadVisibility((value) => value + 1);
        return;
      }
      throw new Error("Messages changed while loading the latest history. Please try again.");
    } catch (e) {
      dropRefused(id, e, started);
      if (current()) {
        skipFailure.current = e instanceof Error ? e.message : "Could not load the most recent message.";
        setError(skipFailure.current);
      }
    } finally {
      if (current()) setLoading(false);
      if (skipPending.current === request && !skipReveal.current) {
        skipPending.current = null;
        skipIntentCleanup.current?.();
      }
    }
  }, [activeId, open, conversationVisible, loading, busy, member.id, dropRefused]);
  useEffect(() => {
    if (!skipLatestRef) return;
    skipLatestRef.current = () => void skipLatest();
    return () => {
      skipLatestRef.current = null;
    };
  }, [skipLatestRef, skipLatest]);

  async function newer() {
    const id = activeId,
      version = loadVersion.current;
    if (!id || busy || !messages.length) return;
    setBusy(true);
    const started = readOrder.current.start();
    try {
      const page = await inbox(
        undefined,
        `?conversation=${id}&after=${gapCursor.current ?? messages.at(-1)!.seq}`,
      );
      readOrder.current.answered(id, started);
      if (selected.current !== id || version !== loadVersion.current) return;
      hasNewerRef.current = Boolean(page.hasNewer);
      gapCursor.current = page.hasNewer ? (page.messages?.at(-1)?.seq ?? null) : null;
      setHasNewer(Boolean(page.hasNewer));
      nearBottom.current = false;
      scrollIntent.current = null;
      holdPage();
      setMessages((current) =>
        mergeConfirmedMessages(current, page.messages ?? []).sort((a, b) => a.seq - b.seq),
      );
    } catch (e) {
      dropRefused(id, e, started);
      setError(e instanceof Error ? e.message : "Newer messages could not load.");
    } finally {
      setBusy(false);
    }
  }

  async function act(action: string, extra: Record<string, unknown> = {}) {
    if (busy || !activeId) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await inbox({ action, target: activeId, ...extra });
      await refreshList();
      if (action === "report") {
        setReport(null);
        setNotice("Report saved for Rob Booker review. You can also block this member.");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Please try again.");
    } finally {
      setBusy(false);
    }
  }
  /** Text DMs (no files, no "Make clearer") can wait in the device outbox while offline. */
  const canWait = (row: PendingChatMessage) =>
    row.action === "send" && !row.attachmentIds.length && !row.clarity;
  const listReadyRef = useRef(listReady);
  listReadyRef.current = listReady;
  const dmBackoff = useRef(
    new Map<string, { attempts: number; nextRetryAt: number; clientId: string }>(),
  );
  const dmRetryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Signed out (401): every stored DM is kept, nothing more is tried until "Try again" or a reload. */
  const dmSignedOut = useRef(false);
  const clearDmRetryTimer = useCallback(() => {
    if (dmRetryTimer.current !== null) {
      clearTimeout(dmRetryTimer.current);
      dmRetryTimer.current = null;
    }
  }, []);
  const syncWaitingRef = useRef<() => void>(() => {});
  const flushWaitingRef = useRef<
    (options?: { target?: string; manual?: boolean; respectBackoff?: boolean; probe?: boolean }) => Promise<void>
  >(async () => {});
  const scheduleDmRetry = useCallback(
    (minimumDelayMs = 0) => {
      clearDmRetryTimer();
      // Never after the inbox has gone from the page, and never while signed out.
      if (!alive.current || dmSignedOut.current) return;
      const store = browserOutboxStore();
      const id = owner.current;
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
      const queued = readOutbox(store, id).filter((item) => item.kind === "dm" && !item.failedReason);
      const heads = new Map<string, OutboxItem>();
      for (const item of queued) {
        if (!heads.has(item.target)) heads.set(item.target, item);
      }
      for (const [target, entry] of dmBackoff.current) {
        const head = heads.get(target);
        if (!head || head.clientId !== entry.clientId) dmBackoff.current.delete(target);
      }
      if (!heads.size) return;

      const now = Date.now();
      let earliestDue = Infinity;
      for (const [target, head] of heads) {
        if (inFlight.current.has(head.clientId)) continue;
        const entry = dmBackoff.current.get(target);
        const due = entry ? entry.nextRetryAt : now + minimumDelayMs;
        if (due < earliestDue) earliestDue = due;
      }
      if (!Number.isFinite(earliestDue)) return;
      const delay = Math.max(minimumDelayMs, earliestDue - now);
      dmRetryTimer.current = setTimeout(() => {
        dmRetryTimer.current = null;
        void flushWaitingRef.current({ respectBackoff: true });
      }, delay);
    },
    [clearDmRetryTimer],
  );
  function storeWaiting(row: PendingChatMessage) {
    const store = browserOutboxStore();
    return (
      !!store &&
      addToOutbox(store, {
        kind: "dm",
        target: row.targetId,
        body: row.body,
        clientId: row.clientId,
        createdAt: row.createdAt,
        memberId: row.ownerId,
      })
    );
  }
  /** Keeps a refused text DM on the device as "Not sent", so it is still there after a reload. */
  function storeRefused(row: PendingChatMessage, reason: string) {
    const store = browserOutboxStore();
    return storeWaiting(row) && !!store && markOutboxFailed(store, row.ownerId, row.clientId, reason);
  }
  /**
   * The server answered a send as a signed-in member: leave signed-out mode. Every DM held while
   * signed out waits again and the retry timer runs as normal.
   */
  function dmSignedIn() {
    if (!dmSignedOut.current) return;
    dmSignedOut.current = false;
    updateOutbox((rows) =>
      rows.map((item) =>
        item.authRequired && item.stored && item.status === "failed"
          ? { ...item, status: "waiting", retrying: false, error: undefined, permanent: false, authRequired: false }
          : item,
      ),
    );
    scheduleDmRetry();
  }
  /** Ends a DM for good: "Not sent" with the reason, the text kept on the row and on the device. */
  function refuse(row: PendingChatMessage, reason: string): DeliverOutcome {
    if (dmBackoff.current.get(row.targetId)?.clientId === row.clientId) dmBackoff.current.delete(row.targetId);
    const kept = canWait(row) && storeRefused(row, reason);
    if (alive.current && owner.current === row.ownerId)
      updateOutbox((rows) =>
        rows.map((item) =>
          item.clientId === row.clientId
            ? { ...item, status: "failed", stored: kept, retrying: false, permanent: true, authRequired: false, error: reason }
            : item,
        ),
      );
    return { outcome: "failed", permanent: true, reason, error: new Error(reason) };
  }
  type DeliverOutcome =
    | { outcome: "sent" }
    | { outcome: "waiting"; error: unknown }
    | { outcome: "auth"; error: unknown }
    | { outcome: "failed"; permanent: boolean; reason?: string; error: unknown }
    | { outcome: "skipped" };
  async function deliver(
    row: PendingChatMessage,
    options: { retrying?: boolean } = {},
  ): Promise<DeliverOutcome> {
    if (inFlight.current.has(row.clientId) || row.ownerId !== member.id) return { outcome: "skipped" };
    if (row.action === "send") {
      if (!listReadyRef.current) return { outcome: "skipped" };
      const currentConversations = snapshotState.current.conversations;
      // Not replyable in what this window knows right now (the list may be stale or still loading):
      // keep the message and try later. Only the server's own refusal ends a message.
      if (!currentConversations.some((c) => c.id === row.targetId && canReply(c))) {
        const closed = currentConversations.find((c) => c.id === row.targetId);
        const fresh = listLoadedAt.current >= Date.parse(row.createdAt);
        // The list has come from the server since this was typed, and the conversation is still
        // closed: it will not send, so say so (in the words the conversation itself shows) instead
        // of waiting for ever. A stale list, or one that failed to load, keeps it waiting.
        if (closed && fresh)
          return refuse(
            row,
            closed.blockedByMe
              ? "You blocked this member. No new messages can be sent."
              : closed.otherBot && !closed.unavailable
                ? DM_ERRORS.bot_dm_read_only
                : "Messaging is unavailable for this conversation.",
          );
        // Not in a fresh list at all: let the server say what happened to it (below).
        if (closed || !fresh) return { outcome: "skipped" };
      }
    }
    const mobileSend = beginMobileSend(
      scopeRef.current === row.scope && openRef.current ? composer.current : null,
      scroll.current,
      () => scopeRef.current === row.scope && openRef.current,
    );
    const showRetrying = Boolean(options.retrying || row.stored || row.status === "waiting");
    let retryLater = false;
    inFlight.current.add(row.clientId);
    updateOutbox((rows) =>
      rows.map((item) =>
        item.clientId === row.clientId
          ? {
              ...item,
              status: "sending",
              retrying: showRetrying,
              error: undefined,
              permanent: false,
              authRequired: false,
            }
          : item,
      ),
    );
    try {
      await waitForAttachments(row.attachmentIds);
      const result = await inbox({
        action: row.action,
        target: row.targetId,
        body: row.body,
        attachmentIds: row.attachmentIds,
        clientId: row.clientId,
        ...(row.clarity ? { clarity: row.clarity } : {}),
      });
      if (row.clarity) void clarity.refresh();
      if (row.stored) {
        const store = browserOutboxStore();
        if (store) removeFromOutbox(store, row.ownerId, row.clientId);
      }
      dmBackoff.current.delete(row.targetId);
      if (!alive.current || owner.current !== row.ownerId) {
        mobileSend.cancel();
        return { outcome: "sent" };
      }
      dmSignedIn();
      const id = result.conversationId ?? (row.action === "send" ? row.targetId : null);
      updateOutbox((rows) =>
        rows.map((item) =>
          item.clientId === row.clientId
            ? {
                ...item,
                status: "sent",
                retrying: false,
                serverId: result.message?.id,
                ...(id ? { scope: `conversation:${id}` } : {}),
              }
            : item,
        ),
      );
      if (row.action === "request" && id && scopeRef.current === row.scope && openRef.current) {
        setConversations((rows) =>
          rows.some((c) => c.id === id)
            ? rows
            : [
                ...rows,
                {
                  id,
                  // #608: a new DM from an admin is accepted at once.
                  status: isAdmin ? "accepted" : "pending",
                  incoming: false,
                  otherId: row.targetId,
                  otherName: recipient?.name ?? "Direct message",
                  blockedByMe: false,
                  unavailable: false,
                  lastBody: row.body,
                  updatedAt: row.createdAt,
                  unread: 0,
                },
              ],
        );
        selectConversation(id);
      }
      if (row.action === "request" && !result.message)
        updateOutbox((rows) => rows.filter((item) => item.clientId !== row.clientId));
      if (id && selected.current === id && result.message) {
        if (opening.current)
          openingUpdates.current = mergeConfirmedMessages(openingUpdates.current, [result.message]);
        loadVersion.current++;
        setMessages((current) => {
          if (selected.current !== id || owner.current !== row.ownerId) return current;
          const merged = mergeConfirmedMessages(current, [
            { ...result.message!, client_id: result.message!.client_id ?? row.clientId },
          ]).sort((a, b) => a.seq - b.seq);
          messagesRef.current = merged;
          return merged;
        });
        updateOutbox((rows) =>
          reconcilePendingMessages(rows, row.ownerId, `conversation:${id}`, [
            { ...result.message!, client_id: row.clientId },
          ]),
        );
      }
      if (selected.current === id && openRef.current) mobileSend.confirmed();
      else mobileSend.cancel();
      void refreshList().catch(() => {});
      if (id && selected.current === id) void refreshMessages(id).catch(() => {});
      window.dispatchEvent(new Event("chat-activity-refresh"));
      return { outcome: "sent" };
    } catch (e) {
      mobileSend.cancel();
      const classification = classifySendFailure(e, {
        online: typeof navigator === "undefined" ? true : navigator.onLine,
      });
      const mine = alive.current && owner.current === row.ownerId;
      const forgetBackoff = () => {
        if (dmBackoff.current.get(row.targetId)?.clientId === row.clientId) dmBackoff.current.delete(row.targetId);
      };
      // Any answer from the server but "signed out" means the member is signed in.
      if (mine && classification.kind !== "auth" && classification.status !== null) dmSignedIn();
      // Ten answers in a row that are neither a yes nor a refusal: stop, and keep the text.
      if (
        classification.kind === "temporary" &&
        classification.unsure &&
        canWait(row) &&
        dmBackoff.current.get(row.targetId)?.clientId === row.clientId &&
        dmBackoff.current.get(row.targetId)!.attempts + 1 >= UNSURE_ATTEMPT_LIMIT
      )
        return refuse(row, "This message could not be sent.");
      if (classification.kind === "delivered") {
        // The server already holds a message with this client id: the first send arrived. Show
        // what is there; there is nothing to send again and nothing to retype.
        const store = browserOutboxStore();
        if (store) removeFromOutbox(store, row.ownerId, row.clientId);
        forgetBackoff();
        if (mine) {
          updateOutbox((rows) => rows.filter((item) => item.clientId !== row.clientId));
          void refreshList().catch(() => {});
          if (row.action === "send" && selected.current === row.targetId)
            void refreshMessages(row.targetId).catch(() => {});
        }
        return { outcome: "sent" };
      }
      // Temporary failure (network, timeout, 408, 423, 425, 429, 5xx): wait on device with same clientId.
      if (classification.kind === "temporary" && canWait(row) && storeWaiting(row)) {
        const prev = dmBackoff.current.get(row.targetId);
        const attempt = prev && prev.clientId === row.clientId ? prev.attempts : 0;
        const delay = retryDelayForFailureMs(attempt, classification);
        dmBackoff.current.set(row.targetId, {
          attempts: attempt + 1,
          nextRetryAt: Date.now() + delay,
          clientId: row.clientId,
        });
        if (mine)
          updateOutbox((rows) =>
            rows.map((item) =>
              item.clientId === row.clientId
                ? {
                    ...item,
                    status: "waiting",
                    stored: true,
                    retrying: false,
                    error: undefined,
                    permanent: false,
                    authRequired: false,
                  }
                : item,
            ),
          );
        retryLater = true;
        return { outcome: "waiting", error: e };
      }
      // Signed out (401): keep this DM and every other stored one on the device, and stop trying
      // until the member presses "Try again" or the chat is loaded again.
      if (classification.kind === "auth" && canWait(row) && storeWaiting(row)) {
        dmSignedOut.current = true;
        dmBackoff.current.clear();
        clearDmRetryTimer();
        if (mine)
          updateOutbox((rows) =>
            rows.map((item) =>
              item.ownerId === row.ownerId &&
              (item.clientId === row.clientId || (item.stored && item.status === "waiting"))
                ? {
                    ...item,
                    status: "failed",
                    stored: true,
                    retrying: false,
                    permanent: false,
                    authRequired: true,
                    error: classification.reason,
                  }
                : item,
            ),
          );
        return { outcome: "auth", error: e };
      }
      forgetBackoff();
      // Refused by the server: a text DM stays on the device as "Not sent" (it survives a reload,
      // is never sent again and never holds up the next one). Others stay in this window only.
      const kept = classification.kind === "permanent" && canWait(row) && storeRefused(row, classification.reason);
      const shown =
        classification.kind !== "temporary"
          ? classification.reason
          : classification.status !== null && e instanceof Error && e.message
            ? e.message
            : "Your message could not be sent. Check your connection and try again.";
      if (mine)
        updateOutbox((rows) =>
          rows.map((item) =>
            item.clientId === row.clientId
              ? {
                  ...item,
                  status: "failed",
                  stored: kept,
                  retrying: false,
                  permanent: classification.kind === "permanent",
                  authRequired: classification.kind === "auth",
                  error: shown,
                }
              : item,
          ),
        );
      return {
        outcome: "failed",
        permanent: classification.kind === "permanent",
        reason: classification.reason,
        error: e,
      };
    } finally {
      inFlight.current.delete(row.clientId);
      // Only now: the retry timer skips a message that still counts as in flight.
      if (retryLater) scheduleDmRetry();
    }
  }
  const deliverRef = useRef(deliver);
  deliverRef.current = deliver;
  const flushing = useRef(false);
  const pendingDmManualTargets = useRef(new Set<string>());
  const pendingDmAutoFlush = useRef(false);
  /** Sends waiting DMs in per-conversation order; permanent failures and other conversations proceed independently. */
  const flushWaiting = useCallback(
    async (options: { target?: string; manual?: boolean; respectBackoff?: boolean; probe?: boolean } = {}) => {
      const store = browserOutboxStore();
      const id = owner.current;
      if (!alive.current || !store || !id) return;
      if (!readOutbox(store, id).some((item) => item.kind === "dm" && !item.failedReason)) {
        syncWaitingRef.current();
        return;
      }
      const online = typeof navigator === "undefined" ? true : navigator.onLine;
      const hidden = typeof document === "undefined" ? false : document.hidden;
      if (
        !options.manual &&
        ((dmSignedOut.current && !options.probe) || !canRetryNow({ online, hidden, inFlight: false }))
      ) {
        clearDmRetryTimer();
        return;
      }
      if (flushing.current) {
        if (options.manual) {
          if (
            options.target &&
            outboxRef.current.some(
              (item) =>
                item.ownerId === id && item.targetId === options.target && inFlight.current.has(item.clientId),
            )
          ) {
            return;
          }
          pendingDmManualTargets.current.add(options.target ?? "*");
        }
        return;
      }
      clearDmRetryTimer();
      flushing.current = true;
      let nextOptions: { target?: string; manual?: boolean; respectBackoff?: boolean; probe?: boolean } | null = options;
      let lockBusy = false;
      try {
        while (nextOptions) {
          const currentOptions = nextOptions;
          nextOptions = null;
          const now = Date.now();
          const skipTargets = new Set<string>();
          if (currentOptions.respectBackoff) {
            for (const [target, entry] of dmBackoff.current) {
              if (entry.nextRetryAt > now) skipTargets.add(target);
            }
          }
          const locked = await withOutboxLock(`longboard-chat-outbox:${id}:dm`, async () => {
            await flushOutbox({
              store,
              memberId: id,
              kind: "dm",
              target: currentOptions.target,
              skipTargets: skipTargets.size ? skipTargets : undefined,
              skipClientIds: inFlight.current,
              isAuthError: (err) => (err as { __dm?: string })?.__dm === "auth",
              isPermanentError: (err) => (err as { __dm?: string })?.__dm === "permanent",
              failureReason: (err) => (err as { __dmReason?: string })?.__dmReason,
              send: async (item) => {
                let row = outboxRef.current.find((r) => r.clientId === item.clientId);
                if (!row) {
                  // Queued by another tab since we last looked: show it here too.
                  const added = waitingRow(id, item);
                  updateOutbox((rows) => [...rows, added]);
                  row = added;
                }
                const result = await deliverRef.current(row, { retrying: true });
                if (result.outcome === "sent") return;
                if (result.outcome === "skipped") {
                  // Could not be tried just now (the list is not ready, or the conversation is not
                  // open for replies here): come back on the normal back-off, never at once.
                  const prev = dmBackoff.current.get(item.target);
                  const attempt = prev && prev.clientId === item.clientId ? prev.attempts : 0;
                  dmBackoff.current.set(item.target, {
                    attempts: attempt + 1,
                    nextRetryAt: Date.now() + nextRetryDelayMs(attempt),
                    clientId: item.clientId,
                  });
                }
                throw Object.assign(new Error(result.outcome), {
                  __dm:
                    result.outcome === "auth"
                      ? "auth"
                      : result.outcome === "failed" && result.permanent
                        ? "permanent"
                        : "temporary",
                  __dmReason: result.outcome === "failed" ? result.reason : undefined,
                });
              },
            });
          });
          if (!locked) lockBusy = true;
          if (owner.current !== id || dmSignedOut.current) break;

          if (pendingDmManualTargets.current.size) {
            const first = pendingDmManualTargets.current.values().next().value as string;
            pendingDmManualTargets.current.delete(first);
            nextOptions = { target: first === "*" ? undefined : first, manual: true };
          } else if (pendingDmAutoFlush.current) {
            pendingDmAutoFlush.current = false;
            const stillReady = canRetryNow({
              online: typeof navigator === "undefined" ? true : navigator.onLine,
              hidden: typeof document === "undefined" ? false : document.hidden,
              inFlight: false,
            });
            if (stillReady) nextOptions = { respectBackoff: true };
          }
        }
      } finally {
        flushing.current = false;
        scheduleDmRetry(lockBusy ? nextRetryDelayMs(0) : 0);
      }
    },
    [updateOutbox, clearDmRetryTimer, scheduleDmRetry],
  );
  flushWaitingRef.current = flushWaiting;
  // Restore waiting DMs saved on this device (after a reload, or sent by another tab) and send
  // them when online. Nothing runs while the device outbox is empty.
  const syncWaiting = useCallback(() => {
    const store = browserOutboxStore();
    const id = owner.current;
    const saved = store ? readOutbox(store, id).filter((item) => item.kind === "dm") : [];
    const ids = new Set(saved.map((item) => item.clientId));
    if (!saved.length && !outboxRef.current.some((row) => row.stored)) return;
    updateOutbox((rows) => {
      const known = new Set(rows.map((row) => row.clientId));
      const kept = rows.filter(
        (row) => !row.stored || (row.status !== "waiting" && row.status !== "failed") || ids.has(row.clientId),
      );
      const restored = saved
        .filter((item) => !known.has(item.clientId))
        .map((item) => waitingRow(id, item))
        // While signed out nothing is "waiting for connection": it is held until the member is back.
        .map((row) =>
          dmSignedOut.current && row.status === "waiting"
            ? { ...row, status: "failed" as const, authRequired: true, error: SIGNED_OUT_REASON }
            : row,
        );
      // One that stopped while this window had it as waiting (24 hours passed, or another tab had
      // it refused) is shown as "Not sent" here too.
      const reasons = new Map(saved.map((item) => [item.clientId, item.failedReason]));
      let stopped = false;
      const shown = kept.map((row) => {
        const reason = reasons.get(row.clientId);
        if (!reason || !row.stored || row.status === "sending" || row.permanent) return row;
        stopped = true;
        return { ...row, status: "failed" as const, retrying: false, permanent: true, authRequired: false, error: reason };
      });
      return restored.length || stopped || kept.length !== rows.length ? [...shown, ...restored] : rows;
    });
  }, [updateOutbox]);
  syncWaitingRef.current = syncWaiting;
  useEffect(() => {
    clearDmRetryTimer();
    dmBackoff.current.clear();
    pendingDmManualTargets.current.clear();
    pendingDmAutoFlush.current = false;
    // A fresh start for this member: what is stored on the device comes back as waiting rows.
    dmSignedOut.current = false;
    syncWaiting();
    const key = outboxKey(member.id);
    const resumeNow = (resetAttempts: boolean) => {
      if (
        dmSignedOut.current ||
        !canRetryNow({
          online: navigator.onLine,
          hidden: document.hidden,
          inFlight: flushing.current || inFlight.current.size > 0,
        })
      ) {
        return;
      }
      const store = browserOutboxStore();
      if (!store || !readOutbox(store, owner.current).some((item) => item.kind === "dm" && !item.failedReason))
        return;
      if (resetAttempts) {
        dmBackoff.current.clear();
      } else {
        for (const entry of dmBackoff.current.values()) {
          entry.nextRetryAt = 0;
        }
      }
      void flushWaiting();
    };
    // Signed out here, but perhaps signed in again elsewhere: ONE attempt finds out. A 401 leaves
    // everything stopped as it was; any other answer resumes. Never called by a timer.
    const probe = () => {
      if (!dmSignedOut.current || flushing.current || inFlight.current.size > 0) return;
      const store = browserOutboxStore();
      if (!store) return;
      if (!readOutbox(store, owner.current).some((item) => item.kind === "dm" && !item.failedReason)) {
        // Nothing is held any more (another tab sent or removed it): there is nothing to protect.
        dmSignedOut.current = false;
        return;
      }
      if (!canRetryNow({ online: navigator.onLine, hidden: document.hidden, inFlight: false })) return;
      void flushWaiting({ probe: true });
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === key || event.key === null) {
        syncWaiting();
        if (dmSignedOut.current) probe();
        else scheduleDmRetry();
      }
    };
    const onOffline = () => clearDmRetryTimer();
    const onOnline = () => resumeNow(true);
    const onVisible = () => {
      if (document.hidden) clearDmRetryTimer();
      else if (dmSignedOut.current) probe();
      else resumeNow(false);
    };
    const onFocus = () => (dmSignedOut.current ? probe() : resumeNow(false));
    window.addEventListener("storage", onStorage);
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearDmRetryTimer();
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [member.id, syncWaiting, flushWaiting, clearDmRetryTimer, scheduleDmRetry]);
  // Conversations must be known before a waiting DM can go (deliver checks the member can reply).
  const replyableCount = conversations.filter(canReply).length;
  useEffect(() => {
    if (
      listReady &&
      replyableCount &&
      !dmSignedOut.current &&
      canRetryNow({ online: navigator.onLine, hidden: document.hidden, inFlight: false })
    ) {
      void flushWaiting();
    }
  }, [listReady, replyableCount, flushWaiting]);
  /** Triggers an immediate attempt for one conversation's waiting queue (respecting order and one-in-flight). */
  function retryConversationNow(targetId: string) {
    if (
      outboxRef.current.some(
        (item) => item.ownerId === member.id && item.targetId === targetId && inFlight.current.has(item.clientId),
      )
    ) {
      return;
    }
    dmBackoff.current.delete(targetId);
    void flushWaiting({ target: targetId, manual: true });
  }
  /** Retries a signed-out (401) failed DM after the member signs back in, reusing the same clientId. */
  function retryAuthFailed(row: PendingChatMessage) {
    if (inFlight.current.has(row.clientId)) return;
    if (canWait(row) && storeWaiting(row)) {
      // Signed back in: every DM held while signed out waits again, and this conversation goes first.
      dmSignedOut.current = false;
      updateOutbox((rows) =>
        rows.map((item) =>
          item.ownerId === row.ownerId && item.authRequired && (item.stored || item.clientId === row.clientId)
            ? {
                ...item,
                status: "waiting",
                stored: true,
                retrying: false,
                error: undefined,
                permanent: false,
                authRequired: false,
              }
            : item,
        ),
      );
      dmBackoff.current.clear();
      void flushWaiting({ target: row.targetId, manual: true });
      return;
    }
    void deliver(row, { retrying: true });
  }
  function discardWaiting(row: PendingChatMessage) {
    // Not while its send is on the way: it may still post, so "deleted" would be untrue.
    if (inFlight.current.has(row.clientId)) return;
    const store = browserOutboxStore();
    if (store) removeFromOutbox(store, row.ownerId, row.clientId);
    if (dmBackoff.current.get(row.targetId)?.clientId === row.clientId) {
      dmBackoff.current.delete(row.targetId);
    }
    updateOutbox((rows) => rows.filter((item) => item.clientId !== row.clientId));
    scheduleDmRetry();
  }
  function send(event: FormEvent) {
    event.preventDefault();
    // With a review open, the plain Send button means "send my original" and keeps the review record.
    queueSend(clarity.review ? draft.trim() : tidyTextStyles(draft.trim()), clarity.review ? clarity.payload(false) : null);
  }
  function queueSend(body: string, clarityPayload: NonNullable<PendingChatMessage["clarity"]> | null) {
    if (
      busy ||
      (!recipient && (opening.current || hasNewerRef.current)) ||
      uploads.blocked ||
      // #367: an over-long draft stays in the box; the line under it says how much to cut.
      isOverMessageLimit(body) ||
      (!body && !uploads.ids.length) ||
      (!recipient && (!active || !canReply(active))) ||
      !scope ||
      requestQueued ||
      consumedDraft.current === `${scope}:${draftVersion.current}:${uploads.ids.join(",")}`
    )
      return;
    consumedDraft.current = `${scope}:${draftVersion.current}:${uploads.ids.join(",")}`;
    const row: PendingChatMessage = {
      ownerId: member.id,
      scope,
      clientId: crypto.randomUUID(),
      action: recipient ? "request" : "send",
      targetId: recipient?.id ?? active!.id,
      body,
      attachmentIds: [...uploads.ids],
      createdAt: new Date().toISOString(),
      status: "sending",
      ...(clarityPayload && !recipient ? { clarity: clarityPayload } : {}),
    };
    // Offline, or older messages in THIS conversation still waiting/sending: queue in order.
    // Permanent failures and other conversations never block this send.
    const sameConversationPending = outboxRef.current.some(
      (item) =>
        item.ownerId === member.id &&
        item.targetId === row.targetId &&
        // A queued message, also while its retry is in flight. A normal first send that is still
        // in flight does not hold the next one back: online sends go at once, as before.
        // One held until the member signs in again holds the next one back in the same way.
        (item.status === "waiting" ||
          (item.status === "sending" && item.stored === true) ||
          (item.status === "failed" && item.stored === true && item.authRequired === true)),
    );
    const mustWait = canWait(row) && (!navigator.onLine || sameConversationPending);
    const waitFirst = mustWait && storeWaiting(row);
    if (waitFirst) {
      row.status = "waiting";
      row.stored = true;
      if (dmSignedOut.current) {
        row.status = "failed";
        row.authRequired = true;
        row.error = SIGNED_OUT_REASON;
      }
    } else if (mustWait && sameConversationPending) {
      // It must not overtake the ones before it, and the device cannot hold another: "Not sent",
      // with the text kept on the row.
      row.status = "failed";
      row.permanent = true;
      row.error = "Too many messages are waiting to send. This one was not sent.";
    }
    clarity.cancel();
    // D-198: sending always returns to the newest message (as rooms do), even after landing on an
    // unread message or a small scroll; the layout watcher then keeps the new row in view.
    nearBottom.current = true;
    scrollIntent.current = null;
    updateOutbox((rows) => [...rows, row]);
    setDraft("");
    uploads.clear();
    setError("");
    // Focus belongs to this submit event, never a delayed network response.
    composer.current?.focus({ preventScroll: true });
    if (row.status === "failed") {
      // Held (signed out) or not accepted: nothing to send now.
    } else if (waitFirst) {
      if (canRetryNow({ online: navigator.onLine, hidden: document.hidden, inFlight: false })) {
        if (flushing.current) pendingDmAutoFlush.current = true;
        else void flushWaiting({ target: row.targetId, respectBackoff: true });
      } else {
        scheduleDmRetry();
      }
    } else {
      void deliver(row);
    }
  }
  async function older() {
    if (!activeId || !messages[0] || busy) return;
    cancelOpening();
    nearBottom.current = false;
    scrollIntent.current = null;
    const id = activeId,
      version = loadVersion.current;
    setBusy(true);
    const started = readOrder.current.start();
    try {
      const result = await inbox(undefined, `?conversation=${id}&before=${messages[0].seq}`);
      readOrder.current.answered(id, started);
      // A refusal, a new selection or a skip to latest since this was asked: the page is dropped,
      // so it cannot put rows back that were just cleared.
      if (
        !alive.current ||
        owner.current !== member.id ||
        selected.current !== id ||
        version !== loadVersion.current
      )
        return;
      holdPage();
      setMessages((current) =>
        mergeConfirmedMessages(current, result.messages ?? []).sort((a, b) => a.seq - b.seq),
      );
      updateOutbox((rows) =>
        reconcilePendingMessages(rows, member.id, `conversation:${id}`, result.messages ?? []),
      );
      setHasMore(Boolean(result.hasMore));
    } catch (e) {
      dropRefused(id, e, started);
      setError(e instanceof Error ? e.message : "Earlier messages could not load.");
    } finally {
      setBusy(false);
    }
  }
  function close() {
    const conversationButton = sidebarHost?.querySelector<HTMLButtonElement>('button[aria-current="page"]');
    saveSnapshot();
    openRef.current = false;
    setOpen(false);
    onTargetClosed();
    (conversationButton?.getClientRects().length ? conversationButton : fallbackFocus?.current)?.focus({
      preventScroll: true,
    });
  }

  // The open conversation's settings live in its info sheet, not in the list.
  // (null: the sheet is closed, so they show nowhere.)
  const inSettingsHost = (node: ReactNode) =>
    settingsHost === undefined ? node : settingsHost ? createPortal(node, settingsHost) : null;
  const globalSettings = (
    <>
      <label className={styles.setting}>
        <input
          type="checkbox"
          checked={sounds.preferences.enabled}
          onChange={(event) => sounds.save({ ...sounds.preferences, enabled: event.target.checked })}
        />{" "}
        Enable DM sounds
      </label>
      <label>
        Default sound
        <select
          aria-label="Default DM sound"
          value={sounds.preferences.defaultTone}
          onChange={(event) =>
            sounds.save({
              ...sounds.preferences,
              defaultTone: event.target.value === "pulse" ? "pulse" : "chime",
            })
          }
        >
          <option value="chime">Chime</option>
          <option value="pulse">Pulse</option>
        </select>
      </label>
      <button type="button" disabled={!sounds.preferences.enabled} onClick={() => void sounds.test()}>
        Test DM sound
      </button>
      <p>
        Saved for your account in this browser. Enable sounds and test once to allow audio. Alerts work while
        chat is active, or when you return—not when the browser is closed.
      </p>
      {sounds.message && <p role="status">{sounds.message}</p>}
      <label className={styles.setting}>
        <input
          type="checkbox"
          checked={acceptsRequests}
          disabled={busy}
          onChange={async (event) => {
            const value = event.target.checked;
            setBusy(true);
            setError("");
            try {
              await inbox({ action: "settings", value });
              setAcceptsRequests(value);
            } catch (e) {
              setError(e instanceof Error ? e.message : "Settings could not save.");
            } finally {
              setBusy(false);
            }
          }}
        />{" "}
        Allow new message requests
      </label>
    </>
  );
  const savedDraft = (id: string) => {
    if (id === activeId) return draft.trim();
    try {
      return readChatDraft(window.sessionStorage, member.id, `conversation:${id}`).trim();
    } catch {
      return "";
    }
  };
  const headingBadge = badge + aiUnread;
  const conversationList = (
    <aside ref={dmListRef} className={styles.sidebar} aria-label="Private conversations" data-dm-list>
      <h2 className={styles.sectionTitle}>
        {foldable ? (
          // The total already shows on this heading, open or folded; DMs carry no @mentions.
          <FoldHeading
            group="dms"
            label="Direct messages"
            folded={listFolded}
            current={dmOnScreen}
            onToggle={(value) => sidebarFolds.setFolded("dms", value)}
          >
            {headingBadge > 0 && (
              <span className={styles.badge} aria-label={`${headingBadge} unread messages or requests`}>
                {headingBadge}
              </span>
            )}
          </FoldHeading>
        ) : (
          <>
            Direct messages{" "}
            {headingBadge > 0 && (
              <span className={styles.badge} aria-label={`${headingBadge} unread messages or requests`}>
                {headingBadge}
              </span>
            )}
          </>
        )}
      </h2>
      {globalSettingsHost === undefined ? (
        <details className={styles.soundSettings}>
          <summary>DM settings</summary>
          {globalSettings}
        </details>
      ) : (
        globalSettingsHost &&
        createPortal(
          <div className={styles.soundSettings} data-dm-global>
            {globalSettings}
            {!open && error && (
              <p role="alert" className={styles.hint}>
                {error}
              </p>
            )}
          </div>,
          globalSettingsHost,
        )
      )}
      {open &&
        active &&
        !active.system &&
        inSettingsHost(
          <details className={styles.soundSettings} data-dm-settings open={settingsHost ? true : undefined}>
            <summary>{active.otherName} · conversation settings</summary>
            {active && !active.system && !active.unavailable && active.status !== "declined" && (
              <div className={styles.conversationSound}>
                <label>
                  Conversation sound
                  <select
                    aria-label="Conversation DM sound"
                    value={sounds.preferences.conversations[active.id] ?? "default"}
                    onChange={(event) => {
                      const choice = event.target.value;
                      if (isDmChoice(choice))
                        sounds.save({
                          ...sounds.preferences,
                          conversations: { ...sounds.preferences.conversations, [active.id]: choice },
                        });
                    }}
                  >
                    <option value="default">Use default</option>
                    <option value="chime">Chime</option>
                    <option value="pulse">Pulse</option>
                    <option value="mute">Mute this conversation</option>
                  </select>
                </label>
                <button
                  type="button"
                  disabled={
                    !sounds.preferences.enabled || sounds.preferences.conversations[active.id] === "mute"
                  }
                  onClick={() => void sounds.test(active.id)}
                >
                  Test conversation sound
                </button>
              </div>
            )}
            {active.status === "accepted" && !active.unavailable && !active.blockedByMe && (
              <ChatPins
                key={`pin:${member.id}:${active.id}`}
                memberId={member.id}
                target={{ kind: "dm", conversationId: active.id }}
                label={active.otherName}
              />
            )}
            {active.status === "accepted" && !active.unavailable && !active.blockedByMe && (
              <ChatFavorite
                key={`${member.id}:${active.id}`}
                memberId={member.id}
                target={{ kind: "dm", conversationId: active.id }}
                label={active.otherName}
              />
            )}
            <div className={styles.tools}>
              <button
                type="button"
                disabled={busy}
                onClick={() => void act(active.blockedByMe ? "unblock" : "block")}
              >
                {active.blockedByMe ? "Unblock" : "Block"}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setReport("");
                  onViewChange?.(active.otherName);
                }}
              >
                Report
              </button>
            </div>
          </details>,
        )}
      {listFolded ? null : !listReady && !conversations.length ? (
        <p className={styles.hint}>Loading your conversations…</p>
      ) : conversations.length === 0 ? (
        <p className={styles.hint}>
          Your conversations will appear here. Tap a member’s name in the room, then Message privately, to
          send a request.
        </p>
      ) : null}
      {!listFolded && yourAiAccount && <DirectAiRow accountId={yourAiAccount} active={yourAiOpen} onOpen={onOpenYourAi} />}
      {!listFolded && (
        <DirectConversationList
          conversations={conversations}
          activeId={open ? activeId : null}
          disabled={busy}
          draftFor={showDrafts ? savedDraft : undefined}
          onOpen={(c) => {
            setOpen(true);
            selectConversation(c.id);
            onViewChange?.(c.otherName);
          }}
        />
      )}
    </aside>
  );
  // The list reads only these fields of the conversation; a refreshed conversation list (after
  // every read receipt) brings new objects with the same values, which must not re-render it.
  const rowId = active?.id,
    rowOtherName = active?.otherName,
    rowSystem = active?.system,
    rowStatus = active?.status,
    rowUnavailable = active?.unavailable,
    rowOtherId = active?.otherId,
    rowOtherAvatar = active?.otherAvatar,
    rowOtherBot = active?.otherBot;
  const rowConversation = useMemo(
    () =>
      rowId && rowStatus
        ? {
            id: rowId,
            otherName: rowOtherName,
            system: rowSystem,
            status: rowStatus,
            unavailable: !!rowUnavailable,
            otherId: rowOtherId,
            otherAvatar: rowOtherAvatar,
            otherBot: !!rowOtherBot,
          }
        : undefined,
    [rowId, rowOtherName, rowSystem, rowStatus, rowUnavailable, rowOtherId, rowOtherAvatar, rowOtherBot],
  );
  const onMessageChanged = useCallback(
    (updated: DirectMessage) => {
      if (!rowId || selected.current !== rowId) return;
      if (opening.current) openingUpdates.current = mergeConfirmedMessages(openingUpdates.current, [updated]);
      loadVersion.current++;
      setMessages((current) =>
        current.map((item) =>
          item.id === updated.id && (item.revision ?? 0) <= (updated.revision ?? 0)
            ? { ...updated, client_id: updated.client_id ?? item.client_id }
            : item,
        ),
      );
      void refreshList().catch((e) => setError(e.message));
      window.dispatchEvent(new Event("chat-activity-refresh"));
      if (updated.deleted_at)
        requestAnimationFrame(() => {
          if (selected.current === rowId)
            (composer.current ?? conversationHost?.querySelector<HTMLButtonElement>("button"))?.focus({
              preventScroll: true,
            });
        });
    },
    [rowId, refreshList, conversationHost],
  );
  // Each row's element is kept while what it shows is unchanged. React skips an element it has
  // already rendered, so a keystroke, an arrival or a read in a long DM (a DM keeps every page it
  // loads, often 1,000+ rows) renders only the rows that changed. The row stays a plain keyed
  // <article> in the same child slots as a sending row (BUG-DM-SWIPE-ACK), so a confirmed send
  // still updates its node in place.
  useRevealGroupedActions();
  const rowElements = useRef(new Map<string, { inputs: unknown[]; element: ReactNode }>());
  const messageList = useMemo(() => {
    const cache = rowElements.current,
      seen = new Set<string>();
    const list = messages.filter((message) => !message.deleted_at);
    // GROUP-REST: the same sender again within 5 minutes, same day, no unread marker between,
    // continues their group (one name line). DM rows have a sender, not a member, id.
    const placements = list.map((message, index) => {
      const previous = list[index - 1];
      return chatMessagePlacement(
        previous && { created_at: previous.created_at, member_id: previous.sender_id },
        { created_at: message.created_at, member_id: message.sender_id },
        { breakGroup: unreadStart === message.id, timeZone },
      );
    });
    // #331: one reaction button by the name, for the group's most recent message.
    const groups = chatGroupActions(
      list,
      placements.map((placement) => placement.continued),
      () => true,
    );
    const rows = list
      .map((message, index) => {
        const placement = placements[index],
          day = placement.day,
          continued = placement.continued,
          { inGroup, head: groupHead, targetId: groupTargetId } = groups[index],
          own = message.sender_id === member.id,
          key = own && message.client_id ? message.client_id : message.id,
          unread = unreadStart === message.id,
          reactionsActive = open && conversationVisible,
          original = own ? clarity.originals[message.id] : undefined,
          name = own ? selfName : rowConversation?.otherName,
          inputs = [
            juniper,
            message,
            own,
            name,
            rowConversation,
            unread,
            reactionsActive,
            original,
            onMessageChanged,
            continued,
            inGroup,
            groupHead,
            groupTargetId,
            timeZone,
          ];
        seen.add(key);
        let cached = cache.get(key);
        if (!cached || cached.inputs.some((input, at) => input !== inputs[at])) {
          cached = {
            inputs,
            element: (
              <article
                data-unread-start={unread || undefined}
                className={styles.message}
                data-message-id={message.id}
                data-send-state={own ? "sent" : undefined}
                data-own={own}
                data-continued={continued || undefined}
              >
                {unread && <UnreadStart />}
                <div className={styles.messageIdentity}>
                  {/* #414: the picture and the name are one button that opens the larger view. */}
                  <PictureName
                    className={`${styles.senderName} ${styles.senderView}`}
                    hidden={continued}
                    person={{
                      memberId: own ? member.id : rowConversation?.otherId,
                      path: own ? undefined : rowConversation?.otherAvatar,
                      name: name ?? "Member",
                      colorKey: (own ? member.id : rowConversation?.otherId) ?? name ?? "Member",
                      bot: !own && Boolean(rowConversation?.otherBot),
                    }}
                  >
                    {juniper ? (
                      <AvatarTile
                        className={styles.face}
                        memberId={own ? member.id : rowConversation?.otherId}
                        path={own ? member.avatar_path : rowConversation?.otherAvatar}
                        name={name ?? "Member"}
                        colorKey={(own ? member.id : rowConversation?.otherId) ?? name ?? "Member"}
                        bot={!own && Boolean(rowConversation?.otherBot)}
                      />
                    ) : <AvatarBadge
                      memberId={own ? member.id : rowConversation?.otherId}
                      path={own ? undefined : rowConversation?.otherAvatar}
                      px={24}
                      style={{ alignSelf: "center" }}
                    />}
                    <span>{name}</span>
                  </PictureName>
                  {!own && !continued && rowConversation?.otherBot && <BotBadge memberships={["bot"]} />}
                  <time dateTime={message.created_at} title={chatTimestampTitle(message.created_at, timeZone)}>
                    {chatTimestamp(message.created_at, undefined, timeZone ? { timeZone } : undefined)}
                    {message.edited_at && !message.deleted_at ? " · edited" : ""}
                  </time>
                </div>
                <div className={styles.headerActions}>
                  <DirectMessageCopy body={message.body} />
                  <span data-dm-reaction-host>
                    {rowConversation && !rowConversation.system && inGroup && groupHead && groupTargetId && (
                      <MessageReactions
                        compact
                        part="add"
                        active={reactionsActive}
                        target={{ kind: "dm", conversationId: rowConversation.id, messageId: groupTargetId }}
                        disabled={rowConversation.unavailable || rowConversation.status !== "accepted"}
                      />
                    )}
                  </span>
                  {rowConversation && !rowConversation.system && (own || inGroup) && !message.deleted_at && (
                    <DirectMessageActions
                      message={message}
                      conversationId={rowConversation.id}
                      canEdit={!rowConversation.unavailable && rowConversation.status !== "declined"}
                      own={own}
                      extra={
                        inGroup && !rowConversation.unavailable && rowConversation.status === "accepted" ? (
                          <button
                            type="button"
                            data-menu-react
                            onClick={(event) => openRowReactionPicker(event.currentTarget)}
                          >
                            <ChatIcon name="reaction" />
                            React to this message
                          </button>
                        ) : undefined
                      }
                      onChanged={onMessageChanged}
                    />
                  )}
                </div>
                <div className={styles.messageBody}>
                  {message.deleted_at ? (
                    <p className={styles.deleted}>Message deleted</p>
                  ) : (
                    <>
                      <PanelErrorBoundary name="DM text" detail={message.id} variant="inline" label="This message" resetKey={message.body}><ChatMessageBody body={message.body} /></PanelErrorBoundary>
                      {rowConversation && !rowConversation.system && (
                        <DirectAttachments
                          ids={message.attachment_ids}
                          media={message.attachment_media}
                          conversationId={rowConversation.id}
                        />
                      )}
                      {own && original && <ClarityOriginalNote original={original} />}
                    </>
                  )}
                </div>
                {rowConversation && !rowConversation.system && !message.deleted_at && (
                  <div className={styles.messageFooter}>
                    <MessageReactions
                      compact
                      part={inGroup ? "chips" : "all"}
                      active={reactionsActive}
                      target={{ kind: "dm", conversationId: rowConversation.id, messageId: message.id }}
                      disabled={rowConversation.unavailable || rowConversation.status !== "accepted"}
                    />
                  </div>
                )}
              </article>
            ),
          };
          cache.set(key, cached);
        }
        return (
          <Fragment key={key}>
            {day && (
              <div className={styles.dayDivider} role="separator" aria-label={day}>
                <span>{day}</span>
              </div>
            )}
            {cached.element}
          </Fragment>
        );
      });
    for (const key of cache.keys()) if (!seen.has(key)) cache.delete(key);
    return rows;
  }, [
    messages,
    unreadStart,
    member.id,
    selfName,
    juniper,
    member.avatar_path,
    rowConversation,
    open,
    conversationVisible,
    clarity.originals,
    onMessageChanged,
    timeZone,
  ]);
  // One keyed list (BUG-DM-SWIPE-ACK): an own confirmed message keeps its send clientId as
  // its React key, and both row shapes share child slots, so the ACK updates the touched
  // DOM node in place instead of replacing it mid-gesture.
  const confirmedKeys = new Set<string>();
  for (const message of messages) {
    confirmedKeys.add(message.id);
    if (message.client_id) confirmedKeys.add(message.client_id);
  }
  const pendingRows = localRows
    .filter((row) => !confirmedKeys.has(row.clientId) && !(row.serverId && confirmedKeys.has(row.serverId)))
    .map((row) => (
      <Fragment key={row.clientId}>
        {null}
        <article
          className={styles.message}
          data-own="true"
          data-client-id={row.clientId}
          data-send-state={row.status}
        >
          {null}
          <div className={styles.messageIdentity}>
            {juniper && <AvatarTile className={styles.face} memberId={member.id} path={member.avatar_path} name={selfName} colorKey={member.id} />}
            <span className={styles.senderName}>{selfName}</span>
            <time dateTime={row.createdAt}>
              {row.status === "sending" ? (
                <SendingMark />
              ) : (
                chatTimestamp(row.createdAt, undefined, timeZone ? { timeZone } : undefined)
              )}
            </time>
          </div>
          <div className={styles.headerActions}>
            <DirectMessageCopy body={row.body} />
          </div>
          <div className={styles.messageBody}>
            <>
              <PanelErrorBoundary name="DM text" variant="inline" label="This message" resetKey={row.body}><ChatMessageBody body={row.body} /></PanelErrorBoundary>
              {row.attachmentIds.length > 0 && (
                <p className={styles.deliveryFiles}>
                  {row.attachmentIds.length} attached {row.attachmentIds.length === 1 ? "file" : "files"}{" "}
                  retained for delivery
                </p>
              )}
            </>
          </div>
          <div className={styles.deliveryStatus} role="status">
            {row.status === "sending" ? (
              row.retrying ? (
                <>
                  <span>Sending...</span>
                  <div className={styles.deliveryStatusActions}>
                    <button type="button" disabled>
                      Retry now
                    </button>
                    {/* Not while its send is on the way: it may still post. */}
                    <button type="button" disabled>
                      Delete
                    </button>
                  </div>
                </>
              ) : null
            ) : row.status === "sent" ? (
              "Sent"
            ) : row.status === "waiting" ? (
              <>
                <span><SendWaitText /></span>
                <div className={styles.deliveryStatusActions}>
                  <button
                    type="button"
                    disabled={
                      busy ||
                      (!recipient && (!active || !canReply(active))) ||
                      localRows.some((item) => item.targetId === row.targetId && item.status === "sending")
                    }
                    onClick={() => retryConversationNow(row.targetId)}
                  >
                    Retry now
                  </button>
                  <button type="button" onClick={() => discardWaiting(row)}>
                    Delete
                  </button>
                </div>
              </>
            ) : (
              <>
                <span>Not sent</span>
                {row.error && <p>{row.error}</p>}
                <div className={styles.deliveryStatusActions}>
                  {row.authRequired ? (
                    <button
                      type="button"
                      disabled={busy || (!recipient && (!active || !canReply(active)))}
                      onClick={() => retryAuthFailed(row)}
                    >
                      Try again
                    </button>
                  ) : !row.permanent ? (
                    <button
                      type="button"
                      disabled={busy || (!recipient && (!active || !canReply(active)))}
                      onClick={() => void deliver(row)}
                    >
                      Retry message
                    </button>
                  ) : null}
                  <button type="button" onClick={() => discardWaiting(row)}>
                    Delete
                  </button>
                </div>
              </>
            )}
          </div>
        </article>
      </Fragment>
    ));
  const conversationView = (
    <section className={styles.conversation} aria-label="Selected conversation">
      {active || recipient ? (
        <>
          {recipient ? (
            <>
              {/* #608: an admin's DM needs no acceptance; everyone else starts with a request. */}
              {isAdmin ? (
                <div className={styles.requestIntro}>
                  <h3>New message.</h3>
                  <p>Write to {recipient.name}. As an admin you can keep writing straight away.</p>
                </div>
              ) : (
                <div className={styles.requestIntro}>
                  <h3>Start with a request.</h3>
                  <p>Send one message to {recipient.name}. You can keep chatting after they accept.</p>
                </div>
              )}
              {localRows.length > 0 && (
                <div className={styles.messages} aria-live="polite">
                  {pendingRows}
                </div>
              )}
            </>
          ) : (
            <>
              <div
                className={styles.messages}
                ref={scroll}
                onWheel={(event) => {
                  pageAnchor.current = null;
                  cancelOpening();
                  scrollIntent.current = chatPaneWheelIntent(event.currentTarget, scrollIntent.current, event.deltaY);
                }}
                onTouchStart={(event) => {
                  if (chatScrollPointer(event.target, true)) {
                    pageAnchor.current = null;
                    cancelOpening();
                    scrollIntent.current = chatPaneScrollIntent(event.currentTarget, "touch");
                  }
                }}
                onPointerDown={(event) => {
                  if (chatScrollPointer(event.target)) {
                    pageAnchor.current = null;
                    scrollIntent.current = chatPaneScrollIntent(event.currentTarget, "pointer");
                  }
                }}
                onKeyDown={(event) => {
                  if (chatScrollKey(event.key, event.target)) {
                    pageAnchor.current = null;
                    cancelOpening();
                    scrollIntent.current = chatPaneScrollIntent(event.currentTarget);
                  }
                }}
                onScroll={() => {
                  const pane = scroll.current;
                  if (!open || !conversationVisible || !pane || !chatPaneVisible(pane)) return;
                  const next = chatPaneFollowingScroll(pane, nearBottom.current, scrollIntent.current);
                  nearBottom.current = next.following;
                  scrollIntent.current = next.intent;
                  tail.current = chatPaneTail(pane, activeId ?? "", tail.current);
                  // Re-render only when a newer row could be read, not on every scroll frame: the
                  // whole conversation re-rendered per frame, which froze long DMs on phones.
                  // Scrolling up only shows older rows, which a read never counts.
                  if (next.direction === "up") return;
                  const readable = lastReadableRow(pane);
                  if (readable && newerRead(readable)) setReadVisibility((value) => value + 1);
                }}
                aria-live="polite"
                aria-busy={loading}
              >
                {hasMore ? (
                  <button className={styles.older} disabled={busy || loading} onClick={() => void older()}>
                    Load earlier messages
                  </button>
                ) : null}
                {loading ? (
                  <div className={styles.loadingSkeleton} role="status" aria-label="Loading messages">
                    <span />
                    <span />
                    <span />
                    <p>Loading messages…</p>
                  </div>
                ) : null}
                {[
                  ...messageList,
                  hasNewer && (
                    <button
                      key="load-newer"
                      className={styles.older}
                      disabled={busy || loading}
                      onClick={() => void newer()}
                    >
                      Load newer messages
                    </button>
                  ),
                  ...pendingRows,
                ]}
              </div>
              {active?.unavailable ? (
                <p className={styles.banner}>
                  {active.blockedByMe
                    ? "You blocked this member. No new messages can be sent."
                    : "Messaging is unavailable for this conversation."}
                </p>
              ) : active?.status === "pending" ? (
                <div className={styles.banner}>
                  {active.incoming ? (
                    <>
                      <p>Accept this request to reply. You can also decline or block.</p>
                      <div className={styles.requestActions}>
                        <button disabled={busy} onClick={() => void act("accept")}>
                          Accept request
                        </button>
                        <button disabled={busy} onClick={() => void act("decline")}>
                          Decline
                        </button>
                      </div>
                    </>
                  ) : (
                    "Request sent. You can send more messages after it is accepted."
                  )}
                </div>
              ) : active?.status === "declined" ? (
                <p className={styles.banner}>This request is closed.</p>
              ) : null}
            </>
          )}
          {active?.system && (
            <p className={styles.banner}>
              Private summaries for you. Use /summary in a room to request another.
            </p>
          )}
          {!recipient && active?.otherBot && !active.unavailable && (
            <p className={styles.banner} data-bot-dm-readonly>
              Booker Bot sends updates here and can&apos;t read replies. To ask it something, use the ? button.
            </p>
          )}
          {report !== null ? (
            <form
              className={styles.composer}
              onSubmit={(e) => {
                e.preventDefault();
                void act("report", { body: report });
              }}
            >
              <label htmlFor="dm-report">Why are you reporting this conversation?</label>
              <textarea
                id="dm-report"
                maxLength={1000}
                required
                value={report}
                onChange={(e) => setReport(e.target.value)}
              />
              <p className={styles.hint}>Rob Booker can review reported messages.</p>
              <div className={styles.requestActions}>
                <button disabled={busy || !report.trim()}>Submit report</button>
                <button type="button" onClick={() => setReport(null)}>
                  Cancel
                </button>
              </div>
            </form>
          ) : (recipient && !requestQueued) || (!recipient && active && canReply(active)) ? (
            <form className={styles.composer} onSubmit={send} onInput={onDmTyping}>
              {active && dmTypingChannel && (
                <TypingIndicator
                  channel={dmTypingChannel}
                  selfId={member.id}
                  // Only the other person in this DM, named as the inbox names them.
                  resolveName={(id) => (id === active.otherId.toLowerCase() ? active.otherName : null)}
                  clearKey={messages.findLast((message) => message.sender_id !== member.id)?.id ?? null}
                />
              )}
              <label className={composerStyles.srOnly} htmlFor={inputId}>
                {recipient ? "Your message request" : "Private message"}
              </label>
              {/* Clarity's own row, error line and review panel (the Clarity area draws them). */}
              <ClarityComposerTools
                clarity={clarity}
                conversationId={active ? active.id : null}
                sending={busy}
                dictation={dictation}
                onDictatingChange={setDictating}
                onDictated={(text) => {
                  draftVersion.current++;
                  setDraft(draftRef.current.trim() ? `${draftRef.current.trimEnd()} ${text}` : text);
                  requestAnimationFrame(() => composer.current?.focus());
                }}
                onError={setError}
                onSend={queueSend}
              />
              {!recipient && <AttachmentPicker uploads={uploads} disabled={busy} />}
              {recipient && (
                <p className={styles.hint}>Files can be shared after your request is accepted.</p>
              )}
              <div className={composerStyles.bar}>
                <GifComposer
                  buttonClassName={composerStyles.add}
                  disabled={busy}
                  onAttach={recipient ? undefined : () => uploads.input.current?.click()}
                  extras={[
                    textStyleExtra(composer),
                    ...(!recipient && (draft.trim() || uploads.files.length)
                      ? [
                          {
                            key: "voice",
                            label: (
                              <>
                                <ChatIcon name="mic" /> Voice message
                              </>
                            ),
                            onSelect: () => voiceStart.current?.(),
                          },
                        ]
                      : []),
                    ...(clarity.enabled && active
                      ? [
                          {
                            key: "dictate",
                            label: (
                              <>
                                <ChatIcon name="mic" /> Dictate
                              </>
                            ),
                            disabled: dictating,
                            onSelect: () => dictation.current?.start(),
                          },
                          {
                            key: "clearer",
                            label: "✨ Make clearer",
                            disabled: clarity.busy || !draft.trim(),
                            onSelect: () => void clarity.makeClearer(),
                          },
                        ]
                      : []),
                  ]}
                  onAdd={(url) => {
                    const next = appendToDraft(draft, url);
                    if (next === null) return false;
                    draftVersion.current++;
                    setDraft(next);
                    requestAnimationFrame(() => composer.current?.focus());
                    return true;
                  }}
                />
                <div className={composerStyles.field}>
                  <StyleTextarea
                    data-chat-composer
                    inputRef={composer}
                    onKeyDown={handleChatKeyDown}
                    className={composerStyles.input}
                    rows={1}
                    id={inputId}
                    required={!uploads.ids.length}
                    onPaste={recipient ? undefined : uploads.paste}
                    value={draft}
                    disabled={busy}
                    placeholder={recipient ? "Introduce yourself…" : "Write a private message…"}
                    onValue={(next) => {
                      draftVersion.current++;
                      setDraft(next);
                    }}
                  />
                  <ComposerSend
                    label={recipient && !isAdmin ? "Send request" : "Send message"}
                    title={hasNewer ? "Load newer messages before replying" : undefined}
                    hidden={!draft.trim() && !uploads.files.length}
                    disabled={
                      busy ||
                      (!recipient && (loading || opening.current || hasNewer)) ||
                      uploads.blocked ||
                      isOverMessageLimit(draft) ||
                      (!draft.trim() && !uploads.ids.length)
                    }
                  />
                  {!recipient && (
                    <VoiceRecorder
                      key={activeId}
                      uploads={uploads}
                      disabled={busy}
                      micClassName={composerStyles.mic}
                      hideMic={Boolean(draft.trim()) || uploads.files.length > 0}
                      startRef={voiceStart}
                    />
                  )}
                </div>
              </div>
              <MessageLengthNotice body={draft} />
              <small className={styles.composerNote}>
                <span className={styles.enterHint}>Enter to send · Shift+Enter for a new line</span>
              </small>
              <ComposerLinkPreview body={draft} />
            </form>
          ) : null}
        </>
      ) : (
        <div className={styles.empty}>
          <span aria-hidden="true">✉</span>
          <h3>A conversation of your own.</h3>
          <p>Choose a conversation, or tap a member’s name in the public room to send a private request.</p>
        </div>
      )}
    </section>
  );
  const feedback = (
    <div className={styles.feedback} role={error ? "alert" : "status"}>
      {error || notice}
    </div>
  );
  return (
    <>
      {sidebarHost &&
        createPortal(
          <div className={styles.navigationList}>
            {conversationList}
            {!open && error && (
              <p role="alert" className={styles.hint}>
                {error}
              </p>
            )}
          </div>,
          sidebarHost,
        )}
      {conversationHost &&
        open &&
        createPortal(
          <section
            data-quad={!!controlledConversation}
            className={styles.embedded}
            aria-label="Private conversation"
            // #375: the open photo viewer steps through this conversation's loaded photos.
            data-photo-set="dm"
            onKeyDown={(event) => {
              if (
                !controlledConversation &&
                event.key === "Escape" &&
                !busy &&
                !document.querySelector("dialog[open]")
              )
                close();
            }}
          >
            {conversationView}
            {feedback}
          </section>,
          conversationHost,
        )}
    </>
  );
}
