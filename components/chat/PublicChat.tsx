"use client";
import { tidyTextStyles } from "@/lib/chatTextStyleEdit";
import { chatLayoutOf, showChatLayout } from "./juniper/layout";
import {
  revealPinnedMessage,
  watchPinnedMessageIntent,
  type PinnedMessageJump,
} from "@/lib/chatPinnedMessageJump";
import { takeEarlyDraft } from "@/lib/chatEarlyDraft";
import { useChatScrollIntent } from "./hooks/useChatScrollIntent";
import { topHost, useDesktop } from "./juniper/lazy";
import { useStageStatus } from "./hooks/useStageStatus";
import { useStagePhone } from "./hooks/useStagePhone";
import { STAGE_PHONE_QUERY, isStageRoom, stageLiveBadge, stagePhoneReachable, stageReachable } from "@/lib/chatStageLive";
import { CHAT_STAGE_OPEN_EVENT } from "@/lib/chatStageNotice";
import {
  chatPaneVisible,
  chatPaneLaidOut,
  chatPaneAtBottom,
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
import { chatPagePath, chatPopoutTitle, openChatPopout, type ChatPopoutTarget } from "@/lib/chatPopout";
import { chatPageId, chatPageName } from "@/lib/chatPageUrl";
import { linkedChart } from "@/lib/liveChart/link";
import { CHAT_APPS, GOAL_GRID_ROW, isChatAppId, isPageApp } from "@/lib/chatApps";
import { beginMobileSend, watchChatViewport } from "@/lib/chatMobileSend";
import { waitForAttachments } from "@/lib/chatAttachmentWaits";
import { historyAutoload } from "@/lib/chatHistoryAutoload";
import { useChatScrollOwner } from "./hooks/useChatScrollOwner";
import { useNewestRowVisible } from "./hooks/useNewestRowVisible";
import { resetChatRowWindow, watchChatRowWindow } from "@/lib/chatRowWindow";
import { useMobileKeyboardDismiss } from "./hooks/useMobileKeyboardDismiss";
import { chatTimingSendShown, chatTimingSendStart, useChatTimings } from "./room/useChatTimings";
import { noteFeature } from "@/lib/chatUsage";
import { featureKeyForChatPage } from "@/lib/chatUsageKeys";
import RoomMessagePins from "./RoomMessagePins";
import { useRoomMessagePins } from "./hooks/useRoomMessagePins";
import type { RoomMessagePin } from "@/lib/chatRoomMessagePins";
import { ChatRoomCache, type RoomSnapshot } from "@/lib/chatRoomCache";
import {
  chatDeviceOwner,
  chatDeviceStore,
  clearChatDeviceStore,
  deviceRemoval,
  deviceRoomData,
  deviceSeen,
  type DeviceContents,
  type DeviceSeen,
  type DeviceRoom,
} from "@/lib/chatDeviceStore";
import { ChatSessionContext, useChatSession } from "./ChatSession";
import { knownMessagesParam } from "@/lib/chatKnownMessages";
import { reconcileRoomMessages } from "@/lib/chatMessageIdentity";
import { mergeRoomPage, ROOM_WINDOW_LIMIT } from "@/lib/chatRoomPages";
import { jumpToLatestState } from "@/lib/chatJumpToLatest";
import { flashChatMessage } from "@/lib/chatJumpHighlight";
import { useChatRefreshGuard } from "./hooks/useChatRefreshGuard";
import { clearChatDrafts } from "@/lib/chatRefreshDrafts";
import { isAnnouncementRoom, isRecordingRoom, isWhatsNewRoom } from "@/lib/publicChat";
import {
  CHAT_PHONE_QUERY,
  chatPhoneDeepLink,
  chatPhoneScreen,
  withChatPhoneScreen,
} from "@/lib/chatPhoneNav";
import { ChatUpdatesProvider, useChatUpdates, useChatAccess, useChatIdentity, useChatServiceTrouble } from "./ChatUpdates";
import { CHAT_TROUBLE_NOTICE } from "@/lib/chatServiceTrouble";
import AttachmentMetadataProvider from "./AttachmentMetadata";

import { CHAT_EARLY_LANDING_SCRIPT, tookEarlyScroll } from "@/lib/chatEarlyLanding";
import type { ChatBootstrap } from "@/lib/chatBootstrapTypes";
import type { ChatSidebarPages } from "@/lib/chatPages";
import type { SidebarPins } from "@/lib/chatFavorite";
import type { ChatMember } from "@/lib/chatDirectMessages";
import { parseSummaryCommand } from "@/lib/chatSummaryCommand";
import {
  CHAT_ROOMS,
  parseChatRoom,
  mergeRoomMessage,
  type ChatRoom,
  type PublicChatMessage,
  type PublicChatReaction,
  type PublicChatRoomState,
} from "@/lib/publicChat";
import { withBrowserSupabase } from "@/lib/supabase/lazyClient";
import type { ChatLook } from "@/lib/chatTheme";
import * as ReactModule from "react";
import {
  FormEvent,
  memo,
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useLayoutEffect,
  useId,
  useInsertionEffect,
} from "react";
import { flushSync } from "react-dom";
import type { ReplyDraft } from "./ChatReplyPanel";
import dynamic from "next/dynamic";
import DirectInbox from "./DirectInbox";
import { useDirectAi } from "./DirectAiRow";
import { isBotPage, GROK_BOT_GUIDE_PAGE, YOUR_AI_PAGE } from "@/lib/bringAi/yourAiState";
import PanelErrorBoundary from "./PanelErrorBoundary";
import { ChatHeaderGuard, RoomNavGuard } from "./room/ShellGuards";
import { DESK_FALLBACK } from "@/lib/chatPanelErrors";
import { ChatToasts } from "./ChatToasts";
import ChatProfileSettings from "./ChatProfileSettings";
import ChatPushPromptSheet from "./ChatPushPrompt";
import ChatPushSettings from "./ChatPushSettings";
import ChatInstallGuide from "./ChatInstallGuide";
import AdminPanel from "./room/AdminPanel";
import { StockClubAdmin } from "./StockClubAdmin";
import ChatAppControls from "./ChatAppControls";
import ChatColumnHandle from "./ChatColumnHandle";
import { MemberLinkProvider, type MentionMember } from "./MemberMention";
import { MemberPictureProvider } from "./MemberPictureView";
import { newerChatMember } from "@/lib/chatMemberName";
import { openChatClubAlertTarget, openChatDmTarget, openChatMentionTarget, openChatStageTarget } from "./ChatActivityBell";
import { useAttachments } from "./hooks/useAttachments";
import { ChatActivityProvider, useSharedChatActivity } from "./ChatActivityContext";
import { useVisibleChatNotifications } from "./hooks/useVisibleChatNotifications";
import { useReplyThreads } from "./hooks/useReplyCounts";
import { useReplyNavigation } from "./hooks/useReplyNavigation";
import { TourLauncher, useTour } from "./tour/useTour";
import { BigNewsLater } from "./BigNewsLater";
import styles from "./PublicChat.module.css";
import "./liveChart/LiveChart.module.css";
import { useRoomAdmin } from "./room/useRoomAdmin";
import type { ActionState, IdentityStatus } from "./room/types";
import { getChatTextSize, setChatTextSize } from "./room/useChatTextSize";
import { useChatTheme } from "./room/useChatTheme";
import { useOffline } from "./room/useOffline";
import { useRoomPresence } from "./room/useRoomPresence";
import RoomQuickSwitcher, { publishDmList } from "./room/RoomQuickSwitcher";
import type { GoLiveScheduleInput } from "@/lib/chatWebinarSchedule";
import RoomNav from "./room/RoomNav";
import type { ChatAppId } from "@/lib/chatApps";
import { isClubAppId } from "@/lib/clubApps";
import { isResearchPage, reportOnPage, RESEARCH_PAGES } from "@/lib/club/reports";
import AppSiteFrame from "./AppSiteFrame";
import { BALLOONS_PAGE, CLUB_APP_PAGES, CROSSWORD_PAGE, FAQ_CHAT_PAGE, GAINERS_TABLE_PAGE, LIVE_CHART_PAGE, NEW_CHAT_PAGE, NEWS_FEED_PAGE, READER_PAGE, SUPERSTAR_PAGE, TASKS_PAGE, TRADING_DESK_PAGE, useChatPages, WAITING_CHAT_PAGES, type OpenChatPage } from "./hooks/useChatPages";
import ChatHeader, { COMPACT_LAYOUT } from "./room/ChatHeader";
import { CHAT_SHOW_DMS_EVENT, CHAT_SHOW_DMS_HASH } from "@/lib/chatUnreadDms";
import { tabBaseTitle } from "@/lib/chatTabCount";
import ChatTabCount from "./ChatTabCount";
import NameGate from "./room/NameGate";
import RoomMessageList from "./room/RoomMessageList";
import RoomComposer from "./room/RoomComposer";
import { isOverMessageLimit, messageLengthNotice } from "@/lib/chatMessageLimit";
import { roomBadgeCounts } from "@/lib/chatRoomNotify";
import { useRoomHistory } from "./room/useRoomHistory";
import { isOutboxRow, useRoomOutbox } from "./room/useRoomOutbox";
import { classifySendFailure, unreadableAnswerError, withSendTimeout } from "@/lib/chatOutboxRetry";
import { MessageReactionProvider } from "./MessageReactions";
import { ChatPollProvider } from "./ChatPoll";
import { chooseDualView, DUAL_VIEW_MEDIA, dualViewChosen } from "@/lib/chatDualView";
import type { HelperActionContext } from "@/lib/chatHelperActions";
import { saveToastPreference } from "@/lib/chatToastsSwitches";

// Secondary tools are downloaded only when their visible gate first renders.
/** A reply reached from search or a message link: its thread opens at it. */
type ThreadJump = { parentId: string; messageId: string; request: number };
/** #441: the pages built into the chat, whose ?page= name is their own id (made pages use their slug). */
/** The page an address asks for. A link to one chart (live-chart:DFLI:240) asks for the Live Chart page, which reads the rest itself. */
const chatPageParam = (params: URLSearchParams) => (linkedChart(params.get("page")) ? LIVE_CHART_PAGE : params.get("page"));
const CHAT_PAGE_NAMES: readonly string[] = [
  YOUR_AI_PAGE,
  GROK_BOT_GUIDE_PAGE,
  FAQ_CHAT_PAGE,
  GAINERS_TABLE_PAGE,
  NEWS_FEED_PAGE,
  NEW_CHAT_PAGE,
  WAITING_CHAT_PAGES,
  ...RESEARCH_PAGES,
  "security-checks",
  "rockwell-journal",
  // An app that is a chat page (the Calendar of Events) opens at that page's own slug instead.
  ...CHAT_APPS.filter((app) => !isPageApp(app)).map((app) => app.id),
];

type FindDms = { owner?: string; rows: Parameters<typeof publishDmList>[0] };
const EMPTY_FIND_DMS: FindDms["rows"] = [];

const ChatSearch = dynamic(() => import("./ChatSearch"), {
  ssr: false,
  loading: () => (
    <p className={styles.loading} role="status">
      Loading search…
    </p>
  ),
});
const ChatTour = dynamic(() => import("./tour/ChatTour"), { ssr: false });
const ChatHelper = dynamic(() => import("./ChatHelper"), { ssr: false });
const PhoneInfoSheet = dynamic(() => import("./room/PhoneInfoSheet"), { ssr: false });

type RoomHelperActions = {
  openSearch: () => void;
  closeSearch: () => void;
  openQuickSwitcher: () => void;
  openDmSettings: () => void;
  openPopout: () => "opened" | "already_popout" | "blocked";
  jumpToLatest: () => void;
};
const BUDDY_MENTION = ["Buddy"];
// LB-PAGES (#321): downloaded the first time a page is opened from the sidebar.
const ChatFaqPage = dynamic(() => import("./ChatFaqPage"), { ssr: false });
// #371: the Gainers Table, downloaded the first time it is opened.
const ChatGainersTable = dynamic(() => import("./ChatGainersTable"), { ssr: false });
const ChatNewsFeed = dynamic(() => import("./ChatNewsFeed"), { ssr: false });
// #385: the Reader's library (the books open full screen at /reader/<id>).
const ReaderLibrary = dynamic(() => import("../reader/ReaderLibrary"), { ssr: false });
// #468: the Trading Desk (whoever the server lists it for), downloaded only when it opens.
const TradingDesk = dynamic(() => import("./tradingDesk/TradingDesk"), { ssr: false });
// Tasks (whoever the server lists it for), downloaded only when it opens.
// #528: Gainer Balloons; its 3D scene (three.js) is a further download made only once it is open.
const GainerBalloons = dynamic(() => import("./balloons/GainerBalloons"), { ssr: false });
const PriceAlerts = dynamic(() => import("./liveChart/PriceAlerts"), { ssr: false });
const LiveChart = dynamic(() => import("./liveChart/LiveChart"), { ssr: false });
const SuperstarShorts = dynamic(() => import("./superstar/SuperstarShorts"), { ssr: false });
const CrosswordApp = dynamic(() => import("./crossword/CrosswordApp"), { ssr: false });
// Booker Stock Club apps: Free Willy, The $5,000 Project, Big Trades.
const ClubAppPage = dynamic(() => import("./clubApps/ClubAppPage"), { ssr: false });
const SecurityChecks = dynamic(() => import("./securityChecks/SecurityChecks"), { ssr: false });
const Research = dynamic(() => import("./clubReports/Research"), { ssr: false });
const RockwellJournal = dynamic(() => import("./rockwell/Journal"), { ssr: false });
// The private chat with the member's own bot, downloaded the first time it is opened.
const DirectAiChat = dynamic(() => import("./DirectAiChat"), { ssr: false });
const GrokBotGuide = dynamic(() => import("./yourAi/GrokBotGuide"), { ssr: false });
const ChatSuggestImprovement = dynamic(() => import("./ChatSuggestImprovement"), { ssr: false });
// #501/#502: stage mode (a room's live video), downloaded only when someone opens it.
const StageMode = dynamic(() => import("./stage/StageMode"), { ssr: false });
// #509: the phone's viewing room (video, and the room's chat on a button), downloaded only when opened.
const StagePhone = dynamic(() => import("./stage/StagePhone"), { ssr: false });
const ChatPageView = dynamic(() => import("./ChatPageView"), {
  ssr: false,
  loading: () => (
    <p className={styles.loading} role="status">
      Opening the page…
    </p>
  ),
});
const ChatReplyPanel = dynamic(() => import("./ChatReplyPanel"), {
  ssr: false,
  loading: () => (
    <aside className={styles.replyPanel} aria-label="Comment replies" aria-busy="true">
      <header>
        <h2>Thread</h2>
        <button type="button" onClick={() => window.history.back()} aria-label="Back from loading replies">
          ← Back
        </button>
      </header>
      <p className={styles.loading} role="status">
        Loading replies…
      </p>
    </aside>
  ),
});

const GUEST_TOKEN_KEY = "longboard-public-chat-guest-token-v1";
const GUEST_NAME_KEY = "longboard-public-chat-display-name-v1";
/** The server accepts one room message per member every 1.5s. */
const ROOM_SEND_SPACING = 1600;
type GuestResponse = {
  guestId?: string;
  displayName?: string;
  message?: PublicChatMessage | string;
  reaction?: PublicChatReaction;
  room?: PublicChatRoomState;
  buddyError?: string;
  error?: string;
};

async function invokeGuest(body: Record<string, unknown>): Promise<GuestResponse> {
  const post = async (signal?: AbortSignal) => {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
    return { response, result: (await response.json().catch(() => null)) as GuestResponse | null };
  };
  // A send that hangs is given up after 30s (a temporary failure), so it cannot stay "in flight".
  const sending = body.action === "send";
  const { response, result: parsed } = sending ? await withSendTimeout(post) : await post();
  // An OK answer to a send that is not ours (a sign-in or proxy page) is not a sent message.
  if (sending && response.ok && !parsed) throw unreadableAnswerError(response);
  const result = parsed ?? {};
  if (response.ok) return result;
  if (result.error === "chat_paused")
    throw Object.assign(new Error("Chat is temporarily paused. History remains available below."), {
      status: response.status,
      code: "chat_paused",
    });
  // The server's own sentence when it sent one (a code such as "invalid_message" is not one).
  const said =
    typeof result.message === "string" && result.message
      ? result.message
      : typeof result.error === "string" && /\s/.test(result.error)
        ? result.error
        : "The chat service did not respond. Try again.";
  throw Object.assign(new Error(said), {
    status: response.status,
    // False when the body is not the chat's own error (a firewall or challenge page, say).
    appError: typeof result.error === "string" || typeof result.message === "string",
    code: typeof result.error === "string" ? result.error : undefined,
    retryAfter: response.headers.get("retry-after"),
  });
}

// Next 15's bundled React (a 19.2 canary) renders <Activity> but does not export it yet; React
// 19.2 itself exports it under the same element type.
const Activity = ((ReactModule as Record<string, unknown>)["Activity"] ??
  Symbol.for("react.activity")) as typeof ReactModule.Activity;
/** About one screen of message rows: what a room drawn at once renders for its first frame. */
const firstScreenRows = () => Math.min(24, Math.max(8, Math.ceil(window.innerHeight / 56)));
type RoomSelection = { room: ChatRoom; snapshot: RoomSnapshot | null; initial: boolean; id: number };
type KeptRoom = { selection: RoomSelection; at: number };
/** #473: the numbers of the room rows on screen: [first, last], or null. */
function roomRowsInView(node: HTMLElement, messages: PublicChatMessage[]): [number, number] | null {
  const seqs = new Map(messages.map((message) => [message.id, message.unread_seq ?? 0]));
  const box = node.getBoundingClientRect();
  let first = Infinity,
    last = 0;
  for (const row of Array.from(node.querySelectorAll<HTMLElement>('article[id^="chat-message-"]'))) {
    const rect = row.getBoundingClientRect();
    const seq = seqs.get(row.id.slice(13));
    if (!seq || !rect.height || rect.bottom <= box.top || rect.top >= box.bottom) continue;
    first = Math.min(first, seq);
    last = Math.max(last, seq);
  }
  return last ? [first, last] : null;
}

/** A kept (hidden) room older than this mounts afresh, as the page's room cache expires then. */
const KEPT_ROOM_MS = 300000;
// SWITCH-FAST: whether the server answers a room's opening with its landing page too
// (lib/chatRoomSwitch.ts). Taken to be so until an answer says otherwise (the server's switch is
// off, or it is an older server); from then on this page asks the old way, in two requests.
let openingCarriesPage = true;

export type PublicChatProps = {
  /** Saved look (a theme, or a colour combination: #420) read from the cookies on the server, to avoid a flash on load. */
  initialTheme?: ChatLook | null;
  pane?: {
    visible: boolean;
    active?: boolean;
    liveChat?: boolean;
    conversationId?: string;
    onPrivateMessage?: (id: string) => void;
    onSkipLatest?: (handler: (() => void) | null) => void;
    /**
     * Card stacks: a card that was swiped away and is shown again goes back to the message being
     * read when it was left (null or missing: it opens as any room does). Read once, on mount.
     */
    resumeAt?: string | null;
    /** Card stacks: told the message being read as the list scrolls (null: at the newest message). */
    onReadingSpot?: (messageId: string | null) => void;
  };
  hasSeparateShortScoutProfile?: boolean;
  /** #444: the linked ShortScout profile was merged into this one (membership settings only). */
  shortScoutProfilesMerged?: boolean;
  appVersion?: string;
  bootstrap?: ChatBootstrap;
  /** The sidebar's page list as the server read it for the first paint (the first chat page only). */
  initialPages?: ChatSidebarPages;
  /** The member's pins, read the same way for the same reason. */
  initialPins?: SidebarPins;
  accountId?: string;
  roomRealtime?: boolean;
  realtimeRooms?: ChatRoom[];
  featureChannel?: boolean;
  allowedRooms?: ChatRoom[];
  serverSession?: boolean;
  canLinkShortScout?: boolean;
  hasShortScoutSignIn?: boolean;
  isAdmin?: boolean;
  securityChecksAllowed?: boolean;
  /** The in-app helper is enabled for this signed-in viewer. */
  helperOn?: boolean;
  /** #501: this account may open stage mode at any time and start live video (chat admins only, decided on the server). */
  stageMode?: boolean;
  /** #502: live video is set up on this server (LiveKit). Off: no status is ever asked and members see no change. */
  stageVideo?: boolean;
  /** Server-verified chat owner who may host in the browser Studio (never true for other admins, tokens, or agents). */
  studioHost?: boolean;
  /** Rooms whose members can watch the Studio (the Go live list opens the Studio only for these). */
  studioMemberRooms?: readonly ChatRoom[];
  /** Admin-only real webinar schedule for the sidebar Go live list; undefined for members or on DB fallback. */
  goLiveSchedule?: GoLiveScheduleInput;
  room: ChatRoom;
  popout: boolean;
  fontVariableClass: string;
  /** Plain /chat (no room, DM or thread named): a phone opens on the room list. */
  phoneList?: boolean;
  /** #406: the apps this member may use (lib/chatApps.server.ts), listed in the sidebar's Apps section. */
  apps?: ChatAppId[];
  /** The "Upgrade to Inner Circle" row in Apps: the server's yes or no (canSeeUpgradeRow). */
  innerCircleUpgrade?: boolean;
  /** The "Goal Grid" row in Apps, in the quick switcher and for the Helper: the server's yes or no (canUseGoalGrid). */
  goalGrid?: boolean;
  showYourAi?: boolean;
  /** #454: this account has developer access (lib/chatDeveloperAccess.ts): the Developers link in Pages. */
  developerAccess?: boolean;
  /** #549: false for public-webinar-only sign-ins (no DMs, file uploads, AI routes, or poll creation). */
  canUseDms?: boolean;
  tourMember?: boolean;
  canAttach?: boolean;
  canUseAi?: boolean;
  canCreatePolls?: boolean;
};
function PublicChatContent({
  pane,
  initialTheme,
  hasSeparateShortScoutProfile = false,
  shortScoutProfilesMerged = false,
  cold,
  snapshot,
  onSnapshot,
  deviceOwner = "",
  deviceReady = false,
  onDeviceSave,
  onNavigate,
  onRoomsUpdated,
  clearSession,
  viewId,
  viewHidden = false,
  accountId,
  bootstrap,
  room,
  popout,
  fontVariableClass,
  isAdmin = false,
  securityChecksAllowed = false,
  stageMode = false,
  stageVideo = false,
  studioHost = false,
  studioMemberRooms,
  goLiveSchedule,
  initialPins,
  apps,
  innerCircleUpgrade = false,
  goalGrid = false,
  developerAccess = false,
  canUseDms = true,
  canAttach = true,
  canUseAi = true,
  canCreatePolls = true,
  allowedRooms: initialAllowedRooms = ["main", "social"],
  serverSession = false,
  canLinkShortScout: initialCanLinkShortScout = false,
  hasShortScoutSignIn: initialHasShortScoutSignIn = false,
  featureChannel = false,
  phoneList = false,
  helperActionsRef,
  findDms,
  focusFindDestination,
  onAsk,
  helpOpen = false,
  onToggleHelp,
}: PublicChatProps & {
  cold: boolean;
  snapshot: RoomSnapshot | null;
  onSnapshot: (snapshot: RoomSnapshot) => void;
  deviceOwner?: string;
  deviceReady?: boolean;
  onDeviceSave?: (room: ChatRoom, owner: string, data: DeviceRoom | null, urgent?: boolean) => void;
  onNavigate: (room: ChatRoom) => void;
  onRoomsUpdated: (rooms: ChatRoom[]) => void;
  clearSession: () => void;
  /** Which room view this is (SHELL-KEEP: the page keeps the room left last mounted). */
  viewId?: number;
  /** True while this kept room view is hidden behind the active room. */
  viewHidden?: boolean;
  helperActionsRef?: React.RefObject<RoomHelperActions | null>;
  findDms: Parameters<typeof publishDmList>[0];
  focusFindDestination: React.RefObject<boolean>;
  onAsk?: (text: string, trigger: HTMLElement) => void;
  helpOpen?: boolean;
  onToggleHelp?: (trigger: HTMLButtonElement) => void;
}) {
  const currentAccess = useChatAccess(accountId);
  useEffect(() => {
    if (currentAccess) onRoomsUpdated(currentAccess.rooms);
  }, [currentAccess, onRoomsUpdated]);
  const allowedRooms = currentAccess?.rooms ?? initialAllowedRooms;
  const canLinkShortScout = currentAccess?.canLinkShortScout ?? initialCanLinkShortScout;
  const hasShortScoutSignIn = currentAccess?.hasShortScoutSignIn ?? initialHasShortScoutSignIn;
  const [accessDenied, setAccessDenied] = useState(false);
  const roomDenied = accessDenied || (!!currentAccess && !allowedRooms.includes(room));
  const session = useChatSession();
  const {
    setDmSidebarHost,
    dmConversationHost,
    setDmConversationHost,
    dmView,
    setDmView,
    dmConversationId,
    roomSelection,
    setRoomSelection,
    dmTarget,
    setDmTarget,
    navTrigger,
    mobileNavOpen,
    setMobileNavOpen,
    setMember: publishMember,
    phone,
    phoneRef,
    phoneBack,
    setDmSettingsHost,
    dmLinkPending,
    setDmGlobalHost,
    chatPages,
    canManagePages,
    pageSuggestions,
    waitingPages,
    reloadChatPages,
    showFaq,
    showGainersPages,
    chatPage,
    openChatPage,
  } = session;
  const updates = useChatUpdates()!;
  const recordings = isRecordingRoom(room);
  const whatsNew = isWhatsNewRoom(room);
  // Recordings, What's New (#302), Short Selling News (#550), and The Options Guy Alerts (#567) have no replies.
  const noReplies = recordings || whatsNew || room === "options-alerts" || room === "sol-alerts";
  const announcement = isAnnouncementRoom(room);
  const gainers = room === "gainers";
  // #386: Booker Stock Club is read-only for members; its bot posts the picks. #457: chat admins post
  // there too, as in the announcement rooms (the server refuses everyone else).
  const club = room === "club";
  // #568: Public Webinar chat opens for non-admins only while a webinar is live in the room.
  const publicWebinar = room === "public-webinar";
  // #482: AI Insights takes replies from members (the Reply button) but no new posts: only the AI and
  // admins start one. The reply panel stays open; only the room's own composer is hidden.
  const aiInsights = room === "ai-insights";
  const repliesOnly = aiInsights && !isAdmin;
  const shortScoutRoom = room === "shortscout" || room === "ss-announcements" || room === "ss-recordings";
  const roomLabel = CHAT_ROOMS.find((option) => option.slug === room)!.label;
  const loginHref = `/chat/login?room=${room}${popout ? "&popout=1" : ""}`;
  // searchActive: the search pane is open. searchOpen (below) also counts an open page (#321),
  // since both cover the room the same way.
  const [searchActive, setSearchOpen] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [searchVisited, setSearchVisited] = useState(false);
  const sharedIdentity = useChatIdentity();
  const [member, setMember] = useState<ChatMember | null>(bootstrap?.member ?? null);
  useEffect(() => {
    publishMember(member);
  }, [member, publishMember]);
  const activity = useSharedChatActivity();
  const { data: activityData, read: readActivity } = activity;
  // ROOM-NOTIFY: sidebar and switcher badges follow each room's notification level.
  const roomBadges = useMemo(() => roomBadgeCounts(activityData), [activityData]);
  const lastRoomRead = useRef("");
  // Highest rendered message, so reaching the bottom can re-check the read position right away.
  const renderedThroughRef = useRef(0),
    recheckedThrough = useRef(0);
  const scrolledMention = useRef("");
  const [identityError, setIdentityError] = useState("");

  const [identityStatus, setIdentityStatus] = useState<IdentityStatus>(
    bootstrap ? (bootstrap.member ? "ready" : "name") : "checking",
  );
  const [guestId, setGuestId] = useState(bootstrap?.member?.id ?? "");
  const [displayName, setDisplayName] = useState(bootstrap?.member?.display_name ?? "");
  const [nameDraft, setNameDraft] = useState(bootstrap?.member?.display_name ?? "");
  useEffect(() => {
    const next = sharedIdentity && sharedIdentity.accountId === accountId ? sharedIdentity.member : null;
    if (!next || !member || next.id !== member.id) return;
    const accepted = newerChatMember(member, next);
    if (accepted === member) return;
    setMember(accepted);
    setDisplayName(accepted.display_name);
    setNameDraft(accepted.display_name);
  }, [sharedIdentity, accountId, member]);
  const {
    target: navigationReplyTarget,
    depth: replyDepth,
    mobile: mobileReplies,
    open: openReplies,
    openPath: openReplyPath,
    back: backReplies,
    close: closeReplies,
  } = useReplyNavigation(room, session.navigationOwner, !!pane);
  const replyTarget = noReplies ? null : navigationReplyTarget;
  const replyDrafts = useRef<Record<string, ReplyDraft>>(snapshot?.replyDrafts ?? {});
  const uploads = useAttachments(room, isAdmin);
  const messageRetry = useRef<{ key: string; id: string } | null>(null);

  const navRef = useRef<HTMLElement>(null);

  const navWasOpen = useRef(false);

  // True while a kept room view is being shown again (SHELL-KEEP; set by a layout effect below).
  const showingAgain = useRef(false);
  useEffect(() => {
    // Showing a kept room again comes from a room selection, which already did this.
    if (showingAgain.current) return;
    setRoomSelection((value) => value + 1);
    setDmTarget(null);
  }, [room, setRoomSelection, setDmTarget]);
  const inlineDm = !!pane?.conversationId || dmView !== null;
  // LB-PAGES (#321): a page opened from the sidebar shows in place of the room until any other
  // room, DM or search selection (each moves roomSelection on).
  // An app's page shows only for a member the server gave the app to, however the page was asked
  // for (a link, Back/Forward, anything else). The Reader alone also opens for other chat members:
  // its library then says it is not part of their membership.
  // Research leaves the screen with the club room.
  const researchRefused = isResearchPage(chatPage?.id) && !(!!member && allowedRooms.includes("club"));
  const showJournal = !pane && !!member && (isAdmin || allowedRooms.includes("rockwell"));
  const showSecurityChecks = !pane && !!member && securityChecksAllowed;
  const appPageRefused = (chatPage?.id === "security-checks" && !showSecurityChecks) || (chatPage?.id === "rockwell-journal" && !showJournal) || researchRefused || !!chatPage && isChatAppId(chatPage.id) && !(!!accountId && !!member && !!apps?.includes(chatPage.id)) && !(chatPage.id === READER_PAGE && showFaq);
  const pageShown = !pane && !inlineDm && !!chatPage && chatPage.at === roomSelection && !appPageRefused;
  const shownPage = pageShown ? (chatPages?.find((page) => page.id === chatPage!.id) ?? null) : null;
  // #329: the member's own suggestion, which opens as its status (never as the page itself).
  const shownSuggestion = pageShown ? (pageSuggestions.find((page) => page.id === chatPage!.id) ?? null) : null;
  const searchOpen = searchActive || pageShown;
  // #501/#502: stage mode. The room stays mounted as it is; components/chat/stage draws the rest
  // around it. Never in a pane or a pop-out. An admin may open it at any time (the preview); a
  // member only while this room's live video is live, which the server checks again before it lets
  // them watch. With live video not set up, a member's page asks and shows nothing.
  // #505: a pop-out window asks too, for its header's Watch live button (the stage itself opens in
  // a tab of its own). A Dual, Quad or Six view card does not: its page asks once for all its cards.
  // #509: a phone gets its own viewing room (components/chat/stage/StagePhone): only the real video,
  // so no admin preview there, and never over the phone's room list.
  // #524: only in the rooms that offer live video (lib/chatStageLive.ts): elsewhere there is no
  // "Go live", no stage and no status is asked.
  const stageRoom = isStageRoom(room);
  const stageAdmin = stageMode && isAdmin && !pane && !popout && stageRoom;
  const stageVideoHere = stageVideo && !pane && !popout && stageRoom;
  const stage = useStageStatus(stageVideo && !pane && !inlineDm && stageRoom ? room : null);
  // #562: while a webinar is live in Booker Stock Club, members chat there (words only: no files,
  // polls or summaries); when it ends the room is read-only for them again. The server decides
  // (lib/chatClubLive.ts); this only shows or hides the composer. A Dual, Quad or Six card asks no
  // stage status, so the club stays read-only there.
  // #568: Public Webinar opens for non-admins while live too (keeping #549's member/guest
  // attachments, summaries & polls rules unchanged while live), and closes when it ends.
  const clubChatLive = club && !isAdmin && (stage.state === "live" || stage.studio || !!pane?.liveChat);
  const publicWebinarChatLive = publicWebinar && !isAdmin && (stage.state === "live" || stage.studio || !!pane?.liveChat);
  const readOnlyAnnouncement =
    room === "sol-alerts" || gainers ||
    (club && !isAdmin && !clubChatLive) ||
    (publicWebinar && !isAdmin && !publicWebinarChatLive) ||
    (announcement && !isAdmin);
  const [stageWanted, setStageOpen] = useState(false);
  const stagePhone = useStagePhone(stageAdmin || stageVideoHere);
  const stageOpen =
    (stageAdmin || stageVideoHere) &&
    stageWanted &&
    (!stagePhone || (stageVideoHere && !mobileNavOpen)) &&
    !inlineDm &&
    !searchOpen;
  const firstView = !cold && !snapshot;
  // A /chat?room=…&stage=1 link: an admin's opens the stage; a member's opens it only if the room
  // is live when the page loads (its first status answer), and is otherwise just the room.
  const stageLink = useRef(true);
  useEffect(() => {
    if (!stageLink.current || !firstView) return;
    if (new URL(window.location.href).searchParams.get("stage") !== "1") {
      stageLink.current = false;
      return;
    }
    // Asked of the browser here: this can run before useStagePhone has its first answer.
    const onPhone = window.matchMedia(STAGE_PHONE_QUERY).matches;
    if (stageAdmin && !onPhone) {
      stageLink.current = false;
      setStageOpen(true);
    } else if (!stageVideoHere) stageLink.current = false;
    else if (stage.answered) {
      stageLink.current = false;
      const viewer = { admin: stageAdmin, video: true };
      if (onPhone ? stagePhoneReachable(viewer, stage.state) : stageReachable(viewer, stage.state)) setStageOpen(true);
    }
  }, [stageAdmin, stageVideoHere, firstView, stage.answered, stage.state]);
  useEffect(() => {
    // A DM, search or a page took the room's place: the stage is over.
    if (stageWanted && !stageOpen) setStageOpen(false);
  }, [stageWanted, stageOpen]);
  // #620: if a reused stage tab is showing a waiting StreamYard stage while Studio is live,
  // navigate this tab to the Studio watch page. Inert when the switch is off (stage.studio is false).
  useEffect(() => {
    if (stageOpen && !stagePhone && stage.studio && stage.state !== "live") {
      window.location.assign(`/chat/studio/watch?room=${encodeURIComponent(room)}`);
    }
  }, [stageOpen, stagePhone, stage.studio, stage.state, room]);
  useEffect(() => {
    // A member's stage belongs to the room that is live: another room is just that room.
    if (!stageAdmin) setStageOpen(false);
  }, [room, stageAdmin]);
  // #503: "Watch live" in the room's "live now" message asks this room to open the stage in place
  // (the same rule as the header's LIVE button). #505/#509: only a phone does; a computer's link
  // opens the stage in a tab of its own.
  const stageWatchable =
    !inlineDm &&
    (stagePhone
      ? stagePhoneReachable({ admin: stageAdmin, video: stageVideoHere }, stage.state)
      : stageAdmin || stageLiveBadge(stageVideoHere, stage.state));
  useEffect(() => {
    if (!stageWatchable) return;
    const open = (event: Event) => {
      if ((event as CustomEvent<{ room?: string }>).detail?.room !== room) return;
      // #505: on a computer every "Watch live" (the header's button, the room message, the bell)
      // opens the stage in a tab of its own (lib/chatStageWindow.ts), so nothing is opened here;
      // only an admin's "Go live (preview)" opens it in place.
      // #509: a phone (held either way up: the stage's own check, not the phone layout's) opens
      // its viewing room in place.
      if (!stagePhone) return;
      event.preventDefault();
      setStageOpen(true);
    };
    window.addEventListener(CHAT_STAGE_OPEN_EVENT, open);
    return () => window.removeEventListener(CHAT_STAGE_OPEN_EVENT, open);
  }, [stageWatchable, room, stagePhone]);
  const goLive = useCallback(() => setStageOpen(true), []);
  const watchStudio = useCallback(() => {
    window.location.assign(`/chat/studio/watch?room=${encodeURIComponent(room)}`);
  }, [room]);
  const leaveStage = useCallback(() => setStageOpen(false), []);
  const roomPins = useRoomMessagePins(
    accountId,
    room,
    identityStatus === "ready" && !roomDenied && !inlineDm && !searchOpen && pane?.visible !== false,
  );
  const pinControls = useMemo(
    () => ({
      canManagePins: roomPins.canManagePins,
      pinnedIds: new Set(roomPins.pins.map((pin) => pin.messageId)),
      busy: roomPins.busy,
      onToggle: roomPins.toggle,
    }),
    [roomPins.canManagePins, roomPins.pins, roomPins.busy, roomPins.toggle],
  );
  useEffect(() => {
    // A phone's list is its home screen; only the slide-out navigation closes on its own.
    // (The ref: on the first render the phone check has run but this render predates it.)
    if (!phoneRef.current) setMobileNavOpen(false);
  }, [room, mobileReplies, phone, phoneRef, setMobileNavOpen]);
  // UI-PHONE-NAV: the info sheet (pins, members, favorite, search) and the list's top bar.
  // SIDEBAR-REST: the same sheet opens on a computer too ("info": room or conversation info;
  // "dm-settings": sounds and requests for all DMs), so the sidebar holds only rows.
  const [sheet, setSheet] = useState<"info" | "dm-settings" | null>(null);
  const infoOpen = sheet !== null;
  const [listBarHost, setListBarNode] = useState<HTMLDivElement | null>(null);
  // The list's top bar keeps its bell and menu while the room is hidden (SHELL-KEEP), so showing
  // the room again does not build them again; a bar that left the page lets them go.
  const setListBarHost = useCallback((node: HTMLDivElement | null) => {
    setListBarNode(node);
    if (!node) return;
    return () =>
      queueMicrotask(() => {
        if (!node.isConnected) setListBarNode((current) => (current === node ? null : current));
      });
  }, []);
  const infoTrigger = useRef<HTMLButtonElement>(null);
  const sheetReturn = useRef<HTMLElement | null>(null);
  const phoneVisited = useRef(false);
  const [hydrated, setHydrated] = useState(false);
  useLayoutEffect(() => setHydrated(true), []);
  // Plain /chat as the server draws it, before the screen is known: the stylesheet shows a phone its
  // list (the same rows the phone check then keeps, so none moves) and any other screen its sidebar.
  const phoneStart = !phone && !hydrated && !pane && !popout && phoneList;
  useEffect(() => {
    // Room or conversation info belongs to what is showing; it closes when that changes.
    setSheet((open) => (open === "info" ? null : open));
  }, [mobileNavOpen, phone, inlineDm]);
  const closeInfo = useCallback(() => setSheet(null), []);
  const infoWasOpen = useRef(false);
  useEffect(() => {
    // Focus returns to what opened the sheet once the page is no longer inert behind it.
    if (infoOpen) infoWasOpen.current = true;
    else if (infoWasOpen.current) {
      infoWasOpen.current = false;
      const back =
        sheetReturn.current?.isConnected && sheetReturn.current.getClientRects().length
          ? sheetReturn.current
          : null;
      sheetReturn.current = null;
      if (back) back.focus({ preventScroll: true });
      else if (!mobileNavOpen) infoTrigger.current?.focus({ preventScroll: true });
    }
  }, [infoOpen, mobileNavOpen]);
  useEffect(() => {
    if (mobileNavOpen && mobileReplies) {
      navWasOpen.current = true;
      // Back on a phone's list: the conversation just left keeps focus in the list.
      if (!phone) navRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
      else if (phoneVisited.current)
        navRef.current?.querySelector<HTMLElement>('[aria-current="page"]')?.focus({ preventScroll: true });
    } else if (navWasOpen.current) {
      navWasOpen.current = false;
      if (phone) phoneVisited.current = true;
      navTrigger.current?.focus({ preventScroll: true });
    }
  }, [mobileNavOpen, mobileReplies, navTrigger, phone]);

  const replyTrigger = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!replyTarget) replyTrigger.current?.focus({ preventScroll: true });
  }, [replyTarget]);
  const messageVersion = useRef(0);
  const [messages, updateMessages] = useState<PublicChatMessage[]>(bootstrap?.messages ?? []);
  // #562/#568: the room's live notice (Longboard Bot's post: written when a broadcast starts,
  // rewritten when it ends) reaches every page with the room's messages, with or without the stage
  // signal. A non-admin's page in Booker Stock Club or Public Webinar looks at the live state again
  // when it changes, so the message box opens and closes by itself even when that signal was missed.
  const liveChatNotice =
    (club || publicWebinar) && !isAdmin
      ? `${room}:${messages.findLast((message) => message.bot_slug === "longboard")?.body ?? ""}`
      : null;
  const liveChatNoticeSeen = useRef<string | null>(null);
  const refreshStage = stage.refresh;
  useEffect(() => {
    if (
      liveChatNotice !== null &&
      liveChatNoticeSeen.current !== null &&
      liveChatNoticeSeen.current.startsWith(`${room}:`) &&
      liveChatNoticeSeen.current !== liveChatNotice
    ) {
      refreshStage();
    }
    liveChatNoticeSeen.current = liveChatNotice;
  }, [liveChatNotice, refreshStage, room]);
  const setMessages = useCallback((action: React.SetStateAction<PublicChatMessage[]>) => {
    messageVersion.current++;
    updateMessages(action);
  }, []);
  const knownMessageIds = useRef("");
  // Derived ID lists change only with messages; typing and scrolling must not rebuild them.
  const messageIds = useMemo(
    () => ({
      known: knownMessagesParam(messages),
      replies: messages
        .filter((m) => !m.pending && !m.removed)
        .map((m) => m.id)
        .join(","),
      visible: messages
        .filter((message) => !message.pending && !message.deleted_at && !message.removed)
        .map((message) => message.id),
    }),
    [messages],
  );
  knownMessageIds.current = messageIds.known;
  const {
    counts: replyCounts,
    threads: replyThreads,
    seed: seedReplies,
  } = useReplyThreads(
    room,
    inlineDm ? "" : messageIds.replies,
    bootstrap?.counts,
    { accountId, memberId: member?.id },
    bootstrap?.threads,
  );
  const [reactions, updateReactions] = useState<PublicChatReaction[]>(bootstrap?.reactions ?? []);
  const setReactions = useCallback((action: React.SetStateAction<PublicChatReaction[]>) => {
    messageVersion.current++;
    updateReactions(action);
  }, []);
  const [body, setBody] = useState(snapshot?.draft ?? "");
  // The composer swaps its mic for the send arrow while there is something to send.
  const hasDraft = Boolean(body.trim()) || uploads.files.length > 0;
  const bodyRef = useRef(body);
  bodyRef.current = body;
  const composerRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    // Keep anything typed before the page took over (EARLY-TYPING).
    const early = takeEarlyDraft(`Message ${roomLabel}`);
    if (early !== null && early !== bodyRef.current) setBody(early);
    // Only the first render can follow typing that happened before hydration.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useLayoutEffect(() => {
    const node = composerRef.current;
    if (!node || CSS.supports("field-sizing", "content")) return;
    // Fallback auto-grow; CSS min-height and max-height still bound the result.
    node.style.height = "auto";
    node.style.height = `${node.scrollHeight + node.offsetHeight - node.clientHeight}px`;
  }, [body, identityStatus]);
  // A room on a pane or card (Dual, Quad, Six) is handed the page's bootstrap without messages:
  // the server rendered nothing for it, so it loads like any room not seen yet (D-676). A window
  // of one room (the pop-outs, the Studio's chat) does come with its messages.
  const emptyPane = !!pane && !pane.conversationId && !snapshot && !bootstrap?.messages.length;
  const [loading, setLoading] = useState(cold || emptyPane);
  // Messages created after the room finished loading slide in (UI-STATES); the opening page doesn't.
  const loadedAt = useRef(0);
  const offline = useOffline();
  const serviceTrouble = useChatServiceTrouble();
  useEffect(() => {
    loadedAt.current = loading ? 0 : Date.now();
  }, [loading, room]);
  const [nameState, setNameState] = useState<ActionState>("default");
  const [sendState, setSendState] = useState<ActionState>("default");
  // #526: after a reload the saved draft comes back once the page takes over. Text typed into the
  // still-empty box before that (EARLY-TYPING, set just above in the same pass) is kept after it
  // instead of being replaced by it.
  const restoreDraft = useCallback(
    (saved: string) =>
      setBody((typed) =>
        typed && typed !== saved ? `${saved}${/\s$/.test(saved) ? "" : " "}${typed}` : saved,
      ),
    [],
  );
  useChatRefreshGuard(
    pane?.conversationId ? undefined : member?.id,
    pane?.conversationId ? null : `room:${room}`,
    body,
    restoreDraft,
    uploads.blocked ||
      uploads.files.length > 0 ||
      sendState === "loading" ||
      sendState === "error" ||
      messages.some((message) => message.pending) ||
      Object.values(replyDrafts.current).some((draft) => !!draft.pending?.length),
    () => {
      // #441: a page on screen keeps its own address (/chat?page=<name>), which reopens it.
      if (inlineDm || pane || pageShown) return;
      const url = new URL(window.location.href);
      url.searchParams.set("room", room);
      url.searchParams.delete("dm");
      if (replyTarget) url.searchParams.set("thread", replyTarget);
      else url.searchParams.delete("thread");
      window.history.replaceState(window.history.state, "", url);
    },
    // Card stacks: the same room on another pane shows exactly what is typed here.
    setBody,
  );
  const restoredThread = useRef(false);
  useEffect(() => {
    if (pane || noReplies || !member || restoredThread.current) return;
    restoredThread.current = true;
    const id = new URL(window.location.href).searchParams.get("thread");
    if (id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) openReplies(id);
  }, [member, openReplies, pane, noReplies]);
  const [popoutState, setPopoutState] = useState<ActionState>("default");
  const [roomStatus, setRoomStatus] = useState<PublicChatRoomState | null>(
    !cold && bootstrap?.room === room ? bootstrap.roomState : null,
  );
  // Preserve search state after first use; never mount a closed search initially.
  useEffect(() => {
    if (searchActive && !inlineDm) setSearchVisited(true);
  }, [searchActive, inlineDm]);
  const [error, setError] = useState("");
  // History and navigation failures show by the message list, not in the composer (A5),
  // so typing never hides them and a send error never overwrites them. Scoped to the room.
  const [listFailure, setListFailure] = useState<{ room: string; text: string } | null>(null);
  const listError = listFailure?.room === room ? listFailure.text : "";
  const listRoom = useRef(room);
  listRoom.current = room;
  const setListError = useCallback(
    (text: string | ((current: string) => string)) =>
      setListFailure((current) => {
        const scope = listRoom.current;
        const previous = current?.room === scope ? current.text : "";
        const next = typeof text === "function" ? text(previous) : text;
        return next ? { room: scope, text: next } : null;
      }),
    [],
  );
  const [connectionIssue, setConnectionIssue] = useState<{ room: ChatRoom; message: string } | null>(null);
  const connectionError = connectionIssue?.room === room ? connectionIssue.message : "";
  // #317: tags of real members are found when shown (MemberMention); only Buddy keeps the plain highlight.
  const mentionNames = BUDDY_MENTION;
  const canMessage = !!member;
  const openPrivateMessage = useCallback(
    (id: string, name: string) => {
      if (pane) {
        pane.onPrivateMessage?.(id);
        return;
      }
      if (!canMessage) {
        window.location.href = loginHref;
        return;
      }
      setDmTarget({ id, name });
    },
    [canMessage, loginHref, setDmTarget, pane],
  );
  const openMessageReplies = useCallback(
    (id: string, trigger: HTMLButtonElement) => {
      replyTrigger.current = trigger;
      openReplies(id);
    },
    [openReplies],
  );
  const editMessage = useCallback(
    (updated: PublicChatMessage) => setMessages((current) => mergeRoomMessage(current, updated)),
    [setMessages],
  );
  const deleteMessage = useCallback(
    (id: string, message?: PublicChatMessage | null) => {
      setMessages((current) =>
        message ? mergeRoomMessage(current, message) : current.filter((message) => message.id !== id),
      );
      updates.invalidate("room", "history", "activity");
      setReactions((current) => current.filter((reaction) => reaction.message_id !== id));
    },
    [setMessages, setReactions, updates],
  );
  // A failed text send stays in the list as "Not sent" with Retry and Delete.
  const retrySendRef = useRef<(message: PublicChatMessage) => void>(() => {});
  const retrySend = useCallback((message: PublicChatMessage) => retrySendRef.current(message), []);
  // Text typed offline waits on this device ("Waiting for connection") and sends when back online.
  const roomRef = useRef(room);
  roomRef.current = room;
  const outbox = useRoomOutbox({
    memberId: member?.id ?? null,
    room,
    author: { guestId: guestId || null, label: displayName },
    send: async (item) => {
      let result: GuestResponse | null = null;
      for (let attempt = 0; !result; attempt++) {
        try {
          result = await invokeGuest({
            room: item.target,
            action: "send",
            body: item.body,
            attachmentIds: [],
            clientId: item.clientId,
          });
        } catch (caught) {
          // Rooms allow one message every 1.5s; a queued burst waits its turn (same clientId).
          // When the server says how long to wait (Retry-After), the outbox waits that long instead.
          const refused = caught as { status?: number; retryAfter?: string | null };
          if (refused.status !== 429 || attempt >= 2 || refused.retryAfter) throw caught;
          await new Promise((resolve) => setTimeout(resolve, ROOM_SEND_SPACING));
        }
      }
      const sent = typeof result.message === "object" ? result.message : null;
      if (!sent?.id) throw new Error("That message was not sent.");
      return sent;
    },
    onSent: (item, sent) => {
      if (item.target !== roomRef.current) return;
      setMessages((current) => mergeRoomMessage(current, sent));
      // As a normal send does: with an older page open, bring the sent message into view; but only
      // while the read hold of that send still stands. Once the member has moved on, a late
      // delivery must not move their view or mark anything read.
      if (historyWindow.current && sendReadHold.current) void refreshSentWindow();
    },
  });
  const outboxDiscard = outbox.discard;
  const discardSend = useCallback(
    (id: string) => {
      if (isOutboxRow(id)) {
        const row = id.slice("outbox-".length);
        outboxDiscard(row);
        return;
      }
      setMessages((current) => current.filter((message) => message.id !== id));
    },
    [setMessages, outboxDiscard],
  );
  // Newest sequence the reader had seen when they stopped following; Infinity while following.
  const awaySeq = useRef(Infinity),
    farFromBottom = useRef(false),
    previousMaxSeq = useRef(0);
  const scrollIntent = useRef<ChatScrollIntent | null>(null),
    resumeLive = useRef(false);
  useChatScrollIntent(scrollIntent);
  // Where the list stood before the phone was turned (keepChatPaneTail).
  const tail = useRef<ChatPaneTail | null>(null);
  const [openingReady, setOpeningReady] = useState(pane?.active === false);
  const [spot] = useState(() =>
    !cold && !snapshot && !pane && bootstrap?.room === room ? bootstrap.firstPaint : undefined,
  );
  const [unreadStart, setUnreadStart] = useState<string | null>(
    spot && spot !== "newest" && !bootstrap?.opening?.parentId ? spot : null,
  );
  const [unreadThread, setUnreadThread] = useState<{
    parentId: string;
    messageId: string;
    readThrough: number;
  } | null>(null);
  const [historyPage, setHistoryPage] = useState<{ hasMore: boolean; hasNewer: boolean }>({
    hasMore: !!spot && !!bootstrap?.hasEarlier,
    hasNewer: false,
  });
  const historyWindow = useRef<string | null>(null);
  // Queued (waiting) messages sit at the end of the list, where a just-sent message appears; also
  // with an older page open, so a message that is waiting never drops out of sight.
  const outboxRows = outbox.rows;
  const outboxMessages = useMemo(() => {
    if (!outboxRows.length) return messages;
    const confirmed = new Set(messages.map((message) => message.client_id).filter(Boolean));
    return [...messages, ...outboxRows.filter((row) => !confirmed.has(row.send_client_id))];
  }, [messages, outboxRows]);
  const latestReadPending = useRef(0),
    latestReadConfirmed = useRef(0),
    latestIntentCleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => latestIntentCleanup.current?.(), []);
  const pageBusy = useRef(0);
  const [paging, setPaging] = useState(false),
    [sentWindowRetry, setSentWindowRetry] = useState(false);
  const sendReadHold = useRef(false),
    readIntentThrough = useRef(0);
  const readIntent = (target: EventTarget | null) => {
    if (
      historyPage.hasNewer ||
      (target instanceof Element &&
        target.closest('textarea,input,select,[contenteditable="true"],dialog,[aria-modal="true"]'))
    )
      return;
    if (sendReadHold.current || readIntentThrough.current) {
      sendReadHold.current = false;
      readIntentThrough.current = messages.reduce((max, row) => Math.max(max, row.unread_seq ?? 0), 0);
      setRoomScrollVersion((v) => v + 1);
    }
  };

  // The server-rendered landing spot, used once for the first open of this room.
  const initialOpening = useRef(!cold && bootstrap?.room === room ? bootstrap.opening : undefined);
  const firstSpot = useRef(spot);
  const openingPending = useRef(pane?.active !== false),
    openingAnchor = useRef<string | null>(null),
    openingMoved = useRef(false),
    // The owner request of the unread-opening jump, so a gesture can give up exactly that one.
    openingJump = useRef(0);
  const openingInstant = useRef(false);
  // DEVICE-STORE: this opening has a kept copy to show but began before the bell's counts were in,
  // and the server has not answered it yet (see the effect after the opening's).
  const openingAwaitsCounts = useRef(false);
  const behindPhoneList = useRef(false);
  behindPhoneList.current = phone && mobileNavOpen;
  const openingCancelled = useRef(false),
    openingReadThrough = useRef(0),
    openingSettled = useRef(""),
    openingScope = useRef(""),
    openingIntentCleanup = useRef<(() => void) | null>(null),
    visibleReplyReadThrough = useRef(0);
  // SWITCH-FAST: the landing page that came with the opening answer has been drawn, and the jump to
  // its landing message has not been made yet (it is made at the list's next layout). Until then
  // the list still stands where it stood, and that is not something the reader has read.
  const landingJumpWaits = useRef(false);
  const pinJumpRequest = useRef(0),
    // The pin jump waiting in the scroll owner: its navigation request, trigger and owner request.
    pinScrollTarget = useRef<(PinnedMessageJump & { owner: number }) | null>(null);
  const pinHighlightCleanup = useRef<(() => void) | null>(null);
  const searchHighlightCleanup = useRef<(() => void) | null>(null);
  // A1: the scroll owner is the only thing that moves the list. Following, reading, the unread
  // opening, pins, search/deep-link hits and history pages all go through it.
  const scrollOwner = useChatScrollOwner(
    (jump, target, node) => {
      if (jump.kind === "message" && jump.reason === "pin") {
        const pending = pinScrollTarget.current;
        pinScrollTarget.current = null;
        if (!pending || pending.request !== pinJumpRequest.current) return true;
        pinHighlightCleanup.current?.();
        pinHighlightCleanup.current = revealPinnedMessage(node, target, pending.trigger);
        scrollIntent.current = null;
        return true;
      }
      if (jump.kind === "edge-row") scrollIntent.current = null;
      if (jump.kind === "message" && jump.reason === "search") {
        // Search results and message links: the row is centred by the owner, then marked briefly.
        searchHighlightCleanup.current?.();
        searchHighlightCleanup.current = flashChatMessage(target);
        return false;
      }
      if (jump.kind === "message" && jump.reason === "opening") {
        scrollIntent.current = null;
        landingJumpWaits.current = false;
        openingMoved.current = true;
        settleOpening();
        setRoomScrollVersion((v) => v + 1);
        // D-198: when the unread tail fits on screen the reader is already at the newest message.
        // Follow from here, so new messages stay in view and the whole tail counts as read
        // (staying in "reading" saved only the first unread, so each visit reopened one later).
        const newest = !historyPage.hasNewer;
        requestAnimationFrame(() => {
          if (newest && node.isConnected && chatPaneAtBottom(node)) {
            scrollOwner.dispatch({ type: "follow" });
            // The opening page already reaches the newest message, so release its fixed window;
            // otherwise later messages fall outside the range and the room looks frozen.
            if (historyWindow.current) {
              historyWindow.current = null;
              openingAnchor.current = null;
              resumeLive.current = false;
              updates.invalidate("history");
            }
            setRoomScrollVersion((v) => v + 1);
          }
        });
      }
      return false;
    },
    (node) => {
      scrollIntent.current = chatPaneHeldIntent(scrollIntent.current, node);
      // A new message is now on screen: re-check the read position once for it, without waiting
      // for another change (once per message, so panes that don't save reads can't loop).
      if (
        pane?.active !== false &&
        recheckedThrough.current !== renderedThroughRef.current &&
        !lastRoomRead.current.endsWith(`:${renderedThroughRef.current}`)
      ) {
        recheckedThrough.current = renderedThroughRef.current;
        setRoomScrollVersion((v) => v + 1);
      }
      if (pane?.active !== false) {
        // Not while the opening request is in flight: its landing spot is still to come, and a
        // pane deactivated before it arrives must ask again when it becomes active.
        if (!openingPending.current && !openingAnchor.current && !openingCancelled.current) settleOpening();
        if (latestReadPending.current) {
          latestReadConfirmed.current = latestReadPending.current;
          latestReadPending.current = 0;
          setRoomScrollVersion((v) => v + 1);
        }
      }
      latestIntentCleanup.current?.();
    },
  );
  const dropPinJump = useCallback(() => {
    const pending = pinScrollTarget.current;
    pinScrollTarget.current = null;
    if (pending) scrollOwner.dispatch({ type: "give-up", request: pending.owner, atBottom: false });
  }, [scrollOwner]);
  const pinIntent = useRef(false),
    pinIntentCleanup = useRef<(() => void) | null>(null);
  const [pinReplyJump, setPinReplyJump] = useState<PinnedMessageJump | null>(null);
  const cancelPinJump = useCallback(() => {
    if (!pinIntent.current) return;
    pinIntent.current = false;
    pinIntentCleanup.current?.();
    pinJumpRequest.current++;
    dropPinJump();
    pinHighlightCleanup.current?.();
    setPinReplyJump(null);
  }, [dropPinJump]);
  const pinNavigation = useRef({ key: "", version: 0 });
  const pinNavigationKey = JSON.stringify([
    accountId,
    member?.id,
    room,
    replyTarget,
    searchOpen,
    inlineDm,
    mobileNavOpen,
    pane?.visible,
  ]);
  if (pinNavigation.current.key !== pinNavigationKey)
    pinNavigation.current = { key: pinNavigationKey, version: pinNavigation.current.version + 1 };
  useLayoutEffect(() => {
    if (pane?.active === false || pane?.visible === false || searchOpen || inlineDm || mobileNavOpen)
      cancelPinJump();
  }, [pane?.active, pane?.visible, searchOpen, inlineDm, mobileNavOpen, cancelPinJump]);
  useEffect(
    () => () => {
      pinIntentCleanup.current?.();
      pinHighlightCleanup.current?.();
      searchHighlightCleanup.current?.();
    },
    [],
  );
  useEffect(() => {
    if (pinReplyJump && pinReplyJump.messageId !== replyTarget) setPinReplyJump(null);
  }, [pinReplyJump, replyTarget]);
  const [pinJumpError, setPinJumpError] = useState("");
  const [pinRevealRequest, setPinRevealRequest] = useState(0);
  const [roomScrollVersion, setRoomScrollVersion] = useState(0);
  const scrollSignature = useRef("");
  const maxSeq = useMemo(
    () => messages.reduce((max, message) => Math.max(max, message.unread_seq ?? 0), 0),
    [messages],
  );
  useLayoutEffect(() => {
    if (scrollOwner.following()) awaySeq.current = Infinity;
    // Away without a recorded boundary (pin jump, paging): count from what was already loaded.
    else if (awaySeq.current === Infinity) awaySeq.current = previousMaxSeq.current;
    previousMaxSeq.current = maxSeq;
  }, [maxSeq, scrollOwner]);
  const settleOpening = () => {
    openingIntentCleanup.current?.();
    openingIntentCleanup.current = null;
    openingSettled.current = openingScope.current;
  };
  const quadPane = !!pane;
  const cancelOpening = useCallback(() => {
    openingIntentCleanup.current?.();
    openingIntentCleanup.current = null;
    if (!openingMoved.current) setUnreadStart(null);
    scrollOwner.dispatch({ type: "give-up", request: openingJump.current, atBottom: false });
    if (
      openingSettled.current !== openingScope.current &&
      (openingPending.current || !openingMoved.current)
    ) {
      // A Quad pane resting at the newest message keeps following when a click (any pointerdown
      // cancels the opening) or leaving the pane stops its opening; it asks again when active.
      const node = messagesRef.current;
      const resting = quadPane && !!node?.isConnected && chatPaneAtBottom(node);
      scrollOwner.dispatch({ type: resting ? "follow" : "read" });
    }
    landingJumpWaits.current = false;
    openingCancelled.current = true;
    openingMoved.current = true;
  }, [scrollOwner, quadPane]);
  const messagesRef = useRef<HTMLDivElement>(null);
  // DEVICE-STORE: a room drawn at once from a kept copy (this page's or this device's) at its
  // newest message renders one screen of rows for the first frame, then the rest right after it
  // paints (a transition, so a tap meanwhile is not held up). The scroll owner holds the bottom.
  const [rowLimit, setRowLimit] = useState(() => {
    if (!snapshot || !messages.length || activityData.roomMessageCounts?.[room] !== 0) return Infinity;
    if (typeof window === "undefined" || pane) return Infinity;
    const url = new URL(window.location.href);
    if (url.hash.startsWith("#chat-message-") || url.searchParams.has("thread")) return Infinity;
    return firstScreenRows();
  });
  useEffect(() => {
    if (rowLimit === Infinity) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => startTransition(() => setRowLimit(Infinity)), 0);
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [rowLimit]);
  const messagesNow = useRef(messages);
  messagesNow.current = messages;
  const activityNow = useRef(activityData);
  activityNow.current = activityData;
  const chatRef = useRef<HTMLElement>(null);
  // A room pick can replace this view. Only the newly visible destination takes focus.
  useEffect(() => {
    if (!focusFindDestination.current || viewHidden || mobileNavOpen || !chatRef.current) return;
    focusFindDestination.current = false;
    // The room's messages take the focus when they are drawn, so the keyboard scrolls them at once;
    // otherwise the column does. Focusable only for this hand-over: with a lasting tabindex on the
    // column every click on a message would focus the whole column, and Page Up or an arrow key
    // would then move the page instead of the messages.
    const chat = chatRef.current;
    const log = chat.querySelector<HTMLElement>('[role="log"][data-photo-set="room"]');
    // Under an open page the messages stay in the document but are not shown, and cannot take focus.
    const target = log && log.getClientRects().length > 0 ? log : chat;
    target.setAttribute("tabindex", "-1");
    target.addEventListener("blur", () => target.removeAttribute("tabindex"), { once: true });
    target.focus({ preventScroll: true });
  }, [focusFindDestination, viewHidden, mobileNavOpen, roomSelection]);
  const openSheet = useCallback((mode: "info" | "dm-settings") => {
    const active = document.activeElement;
    sheetReturn.current = active instanceof HTMLElement && active !== document.body ? active : null;
    setSheet(mode);
  }, []);
  const openInfo = useCallback(() => openSheet("info"), [openSheet]);
  const openDmSettings = useCallback(() => openSheet("dm-settings"), [openSheet]);
  // Swipe back from the left edge: the conversation follows the finger over the list.
  const swipe = useRef<{ pointer: number; x: number; width: number; dx: number } | null>(null);
  const swipeStyles = (dx: number | null, width = 1) => {
    const chat = chatRef.current,
      nav = navRef.current;
    if (!chat || !nav) return;
    if (dx === null) {
      for (const node of [chat, nav]) {
        node.style.removeProperty("transition");
        node.style.removeProperty("transform");
        node.style.removeProperty("visibility");
      }
      return;
    }
    for (const node of [chat, nav]) node.style.transition = "none";
    chat.style.transform = `translateX(${dx}px)`;
    nav.style.visibility = "visible";
    nav.style.transform = `translateX(${-28 + (28 * dx) / width}%)`;
  };
  const swipeStart = (event: React.PointerEvent<HTMLDivElement>) => {
    swipe.current = {
      pointer: event.pointerId,
      x: event.clientX,
      width: chatRef.current?.offsetWidth || window.innerWidth,
      dx: 0,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const swipeMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = swipe.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    drag.dx = Math.max(0, event.clientX - drag.x);
    swipeStyles(drag.dx, drag.width);
  };
  const swipeEnd = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = swipe.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    swipe.current = null;
    if (drag.dx > drag.width * 0.3 && event.type === "pointerup") {
      // Keep the dragged position; the list effect below lets it finish the slide.
      for (const node of [chatRef.current, navRef.current]) node?.style.removeProperty("transition");
      phoneBack();
    } else swipeStyles(null);
  };
  // The edge swipe is this page’s own gesture, so its moves are kept from the browser. Left to it,
  // a quick swipe back is also a flick: the browser starts a fling (one that scrolls nothing) and
  // gives the next touch to stopping that fling. A tap on the list in the 0.7 seconds or so after
  // the finger lifted was swallowed whole: touchstart and touchend on the row, and no click.
  // Native and not passive (React’s own touchmove is passive and cannot say this).
  const phoneEdgeRef = useCallback((edge: HTMLDivElement | null) => {
    if (!edge) return;
    const keep = (event: TouchEvent) => {
      if (event.cancelable) event.preventDefault();
    };
    edge.addEventListener("touchmove", keep, { passive: false });
    return () => edge.removeEventListener("touchmove", keep);
  }, []);
  useLayoutEffect(() => {
    if (mobileNavOpen) swipeStyles(null);
    // Only the list opening or closing settles the swipe.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mobileNavOpen]);
  const mobilePage = useRef<HTMLElement>(null);
  useMobileKeyboardDismiss(mobilePage);
  useEffect(() => (mobilePage.current ? watchChatViewport(mobilePage.current) : undefined), []);
  const loadedRoom = useRef<ChatRoom | null>(cold || emptyPane ? null : (bootstrap?.room ?? null));
  // P11: the server just rendered this room's messages, so the history watch skips its first
  // read. The read on going live (or the 2-second timer when there is no live connection)
  // still closes the gap since the server rendered. Never on a pane, which has nothing yet: its
  // first read is what fills it. Skipping that one left a card opened while the page was live
  // empty until its next timed read, up to five minutes later (D-676).
  const serverRendered = useRef(!cold && !emptyPane && !snapshot && bootstrap?.room === room);
  // DEVICE-STORE: false while the list shows only what this device kept (or nothing yet). Reads,
  // notification acknowledgements and device saves wait for the server's own copy.
  const [fresh, setFresh] = useState(serverRendered.current);
  const markFresh = useCallback(() => setFresh(true), []);
  const deviceState = useRef<{ owner: string; data: DeviceRoom | null } | null>(null);
  deviceState.current =
    !deviceOwner || !member || pane
      ? null
      : roomDenied
        ? { owner: deviceOwner, data: null }
        : fresh && !loading && !historyPage.hasNewer && roomStatus
          ? {
              owner: deviceOwner,
              data: { roomState: roomStatus, messages, reactions, counts: replyCounts, featureChannel },
            }
          : null;
  // What the device holds for this room, so a deletion is written at once (not in idle time).
  const deviceHeld = useRef<DeviceSeen>(snapshot ? deviceSeen(snapshot.bootstrap.messages) : new Map());
  const saveDevice = useCallback(
    (urgent = false) => {
      const state = deviceState.current;
      if (!state) return;
      if (state.data) deviceHeld.current = deviceSeen(deviceRoomData(state.data).messages);
      onDeviceSave?.(room, state.owner, state.data, urgent);
    },
    [onDeviceSave, room],
  );
  // Saved at most every 1.5 s while the list changes (the store batches writes to idle time),
  // when the tab hides and when the room closes.
  const deviceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const state = deviceState.current;
    if (!state) return;
    if (state.data && deviceRemoval(deviceHeld.current, deviceRoomData(state.data).messages)) {
      saveDevice(true);
      return;
    }
    if (deviceTimer.current) return;
    deviceTimer.current = setTimeout(() => {
      deviceTimer.current = null;
      saveDevice();
    }, 1500);
  }, [messages, reactions, fresh, loading, roomDenied, historyPage.hasNewer, saveDevice]);
  useEffect(() => {
    const hidden = () => {
      if (document.visibilityState === "hidden") saveDevice(true);
    };
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", hidden);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", hidden);
      if (deviceTimer.current) clearTimeout(deviceTimer.current);
      deviceTimer.current = null;
      saveDevice();
    };
  }, [saveDevice]);
  const latestSnapshot = useRef<RoomSnapshot | null>(null);
  latestSnapshot.current =
    accountId && roomStatus
      ? {
          bootstrap: {
            accountId,
            room,
            member,
            roomState: roomStatus,
            // D-198: an older history window (after an unread or pin jump) would reopen as the
            // room's "latest" messages and briefly show yesterday; keep only the newest window.
            messages: historyPage.hasNewer ? [] : messages,
            reactions: historyPage.hasNewer ? [] : reactions,
            counts: historyPage.hasNewer ? {} : replyCounts,
            threads: historyPage.hasNewer ? {} : replyThreads,
            featureChannel,
          },
          draft: body,
          replyDrafts: replyDrafts.current,
          // Not read here: reading scrollTop while rendering forces a layout on every render.
          // Both savers below read the live position.
          scroll: snapshot?.scroll ?? 0,
          pinned: scrollOwner.following(),
        }
      : null;
  const savedScroll = useRef(snapshot?.scroll ?? 0);
  const saveSnapshot = useCallback(() => {
    if (!latestSnapshot.current) return;
    savedScroll.current = messagesRef.current?.scrollTop ?? latestSnapshot.current.scroll;
    onSnapshot({ ...latestSnapshot.current, scroll: savedScroll.current, pinned: scrollOwner.following() });
  }, [onSnapshot, scrollOwner]);
  const toggleSearch = useCallback(() => {
    setRoomSelection((value) => value + 1);
    setDmTarget(null);
    setSearchOpen((open) => !open);
    setMobileNavOpen(false);
  }, [setRoomSelection, setDmTarget, setMobileNavOpen]);
  // Ctrl/⌘K opens the quick switcher (QUICK-SWITCH); the full page only, not quad panes.
  useEffect(() => {
    if (pane) return;
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSwitcherOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pane]);
  useLayoutEffect(
    () => () => {
      if (latestSnapshot.current)
        onSnapshot({
          ...latestSnapshot.current,
          // Not read from the list: closing (or hiding, SHELL-KEEP) runs while the next room is
          // drawn, and reading scrollTop then lays that room out early, before it is ready.
          scroll: savedScroll.current,
          pinned: scrollOwner.following(),
        });
    },
    [onSnapshot, scrollOwner],
  );
  useEffect(() => {
    // A landing spot is only valid for the first open; opening into a DM first makes it stale.
    if (inlineDm) initialOpening.current = undefined;
    if (
      !member?.id ||
      identityStatus !== "ready" ||
      inlineDm ||
      pane?.visible === false ||
      pane?.active === false
    )
      return;
    const scope = JSON.stringify([accountId, member.id, room]);
    if (openingScope.current !== scope) openingSettled.current = "";
    if (openingSettled.current === scope) return;
    openingScope.current = scope;
    landingJumpWaits.current = false;
    visibleReplyReadThrough.current = 0;
    const controller = new AbortController();
    const navigation = pinJumpRequest;
    const intent = ++navigation.current;
    pinIntentCleanup.current?.();
    pinHighlightCleanup.current?.();
    pinIntent.current = false;
    dropPinJump();
    setPinReplyJump(null);
    setPinJumpError("");
    const painted = firstSpot.current;
    firstSpot.current = undefined;
    const node = messagesRef.current;
    const scrolled = painted && tookEarlyScroll(node);
    if (!painted) {
      setUnreadStart(null);
      // A later opening hides the rows until it is placed, as ever.
      if (node) delete node.dataset.placed;
    }
    setUnreadThread(null);
    historyWindow.current = null;
    scrollIntent.current = null;
    resumeLive.current = false;
    sendReadHold.current = false;
    readIntentThrough.current = 0;
    setSentWindowRetry(false);
    latestReadPending.current = 0;
    latestReadConfirmed.current = 0;
    // Unchanged when already so (a room shown again), which saves a render of the whole room.
    if (!painted)
      setHistoryPage((page) => (page.hasMore || page.hasNewer ? { hasMore: false, hasNewer: false } : page));
    openingPending.current = true;
    setOpeningReady(false);
    openingCancelled.current = false;
    openingMoved.current = false;
    openingAnchor.current = null;
    openingReadThrough.current = 0;
    scrollOwner.dispatch({ type: "reset" });
    const preset = initialOpening.current;
    initialOpening.current = undefined;
    // DEVICE-STORE: rooms the bell counts no unread messages in open at the newest message, which
    // is where the server's opening lands too, so a room already on screen (from this page or this
    // device) shows at once. The opening request below still runs: if it finds an unread message
    // after all (the count was a few seconds old), it moves there as before. Rooms with unread
    // messages, and rooms with nothing kept, wait for the server's landing spot as before.
    const instant =
      !painted && !preset && messagesNow.current.length > 0 && activityNow.current.roomMessageCounts?.[room] === 0;
    openingInstant.current = instant;
    openingAwaitsCounts.current = false;
    const deepLink =
      window.location.hash.startsWith("#chat-message-") ||
      new URL(window.location.href).searchParams.has("thread");
    if (deepLink) {
      if (painted) setUnreadStart(null);
      // The server may have rendered a page around the unread anchor; keep paging consistent with it.
      if (preset?.window) {
        historyWindow.current = preset.window.range;
        setHistoryPage({ hasMore: preset.window.hasMore, hasNewer: preset.window.hasNewer });
      }
      openingMoved.current = true;
      scrollOwner.dispatch({ type: "read" });
      openingPending.current = false;
      openingSettled.current = scope;
      setOpeningReady(true);
      return;
    }
    // A room under the phone's list opens when it is tapped there: scrolling and tapping the list
    // (or leaving the app meanwhile) is not the reader moving in this room.
    const stopIntent = watchPinnedMessageIntent(() => {
      if (!behindPhoneList.current) cancelOpening();
    });
    openingIntentCleanup.current = stopIntent;
    const cleanup = () => {
      stopIntent();
      openingIntentCleanup.current = null;
      controller.abort();
      navigation.current++;
      if (openingSettled.current !== scope) {
        cancelOpening();
        openingPending.current = false;
        setOpeningReady(true);
      }
    };
    if (scrolled && node) {
      openingMoved.current = true;
      cancelOpening();
      if (chatPaneAtBottom(node)) scrollOwner.dispatch({ type: "follow" });
      scrollOwner.remember(node);
      if (preset?.parentId && preset.unreadMessageId)
        setUnreadThread({
          parentId: preset.parentId,
          messageId: preset.unreadMessageId,
          readThrough: preset.readThrough || 0,
        });
      openingPending.current = false;
      // Their place stands: closing a DM over this room must not open it again.
      openingSettled.current = scope;
      setOpeningReady(true);
      return cleanup;
    }
    if (preset) {
      // The server already found the landing spot and loaded its messages: no round trips.
      openingReadThrough.current = preset.parentId ? 0 : preset.readThrough || 0;
      if (preset.messageId) {
        openingAnchor.current = preset.messageId;
        openingJump.current = scrollOwner.dispatch({ type: "open", anchor: preset.messageId });
        awaySeq.current = preset.parentId ? Infinity : Math.max(0, preset.readThrough - 1);
        historyWindow.current = preset.window?.range ?? null;
        if (!painted) setHistoryPage({ hasMore: !!preset.window?.hasMore, hasNewer: !!preset.window?.hasNewer });
        setUnreadStart(preset.parentId ? null : (preset.unreadMessageId ?? preset.messageId));
        if (preset.parentId && preset.unreadMessageId) {
          setUnreadThread({
            parentId: preset.parentId,
            messageId: preset.unreadMessageId,
            readThrough: preset.readThrough || 0,
          });
          // #500: a room opens on its main conversation, at the conversation holding the unread
          // reply; its thread opens there when chosen. On a pane or card too (D-676).
        }
      }
      openingPending.current = false;
      setOpeningReady(true);
      return cleanup;
    }
    if (instant) setOpeningReady(true);
    openingAwaitsCounts.current =
      !painted && !instant && messagesNow.current.length > 0 && activityNow.current.roomMessageCounts?.[room] === undefined;
    void (async () => {
      // SWITCH-FAST: one request answers where the room opens, the page of messages there and
      // their reply counts (lib/chatRoomSwitch.ts); the page used to be a second request.
      const asked = openingCarriesPage;
      const response = await fetch(
        `/api/chat/opening?room=${room}${asked ? `&page=1&${knownMessageIds.current}` : ""}`,
        { cache: "no-store", signal: controller.signal },
      );
      if (!response.ok) throw new Error("Could not find your unread messages. Reopen this room to retry.");
      const result = await response.json();
      if (controller.signal.aborted || intent !== pinJumpRequest.current) return;
      openingAwaitsCounts.current = false;
      openingReadThrough.current = result.parentId ? 0 : Number(result.readThrough) || 0;
      if (openingCancelled.current) {
        openingPending.current = false;
        setOpeningReady(true);
        return;
      }
      if (asked && result.combined !== true) openingCarriesPage = false;
      // The page came with the landing spot, or (the server's switch for that is off, or an older
      // server answered) it is asked for now, as it always was.
      let page = result.page;
      if (result.messageId) {
        if (!page) {
          if (result.pageError) throw new Error("Could not load your unread conversation.");
          const history = await fetch(
            `/api/chat/history?room=${room}&${knownMessageIds.current}&around=${result.messageId}`,
            { cache: "no-store", signal: controller.signal },
          );
          if (!history.ok) throw new Error("Could not load your unread conversation.");
          page = await history.json();
        }
        if (controller.signal.aborted || intent !== pinJumpRequest.current) return;
        if (openingCancelled.current) {
          openingPending.current = false;
          setOpeningReady(true);
          return;
        }
      }
      const land = () => {
        if (result.messageId) {
          openingAnchor.current = result.messageId;
          openingJump.current = scrollOwner.dispatch({ type: "open", anchor: result.messageId });
          // Drawn in this same turn (below): nothing counts as read from where the list stands now.
          if (result.page) landingJumpWaits.current = true;
          awaySeq.current = result.parentId ? Infinity : Math.max(0, (Number(result.readThrough) || 0) - 1);
          historyWindow.current = page.range ?? null;
          // A kept room is drawn one screen of rows at first (rowLimit). The landing message can be
          // further up than that, and a landing message that is not drawn is taken for one that is
          // gone (the room would open at its newest message): the whole page is drawn with the jump.
          setRowLimit(Infinity);
          setHistoryPage({ hasMore: !!page.hasMore, hasNewer: !!page.hasNewer });
          setUnreadStart(result.parentId ? null : (result.unreadMessageId ?? result.messageId));
          setMessages((current) => reconcileRoomMessages(current, page.messages));
          if (result.page) {
            // SWITCH-FAST: what came with the page is drawn with it, so the list is measured and put
            // at its landing spot on rows of their full height: the reply counts of its messages
            // (this room's own counts read brings the same ones a moment later), and its reactions
            // (the read of this window, asked for right after, brings the same ones).
            seedReplies(
              (page.messages as PublicChatMessage[]).map((message) => message.id),
              result.replies,
            );
            setReactions(page.reactions ?? []);
            // A room with nothing loaded yet (no copy kept by this page or this device) showed
            // placeholder rows until its own history read answered. That read is of the newest
            // page; when this answer comes first it is set aside (the room opens elsewhere) and
            // the window is read again, two reads later than the page here. This page is the
            // server's copy of that window, so the room shows it. Reads and device saves still
            // wait for the window's own read (`fresh`), as in a kept room.
            if (loadedRoom.current !== room) {
              loadedRoom.current = room;
              setLoading(false);
            }
          }
          if (result.parentId && result.unreadMessageId) {
            setUnreadThread({
              parentId: result.parentId,
              messageId: result.unreadMessageId,
              readThrough: Number(result.readThrough) || 0,
            });
            // #500: as above, the room's main conversation, not the thread.
          }
        }
        openingPending.current = false;
        setOpeningReady(true);
        if (openingInstant.current) {
          // Already showing the newest message: the landing is confirmed; reads may count now.
          if (!result.messageId && !openingCancelled.current && scrollOwner.following()) settleOpening();
          setRoomScrollVersion((v) => v + 1);
        }
      };
      // SWITCH-FAST: the jump to the landing message is asked for above and made at the next layout
      // of the list; it must find the page's rows there. A layout change of the rows still on
      // screen (their reply counts or pictures arriving) is reported before a render that waits
      // its turn, and the jump would then be made among the old rows. So the page that came with
      // the landing spot is drawn at once, in this same turn.
      if (result.messageId && result.page) flushSync(land);
      else land();
    })().catch((e) => {
      if (!controller.signal.aborted && intent === pinJumpRequest.current) {
        setListError(e instanceof Error ? e.message : "Chat unavailable");
        // Without a landing spot, open at the latest message rather than leaving the room unpositioned.
        openingPending.current = false;
        setOpeningReady(true);
      }
    });
    return cleanup;
  }, [
    cancelOpening,
    dropPinJump,
    scrollOwner,
    setListError,
    accountId,
    member?.id,
    identityStatus,
    room,
    inlineDm,
    setMessages,
    setReactions,
    seedReplies,
    pane?.visible,
    pane?.active,
  ]);
  // DEVICE-STORE: a room tapped in the first moments after the page opens starts before the bell's
  // counts are in, so its kept copy waited for the server's landing spot, for as long as that took.
  // Once the counts say nothing is unread, show the kept copy, exactly as if they had been in.
  const roomUnreadCount = activityData.roomMessageCounts?.[room];
  useEffect(() => {
    if (roomUnreadCount === undefined || !openingAwaitsCounts.current) return;
    openingAwaitsCounts.current = false;
    if (roomUnreadCount !== 0 || !openingPending.current) return;
    openingInstant.current = true;
    setOpeningReady(true);
  }, [roomUnreadCount]);
  // After the opening's effect, so these timings see each opening's own marks (cancelled, anchor),
  // also when a kept room is shown again or React replays effects (SHELL-KEEP).
  useChatTimings({
    enabled: !pane,
    room,
    memberId: member?.id,
    rootRef: mobilePage,
    listRef: messagesRef,
    openingReady,
    hasMessages: messages.length > 0,
    shown: !inlineDm && !(phone && mobileNavOpen) && pane?.visible !== false,
    covered: !!(mobileReplies && replyTarget) || searchOpen,
    behindList: phone && mobileNavOpen && !inlineDm,
    openingAnchor,
    openingPending,
    openingCancelled,
  });
  // NEON-595: record which room, page, DM, search or reply panel this member opens.
  useEffect(() => {
    if (!accountId || pane?.visible === false) return;
    if (inlineDm || pane?.conversationId) return void noteFeature("direct-messages");
    if (pageShown && chatPage) return void noteFeature(featureKeyForChatPage(chatPage.id, shownPage));
    if (searchActive) return void noteFeature("search");
    if (!roomDenied && !(phone && mobileNavOpen)) noteFeature(`room:${room}`);
  }, [accountId, pane?.visible, pane?.conversationId, inlineDm, pageShown, chatPage, shownPage, searchActive, roomDenied, phone, mobileNavOpen, room]);
  useEffect(() => {
    if (accountId && !roomDenied && !noReplies && replyTarget && !inlineDm) noteFeature("reply-panel");
  }, [accountId, roomDenied, noReplies, replyTarget, inlineDm]);
  const openPinnedMessage = useCallback(
    async (pin: RoomMessagePin, trigger: HTMLButtonElement) => {
      cancelPinJump();
      scrollIntent.current = null;
      resumeLive.current = false;
      latestIntentCleanup.current?.();
      latestReadPending.current = 0;
      latestReadConfirmed.current = 0;
      setUnreadStart(null);
      setUnreadThread(null);
      historyWindow.current = null;
      setHistoryPage({ hasMore: false, hasNewer: false });
      const request = ++pinJumpRequest.current;
      pinIntent.current = true;
      pinIntentCleanup.current = watchPinnedMessageIntent(cancelPinJump);
      const navigation = pinNavigation.current.version;
      skipRequest.current++;
      setSkippingLatest(false);
      // A pin is navigation, never a request to consume the latest unread boundary.
      openingCancelled.current = true;
      openingMoved.current = true;
      openingReadThrough.current = 0;
      openingPending.current = false;
      scrollOwner.dispatch({ type: "give-up", request: openingJump.current, atBottom: false });
      scrollOwner.dispatch({ type: "read" });
      setOpeningReady(true);
      setPinJumpError("");
      if (pin.replyToId) {
        setPinReplyJump({ messageId: pin.messageId, request, trigger });
        openReplies(pin.messageId);
        return;
      }
      try {
        const response = await fetch(
          `/api/chat/history?room=${room}&${knownMessageIds.current}&anchor=${pin.messageId}`,
          { cache: "no-store" },
        );
        const result = await response.json();
        if (request !== pinJumpRequest.current || navigation !== pinNavigation.current.version) return;
        if (
          !response.ok ||
          !result.messages?.some(
            (message: PublicChatMessage) =>
              message.id === pin.messageId && !message.deleted_at && !message.removed,
          )
        )
          throw Error("This pinned message is no longer available.");
        openingAnchor.current = pin.messageId;
        dropPinJump();
        pinScrollTarget.current = {
          messageId: pin.messageId,
          request,
          trigger,
          owner: scrollOwner.dispatch({
            type: "jump",
            jump: { kind: "message", messageId: pin.messageId, align: "center", reason: "pin" },
          }),
        };
        setPinRevealRequest(request);
        replyTrigger.current = null;
        closeReplies();
        setMessages((current) => reconcileRoomMessages(current, result.messages));
        setReactions(result.reactions ?? []);
      } catch (error) {
        if (request === pinJumpRequest.current && navigation === pinNavigation.current.version) {
          dropPinJump();
          setPinJumpError(error instanceof Error ? error.message : "Could not open this pinned message.");
          updates.invalidate("room");
        }
      }
    },
    [
      room,
      closeReplies,
      openReplies,
      setMessages,
      setReactions,
      updates,
      cancelPinJump,
      dropPinJump,
      scrollOwner,
    ],
  );
  const [skippingLatest, setSkippingLatest] = useState(false);
  const skipRequest = useRef(0),
    skipFailure = useRef("");
  useEffect(() => {
    const requestState = skipRequest,
      pageState = pageBusy;
    setSkippingLatest(false);
    return () => {
      requestState.current++;
      pageState.current++;
      setPaging(false);
    };
  }, [inlineDm, member?.id, pane?.visible, pane?.active]);
  const skipLatest = useCallback(async () => {
    if (inlineDm) {
      session.dmSkipLatest.current?.();
      return;
    }
    // A Quad pane starts its opening on the press that activates it, so Skip there takes over a
    // pending opening (the pinJumpRequest bump below drops its result) instead of waiting for it.
    if (skippingLatest || loading || (!openingReady && !quadPane) || pane?.visible === false) return;
    cancelPinJump();
    scrollIntent.current = null;
    resumeLive.current = false;
    pinJumpRequest.current++;
    dropPinJump();
    setPinJumpError("");
    pageBusy.current++;
    setPaging(false);
    const request = ++skipRequest.current;
    setSkippingLatest(true);
    latestIntentCleanup.current?.();
    latestIntentCleanup.current = watchPinnedMessageIntent(() => {
      if (request === skipRequest.current) {
        skipRequest.current++;
        latestReadPending.current = 0;
        latestReadConfirmed.current = 0;
        scrollOwner.dispatch({ type: "read" });
        setSkippingLatest(false);
        latestIntentCleanup.current?.();
      }
    });
    // Keep the old position and read boundary until fresh latest history succeeds.
    // The read boundary is the newest message when Latest was pressed: a retry's newer
    // snapshot can include replies that arrived later and were never shown.
    let latestThrough: number | null = null;
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const version = messageVersion.current;
        const response = await fetch(`/api/chat/history?room=${room}&${knownMessageIds.current}&latest=1`, {
          cache: "no-store",
        });
        if (!response.ok) throw new Error("Could not load the most recent message. Please try again.");
        const result = await response.json();
        if (request !== skipRequest.current) return;
        latestThrough ??= Number(result.latestThrough) || 0;
        // A send, realtime row, edit, or history refresh may have overtaken this snapshot.
        if (version !== messageVersion.current) continue;
        const previousFailure = skipFailure.current;
        setListError((current) => (current === previousFailure ? "" : current));
        skipFailure.current = "";
        pinJumpRequest.current++;
        openingPending.current = false;
        setOpeningReady(true);
        settleOpening();
        openingCancelled.current = true;
        openingMoved.current = true;
        openingAnchor.current = null;
        openingReadThrough.current = 0;
        sendReadHold.current = false;
        readIntentThrough.current = 0;
        setSentWindowRetry(false);
        latestReadPending.current = latestThrough;
        historyWindow.current = null;
        setHistoryPage({ hasMore: !!result.hasMore, hasNewer: false });
        setUnreadStart(null);
        setUnreadThread(null);
        scrollOwner.dispatch({ type: "follow" });
        setSearchOpen(false);
        closeReplies();
        setMobileNavOpen(false);
        setMessages((current) => reconcileRoomMessages(current, result.messages));
        setReactions(result.reactions ?? []);
        setRoomScrollVersion((value) => value + 1);
        updates.invalidate("activity");
        return;
      }
      throw new Error("Messages changed while loading the latest history. Please try again.");
    } catch (e) {
      if (request === skipRequest.current) {
        skipFailure.current = e instanceof Error ? e.message : "Could not load the most recent message.";
        setListError(skipFailure.current);
        // The opening this Skip took over will not finish; leave the pane where it is, as a
        // failed opening does.
        if (openingPending.current) {
          cancelOpening();
          openingPending.current = false;
          setOpeningReady(true);
        }
      }
    } finally {
      if (request === skipRequest.current) setSkippingLatest(false);
    }
  }, [
    dropPinJump,
    scrollOwner,
    setListError,
    inlineDm,
    session.dmSkipLatest,
    skippingLatest,
    loading,
    openingReady,
    quadPane,
    cancelOpening,
    pane?.visible,
    room,
    closeReplies,
    setMobileNavOpen,
    setMessages,
    setReactions,
    updates,
    cancelPinJump,
  ]);
  async function refreshSentWindow(force = false) {
    if (!force && !scrollOwner.following()) return;
    const request = ++skipRequest.current;
    // #520: this takes over from a Latest still loading, whose own ending no longer clears its flag.
    setSkippingLatest(false);
    if (force) scrollOwner.dispatch({ type: "follow" });
    const failed = "Message sent. The latest history could not load. Use Show sent message to retry.";
    try {
      // #520: as Latest does, ask again (three tries in all) when a message or reaction landed
      // while this was loading, rather than asking the reader to press Show sent message.
      for (let attempt = 0; attempt < 3; attempt++) {
        const version = messageVersion.current;
        const response = await fetch(`/api/chat/history?room=${room}&${knownMessageIds.current}`, {
          cache: "no-store",
        });
        const page = await response.json();
        if (request !== skipRequest.current || !scrollOwner.following()) return;
        if (!response.ok) throw Error(failed);
        if (version !== messageVersion.current) continue;
        historyWindow.current = null;
        openingAnchor.current = null;
        scrollIntent.current = null;
        resumeLive.current = false;
        setUnreadStart(null);
        setHistoryPage({ hasMore: !!page.hasMore, hasNewer: false });
        setSentWindowRetry(false);
        setListError("");
        setMessages((current) => reconcileRoomMessages(current, page.messages));
        setReactions(page.reactions ?? []);
        return;
      }
      throw Error(failed);
    } catch (error) {
      if (request === skipRequest.current) {
        setSentWindowRetry(true);
        setListError(
          error instanceof Error ? error.message : "Message sent. Use Show sent message to retry.",
        );
      }
    }
  }
  // Wait a moment after a page loads before another scroll can load more.
  const autoloadPause = useRef(0);
  // #473: Earlier/Newer messages add a page above or below the messages on screen, which stay;
  // the scroll owner holds the message being read where it is (as for any change above it).
  async function pageHistory(direction: "before" | "after") {
    if (paging || loading) return;
    latestIntentCleanup.current?.();
    latestReadPending.current = 0;
    latestReadConfirmed.current = 0;
    cancelOpening();
    // The reader's own choice: no pending jump (an opening, a pin) may move the list after it.
    scrollOwner.dispatch({ type: "gesture", atBottom: false });
    scrollIntent.current = null;
    resumeLive.current = false;
    setUnreadStart(null);
    setUnreadThread(null);
    cancelPinJump();
    const rows = messages.filter((m) => !m.pending && !m.removed && m.unread_seq),
      cursor =
        direction === "before"
          ? (rows[0]?.unread_seq ?? Number(historyWindow.current?.split(",")[0]))
          : (rows.at(-1)?.unread_seq ?? Number(historyWindow.current?.split(",")[1]));
    if (!cursor) return;
    const request = ++skipRequest.current,
      busy = ++pageBusy.current;
    // #520: this page takes over from a Latest still loading. Latest clears its own flag only
    // while it is the current request, so without this the Latest button and "Jump to latest"
    // stayed disabled (and the list busy) until the reader left the room.
    setSkippingLatest(false);
    setPaging(true);
    try {
      const response = await fetch(
        `/api/chat/history?room=${room}&${knownMessageIds.current}&${direction}=${cursor}`,
        { cache: "no-store" },
      );
      const page = await response.json();
      if (request !== skipRequest.current) return;
      if (!response.ok) throw Error("Could not load this page. Try again.");
      if (!page.messages?.some((row: PublicChatMessage) => !row.removed)) {
        setListError("This page changed. Use Latest to refresh the conversation.");
        return;
      }
      const rows: PublicChatMessage[] = page.messages;
      // The rows on screen stay, so the window drops only what the reader can't see.
      const keep = messagesRef.current ? roomRowsInView(messagesRef.current, messagesNow.current) : null;
      const merged = mergeRoomPage(messagesNow.current, rows, direction, { keep });
      historyWindow.current = merged.range ?? page.range ?? null;
      openingAnchor.current = null;
      // The row in view now is the one held through the change.
      if (messagesRef.current) scrollOwner.remember(messagesRef.current, "bottom");
      // The page answers for its own side; the other side is unchanged unless the window dropped it.
      setHistoryPage((current) =>
        direction === "before"
          ? { hasMore: !!page.hasMore || merged.droppedOlder, hasNewer: current.hasNewer || merged.droppedNewer }
          : { hasMore: current.hasMore || merged.droppedOlder, hasNewer: !!page.hasNewer || merged.droppedNewer },
      );
      setListError("");
      setMessages((current) => mergeRoomPage(current, rows, direction, { keep }).messages);
      setReactions((current) => {
        const kept = new Set(merged.messages.map((row) => row.id));
        const fresh = (page.reactions ?? []) as PublicChatReaction[];
        const seen = new Set(fresh.map((reaction) => `${reaction.message_id}:${reaction.guest_id}`));
        return [
          ...current.filter(
            (reaction) => kept.has(reaction.message_id) && !seen.has(`${reaction.message_id}:${reaction.guest_id}`),
          ),
          ...fresh,
        ];
      });
    } catch (e) {
      if (request === skipRequest.current)
        setListError(e instanceof Error ? e.message : "Could not load messages.");
    } finally {
      if (busy === pageBusy.current) setPaging(false);
      autoloadPause.current = Date.now() + 1000;
    }
  }
  // On the live tail, move instantly; skipLatest still refreshes the tail and read boundary.
  const jumpToLatest = useCallback(() => {
    const node = messagesRef.current;
    if (!inlineDm && node && !loading && openingReady && !historyWindow.current && !historyPage.hasNewer) {
      cancelPinJump();
      scrollIntent.current = null;
      resumeLive.current = false;
      scrollOwner.dispatch({ type: "follow" });
      awaySeq.current = Infinity;
      farFromBottom.current = false;
      node.scrollTop = node.scrollHeight;
      setRoomScrollVersion((value) => value + 1);
    }
    void skipLatest();
  }, [inlineDm, loading, openingReady, historyPage.hasNewer, cancelPinJump, skipLatest, scrollOwner]);
  // #477: Latest grays out while the newest message is on screen (its end in view). An older or
  // newer page that stops short of the newest messages never counts, nor does a hidden list, nor
  // an opening into a thread's unread replies (Latest is what catches the reader up past them).
  const newestRoomRowVisible = useNewestRowVisible(
    messagesRef,
    'article[id^="chat-message-"]',
    `${outboxMessages.at(-1)?.id}:${loading}:${openingReady}:${searchActive}:${inlineDm}:${pageShown}`,
  );
  const latestShown = inlineDm
    ? session.dmAtLatest
    : newestRoomRowVisible && !loading && openingReady && !historyPage.hasNewer && !unreadThread;
  const registerSkipLatest = pane?.onSkipLatest;
  useEffect(() => {
    // Not gated on openingReady: the press that activates a Quad pane starts its opening, and
    // disabling Skip under the pointer would swallow that same click (BUG-QUAD-FIRST-CLICK).
    registerSkipLatest?.(inlineDm || (!loading && !skippingLatest) ? jumpToLatest : null);
    return () => registerSkipLatest?.(null);
  }, [registerSkipLatest, inlineDm, loading, skippingLatest, jumpToLatest]);
  useVisibleChatNotifications({
    container: messagesRef,
    enabled:
      !!member &&
      identityStatus === "ready" &&
      !loading &&
      openingReady &&
      fresh &&
      !searchOpen &&
      !inlineDm &&
      !dmLinkPending &&
      !mobileNavOpen &&
      pane?.visible !== false &&
      pane?.active !== false &&
      (!mobileReplies || !replyTarget),
    scope: { kind: "room", room },
    canonicalIds: messageIds.visible,
    selector: 'article[id^="chat-message-"]',
    attribute: "id",
  });
  const summaryRetry = useRef<{ room: string; id: string } | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const openingThrough = !openingCancelled.current && openingMoved.current ? openingReadThrough.current : 0;
    const renderedThrough = messages.reduce((max, message) => Math.max(max, message.unread_seq ?? 0), 0);
    renderedThroughRef.current = renderedThrough;
    // Keep the existing sequence marker independent from exact notification acknowledgements.
    // Checked before the at-bottom test below, which reads layout.
    if (
      pane?.visible === false ||
      pane?.active === false ||
      latestReadPending.current ||
      openingPending.current ||
      !openingReady ||
      !fresh ||
      !member ||
      loading ||
      loadedRoom.current !== room ||
      identityStatus !== "ready" ||
      searchOpen ||
      inlineDm ||
      dmLinkPending ||
      document.hidden ||
      document.querySelector("dialog[open]")
    )
      return;
    // At the bottom of the newest window everything rendered has been on screen (D-198). Rendered
    // rows came from the server and read_chat_room clamps to the room's newest message, so no
    // client cap is needed (waiting for the bell's count left fresh messages unread for ~5 s).
    // The landing page is drawn and its jump is still to be made: where the list stands now is not
    // something the reader has read. Only while that jump is pending, so the hold can not outlive it.
    if (landingJumpWaits.current && !scrollOwner.jumping()) landingJumpWaits.current = false;
    const atBottom = !!messagesRef.current && chatPaneAtBottom(messagesRef.current);
    // Following, yet not at the end right now: rows were drawn a moment ago (a kept room's other
    // rows, a page from the server) and the scroll owner puts the list back at its next layout,
    // which can come after this. Reaching the bottom then looks at the read position again, also
    // when no new message came with those rows: its once-per-message check had already seen the
    // newest one, so a room shown again at its newest message could go without its read.
    if (!atBottom && scrollOwner.following()) recheckedThrough.current = 0;
    const normalThrough =
      !landingJumpWaits.current &&
      atBottom &&
      !historyPage.hasNewer
        ? Math.max(renderedThrough, openingThrough)
        : openingThrough;
    // A confirmed Latest read never moves the marker back: if the room already read further (the
    // at-bottom read can land first), it is done.
    const sentPrefix = `${member?.id}:${room}:`,
      sentThrough = lastRoomRead.current.startsWith(sentPrefix)
        ? Number(lastRoomRead.current.slice(sentPrefix.length))
        : 0;
    if (latestReadConfirmed.current && latestReadConfirmed.current <= sentThrough)
      latestReadConfirmed.current = 0;
    const roomThrough =
      latestReadConfirmed.current ||
      visibleReplyReadThrough.current ||
      (sendReadHold.current
        ? 0
        : readIntentThrough.current
          ? Math.min(normalThrough, readIntentThrough.current)
          : normalThrough);
    if (!roomThrough) return;
    const key = `${member.id}:${room}:${roomThrough}`;
    if (lastRoomRead.current === key) {
      if (latestReadConfirmed.current === roomThrough) latestReadConfirmed.current = 0;
      if (visibleReplyReadThrough.current === roomThrough) visibleReplyReadThrough.current = 0;
      return;
    }
    lastRoomRead.current = key;
    void readActivity({ kind: "room", room, mentionThrough: 0, roomThrough })
      .then(() => {
        if (latestReadConfirmed.current === roomThrough) latestReadConfirmed.current = 0;
        if (visibleReplyReadThrough.current === roomThrough) visibleReplyReadThrough.current = 0;
      })
      .catch(() => {
        if (lastRoomRead.current === key) lastRoomRead.current = "";
      });
  }, [
    activityData,
    scrollOwner,
    readActivity,
    member,
    loading,
    identityStatus,
    room,
    searchOpen,
    inlineDm,
    dmLinkPending,
    openingReady,
    fresh,
    roomScrollVersion,
    messages,
    pane?.visible,
    pane?.active,
    historyPage.hasNewer,
  ]);
  // Search results and message links (#chat-message-<id>): the room moves to the message and marks
  // it briefly. A message older than the loaded page loads with the messages around it; a reply
  // opens its thread at the reply. The reader can then page either way, and Jump to latest returns.
  const messageJump = useRef(0);
  const [threadJump, setThreadJump] = useState<ThreadJump | null>(null);
  useEffect(() => {
    if (threadJump && threadJump.parentId !== replyTarget) setThreadJump(null);
  }, [threadJump, replyTarget]);
  const threadReturn = useRef<{ room: string; messageId: string; request: number; shown: boolean } | null>(null);
  const jumpToMessage = useCallback(
    async (messageId: string) => {
      const request = ++messageJump.current;
      threadReturn.current = null;
      const current = () => request === messageJump.current && listRoom.current === room;
      cancelPinJump();
      openingCancelled.current = true;
      openingMoved.current = true;
      openingPending.current = false;
      scrollIntent.current = null;
      resumeLive.current = false;
      latestIntentCleanup.current?.();
      latestReadPending.current = 0;
      latestReadConfirmed.current = 0;
      scrollOwner.dispatch({ type: "give-up", request: openingJump.current, atBottom: false });
      setOpeningReady(true);
      const jump = () => {
        // A room message shows in the room: an open thread (full screen on a phone) closes, as for pins.
        replyTrigger.current = null;
        closeReplies();
        scrollOwner.dispatch({
          type: "jump",
          jump: { kind: "message", messageId, align: "center", reason: "search" },
        });
      };
      if (messagesRef.current?.querySelector(`[id="chat-message-${CSS.escape(messageId)}"]`)) {
        jump();
        if (messagesRef.current) scrollOwner.layout(messagesRef.current);
        return;
      }
      setUnreadStart(null);
      setUnreadThread(null);
      try {
        const response = await fetch(
          `/api/chat/history?room=${room}&${knownMessageIds.current}&around=${encodeURIComponent(messageId)}`,
          { cache: "no-store" },
        );
        if (!current()) return;
        if (response.status === 404) {
          // Not a room-level message: it may be a reply, which lives in its thread.
          const thread = await fetch(
            `/api/chat/thread?room=${room}&messageId=${encodeURIComponent(messageId)}&path=1`,
            { cache: "no-store" },
          );
          const data = thread.ok ? await thread.json() : null;
          if (!current()) return;
          const path: string[] = data?.path ?? [];
          const parentId = path.at(-1);
          if (!parentId) throw Error("This message is no longer available.");
          setThreadJump({ parentId, messageId, request });
          // Leaving the conversation lands on its first message in the room, as after browsing there.
          threadReturn.current = data.pathComplete ? { room, messageId: path[0], request, shown: false } : null;
          openReplyPath(path);
          return;
        }
        if (!response.ok) throw Error("Could not open this message. Try again.");
        const page = await response.json();
        if (!current()) return;
        const rows: PublicChatMessage[] = page.messages ?? [];
        if (!rows.some((row) => row.id === messageId && !row.removed))
          throw Error("This message is no longer available.");
        skipRequest.current++;
        setSkippingLatest(false);
        historyWindow.current = page.range ?? null;
        openingAnchor.current = null;
        // Newer messages beyond this page count as unseen only once they arrive.
        awaySeq.current = rows.reduce((max, row) => Math.max(max, row.unread_seq ?? 0), 0);
        scrollOwner.dispatch({ type: "read" });
        jump();
        setHistoryPage({ hasMore: !!page.hasMore, hasNewer: !!page.hasNewer });
        setListError("");
        setMessages((existing) => reconcileRoomMessages(existing, rows));
        setReactions(page.reactions ?? []);
      } catch (e) {
        if (current()) setListError(e instanceof Error ? e.message : "Could not open this message.");
      }
    },
    [room, cancelPinJump, scrollOwner, openReplyPath, closeReplies, setListError, setMessages, setReactions],
  );
  useEffect(() => {
    const target = threadReturn.current;
    if (!target) return;
    if (target.room !== room || target.request !== messageJump.current) threadReturn.current = null;
    else if (replyTarget) target.shown = true;
    else if (target.shown) {
      threadReturn.current = null;
      void jumpToMessage(target.messageId);
    }
  }, [replyTarget, room, jumpToMessage]);
  // Card stacks: back on a card that was left part-way up its list, return to that message once
  // the room has opened (the same jump a search result or a message link makes).
  const resumeAt = useRef(pane?.resumeAt ?? null);
  useEffect(() => {
    const id = resumeAt.current;
    if (!id || loading || !openingReady || pane?.active === false || pane?.visible === false || inlineDm) return;
    resumeAt.current = null;
    void jumpToMessage(id);
  }, [loading, openingReady, pane?.active, pane?.visible, inlineDm, jumpToMessage]);
  useEffect(() => {
    if (pane) return;
    const reveal = () => {
      const id = window.location.hash.slice(1);
      if (loading || !id.startsWith("chat-message-") || scrolledMention.current === id) return;
      scrolledMention.current = id;
      void jumpToMessage(id.slice(13));
    };
    reveal();
    window.addEventListener("hashchange", reveal);
    return () => window.removeEventListener("hashchange", reveal);
  }, [loading, pane, jumpToMessage]);
  // A search result in this room: close search first, so the list is on screen when it moves.
  const [searchJump, setSearchJump] = useState<{ id: string; request: number } | null>(null);
  useEffect(() => {
    if (!searchJump || searchActive || loading) return;
    setSearchJump(null);
    void jumpToMessage(searchJump.id);
  }, [searchJump, searchActive, loading, jumpToMessage]);
  const openSearchResult = useCallback(
    (result: { id: string; room_slug: string }) => {
      if (result.room_slug === room) {
        setSearchOpen(false);
        setSearchJump((previous) => ({ id: result.id, request: (previous?.request ?? 0) + 1 }));
        return;
      }
      if (pane) return;
      // Another room: open it with the message link, which that room follows once it loads.
      onNavigate(result.room_slug as ChatRoom);
      const url = new URL(window.location.href);
      url.hash = `chat-message-${result.id}`;
      window.history.replaceState(window.history.state, "", url);
    },
    [room, pane, onNavigate],
  );

  const { theme, palette, themeReady } = useChatTheme(initialTheme);
  const juniper = showChatLayout(theme, !!pane, popout, stageOpen);
  const desktopJuniper = useDesktop(juniper ? theme : "");
  const [barHost, setBarHost] = useState<HTMLElement | null>(null);
  const [watchHost, setWatchHost] = useState<HTMLDivElement | null>(null);
  const [searchRequest, requestSearch] = useState<{ query: string; run?: boolean }>();
  const searchTaken = useCallback((taken: { query: string }) => {
    requestSearch((pending) => pending === taken ? undefined : pending);
  }, []);
  // The destination takes focus when Find closes the drawer. Only the phone keeps its
  // list behind Booker Bot. On a tablet the opener remains visible after the drawer closes.
  const findQuestion = useCallback((text: string, field: HTMLInputElement) => {
    if (mobileReplies && !phone) {
      navWasOpen.current = false;
      setMobileNavOpen(false);
      onAsk?.(text, navTrigger.current ?? field);
    } else onAsk?.(text, field);
  }, [mobileReplies, phone, setMobileNavOpen, onAsk, navTrigger]);
  const findSearch = useCallback((query: string) => {
    navWasOpen.current = false;
    requestSearch({ query, run: true });
    setRoomSelection((value) => value + 1);
    setDmTarget(null);
    setSearchOpen(true);
    setMobileNavOpen(false);
  }, [setRoomSelection, setDmTarget, setMobileNavOpen]);

  useEffect(() => {
    let cancelled = false;
    const stop = updates.watch(
      async () => {
        const response = await updates.read(`/api/chat?room=${room}`);
        const result = await response.json();
        if (!cancelled && response.ok && typeof result.isOpen === "boolean") setRoomStatus(result);
        // Pause/reopen is published to room channels, so the timed check can relax while live.
        // EVENT-STREAM step 3: once pause/reopen is numbered and the room is in step, a missed one
        // is caught up from the cursor, so the check only confirms every five minutes.
      },
      ["status"],
      false,
      10000,
      60000,
      "rooms",
      room,
      "state",
    );
    return () => {
      cancelled = true;
      stop();
    };
  }, [room, updates]);

  const admin = useRoomAdmin({ room, roomLabel, isAdmin, pane: !!pane, setRoomStatus });
  const { isOwner, adminOpen, setAdminOpen, adminAction } = admin;
  // SHELL-KEEP: the room left last stays mounted, hidden, for an instant switch back (PublicChat
  // below). Hiding it runs every effect's cleanup and showing it runs them again, as an unmount and
  // a mount would; what lives in state is reset here, so the room opens again as a fresh mount
  // does: at the newest message or the first unread one (after the server confirms the landing),
  // with panels and errors closed, and with reads and device saves waiting for the server's copy.
  // The draft and the reply drafts stay, as the room cache keeps them.
  // The opening is asked for again when the room shows (layout effects run before the opening's
  // effect): not on hiding, since a hidden list still gets the scroll its hiding causes.
  // Set when the room is hidden (below); never by React's development-only effect replay.
  const wasHidden = useRef(false);
  useLayoutEffect(() => {
    showingAgain.current = wasHidden.current;
    if (wasHidden.current) {
      wasHidden.current = false;
      // As on a mount: nothing (moving to the bottom included) settles the opening before it runs.
      openingSettled.current = "";
      openingPending.current = pane?.active !== false;
      // Its timing hooks run before the opening's effect; they see a new opening, as on a mount.
      openingCancelled.current = false;
      openingMoved.current = false;
      openingAnchor.current = null;
      // Hidden, it was marked not ready (so its timing hooks wait for this opening). With no unread
      // messages it shows at once at the newest message (the opening's effect decides the same);
      // with unread ones the list waits for the server's landing spot, as on a mount.
      if (messagesNow.current.length > 0 && activityNow.current.roomMessageCounts?.[room] === 0)
        setOpeningReady(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const page = mobilePage.current;
    const log = messagesRef.current;
    return () => {
      // Only when hidden (not on closing, nor on React's development-only effect replay).
      if (page?.style.display !== "none") return;
      wasHidden.current = true;
      if (log) delete log.dataset.placed;
      setOpeningReady(false);
      setFresh(false);
      // Shown again, it draws one screen of rows first and the rest right after, as a kept copy
      // does on a mount (only its newest page is ever shown again).
      if (!pane) setRowLimit(firstScreenRows());
      // Shown again with a message link (a search result from another room), it follows the link.
      scrolledMention.current = "";
      setSearchOpen(false);
      setSwitcherOpen(false);
      setSheet(null);
      setAdminOpen(false);
      setError("");
      setPinJumpError("");
      setListFailure(null);
      setConnectionIssue(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (bootstrap) {
      window.localStorage.removeItem(GUEST_TOKEN_KEY);
      if (!bootstrap.member) setNameDraft(window.localStorage.getItem(GUEST_NAME_KEY) ?? "");
      return;
    }
    let cancelled = false;
    async function identify() {
      try {
        const response = await fetch("/api/chat/member", { cache: "no-store" });
        if (!response.ok) throw new Error("Your chat identity could not load. Please refresh to try again.");
        const account = (await response.json()) as { signedIn: boolean; member: ChatMember | null };
        if (cancelled) return;
        if (!account.signedIn) {
          window.location.replace(loginHref);
          return;
        }
        const savedName = window.localStorage.getItem(GUEST_NAME_KEY) ?? "";
        if (account.member) {
          setMember(account.member);
          setGuestId(account.member.id);
          setDisplayName(account.member.display_name);
          setNameDraft(account.member.display_name);
          window.localStorage.removeItem(GUEST_TOKEN_KEY);
          setIdentityStatus("ready");
          return;
        }
        // Sign-in is required, so a name is all that's missing. Guest sessions no longer exist.
        setNameDraft(savedName);
        setIdentityStatus("name");
      } catch (e) {
        if (!cancelled)
          setIdentityError(e instanceof Error ? e.message : "Your chat identity could not load.");
      }
    }
    void identify();
    return () => {
      cancelled = true;
    };
  }, [room, loginHref, bootstrap]);

  useEffect(() => {
    if (serverSession) return;
    let previous: string | null | undefined = accountId;
    // #460: the Supabase library loads after the first screen (lib/supabase/lazyClient.ts).
    return withBrowserSupabase((supabase) => {
      const { data } = supabase.auth.onAuthStateChange((_event, session) => {
        const id = session?.user.id ?? null;
        if (previous !== undefined && previous !== id) {
          // Clear private state immediately before re-identifying this browser.
          clearSession();
          setMember(null);
          setDmTarget(null);
          setGuestId("");
          setIdentityStatus("checking");
          setMessages([]);
          setReactions([]);
          window.location.reload();
        }
        previous = id;
      });
      return () => data.subscription.unsubscribe();
    });
  }, [room, serverSession, accountId, setMessages, setReactions, clearSession, setDmTarget]);

  useRoomHistory({
    updates,
    room,
    inlineDm,
    loginHref,
    shortScoutRoom,
    scrollOwner,
    clearSession,
    setMessages,
    setReactions,
    messageVersion,
    knownMessageIds,
    openingAnchor,
    historyWindow,
    resumeLive,
    serverRendered,
    loadedRoom,
    setConnectionIssue,
    setLoading,
    setAccessDenied,
    setHistoryPage,
    onServerTruth: markFresh,
  });

  const { chatterCount, presenceReady, onlineMemberIds } = useRoomPresence({
    guestId,
    identityStatus,
    room,
    conversationId: pane?.conversationId,
  });

  useLayoutEffect(() => {
    const node = messagesRef.current;
    if (
      pane?.visible === false ||
      ((replyTarget || mobileNavOpen) && mobileReplies) ||
      searchOpen ||
      inlineDm ||
      !node ||
      loading ||
      identityStatus === "checking" ||
      (identityStatus === "name" && roomStatus?.isOpen !== false)
    ) {
      // Nobody looks after the list from here on: what was noted about it must not be used later.
      tail.current = null;
      return;
    }
    // The opening request is out; only a room already drawn at its newest message (DEVICE-STORE's
    // instant opening) keeps the bottom meanwhile.
    if (openingPending.current && !openingInstant.current) {
      tail.current = null;
      return;
    }
    // A background pane still holds the bottom; jumps wait until it is the active one.
    const settle = () => {
      if (pane?.active !== false || scrollOwner.following()) scrollOwner.layout(node);
    };
    // An open ••• menu holds the list still, so late reactions or images can't slide the
    // message (and its menu) out from under a tap; the list catches up when the menu closes.
    // Rows above still change height meanwhile, so keep the visible row where it is.
    const menuOpen = () => !!node.querySelector("details[open]");
    const stop = watchChatPaneLayout(node, () => {
      if (!menuOpen()) {
        // A turned phone: a reader who had the newest message in view keeps it (keepChatPaneTail).
        // Not while a jump (a pin, a search hit, the opening) waits for its row.
        if (!scrollOwner.jumping() && keepChatPaneTail(node, room, tail.current)) {
          scrollOwner.remember(node);
          // Brought to the very end: follow from here, as for a reader who scrolled there.
          if (chatPaneAtBottom(node) && !scrollOwner.following()) {
            awaySeq.current = Infinity;
            scrollOwner.dispatch({ type: "follow" });
          }
        }
        settle();
      } else if (pane?.active !== false) scrollOwner.hold(node);
      tail.current = chatPaneTail(node, room);
    });
    // UI-PHONE-NAV: a room opened from under the phone's list starts its slide off-screen, so the
    // watch above skips it and nothing calls it again once it is in (no size or visibility
    // change). If it has not landed yet, put it at its landing spot now, so it slides in there.
    // (A room already landed keeps the spot the reader left it at.)
    if (
      phone &&
      openingSettled.current !== openingScope.current &&
      !chatPaneVisible(node) &&
      chatPaneLaidOut(node)
    )
      settle();
    const toggled = (event: Event) => {
      if (event.target instanceof HTMLDetailsElement && !menuOpen()) settle();
    };
    node.addEventListener("toggle", toggled, true);
    return () => {
      stop();
      node.removeEventListener("toggle", toggled, true);
    };
  }, [
    scrollOwner,
    loading,
    identityStatus,
    roomStatus?.isOpen,
    searchOpen,
    replyTarget,
    mobileReplies,
    mobileNavOpen,
    phone,
    inlineDm,
    openingReady,
    skippingLatest,
    pane?.visible,
    pane?.active,
    pinRevealRequest,
    room,
  ]);

  // LIST-ANCHOR: only rows near the screen render; the list node remounts with the room's branch.
  const rowWindow = useRef<{ node: HTMLElement; stop: () => void } | null>(null);
  useEffect(() => {
    const node = messagesRef.current;
    if (rowWindow.current?.node === node) return;
    rowWindow.current?.stop();
    // #473: a room's window (at most ROOM_WINDOW_LIMIT rows, plus sends) renders whole.
    rowWindow.current = node ? { node, stop: watchChatRowWindow(node, "article", ROOM_WINDOW_LIMIT * 2) } : null;
  });
  // Showing or hiding every row's reactions, and the viewer's clock (day dividers, grouping),
  // change every row's height, far rows included: lay them all out again before they are seen.
  const reactionsActive = !inlineDm && (!mobileReplies || (!replyTarget && !mobileNavOpen));
  useLayoutEffect(() => {
    if (messagesRef.current) resetChatRowWindow(messagesRef.current);
  }, [reactionsActive, themeReady]);
  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      rowWindow.current?.stop();
      rowWindow.current = null;
    },
    [],
  );

  const roomPaused = roomStatus?.isOpen === false;
  const roomCaption = gainers
    ? "Gainers · Broadcast only"
    : recordings
      ? "Recordings · Admin posts only"
      : whatsNew
        ? "Rob Booker Chat updates · Admin posts only"
        : room === "sol-alerts"
        ? "Signals · Alerts only"
        : announcement
        ? "Announcements · Admin posts only"
        : room === "shortscout"
          ? "Short selling"
          : room === "social"
            ? "Movies, life & everything else"
            : room === "developers"
              ? "APIs, web pages, dashboards & apps"
              : room === "lb-review"
                ? "Each trading day's gainers, charted"
              : room === "runner-watch"
                ? "Risk checks on small-cap runners"
              : room === "club"
                ? "The #1 stock of the day · Read-only"
              : room === "webinars"
                ? "Live webinars for all members"
              : room === "public-webinar"
                ? "Public webinars · Chat opens while live"
              : room === "rockwell"
                ? "Rockwell Team webinars & chat"
              : room === "ic-chat"
                ? "IC Short Sellers open chat"
              : room === "ic-webinar"
                ? "IC Short Sellers webinars & chat"
              : room === "bsc-inner-circle"
                ? "Members-only Q&A, masterclasses & chat"
              : room === "ai-insights"
                ? "What the AI learned from SS · Replies only"
              : room === "admins"
                ? "Private to admins"
              : room === "mgmt"
                ? "Private to the management team"
              : "Trading & the markets";
  const pauseNotice = roomStatus?.notice || "Chat temporarily paused by Rob Booker.";
  const roomTitle =
    announcement || gainers
      ? roomLabel
      : room === "shortscout"
        ? "ShortScout"
        : room === "social"
          ? "Social"
          : room === "developers"
            ? "Developers"
            : room === "lb-review"
              ? "LB Review"
            : room === "runner-watch"
              ? "Runner Watch"
            : room === "club"
              ? "Booker Stock Club"
            : room === "webinars"
              ? "Webinars"
            : room === "public-webinar"
              ? "Public Webinar"
            : room === "rockwell"
              ? "Rockwell Webinar"
            : room === "ic-chat"
              ? "IC Short Sellers Chat"
            : room === "ic-webinar"
              ? "IC Short Sellers Webinar"
            : room === "bsc-inner-circle"
              ? "BSC Inner Circle"
            : room === "ai-insights"
              ? "AI Insights"
            : room === "admins"
              ? "Admins"
            : room === "mgmt"
              ? "Mgmt chat"
              : "Rob Booker Chat";
  const onlineRows = useMemo(() => desktopJuniper && theme === "rowan" && presenceReady
    ? { ids: onlineMemberIds, messages } : undefined, [desktopJuniper, theme, presenceReady, onlineMemberIds, messages]);
  const roomPresence = roomPaused ? "Paused" : presenceReady ? `${chatterCount} online` : "Connecting…";

  const feedback = useMemo(() => {
    if (error) return error;
    // Only /summary reports success here; a room message confirms itself by appearing.
    if (sendState === "success") return "Message sent.";
    // #367: nothing for short drafts; near 10,000 how much room is left, over it how much to cut.
    return messageLengthNotice(body).text;
  }, [body, error, sendState]);

  async function saveName(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (nameState === "loading") return;
    if (roomPaused) {
      setError(pauseNotice);
      return;
    }

    const nextName = nameDraft.normalize("NFKC").replace(/\s+/g, " ").trim();
    if (nextName.length < 2 || nextName.length > 28) {
      setError("Use a name between 2 and 28 characters.");
      setNameState("error");
      return;
    }

    // A pre-sign-in guest token, if this browser still has one, links that guest's old messages.
    const token = window.localStorage.getItem(GUEST_TOKEN_KEY);
    setNameState("loading");
    setError("");
    try {
      const response = await fetch("/api/chat/member", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayName: nextName, token }),
      });
      const result = await response.json();
      if (!response.ok || !result.member) throw new Error(result.error || "Your name could not be linked.");
      const linked = result.member as ChatMember;
      setMember(linked);
      setGuestId(linked.id);
      setDisplayName(linked.display_name);
      setNameDraft(linked.display_name);
      window.localStorage.removeItem(GUEST_TOKEN_KEY);
      window.localStorage.setItem(GUEST_NAME_KEY, linked.display_name);
      setNameState("success");
      setIdentityStatus("ready");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Your chat name was not saved.");
      setNameState("error");
    }
  }

  async function sendMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!guestId || sendState === "loading" || uploads.blocked) return;
    if (roomPaused) {
      setError(pauseNotice);
      return;
    }

    const nextBody = tidyTextStyles(body.trim());
    if (!nextBody && !uploads.ids.length) {
      setError("Write a message before sending it.");
      setSendState("error");
      return;
    }

    // #367: Enter can't send an over-long draft either; it stays in the box to shorten.
    if (isOverMessageLimit(nextBody)) {
      setError(messageLengthNotice(nextBody).text);
      setSendState("error");
      return;
    }

    if (!member) {
      setIdentityStatus("name");
      return;
    }

    const summary = parseSummaryCommand(nextBody, room);
    if (summary) {
      if (!canUseAi) {
        setError("Summaries aren't available on a webinar-only sign-in.");
        return;
      }
      if (uploads.files.length) {
        setError("Remove attachments before requesting a summary.");
        return;
      }
      if ("error" in summary) {
        setError(summary.error);
        return;
      }
      setSendState("loading");
      setError("");
      if (summaryRetry.current?.room !== summary.room)
        summaryRetry.current = { room: summary.room, id: crypto.randomUUID() };
      try {
        const response = await fetch("/api/chat/summary", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ room: summary.room, clientId: summaryRetry.current.id }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Summary unavailable.");
        summaryRetry.current = null;
        setBody("");
        setSendState("success");
        window.dispatchEvent(new Event("chat-summary-delivered"));
        timerRef.current = setTimeout(() => setSendState("default"), 1400);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Summary unavailable.");
        setSendState("error");
      }
      return;
    }

    if (!uploads.ids.length && (!navigator.onLine || outbox.queueFirst)) {
      // No connection (or older messages still waiting): queue it so it goes, in order, when back.
      const mobileSend = beginMobileSend(event.currentTarget.querySelector("textarea"), messagesRef.current);
      if (outbox.queue(nextBody, crypto.randomUUID())) {
        if (historyWindow.current) {
          sendReadHold.current = true;
          readIntentThrough.current = 0;
        }
        scrollOwner.dispatch({ type: "follow" });
        setBody("");
        setError("");
        mobileSend.confirmed();
        return;
      }
      mobileSend.cancel();
      if (outbox.queueFirst) {
        // Older messages are waiting and the device cannot hold another. It must not overtake
        // them, so it is not sent: "Not sent", with the text kept on the row.
        setMessages((current) => [
          ...current,
          {
            id: `pending-${crypto.randomUUID()}`,
            guest_id: guestId,
            member_id: member?.id ?? null,
            author_label: displayName,
            body: nextBody,
            created_at: new Date().toISOString(),
            pending: true,
            send_client_id: crypto.randomUUID(),
            send_error: "Too many messages are waiting to send. This one was not sent.",
            send_error_permanent: true,
          },
        ]);
        scrollOwner.dispatch({ type: "follow" });
        setBody("");
        setError("");
        return;
      }
    }

    const sendKey = JSON.stringify([room, nextBody, uploads.ids]);
    if (messageRetry.current?.key !== sendKey)
      messageRetry.current = { key: sendKey, id: crypto.randomUUID() };
    const clientId = messageRetry.current.id;
    const optimisticId = `pending-${crypto.randomUUID()}`;
    const optimistic: PublicChatMessage = {
      id: optimisticId,
      guest_id: guestId,
      member_id: member?.id ?? null,
      author_label: displayName,
      body: nextBody,
      created_at: new Date().toISOString(),
      pending: true,
      send_client_id: clientId,
    };
    if (!uploads.ids.length) chatTimingSendStart(clientId, event.timeStamp);
    const mobileSend = beginMobileSend(event.currentTarget.querySelector("textarea"), messagesRef.current);
    if (historyWindow.current) {
      sendReadHold.current = true;
      readIntentThrough.current = 0;
    }
    scrollOwner.dispatch({ type: "follow" });
    setMessages((current) => [...current, optimistic]);
    setBody("");

    setError("");
    setSendState("loading");
    const attachmentIds = uploads.ids;
    const failure = await deliverRoomMessage(optimistic, attachmentIds);
    if (!failure) {
      uploads.clear();
      messageRetry.current = null;
      mobileSend.confirmed();
      setSendState("default");
      return;
    }
    mobileSend.cancel();
    if (!attachmentIds.length) {
      // Text-only: keep it in place as "Not sent" so it doesn't look like it vanished.
      messageRetry.current = null;
      setSendState("default");
      return;
    }
    // With attachments the files stay in the composer, so the text goes back with them.
    setMessages((current) => current.filter((message) => message.id !== optimisticId));
    // The composer stays editable while sending, so never overwrite a newer draft.
    const newer = bodyRef.current.trim();
    if (newer) {
      setBody(`${nextBody}\n${bodyRef.current}`);
      setError(`${failure} Your unsent message was put back above your new text.`);
    } else {
      setBody(nextBody);
      setError(failure);
    }
    setSendState("error");
  }

  /** Posts a pending room message. Returns the failure reason, or null once it is sent. */
  async function deliverRoomMessage(
    pending: PublicChatMessage,
    attachmentIds: string[],
  ): Promise<string | null> {
    try {
      await waitForAttachments(attachmentIds);
      const result = await invokeGuest({
        room,
        action: "send",
        body: pending.body,
        attachmentIds,
        clientId: pending.send_client_id,
      });
      const sent = typeof result.message === "object" ? result.message : null;
      if (!sent?.id) throw new Error("That message was not sent.");
      setMessages((current) =>
        mergeRoomMessage(
          current.filter((message) => message.id !== pending.id),
          sent,
        ),
      );
      chatTimingSendShown(pending.send_client_id, sent.id, room);
      // The server took a send from this member: anything held as "signed out" may go again.
      outbox.resume();
      if (historyWindow.current) void refreshSentWindow();
      return null;
    } catch (caught) {
      const reason = caught instanceof Error ? caught.message : "That message was not sent.";
      const failure = classifySendFailure(caught);
      if (failure.kind === "delivered") {
        // The server already holds a message with this client id: the first send arrived. Show
        // what is there; there is nothing to send again.
        setMessages((current) => current.filter((message) => message.id !== pending.id));
        window.dispatchEvent(new Event("chat-room-refresh"));
        return null;
      }
      // Keep the text on the device (same clientId) whatever went wrong: waiting for a retry, held
      // until the member signs in again, or "Not sent" for a refusal. All three survive a reload.
      if (
        !attachmentIds.length &&
        pending.send_client_id &&
        outbox.park(pending.body, pending.send_client_id, pending.created_at, failure)
      ) {
        setMessages((current) => current.filter((message) => message.id !== pending.id));
        return reason;
      }
      if (!attachmentIds.length)
        setMessages((current) =>
          current.map((message) =>
            message.id === pending.id
              ? {
                  ...message,
                  // Refused for good: "Not sent" with the reason and Delete ("Try again" when signed out).
                  ...(failure.kind === "permanent"
                    ? { send_error: failure.reason, send_error_permanent: true }
                    : failure.kind === "auth"
                      ? { send_error: failure.reason, send_error_auth: true }
                      : { send_error: reason }),
                }
              : message,
          ),
        );
      return reason;
    }
  }
  retrySendRef.current = (message) => {
    if (!message.pending || !message.send_client_id) return;
    if (isOutboxRow(message.id)) {
      // Queued messages retry together, oldest first ("Retry now" on a waiting row comes here too).
      outbox.retry();
      return;
    }
    if (!message.send_error) return;
    if (roomPaused) {
      setError(pauseNotice);
      return;
    }
    setMessages((current) =>
      current.map((row) => (row.id === message.id ? { ...row, send_error: undefined, send_error_permanent: undefined, send_error_auth: undefined } : row)),
    );
    // The same clientId makes a retry idempotent: it can never post twice.
    void deliverRoomMessage(message, []);
  };

  const yourAiShown = pageShown && isBotPage(chatPage?.id);
  // Opened from the conversation list, it takes the place of an open search.
  useEffect(() => {
    if (yourAiShown) setSearchOpen(false);
  }, [yourAiShown]);
  const yourAiName = useDirectAi(yourAiShown ? accountId : null, chatPage?.id)?.name ?? "Your Bot";
  const pageTitle = yourAiShown ? yourAiName : pageShown ? (shownPage?.name ?? shownSuggestion?.name ?? (chatPage?.id === FAQ_CHAT_PAGE ? "FAQ" : chatPage?.id === GROK_BOT_GUIDE_PAGE ? "Grok Bot guide" : chatPage?.id === "security-checks" ? "Security checks" : chatPage?.id === "rockwell-journal" ? "Rockwell Journal" : isResearchPage(chatPage?.id) ? (reportOnPage(chatPage!.id)?.title ?? "Research") : chatPage?.id === GAINERS_TABLE_PAGE ? "Gainers Table" : chatPage?.id === NEWS_FEED_PAGE ? "News Feed" : chatPage?.id === READER_PAGE ? "Reader" : chatPage?.id === TRADING_DESK_PAGE ? "Trading Desk" : chatPage?.id === TASKS_PAGE ? "Tasks" : chatPage?.id === LIVE_CHART_PAGE ? "Live Chart" : chatPage?.id === BALLOONS_PAGE ? "Gainer Balloons" : chatPage?.id === SUPERSTAR_PAGE ? "Superstar Shorts" : chatPage?.id === CROSSWORD_PAGE ? "Crossword" : isClubAppId(chatPage?.id) ? (CHAT_APPS.find((app) => app.id === chatPage?.id)?.label ?? "Page") : chatPage?.id === NEW_CHAT_PAGE ? (canManagePages ? "Add a page" : "Suggest a page") : chatPage?.id === WAITING_CHAT_PAGES ? "Waiting for approval" : "Page")) : null;
  // #438: "Pop out" opens what is on screen (this room, the open DM, or the open page) in a window
  // of its own, so several chats can be popped out at once.
  const popoutPage = !pageShown || !chatPage
    ? null
    : shownPage
      ? shownPage.slug
      : isBotPage(chatPage.id) || chatPage.id === GROK_BOT_GUIDE_PAGE || chatPage.id === FAQ_CHAT_PAGE || chatPage.id === GAINERS_TABLE_PAGE || chatPage.id === NEWS_FEED_PAGE || chatPage.id === READER_PAGE || chatPage.id === TRADING_DESK_PAGE || chatPage.id === TASKS_PAGE || chatPage.id === LIVE_CHART_PAGE || chatPage.id === BALLOONS_PAGE || chatPage.id === SUPERSTAR_PAGE || chatPage.id === CROSSWORD_PAGE || isClubAppId(chatPage.id) || chatPage.id === "rockwell-journal" || chatPage.id === "security-checks" || isResearchPage(chatPage.id)
        ? chatPage.id
        : null;
  const popoutTarget = useMemo<ChatPopoutTarget>(
    () =>
      dmView !== null && dmConversationId
        ? { kind: "dm", room, conversationId: dmConversationId }
        : popoutPage
          ? { kind: "page", room, page: popoutPage }
          : { kind: "room", room },
    [dmView, dmConversationId, popoutPage, room],
  );
  // #438/#611: title the browser tab for the open room, DM, or page in both the main window and
  // pop-outs. Skip inside panes (Quad/Dual/Six, chat-only, host panel, studio), hidden kept room
  // views (also paused by <Activity mode="hidden">), and self-titled pages like Booker Tube in the
  // main window (which owns document.title itself).
  const selfTitledPage = !popout && pageShown && shownPage?.kind === "video-picks";
  const tabName =
    !pane && !viewHidden && !selfTitledPage
      ? inlineDm
        ? (dmView ?? "Direct message")
        : (pageTitle ?? roomLabel)
      : null;
  useEffect(() => {
    if (!tabName) return;
    const wanted = chatPopoutTitle(tabName);
    const apply = () => {
      // #669: the tab's count in front of the title is ChatTabCount's; compare the page's own title.
      if (tabBaseTitle(document.title) !== wanted) document.title = wanted;
    };
    apply();
    // The app's page metadata can put its own title back (a history update re-renders the head).
    const watch = new MutationObserver(apply);
    watch.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => watch.disconnect();
  }, [tabName]);
  const openPopout = useCallback(() => {
    setPopoutState("loading");
    const opened = openChatPopout(popoutTarget);
    if (!opened) {
      setError("Your browser blocked the chat window. Allow popups and try again.");
      setPopoutState("error");
      return;
    }
    setPopoutState("success");
    timerRef.current = setTimeout(() => setPopoutState("default"), 1400);
  }, [popoutTarget]);

  useEffect(() => {
    if (!helperActionsRef || pane || viewHidden) return;
    const actions: RoomHelperActions = {
      openSearch: () => {
        setRoomSelection((value) => value + 1);
        setDmTarget(null);
        setMobileNavOpen(false);
        setSearchOpen(true);
      },
      closeSearch: () => setSearchOpen(false),
      openQuickSwitcher: () => setSwitcherOpen(true),
      openDmSettings: () => openDmSettings(),
      openPopout: () => {
        if (popout) return "already_popout";
        const opened = openChatPopout(popoutTarget);
        if (!opened) {
          setError("Your browser blocked the chat window. Allow popups and try again.");
          return "blocked";
        }
        return "opened";
      },
      jumpToLatest: () => jumpToLatest(),
    };
    helperActionsRef.current = actions;
    return () => {
      if (helperActionsRef.current === actions) helperActionsRef.current = null;
    };
  }, [
    helperActionsRef,
    pane,
    viewHidden,
    popout,
    popoutTarget,
    setRoomSelection,
    setDmTarget,
    setMobileNavOpen,
    openDmSettings,
    jumpToLatest,
  ]);

  const webinarCalendarPage = useMemo(
    () => chatPages?.find((p) => p.kind === "webinar-calendar") ?? null,
    [chatPages],
  );
  const openWebinarCalendar = useCallback(() => {
    if (!webinarCalendarPage) return;
    if (!pageShown || chatPage?.id !== webinarCalendarPage.id) saveSnapshot();
    setSearchOpen(false);
    openChatPage(webinarCalendarPage.id);
  }, [webinarCalendarPage, pageShown, chatPage, saveSnapshot, setSearchOpen, openChatPage]);
  const openRoomFromPage = useCallback(
    (slug: ChatRoom) => {
      setRoomSelection((value) => value + 1);
      setDmTarget(null);
      setSearchOpen(false);
      setMobileNavOpen(false);
      if (slug === room) return;
      saveSnapshot();
      onNavigate(slug);
    },
    [room, saveSnapshot, onNavigate, setRoomSelection, setDmTarget, setSearchOpen, setMobileNavOpen],
  );

  return (
    <main
      ref={mobilePage}
      className={`${styles.page} ${fontVariableClass}`}
      // #370: the room's open reaction bar is placed here, outside the conversation column.
      data-reaction-bar-layer
      data-pane={!!pane}
      data-popout={popout}
      // #510: the stage follows the member's theme and colours like the rest of the chat (its
      // stylesheets map their colours onto these theme tokens); only the video's surround stays dark.
      data-theme={theme}
      data-palette={palette}
      data-stage={stageOpen || undefined}
      data-room={shortScoutRoom ? "shortscout" : room}
      data-tour-ready={(!viewHidden && identityStatus === "ready" && !loading && !roomDenied && !replyTarget &&
        !inlineDm && !searchOpen && !pageShown && !stageWanted && (!stageVideoHere || stage.answered)) || undefined}
      data-chat-view={viewId}
      data-device-ready={deviceReady || undefined}
      // #666 (for the browser tests, nothing reads it in the product): the bell's unread counts are in
      // on this page. An answer on the network is not that: the page drops a counts answer that a
      // "read" it sent meanwhile has made stale, and asks again.
      data-unread-known={roomUnreadCount !== undefined || undefined}
    >
      <div
        className={styles.shell}
        data-reply-open={!!replyTarget && !inlineDm}
        data-nav-open={mobileNavOpen}
        data-dm-open={inlineDm}
        data-phone={phone || undefined}
        // Before the first check a phone already shows the list for plain /chat (no flash).
        data-phone-start={phoneStart ? "list" : undefined}
      >
        {juniper && <header data-dm={inlineDm} className={topHost(theme)} ref={setBarHost} inert={infoOpen} />}
        {stageOpen && stagePhone && (
          <StagePhone
            room={room}
            roomLabel={roomLabel}
            admin={stageAdmin}
            stageState={stage.state}
            onStageRefresh={stage.refresh}
            onExit={leaveStage}
            messages={messages}
            memberId={member?.id}
            roomUnread={activity.data.roomMessageCounts?.[room] ?? 0}
            onLatest={jumpToLatest}
          />
        )}
        {stageOpen && !stagePhone && (
          <StageMode
            room={room}
            roomLabel={roomLabel}
            accountId={accountId}
            presenceReady={presenceReady}
            chatterCount={chatterCount}
            admin={stageAdmin}
            studioHost={studioHost && isStageRoom(room) && allowedRooms.includes(room)}
            video={stageVideoHere}
            stageState={stage.state}
            gainers={allowedRooms.includes("gainers")}
            hostOnScreen={stage.onScreen}
            onStageRefresh={stage.refresh}
            onExit={leaveStage}
          />
        )}
        {switcherOpen && !pane && (
          <RoomQuickSwitcher
            allowedRooms={allowedRooms}
            showGoalGrid={!!accountId && !!member && goalGrid}
            roomCounts={roomBadges}
            onClose={() => setSwitcherOpen(false)}
            onSelectRoom={(slug) => {
              setRoomSelection((value) => value + 1);
              setDmTarget(null);
              setSearchOpen(false);
              setMobileNavOpen(false);
              if (slug === room) return;
              saveSnapshot();
              onNavigate(slug);
            }}
            onSelectDm={(id) => {
              setSearchOpen(false);
              setMobileNavOpen(false);
              window.dispatchEvent(new CustomEvent("chat-open-dm", { detail: id }));
            }}
          />
        )}
        {!pane && (
          <RoomNavGuard
            navRef={navRef}
            room={room}
            allowedRooms={allowedRooms}
            popout={popout}
            inert={infoOpen || (mobileReplies && (!mobileNavOpen || (!!replyTarget && !inlineDm)))}
            setDmSidebarHost={setDmSidebarHost}
            onClose={() => setMobileNavOpen(false)}
            overlayOpen={mobileReplies && mobileNavOpen && !phone}
          >
          <RoomNav
            linden={theme === "linden"}
            juniper={juniper}
            layout={juniper ? chatLayoutOf(theme) : null}
            onlineRows={onlineRows}
            watchHost={watchHost}
            liveHere={stage.state === "live" || stage.studio}
            phoneWatch={stagePhone && stageVideoHere ? (stage.state === "live" ? goLive : stage.studio ? watchStudio : undefined) : undefined}
            navRef={navRef}
            room={room}
            roomCaption={roomCaption}
            roomPaused={roomPaused}
            roomDenied={roomDenied}
            gainers={gainers}
            announcement={announcement}
            popout={popout}
            member={member}
            allowedRooms={allowedRooms}
            isAdmin={isAdmin}
            stageVideo={stageVideo}
            studioHost={studioHost}
            studioMemberRooms={studioMemberRooms}
            goLiveSchedule={goLiveSchedule}
            initialPins={initialPins}
            canLinkShortScout={canLinkShortScout}
            hasShortScoutSignIn={hasShortScoutSignIn}
            roomCounts={roomBadges}
            presenceReady={presenceReady}
            chatterCount={chatterCount}
            mobileReplies={mobileReplies}
            mobileNavOpen={mobileNavOpen}
            replyOpen={!!replyTarget}
            inlineDm={inlineDm}
            searchOpen={searchActive}
            pages={chatPages}
            canManagePages={canManagePages}
            pageSuggestions={pageSuggestions}
            waitingPageCount={waitingPages.length}
            showFaq={showFaq}
            showGainersPages={showGainersPages}
            showResearch={!pane && !!member && allowedRooms.includes("club")}
            showJournal={showJournal}
            showSecurityChecks={showSecurityChecks}
            apps={pane || !accountId || !member ? undefined : apps}
            showInnerCircleUpgrade={!pane && !!accountId && !!member && innerCircleUpgrade}
            showGoalGrid={!pane && !!accountId && !!member && goalGrid}
            showDevelopersLink={!pane && !!accountId && !!member && developerAccess}
            canUseDms={canUseDms}
            openPageId={pageShown ? chatPage!.id : null}
            onOpenPage={openChatPage}
            navigationBusy={sendState === "loading" || !!adminAction}
            saveSnapshot={saveSnapshot}
            onNavigate={onNavigate}
            onFindSearch={findSearch}
            onAsk={onAsk ? findQuestion : undefined}
            findDms={findDms}
            focusFindDestination={focusFindDestination}
            setSearchOpen={setSearchOpen}
            setMobileNavOpen={setMobileNavOpen}
            setRoomSelection={setRoomSelection}
            setDmTarget={setDmTarget}
            setDmSidebarHost={setDmSidebarHost}
            phone={phone}
            phoneStart={phoneStart}
            setListBarHost={setListBarHost}
            sheetOpen={infoOpen}
          />
          </RoomNavGuard>
        )}
        {!pane && <ChatColumnHandle side="left" replyOpen={!!replyTarget && !inlineDm} />}
        <section
          data-news-conversation={!pane || undefined}
          ref={chatRef}
          className={styles.chat}
          inert={infoOpen || (mobileReplies && ((!!replyTarget && !inlineDm) || mobileNavOpen))}
          aria-label={gainers ? "Gainers alerts" : shortScoutRoom ? "SHORTSCOUT Chat" : "Rob Booker Chat"}
        >
          {!pane && (
            <ChatHeaderGuard room={room} onShowRooms={phone ? phoneBack : mobileReplies ? () => setMobileNavOpen(true) : undefined}>
            <ChatHeader
              juniper={juniper ? {
                theme, jump: () => setSwitcherOpen(true), host: desktopJuniper ? barHost : null, caption: roomCaption, online: onlineMemberIds, messages,
                search: (query) => {
                  requestSearch({ query });
                  setRoomSelection((value) => value + 1);
                  setDmTarget(null);
                  setSearchOpen(true);
                  setMobileNavOpen(false);
                },
              } : undefined}
              inlineDm={inlineDm}
              navTrigger={navTrigger}
              room={room}
              roomLabel={roomLabel}
              dmView={dmView}
              gainers={gainers}
              announcement={announcement}
              shortScoutRoom={shortScoutRoom}
              roomPaused={roomPaused}
              presenceReady={presenceReady}
              chatterCount={chatterCount}
              popout={popout}
              popoutState={popoutState}
              openPopout={openPopout}
              loading={loading}
              openingReady={openingReady}
              skippingLatest={skippingLatest}
              jumpToLatest={jumpToLatest}
              latestShown={latestShown}
              searchOpen={searchActive}
              pageTitle={pageTitle}
              openPageId={pageShown ? chatPage!.id : null}
              mobileNavOpen={mobileNavOpen}
              member={member}
              accountId={accountId}
              displayName={displayName}
              identityStatus={identityStatus}
              featureChannel={featureChannel}
              activityData={activity.data}
              activityError={activity.error}
              readActivity={activity.read}
              canAccessSuperstar={!pane && !!accountId && !!member && !!apps?.includes("superstar")}
              isOwner={isOwner}
              // #509: no preview on a phone (starting a broadcast is done on a computer).
              onGoLive={stageAdmin && !stagePhone ? goLive : undefined}
              // #505: a computer's button is a link that opens the stage in a tab of its own (a
              // pop-out has it too). #509: a phone's opens the viewing room in place instead.
              watchLive={
                !stagePhone && (stageLiveBadge(stageVideo && !pane, stage.state) || (stageVideo && !pane && stage.studio))
                  ? room
                  : undefined
              }
              onWatchLive={
                stagePhone
                  ? stageLiveBadge(stageVideoHere, stage.state)
                    ? goLive
                    : stageVideoHere && stage.studio
                      ? watchStudio
                      : undefined
                  : undefined
              }
              // #542: admins only, in the room's own page (not inside a pop-out window).
              chatOnly={isAdmin && !popout}
              adminOpen={adminOpen}
              setAdminOpen={setAdminOpen}
              hasSeparateShortScoutProfile={hasSeparateShortScoutProfile}
              shortScoutProfilesMerged={shortScoutProfilesMerged}
              canLinkShortScout={canLinkShortScout}
              serverSession={serverSession}
              loginHref={loginHref}
              saveSnapshot={saveSnapshot}
              onNavigate={onNavigate}
              setRoomSelection={setRoomSelection}
              setDmTarget={setDmTarget}
              setSearchOpen={setSearchOpen}
              setMobileNavOpen={setMobileNavOpen}
              setIdentityStatus={setIdentityStatus}
              setError={setError}
              setNameState={setNameState}
              phone={phone}
              phoneBack={phoneBack}
              infoOpen={sheet === "info"}
              openInfo={openInfo}
              openDmSettings={openDmSettings}
              infoTrigger={infoTrigger}
              listBarHost={listBarHost}
              onOpenWebinarCalendar={webinarCalendarPage ? openWebinarCalendar : undefined}
              webinarCalendarHref={
                webinarCalendarPage ? `/chat?page=${encodeURIComponent(webinarCalendarPage.slug)}` : undefined
              }
              helpOpen={helpOpen}
              onToggleHelp={onToggleHelp}
              clubJournal={allowedRooms.includes("club")}
            />
            </ChatHeaderGuard>
          )}
          {juniper && phone && <div ref={setWatchHost} />}
          {phone && (
            // Swipe in from the left edge to go back to the list (UI-PHONE-NAV).
            <div
              ref={phoneEdgeRef}
              className={styles.phoneEdge}
              aria-hidden="true"
              onPointerDown={swipeStart}
              onPointerMove={swipeMove}
              onPointerUp={swipeEnd}
              onPointerCancel={swipeEnd}
            />
          )}
          {offline && (
            <p className={styles.offlineBar} role="status" data-chat-offline>
              You’re offline. Messages you send now will go when you’re back.
            </p>
          )}
          {/* Background reads have kept failing for a while and it is not this device's connection. */}
          {serviceTrouble && !offline && (
            <p className={styles.offlineBar} role="status" data-chat-trouble>
              {CHAT_TROUBLE_NOTICE}
            </p>
          )}

          {isOwner && adminOpen && !inlineDm ? (
            <AdminPanel room={room} roomLabel={roomLabel} roomPaused={roomPaused} admin={admin} />
          ) : null}

          <div ref={setDmConversationHost} className={styles.dmConversationHost} hidden={!inlineDm} />
          <div className={styles.searchPane} hidden={!searchActive || pageShown || inlineDm}>
            {(searchVisited || (searchActive && !inlineDm)) && (
              <PanelErrorBoundary name="Search">
              <ChatSearch
                request={searchRequest}
                onRequestTaken={searchTaken}
                key={JSON.stringify([accountId, member?.id, room, allowedRooms, canUseAi])}
                room={room}
                allowedRooms={allowedRooms}
                canUseSemanticSearch={canUseAi}
                onOpen={openSearchResult}
                canOpen={(slug) => slug === room || (!pane && allowedRooms.includes(slug as ChatRoom))}
              />
              </PanelErrorBoundary>
            )}
          </div>
          {pageShown && (
            <div className={styles.searchPane}>
              {chatPage!.id === FAQ_CHAT_PAGE ? (
                <PanelErrorBoundary key="faq" name="FAQ page"><ChatFaqPage /></PanelErrorBoundary>
              ) : chatPage!.id === GAINERS_TABLE_PAGE ? (
                <PanelErrorBoundary key="gainers-table" name="Gainers Table page"><ChatGainersTable layout={chatLayoutOf(theme)} /></PanelErrorBoundary>
              ) : chatPage!.id === NEWS_FEED_PAGE ? (
                <PanelErrorBoundary key="news-feed" name="News Feed page"><ChatNewsFeed /></PanelErrorBoundary>
              ) : chatPage!.id === READER_PAGE ? (
                <PanelErrorBoundary key="reader" name="Reader page"><ReaderLibrary /></PanelErrorBoundary>
              ) : chatPage!.id === TRADING_DESK_PAGE ? (
                <PanelErrorBoundary key="trading-desk" name="Trading Desk" {...DESK_FALLBACK}><TradingDesk /></PanelErrorBoundary>
              ) : chatPage!.id === TASKS_PAGE ? (
                <PanelErrorBoundary key="tasks" name="Tasks page"><AppSiteFrame app="tasks" /></PanelErrorBoundary>
              ) : chatPage!.id === LIVE_CHART_PAGE ? (
                <PanelErrorBoundary key="live-chart" name="Live Chart page"><LiveChart /></PanelErrorBoundary>
              ) : chatPage!.id === BALLOONS_PAGE ? (
                <PanelErrorBoundary key="balloons" name="Gainer Balloons page"><GainerBalloons /></PanelErrorBoundary>
              ) : chatPage!.id === SUPERSTAR_PAGE ? (
                <PanelErrorBoundary key="superstar" name="Superstar Shorts page"><SuperstarShorts /></PanelErrorBoundary>
              ) : chatPage!.id === CROSSWORD_PAGE ? (
                <PanelErrorBoundary key="crossword" name="Crossword page"><CrosswordApp /></PanelErrorBoundary>
              ) : isBotPage(chatPage!.id) ? (
                accountId && member && <PanelErrorBoundary key="your-ai" name="Your Bot chat"><DirectAiChat key={accountId + chatPage!.id} page={chatPage!.id} accountId={accountId} member={member} visible={!(phone && mobileNavOpen)} /></PanelErrorBoundary>
              ) : chatPage!.id === GROK_BOT_GUIDE_PAGE ? (
                <PanelErrorBoundary key="grok-bot" name="Grok Bot guide"><GrokBotGuide /></PanelErrorBoundary>
              ) : isClubAppId(chatPage!.id) ? (
                <PanelErrorBoundary key={chatPage!.id} name="Club app page" detail={chatPage!.id}><ClubAppPage key={chatPage!.id} app={chatPage!.id} /></PanelErrorBoundary>
              ) : chatPage!.id === "rockwell-journal" ? (
                <PanelErrorBoundary key={chatPage!.id} name="Rockwell Journal" detail={chatPage!.id}><RockwellJournal /></PanelErrorBoundary>
              ) : chatPage!.id === "security-checks" ? (
                <PanelErrorBoundary key={chatPage!.id} name="Security checks" detail={chatPage!.id}><SecurityChecks /></PanelErrorBoundary>
              ) : isResearchPage(chatPage!.id) ? (
                <PanelErrorBoundary key={chatPage!.id} name="Research page" detail={chatPage!.id}><Research key={chatPage!.id} page={chatPage!.id} admin={isAdmin} openPage={openChatPage} /></PanelErrorBoundary>
              ) : (
                <PanelErrorBoundary key={`page:${chatPage!.id}`} name="Chat page" detail={chatPage!.id}>
                <ChatPageView
                  key={chatPage!.id}
                  page={shownPage}
                  creating={chatPage!.id === NEW_CHAT_PAGE}
                  canManage={canManagePages}
                  suggestion={shownSuggestion}
                  waiting={chatPage!.id === WAITING_CHAT_PAGES && canManagePages ? waitingPages : null}
                  onPagesChanged={reloadChatPages}
                  onOpenPage={openChatPage}
                  onOpenRoom={openRoomFromPage}
                />
                </PanelErrorBoundary>
              )}
            </div>
          )}
          {!pane?.conversationId && (
            // #356: an open reaction bar sits here, outside the swipeable rows of the list.
            <div className={styles.roomPane} hidden={searchOpen || inlineDm} data-reaction-bar-host>
              {roomDenied ? (
                <div className={styles.loading} role="status">
                  Access to this room could not be verified. Your draft is saved. Choose another room or try
                  again shortly.
                </div>
              ) : identityStatus === "checking" ? (
                <div className={styles.loading}>
                  {identityError || "Opening the room…"}
                  {identityError ? (
                    <button
                      type="button"
                      className={styles.textButton}
                      onClick={() => window.location.reload()}
                    >
                      Refresh
                    </button>
                  ) : null}
                </div>
              ) : identityStatus === "name" && !roomPaused ? (
                <NameGate
                  onSubmit={saveName}
                  nameDraft={nameDraft}
                  setNameDraft={setNameDraft}
                  nameState={nameState}
                  setNameState={setNameState}
                  error={error}
                  setError={setError}
                />
              ) : (
                <>
                  {whatsNew && !!member && <ChatSuggestImprovement />}
                  {/* A phone shows pinned messages in the room's info sheet. */}
                  {!phone && (
                    <RoomMessagePins
                      key={JSON.stringify([accountId, member?.id, room])}
                      collapsible={!!pane}
                      pins={roomPins.pins}
                      controls={pinControls}
                      onOpen={(pin, trigger) => void openPinnedMessage(pin, trigger)}
                      error={roomPins.error || pinJumpError}
                    />
                  )}
                  <div
                    data-tour="conversation"
                    ref={messagesRef}
                    onWheel={(event) => {
                      cancelOpening();
                      scrollIntent.current = chatPaneWheelIntent(event.currentTarget, scrollIntent.current, event.deltaY);
                    }}
                    onTouchStart={(event) => {
                      if (chatScrollPointer(event.target, true)) {
                        cancelOpening();
                        scrollIntent.current = chatPaneScrollIntent(event.currentTarget, "touch");
                      }
                    }}
                    onPointerDown={(event) => {
                      if (chatScrollPointer(event.target))
                        scrollIntent.current = chatPaneScrollIntent(event.currentTarget, "pointer");
                    }}
                    onKeyDown={(event) => {
                      if (chatScrollKey(event.key, event.target)) {
                        cancelOpening();
                        scrollIntent.current = chatPaneScrollIntent(event.currentTarget);
                      }
                    }}
                    onScroll={(event) => {
                      const node = event.currentTarget;
                      if (searchOpen || pane?.visible === false || !chatPaneVisible(node)) return;
                      scrollOwner.remember(node);
                      tail.current = chatPaneTail(node, room, tail.current);
                      const next = chatPaneFollowingScroll(
                        node,
                        scrollOwner.following(),
                        scrollIntent.current,
                      );
                      if (scrollOwner.following() !== next.following) {
                        awaySeq.current = next.following ? Infinity : maxSeq;
                        scrollOwner.dispatch({ type: next.following ? "follow" : "read" });
                      }
                      // Not while a spot to return to is still waiting, or the opening would overwrite it.
                      if (!resumeAt.current) pane?.onReadingSpot?.(scrollOwner.readingSpot());
                      farFromBottom.current =
                        node.scrollHeight - node.scrollTop - node.clientHeight > node.clientHeight * 1.5;
                      scrollIntent.current = next.intent;
                      if (next.direction) {
                        readIntent(event.target);
                        resumeLive.current = next.direction === "down" && next.following;
                        if (resumeLive.current && historyWindow.current) updates.invalidate("history");
                        const autoload = historyAutoload(node, next.direction, {
                          ...historyPage,
                          busy: paging || loading || Date.now() < autoloadPause.current,
                        });
                        if (autoload) void pageHistory(autoload);
                      }
                      // Re-render only when an input of the read marker changes, not on every scroll frame.
                      const signature = `${scrollOwner.following()}:${chatPaneAtBottom(node)}:${farFromBottom.current}:${openingCancelled.current}:${openingMoved.current}`;
                      if (scrollSignature.current !== signature) {
                        scrollSignature.current = signature;
                        setRoomScrollVersion((value) => value + 1);
                      }
                    }}
                    className={styles.messages}
                    data-landing={spot}
                    suppressHydrationWarning={!!spot}
                    data-positioning={(!openingReady && !!member && identityStatus === "ready") || undefined}
                    role="log"
                    // #375: the open photo viewer steps through this room's loaded photos.
                    data-photo-set="room"
                    aria-label={`${roomLabel} messages`}
                    aria-busy={loading || paging || skippingLatest}
                  >
                    {roomPaused ? (
                      <div className={styles.pauseBanner} role="status">
                        <strong>CHAT PAUSED · HISTORY IS READ ONLY</strong>
                        <span>
                          {gainers
                            ? "Gainers alerts appear here automatically. This channel is read-only."
                            : club
                              ? "The #1 stock of the day posts here automatically. This channel is read-only."
                            : recordings
                              ? "Only admins can post recordings. You can react, but replies are disabled."
                              : whatsNew
                                ? "Updates appear here as they go live. You can react; only admins can post."
                                : readOnlyAnnouncement
                                ? "Only admins can post in this announcement channel. New announcements appear in your notification bell."
                                : pauseNotice}
                        </span>
                      </div>
                    ) : null}
                    {!loading && historyPage.hasMore && (
                      <button
                        type="button"
                        className={styles.historyButton}
                        disabled={paging}
                        onClick={() => void pageHistory("before")}
                      >
                        {paging ? "Loading…" : "Earlier messages"}
                      </button>
                    )}
                    <PanelErrorBoundary name="Message list" label="The messages" offerReload resetKey={room}>
                    <RoomMessageList
                      juniper={!!chatLayoutOf(theme)}
                      loading={loading}
                      messages={outboxMessages}
                      limit={rowLimit}
                      windowed={!!historyWindow.current}
                      searchOpen={searchActive}
                      onToggleSearch={toggleSearch}
                      room={room}
                      roomLabel={roomLabel}
                      gainers={gainers}
                      recordings={recordings}
                      announcement={announcement}
                      earlyLayout={!!spot}
                      themeReady={themeReady}
                      unreadStart={unreadStart}
                      loadedAt={loadedAt.current}
                      pinControls={pinControls}
                      member={member}
                      guestId={guestId}
                      isAdmin={isAdmin}
                      roomPaused={roomPaused}
                      readOnlyAnnouncement={readOnlyAnnouncement}
                      replyCounts={replyCounts}
                      replyThreads={replyThreads}
                      replyTarget={replyTarget}
                      reactionsActive={reactionsActive}
                      mentionNames={mentionNames}
                      onPrivateMessage={openPrivateMessage}
                      onReply={openMessageReplies}
                      onEdited={editMessage}
                      onDeleted={deleteMessage}
                      onRetrySend={retrySend}
                      onDiscardSend={discardSend}
                    />
                    </PanelErrorBoundary>
                    {historyPage.hasNewer && (
                      <button
                        type="button"
                        className={styles.historyButton}
                        disabled={paging}
                        onClick={() => void pageHistory("after")}
                      >
                        {paging ? "Loading…" : "Newer messages"}
                      </button>
                    )}
                  </div>
                  {spot && <script dangerouslySetInnerHTML={{ __html: CHAT_EARLY_LANDING_SCRIPT }} />}
                  {(() => {
                    if (loading || !openingReady || searchOpen || inlineDm) return null;
                    const node = messagesRef.current;
                    const jump = jumpToLatestState({
                      messages,
                      awaySeq: awaySeq.current,
                      memberId: member?.id,
                      following: scrollOwner.following(),
                      // Read only when it decides anything (not following the newest page):
                      // reading it lays the list out in the middle of a render.
                      atBottom:
                        !node || historyPage.hasNewer || scrollOwner.following() || chatPaneAtBottom(node),
                      farFromBottom: farFromBottom.current,
                      hasNewer: historyPage.hasNewer,
                    });
                    return jump ? (
                      <div className={styles.jumpDock}>
                        <button
                          type="button"
                          className={styles.jumpPill}
                          disabled={skippingLatest}
                          onClick={jumpToLatest}
                        >
                          {jump.label} <span aria-hidden="true">↓</span>
                        </button>
                      </div>
                    ) : null;
                  })()}
                  {sentWindowRetry && (
                    <button type="button" onClick={() => void refreshSentWindow(true)}>
                      Show sent message
                    </button>
                  )}
                  {listError && (
                    <p className={styles.feedback} data-chat-list-error data-error="true" role="status">
                      {listError}
                    </p>
                  )}
                  {connectionError && !(serviceTrouble && !offline) && (
                    <p className={styles.feedback} data-chat-connection data-error="true" role="status">
                      {connectionError}
                    </p>
                  )}
                  {identityStatus === "ready" && !roomPaused && !readOnlyAnnouncement && !repliesOnly ? (
                    <RoomComposer
                      onSubmit={sendMessage}
                      uploads={uploads}
                      composerRef={composerRef}
                      body={body}
                      setBody={setBody}
                      hasDraft={hasDraft}
                      sendState={sendState}
                      setSendState={setSendState}
                      error={error}
                      setError={setError}
                      feedback={feedback}
                      messages={messages}
                      member={member}
                      displayName={displayName}
                      room={room}
                      roomLabel={roomLabel}
                      pane={!!pane}
                      recordings={recordings}
                      announcement={announcement}
                      canAttach={canAttach && !clubChatLive}
                      canUseSummaries={canUseAi && !clubChatLive}
                      canCreatePolls={canCreatePolls && !clubChatLive}
                    />
                  ) : !gainers ? (
                    <div className={styles.readOnlyFooter}>
                      <strong>
                        {repliesOnly && !roomPaused
                          ? "Replies only"
                          : (room === "short-selling-news" || room === "options-alerts" || room === "sol-alerts" || publicWebinar) && !roomPaused
                            ? "Read-only"
                            : readOnlyAnnouncement && !roomPaused && !club
                              ? "Admin posts only"
                              : "Read-only"}
                      </strong>
                      <span>
                        {repliesOnly && !roomPaused
                          ? "The AI posts here each trading day at 8:30 PM New York time. Tap Reply under a post to ask it a question; it answers in the thread."
                          : club && !roomPaused
                          ? "The #1 stock of the day posts here from 6:45 AM Central, with updates every 15 minutes until 8:45 AM Central if it changes. Admins post club announcements here too. You can react, and chat opens here while a webinar is live."
                          : publicWebinar && !roomPaused
                            ? "Chat opens here while a webinar is live."
                          : room === "short-selling-news" && !roomPaused
                            ? "You can react to posts. Replies are off. New posts appear in your notification bell."
                          : (room === "options-alerts" || room === "sol-alerts") && !roomPaused
                            ? "You can react to alerts. Replies are off. New alerts appear in your notification bell."
                          : recordings && !roomPaused
                          ? "You can react to recordings. Only admins can post. Replies are disabled."
                          : whatsNew && !roomPaused
                            ? "You can react to updates. Only admins can post. Replies are off."
                            : readOnlyAnnouncement && !roomPaused
                            ? "You can react to announcements. Only admins can post. New announcements appear in your notification bell."
                            : pauseNotice}
                      </span>
                    </div>
                  ) : null}
                  {club && isAdmin && !pane && <StockClubAdmin />}
                </>
              )}
            </div>
          )}
        </section>
        {!pane && infoOpen && (
          <PhoneInfoSheet
            phone={phone}
            dm={sheet === "dm-settings" ? "settings" : inlineDm}
            title={
              sheet === "dm-settings"
                ? "DM settings"
                : inlineDm
                  ? (dmView ?? "Direct message")
                  : pageShown && chatPage?.id === GAINERS_TABLE_PAGE
                    ? (pageTitle ?? roomTitle)
                    : roomTitle
            }
            subtitle={
              sheet === "dm-settings"
                ? "Sounds and message requests for all your DMs"
                : inlineDm
                  ? "Direct message"
                  : pageShown && chatPage?.id === GAINERS_TABLE_PAGE
                    ? "Page"
                    : `${roomCaption} · ${roomPresence}`
            }
            member={member}
            room={room}
            roomLabel={roomLabel}
            openPageId={pageShown ? chatPage!.id : null}
            pins={roomPins.pins}
            pinControls={pinControls}
            pinError={roomPins.error || pinJumpError}
            onlineIds={onlineMemberIds}
            presenceReady={presenceReady}
            isOwner={isOwner}
            isAdmin={isAdmin}
            adminOpen={adminOpen}
            setAdminOpen={setAdminOpen}
            onClose={closeInfo}
            onOpenPin={(pin) => {
              // The info button takes focus back, so the pinned message can take it from there.
              if (infoTrigger.current) void openPinnedMessage(pin, infoTrigger.current);
            }}
            onSelectMember={(target) => setDmTarget(target)}
            onSearch={() => {
              setRoomSelection((value) => value + 1);
              setDmTarget(null);
              setSearchOpen(true);
            }}
            onLatest={jumpToLatest}
            latestShown={latestShown}
            setDmSettingsHost={setDmSettingsHost}
            setDmGlobalHost={setDmGlobalHost}
          />
        )}
        {!pane && !roomDenied && !noReplies && replyTarget && !inlineDm && (
          <ChatColumnHandle side="right" replyOpen />
        )}
        {!roomDenied && !noReplies && replyTarget && !inlineDm && (
          <PanelErrorBoundary
            key={`${member?.id ?? "anonymous"}:${room}:${replyTarget}`}
            name="Reply panel"
            detail={replyTarget}
            className={styles.replyPanel}
            onDismiss={closeReplies}
          >
          <ChatReplyPanel
            openingUnread={unreadThread?.parentId === replyTarget ? unreadThread : undefined}
            onUnreadVisible={(through) => {
              visibleReplyReadThrough.current = through;
              openingMoved.current = true;
              settleOpening();
              setRoomScrollVersion((v) => v + 1);
            }}
            pinJump={pinReplyJump?.messageId === replyTarget ? pinReplyJump : undefined}
            focusReply={threadJump?.parentId === replyTarget ? threadJump.messageId : undefined}
            pinControls={pinControls}
            notificationActive={
              pane?.visible !== false && pane?.active !== false && !searchOpen && !mobileNavOpen
            }
            isolated={!!pane}
            key={`${member?.id ?? "anonymous"}:${room}:${replyTarget}${threadJump?.parentId === replyTarget ? `:${threadJump.request}` : ""}`}
            messageId={replyTarget}
            memberId={member?.id}
            selfMember={member ?? undefined}
            room={room}
            paused={roomPaused}
            readOnly={readOnlyAnnouncement}
            canAttach={canAttach && !clubChatLive}
            canCreatePolls={canCreatePolls && !clubChatLive}
            isAdmin={isAdmin}
            depth={replyDepth}
            onBack={backReplies}
            onOpen={openReplies}
            draft={
              replyDrafts.current[`${member?.id ?? "anonymous"}:${room}:${replyTarget}`] ??
              (replyDrafts.current[`${member?.id ?? "anonymous"}:${room}:${replyTarget}`] = {
                body: "",
                scroll: 0,
              })
            }
            onClose={closeReplies}
            onSent={(message) => setMessages((current) => mergeRoomMessage(current, message))}
          />
          </PanelErrorBoundary>
        )}
      </div>
    </main>
  );
}

const RoomView = memo(PublicChatContent);

export default function PublicChat(props: PublicChatProps) {
  const sharedUpdates = useChatUpdates();
  const sharedIdentity = useChatIdentity();
  const navigationOwner = useId();
  const dmSkipLatest = useRef<(() => void) | null>(null);
  const [cache] = useState(() => new ChatRoomCache(props.accountId ?? ""));
  const [selection, setSelection] = useState<RoomSelection>({
    room: props.room,
    snapshot: null,
    initial: true,
    id: 0,
  });
  // SHELL-KEEP: the room left last stays mounted (hidden) for an instant switch back.
  const [kept, setKept] = useState<KeptRoom | null>(null);
  const selectionId = useRef(0);
  const keptNow = useRef(kept);
  keptNow.current = kept;
  const selectionNow = useRef(selection);
  selectionNow.current = selection;
  const [storedMember, setStoredMember] = useState(props.bootstrap?.member ?? null);
  const member =
    sharedIdentity &&
    sharedIdentity.accountId === props.accountId &&
    sharedIdentity.member &&
    sharedIdentity.member.id === storedMember?.id
      ? newerChatMember(storedMember, sharedIdentity.member)
      : storedMember;
  const setMember = useCallback(
    (next: ChatMember | null) => {
      setStoredMember((previous) => (next ? newerChatMember(previous, next) : null));
      if (next) cache.renameMember(next);
    },
    [cache],
  );
  // #407: the dialogs and notices below sit outside the room's page, so they take the theme here.
  const tourAccount = !props.pane && !props.popout && props.tourMember && member ? props.accountId ?? null : null;
  const { theme, palette, setTheme, tourAuto } = useChatTheme(props.initialTheme, props.accountId, !!tourAccount);
  const helperEnabled = !props.pane && !props.popout && !!props.helperOn;
  const helperActionsRef = useRef<RoomHelperActions | null>(null);
  const helperTriggerRef = useRef<HTMLElement | null>(null);
  const [findDms, setFindDms] = useState<FindDms>();
  const lastFindDms = useRef<FindDms | undefined>(undefined);
  const updateDmList = useCallback((rows: Parameters<typeof publishDmList>[0]) => {
    publishDmList(rows);
    // The switcher needs unread updates. Find only shows names, in inbox order.
    const previous = lastFindDms.current;
    const before = previous?.owner === member?.id ? previous?.rows ?? EMPTY_FIND_DMS : EMPTY_FIND_DMS;
    if (before.length === rows.length && rows.every((row, i) => row.id === before[i].id && row.name === before[i].name)) return;
    const next = { owner: member?.id, rows };
    lastFindDms.current = next;
    setFindDms(next);
  }, [member?.id]);
  const [question, setQuestion] = useState<{ id: number; text: string }>();
  const questionTaken = useCallback((id: number) => {
    setQuestion((pending) => pending?.id === id ? undefined : pending);
  }, []);
  const nextQuestion = useRef(0);
  const [helperOpen, setHelperOpen] = useState(false);
  // The helper's code is loaded and mounted only after its first open, so it never takes part in the
  // page's first render.
  const [helperMounted, setHelperMounted] = useState(false);
  const askFromFind = useCallback((text: string, trigger: HTMLElement) => {
    helperTriggerRef.current = trigger;
    setQuestion({ id: ++nextQuestion.current, text });
    setHelperMounted(true);
    setHelperOpen(true);
  }, []);
  const toggleHelp = useCallback((trigger: HTMLButtonElement) => {
    helperTriggerRef.current = trigger;
    setHelperMounted(true);
    setQuestion(undefined);
    setHelperOpen((open) => !open);
  }, []);
  const closeHelp = useCallback(() => {
    setQuestion(undefined);
    setHelperOpen(false);
  }, []);
  // #493: with Dual view on, opening a folding phone (room for two chats again) goes back to Dual
  // view, unless a message is still sending or a file is waiting. Only the single chat page does this.
  const singlePage = !props.pane && !props.popout;
  useEffect(() => {
    if (!singlePage) return;
    const media = matchMedia(DUAL_VIEW_MEDIA);
    const opened = () => {
      if (!media.matches || !dualViewChosen() || window.location.pathname !== "/chat") return;
      if (!window.dispatchEvent(new Event("chat-before-refresh", { cancelable: true }))) return;
      window.location.assign("/chat/dual");
    };
    media.addEventListener("change", opened);
    return () => media.removeEventListener("change", opened);
  }, [singlePage]);
  const [dmView, setDmView] = useState<string | null>(props.pane?.conversationId ? "Direct messages" : null),
    [dmTarget, setDmTarget] = useState<{ id: string; name: string } | null>(null),
    [dmConversationId, setDmConversationId] = useState<string | null>(null),
    // #477: the open DM's newest message is on screen (the header grays out Latest).
    [dmAtLatest, setDmAtLatest] = useState(false);
  // BUG-DM-OPEN-READS-ROOM: a /chat?dm= link (what a DM push notification opens) shows the DM only
  // once the inbox list has loaded. Until the link resolves the room underneath is not what the
  // member is looking at, so it is not marked read.
  const [dmLink, setDmLink] = useState(
    () =>
      !props.pane && typeof window !== "undefined" && new URL(window.location.href).searchParams.has("dm"),
  );
  useEffect(() => {
    if (dmView !== null) setDmLink(false);
  }, [dmView]);
  const onLinkedConversation = useCallback((opened: boolean) => {
    if (!opened) setDmLink(false);
  }, []);
  const [roomSelection, setRoomSelection] = useState(0),
    [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [dmSidebarHost, setDmSidebarSlot] = useState<HTMLDivElement | null>(null),
    [dmConversationHost, setDmConversationHost] = useState<HTMLDivElement | null>(null),
    [dmSettingsHost, setDmSettingsHost] = useState<HTMLDivElement | null>(null),
    [dmGlobalHost, setDmGlobalHost] = useState<HTMLDivElement | null>(null);
  // UI-PHONE-NAV: on a phone the room list (the mobile navigation) is the home screen and
  // mobileNavOpen means "showing the list". History entries say which screen they show.
  const tour = useTour(tourAccount, tourAuto, mobileNavOpen, setMobileNavOpen);
  const touring = !!tour.session?.opened;
  const [phone, setPhone] = useState(false);
  const phoneRef = useRef(false);
  // Plain /chat opens on the list; after the first check the page is in a conversation.
  const initialPhoneList = useRef(props.phoneList === true);
  useEffect(() => {
    initialPhoneList.current = false;
    if (!props.pane && props.accountId) {
      noteFeature(window.matchMedia(CHAT_PHONE_QUERY).matches ? "device:phone" : "device:desktop");
      if (props.popout) noteFeature("popout");
    }
  }, [props.pane, props.accountId, props.popout]);
  useLayoutEffect(() => {
    if (props.pane || props.popout) return;
    const media = window.matchMedia(CHAT_PHONE_QUERY);
    let first = true;
    const update = () => {
      phoneRef.current = media.matches;
      setPhone(media.matches);
      if (!media.matches || !first) return;
      first = false;
      // The first time this page is a phone: put the list under the conversation, so back
      // from a deep link or notification returns to it. A reload keeps the entries it has.
      if (!chatPhoneScreen(window.history.state)) {
        const deepLink = !initialPhoneList.current || chatPhoneDeepLink(window.location.href);
        window.history.replaceState(withChatPhoneScreen(window.history.state, "list"), "");
        if (deepLink) window.history.pushState(withChatPhoneScreen(window.history.state, "conversation"), "");
      }
      setMobileNavOpen(chatPhoneScreen(window.history.state) !== "conversation");
    };
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [props.pane, props.popout]);
  useEffect(() => {
    if (props.pane || props.popout) return;
    const restore = () => {
      // Hash-only entries carry no state; they stay on the screen that is showing.
      const screen = chatPhoneScreen(window.history.state);
      if (phoneRef.current && screen) setMobileNavOpen(screen === "list");
    };
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, [props.pane, props.popout]);
  // Opening a conversation from the list adds one history entry, so back returns to the list.
  // The entry carries the room's own URL (/chat?room=…), as on a computer.
  useEffect(() => {
    if (touring || !phone || mobileNavOpen || chatPhoneScreen(window.history.state) === "conversation") return;
    const open = selection.room;
    const here = new URL(window.location.href).searchParams;
    // #441: a page's link keeps its own address on the conversation entry.
    const roomUrl = here.get("room") === open || here.has("page") ? undefined : `/chat?room=${open}`;
    window.history.pushState(withChatPhoneScreen(window.history.state, "conversation"), "", roomUrl);
  }, [phone, mobileNavOpen, selection.room, touring]);
  const phoneBack = useCallback(() => {
    if (chatPhoneScreen(window.history.state) === "conversation") window.history.back();
    else setMobileNavOpen(true);
  }, []);
  // #660: the Unread DMs button of a multi-card view with no Direct messages card opens this page
  // at /chat#dms. Once the member (and so the DM list) is here, do what this page's own Unread DMs
  // button does (ChatHeader showDms): a phone shows its list, a compact window opens its
  // navigation, and the DM list comes into view. The mark is taken off, so it happens once.
  const showDmsOnArrival = !props.pane && !props.popout && !!member && props.canUseDms !== false;
  useEffect(() => {
    if (!showDmsOnArrival || window.location.hash !== CHAT_SHOW_DMS_HASH) return;
    // Two frames on: the page's first screen has settled by then (a room that has just appeared
    // closes the compact navigation once, which would undo this if it ran at once).
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        if (window.location.hash !== CHAT_SHOW_DMS_HASH) return;
        const url = new URL(window.location.href);
        url.hash = "";
        window.history.replaceState(window.history.state, "", url);
        if (phoneRef.current) phoneBack();
        else if (window.matchMedia(COMPACT_LAYOUT).matches) setMobileNavOpen(true);
        // The list is brought into view once the navigation has opened and taken focus (its focus
        // would otherwise pull the view back to the top).
        frame = requestAnimationFrame(() => {
          frame = requestAnimationFrame(() => window.dispatchEvent(new Event(CHAT_SHOW_DMS_EVENT)));
        });
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [showDmsOnArrival, phoneBack]);
  const navTrigger = useRef<HTMLButtonElement>(null);
  const focusFindDestination = useRef(false);
  const room = selection.room;
  const [currentRooms, setCurrentRooms] = useState(props.allowedRooms);
  // DEVICE-STORE: this member's recent rooms and DMs kept on the device (lib/chatDeviceStore.ts).
  // Read once in idle time after the page starts; a switch to a room held here draws at once.
  const deviceOwner = props.pane ? "" : chatDeviceOwner(props.accountId, member?.id);
  const deviceRooms = useRef(new Map<ChatRoom, DeviceRoom>());
  const [deviceContents, setDeviceContents] = useState<DeviceContents | null>(null);
  const roomsNow = useRef(currentRooms);
  roomsNow.current = currentRooms;
  // LB-PAGES (#321): Pages are for signed-in members of any tier (the people in Social), not guests.
  const pagesAllowed = !props.pane && !!props.accountId && !!currentRooms?.includes("social");
  const {
    pages: chatPages,
    canManage: canManagePages,
    suggestions: pageSuggestions,
    waiting: waitingPages,
    reload: reloadChatPages,
  } = useChatPages(pagesAllowed, member?.id, props.initialPages);
  // #332: the FAQ row doesn't depend on the Pages read.
  const showFaq = pagesAllowed && !!member;
  // #384: the Gainers Table and News Feed follow the Gainers room, so a club member (Gainers without
  // Social) has them too. For everyone who had them before, this is the same answer as showFaq.
  const showGainersPages = !props.pane && !!props.accountId && !!member && !!currentRooms?.includes("gainers");
  const [chatPage, setChatPage] = useState<OpenChatPage | null>(null);
  const roomSelectionNow = useRef(roomSelection);
  roomSelectionNow.current = roomSelection;
  const chatPageNow = useRef(chatPage);
  chatPageNow.current = chatPage;
  const roomNow = useRef(room);
  roomNow.current = room;
  const chatPagesNow = useRef(chatPages);
  chatPagesNow.current = chatPages;
  const canManagePagesNow = useRef(canManagePages);
  canManagePagesNow.current = canManagePages;
  const mobileNavOpenNow = useRef(mobileNavOpen);
  mobileNavOpenNow.current = mobileNavOpen;
  /** Shows a page without touching the address (a page link, or Back/Forward, already has it). */
  // An app's page opens only for a member the server gave the app to (the Reader also for any
  // member with pages, as its link does). Every way in comes through showChatPage: a link, the
  // sidebar, a pin and Back/Forward, so a ?page=<app> put into the history opens nothing either.
  const yourAiAllowed = !props.pane && !!member && !!props.showYourAi;
  // Research: whoever has the Booker Stock Club room. Its route asks the same rule on the server.
  const researchAllowed = !props.pane && !!member && !!currentRooms?.includes("club");
  const journalAllowed = !props.pane && !!member && (props.isAdmin || !!currentRooms?.includes("rockwell"));
  const securityAllowed = !props.pane && !!member && !!props.securityChecksAllowed;
  const appPageAllowed = (id: string) => id === "security-checks" ? securityAllowed : id === "rockwell-journal" ? !!journalAllowed : isResearchPage(id) ? researchAllowed : isBotPage(id) || id === GROK_BOT_GUIDE_PAGE ? yourAiAllowed : !isChatAppId(id) || (!props.pane && !!member && !!props.apps?.includes(id)) || (id === READER_PAGE && showFaq);
  const appPageAllowedNow = useRef(appPageAllowed);
  appPageAllowedNow.current = appPageAllowed;
  const showChatPage = useCallback((id: string) => {
    if (!appPageAllowedNow.current(id)) return;
    const at = roomSelectionNow.current + 1;
    roomSelectionNow.current = at;
    setRoomSelection(at);
    setDmTarget(null);
    setChatPage({ id, at });
    setMobileNavOpen(false);
  }, []);
  // #441: opening a page puts its own link in the address bar (/chat?page=<name>, the name its
  // pop-out and sidebar link use), so a refresh or a copied link opens the same page, and Back
  // returns to the room it was opened from. History entries work as navigate()'s do for rooms.
  // Pop-outs and panes keep their address.
  const openChatPage = useCallback(
    (id: string) => {
      const name =
        props.pane || props.popout ? null : chatPageName(id, chatPagesNow.current, CHAT_PAGE_NAMES);
      if (name && new URL(window.location.href).searchParams.get("page") !== name) {
        const href = chatPagePath(name);
        if (phoneRef.current) {
          // Phone: one conversation entry above the list, as for a room, so back returns to the list.
          const state = withChatPhoneScreen({ ...window.history.state, chatReply: undefined }, "conversation");
          if (mobileNavOpenNow.current || chatPhoneScreen(window.history.state) !== "conversation")
            window.history.pushState(state, "", href);
          else window.history.replaceState(state, "", href);
        } else window.history.pushState({ ...window.history.state, chatReply: undefined }, "", href);
      }
      showChatPage(id);
    },
    [props.pane, props.popout, showChatPage],
  );
  const openYourAi = useCallback((page: string) => openChatPage(page), [openChatPage]);
  // A /chat?page=<name> link (a page row opened in a new tab) opens that page once it is known.
  const pageLink = useRef(
    !props.pane && typeof window !== "undefined"
      ? (chatPageParam(new URL(window.location.href).searchParams) ??
        // #411: a link to one FAQ question opens the FAQ even without ?page=faq.
        (window.location.hash.startsWith("#faq-") ? FAQ_CHAT_PAGE : null))
      : null,
  );
  useEffect(() => {
    const wanted = pageLink.current;
    if (wanted === "security-checks" && securityAllowed) {
      pageLink.current = null;
      showChatPage(wanted);
      return;
    }
    if (wanted === FAQ_CHAT_PAGE && showFaq) {
      pageLink.current = null;
      showChatPage(FAQ_CHAT_PAGE);
      return;
    }
    // #385: the Reader's link opens for anyone with the Reader app (#406), and for any other chat
    // member too: the library itself then says the Reader isn't part of their membership.
    if (wanted === READER_PAGE && (showFaq || (!props.pane && !!member && !!props.apps?.includes("reader")))) {
      pageLink.current = null;
      showChatPage(READER_PAGE);
      return;
    }
    // #468: the Trading Desk's link opens only for the account the server gave it to (the owner).
    // Anyone else's link is treated like an unknown page: nothing opens, and its route says 404.
    if (wanted === TRADING_DESK_PAGE && !props.pane && !!member && !!props.apps?.includes("trading-desk")) {
      pageLink.current = null;
      showChatPage(TRADING_DESK_PAGE);
      return;
    }
    // Tasks: its link opens only for the account the server gave it to; for anyone else nothing opens.
    if (wanted === TASKS_PAGE && !props.pane && !!member && !!props.apps?.includes("tasks")) {
      pageLink.current = null;
      showChatPage(TASKS_PAGE);
      return;
    }
    // Live Chart: its link opens only for the account the server gave it to; for anyone else nothing opens.
    if (wanted === LIVE_CHART_PAGE && !props.pane && !!member && !!props.apps?.includes("live-chart")) {
      pageLink.current = null;
      showChatPage(LIVE_CHART_PAGE);
      return;
    }
    // #528: Gainer Balloons' link opens for the members the server gave it to (the Gainers room).
    if (wanted === BALLOONS_PAGE && !props.pane && !!member && !!props.apps?.includes("balloons")) {
      pageLink.current = null;
      showChatPage(BALLOONS_PAGE);
      return;
    }
    // Superstar Shorts: opens only for admins the server gave the app to.
    if (wanted === SUPERSTAR_PAGE && !props.pane && !!member && !!props.apps?.includes("superstar")) {
      pageLink.current = null;
      showChatPage(SUPERSTAR_PAGE);
      return;
    }
    // The private chat with the member's own bot, and the guide to connecting one: only for an
    // account that may use Your Bot.
    if (wanted && (isBotPage(wanted) || wanted === GROK_BOT_GUIDE_PAGE) && yourAiAllowed) {
      pageLink.current = null;
      showChatPage(wanted);
      return;
    }
    // Research: opens once this member's name and rooms are known, and only with the club room among them.
    if ((wanted === "rockwell-journal" || isResearchPage(wanted)) && member && currentRooms) {
      pageLink.current = null;
      if (wanted === "rockwell-journal" ? journalAllowed : researchAllowed) showChatPage(wanted);
      return;
    }
    // Weekly Crossword: opens for members the server gave the app to.
    if (wanted === CROSSWORD_PAGE && !props.pane && !!member && !!props.apps?.includes("crossword")) {
      pageLink.current = null;
      showChatPage(CROSSWORD_PAGE);
      return;
    }
    // Booker Stock Club apps: open for the members the server gave them to (the club room's rule).
    const clubApp = CLUB_APP_PAGES.find((id) => id === wanted);
    if (clubApp && !props.pane && !!member && !!props.apps?.includes(clubApp)) {
      pageLink.current = null;
      showChatPage(clubApp);
      return;
    }
    if ((wanted === GAINERS_TABLE_PAGE || wanted === NEWS_FEED_PAGE) && showGainersPages && currentRooms) {
      pageLink.current = null;
      if (currentRooms.includes("gainers")) showChatPage(wanted);
      return;
    }
    if (!wanted || !chatPages) return;
    pageLink.current = null;
    const found = wanted === NEW_CHAT_PAGE ? NEW_CHAT_PAGE : wanted === WAITING_CHAT_PAGES && canManagePages ? WAITING_CHAT_PAGES : chatPages.find((page) => page.slug === wanted)?.id;
    if (found) showChatPage(found);
  }, [chatPages, canManagePages, showChatPage, showFaq, showGainersPages, currentRooms, props.pane, props.apps, member, yourAiAllowed, researchAllowed, journalAllowed, securityAllowed]);
  // #441: when something else closes the page (a DM, a search result), the address drops ?page= and
  // names the room again, so a refresh doesn't bring back a page that is no longer on screen.
  useEffect(() => {
    if (props.pane || props.popout || pageLink.current) return;
    // Only a page that was open and is now covered: a page link still opening leaves its address.
    if (!chatPage || chatPage.at === roomSelection) return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has("page")) return;
    url.searchParams.delete("page");
    url.searchParams.set("room", room);
    window.history.replaceState(window.history.state, "", url);
  }, [chatPage, roomSelection, room, props.pane, props.popout]);
  const roomsUpdated = useCallback(
    (rooms: ChatRoom[]) =>
      setCurrentRooms((previous) => (previous?.join() === rooms.join() ? previous : rooms)),
    [],
  );
  const revoked = useRef(false);
  useEffect(() => {
    const store = deviceOwner ? chatDeviceStore() : null;
    if (!store) return;
    let live = true;
    const start = () => {
      const rooms = roomsNow.current;
      void store.load(deviceOwner, rooms).then((contents) => {
        if (!live || revoked.current) return;
        if (rooms) store.retainRooms(deviceOwner, rooms);
        deviceRooms.current = contents.rooms;
        setDeviceContents(contents);
      });
    };
    const handle =
      "requestIdleCallback" in window
        ? window.requestIdleCallback(start, { timeout: 1000 })
        : setTimeout(start, 200);
    return () => {
      live = false;
      if ("cancelIdleCallback" in window) window.cancelIdleCallback(handle as number);
      clearTimeout(handle as ReturnType<typeof setTimeout>);
      deviceRooms.current = new Map();
      setDeviceContents(null);
    };
  }, [deviceOwner]);
  useEffect(() => {
    if (!deviceOwner || !currentRooms) return;
    chatDeviceStore()?.retainRooms(deviceOwner, currentRooms);
    for (const slug of deviceRooms.current.keys())
      if (!currentRooms.includes(slug)) deviceRooms.current.delete(slug);
  }, [deviceOwner, currentRooms]);
  /** Server-fresh newest messages of a room (null: the member can no longer read it). */
  const persistRoom = useCallback(
    (slug: ChatRoom, owner: string, data: DeviceRoom | null, urgent = false) => {
      if (revoked.current || !deviceOwner || owner !== deviceOwner) return;
      const store = chatDeviceStore();
      if (!data) {
        deviceRooms.current.delete(slug);
        store?.dropRoom(deviceOwner, slug);
        return;
      }
      const stored = deviceRoomData(data);
      if (stored.messages.length) deviceRooms.current.set(slug, stored);
      else deviceRooms.current.delete(slug);
      store?.putRoom(deviceOwner, slug, data, urgent);
    },
    [deviceOwner],
  );
  const save = useCallback(
    (snapshot: RoomSnapshot) => {
      if (!revoked.current) cache.set(snapshot.bootstrap.room, snapshot);
    },
    [cache],
  );
  const clearSession = useCallback(() => {
    revoked.current = true;
    cache.clear();
    deviceRooms.current = new Map();
    setDeviceContents(null);
    keptNow.current = null;
    setKept(null);
    void clearChatDeviceStore();
    try {
      clearChatDrafts(window.sessionStorage);
    } catch {}
    setMember(null);
    setDmTarget(null);
    setDmView(null);
  }, [cache, setMember]);
  const deviceSnapshot = useCallback(
    (next: ChatRoom): RoomSnapshot | null => {
      const stored = deviceOwner && !revoked.current ? deviceRooms.current.get(next) : undefined;
      if (!stored || !props.accountId || (roomsNow.current && !roomsNow.current.includes(next))) return null;
      return {
        bootstrap: {
          accountId: props.accountId,
          room: next,
          member: null,
          roomState: stored.roomState,
          messages: stored.messages,
          reactions: stored.reactions,
          counts: stored.counts,
          featureChannel: stored.featureChannel,
        },
        draft: "",
        scroll: 0,
        pinned: true,
      };
    },
    [deviceOwner, props.accountId],
  );
  const select = useCallback(
    (next: ChatRoom, closeNavigation = true) => {
      const leaving = selectionNow.current;
      const snapshot = cache.get(next);
      const previous = keptNow.current;
      if (leaving.room === next) {
        // Same room: the same mounted view (as before, when the view was keyed by room).
        setSelection({ ...leaving, snapshot: snapshot ?? deviceSnapshot(next), initial: false });
      } else {
        // Back to the room left last: show its kept view again (no new mount) while its kept copy
        // is the room's newest messages, recent, and the room is still allowed.
        const reuse =
          previous?.selection.room === next &&
          !revoked.current &&
          !!snapshot?.bootstrap.messages.length &&
          performance.now() - previous.at < KEPT_ROOM_MS &&
          (!roomsNow.current || roomsNow.current.includes(next));
        setSelection(
          reuse
            ? previous.selection
            : {
                room: next,
                snapshot: snapshot ?? deviceSnapshot(next),
                initial: false,
                id: ++selectionId.current,
              },
        );
        // The page's first room view is never kept: it hydrates the server's HTML, which it must do
        // outside an <Activity> (React hydrates those later, after the page's data has changed).
        const keep =
          !props.pane && !revoked.current && leaving.id !== 0
            ? { selection: leaving, at: performance.now() }
            : null;
        keptNow.current = keep;
        setKept(keep);
      }
      setRoomSelection((v) => v + 1);
      setDmTarget(null);
      setDmView(null);
      setDmLink(false);
      if (closeNavigation) setMobileNavOpen(false);
    },
    [cache, deviceSnapshot, props.pane],
  );
  useEffect(() => {
    if (props.pane) return;
    const restore = () => {
      // Back to a phone's list keeps the last conversation mounted underneath (draft, scroll).
      if (phoneRef.current && chatPhoneScreen(window.history.state) === "list") return;
      const params = new URL(window.location.href).searchParams;
      // #441: an entry with ?page=<name> shows that page; one without closes the page on screen.
      // A link to one FAQ question (#faq-<id>, #411) names the FAQ even without ?page=faq.
      const wanted = props.popout
        ? null
        : (chatPageParam(params) ?? (window.location.hash.startsWith("#faq-") ? FAQ_CHAT_PAGE : null));
      const pageId = wanted
        ? chatPageId(
            wanted === WAITING_CHAT_PAGES && !canManagePagesNow.current ? "" : wanted,
            chatPagesNow.current,
            CHAT_PAGE_NAMES,
          )
        : null;
      if (pageId && appPageAllowedNow.current(pageId)) {
        const open = chatPageNow.current;
        if (open?.id !== pageId || open.at !== roomSelectionNow.current) showChatPage(pageId);
        return;
      }
      const next = parseChatRoom(params.get("room"));
      // On a phone the entry's own screen (list or conversation) decides what shows.
      if (next && currentRooms?.includes(next) && next !== room) select(next, !phoneRef.current);
      else if (!props.popout && chatPageNow.current) setChatPage(null);
    };
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, [room, currentRooms, select, showChatPage, props.pane, props.popout]);
  const previousRoom = useRef(props.room);
  useEffect(() => {
    if (previousRoom.current !== props.room) {
      previousRoom.current = props.room;
      select(props.room);
    }
  }, [props.room, select]);
  useEffect(() => () => cache.clear(), [cache]);
  useEffect(() => {
    if (kept && currentRooms && !currentRooms.includes(kept.selection.room)) setKept(null);
  }, [kept, currentRooms]);
  // Stable, like the rest of what the room views get: a kept (hidden) room view then skips the
  // page's re-renders (SHELL-KEEP).
  const navigate = useCallback(
    (next: ChatRoom) => {
      const href = `/chat?room=${next}${props.popout ? "&popout=1" : ""}`;
      if (phoneRef.current) {
        // Phone: one conversation entry above the list; switching from one room to another
        // replaces it, so back always returns to the list.
        const state = withChatPhoneScreen({ ...window.history.state, chatReply: undefined }, "conversation");
        if (mobileNavOpenNow.current) window.history.pushState(state, "", href);
        else window.history.replaceState(state, "", href);
      } else window.history.pushState({ ...window.history.state, chatReply: undefined }, "", href);
      select(next);
    },
    [props.popout, select],
  );
  const onDmViewChange = useCallback((name: string | null) => {
    setDmView(name);
    if (!name) return;
    setMobileNavOpen(false);
    // A conversation opened over the chat with the member's own bot takes its place in the address too.
    if (!isBotPage(chatPageNow.current?.id) || chatPageNow.current?.at !== roomSelectionNow.current) return;
    setChatPage(null);
    const url = new URL(window.location.href);
    if (!isBotPage(url.searchParams.get("page"))) return;
    url.searchParams.delete("page");
    url.searchParams.set("room", roomNow.current);
    window.history.replaceState(window.history.state, "", url);
  }, []);
  const onTargetClosed = useCallback(() => setDmTarget(null), []);
  const onDmInboxError = useCallback(() => {
    setDmView(null);
    setDmTarget(null);
  }, []);
  // SHELL-KEEP: the DM list renders into one lasting node that moves into the navigation of the
  // room view on screen, so a room switch moves it instead of building it again.
  const [dmSidebarNode] = useState(() =>
    typeof document === "undefined" ? null : document.createElement("div"),
  );
  const setDmSidebarHost = useCallback(
    (slot: HTMLDivElement | null) => {
      if (!slot || !dmSidebarNode) {
        setDmSidebarSlot(slot);
        return;
      }
      slot.appendChild(dmSidebarNode);
      setDmSidebarSlot(dmSidebarNode);
      return () => {
        if (dmSidebarNode.parentNode !== slot) return;
        slot.removeChild(dmSidebarNode);
        setDmSidebarSlot(null);
      };
    },
    [dmSidebarNode],
  );
  // #317, #414: tapping a member's tag opens them the way tapping their name does (the larger view of
  // their picture and name, which offers the private message this opens).
  const paneOpen = props.pane?.onPrivateMessage;
  const memberLink = useMemo(
    () => ({
      selfId: member?.id,
      open: (target: MentionMember) => {
        if (!member) return;
        if (paneOpen) paneOpen(target.id);
        else setDmTarget({ id: target.id, name: target.display_name });
      },
    }),
    [member, paneOpen],
  );
  const bridge = useMemo(
    () => ({
      navigationOwner,
      dmSkipLatest,
      dmAtLatest,
      dmView,
      setDmView,
      dmConversationId,
      roomSelection,
      setRoomSelection,
      dmTarget,
      setDmTarget,
      dmSidebarHost,
      setDmSidebarHost,
      dmConversationHost,
      setDmConversationHost,
      navTrigger,
      setMember,
      mobileNavOpen,
      setMobileNavOpen,
      phone,
      phoneRef,
      phoneBack,
      setDmSettingsHost,
      dmLinkPending: dmLink && !!member,
      setDmGlobalHost,
      chatPages,
      canManagePages,
      pageSuggestions,
      waitingPages,
      reloadChatPages,
      showFaq,
      showGainersPages,
      chatPage,
      openChatPage,
    }),
    [
      navigationOwner,
      dmAtLatest,
      dmView,
      dmConversationId,
      roomSelection,
      dmTarget,
      dmSidebarHost,
      setDmSidebarHost,
      dmConversationHost,
      setMember,
      mobileNavOpen,
      phone,
      phoneBack,
      dmLink,
      member,
      chatPages,
      canManagePages,
      pageSuggestions,
      waitingPages,
      reloadChatPages,
      showFaq,
      showGainersPages,
      chatPage,
      openChatPage,
    ],
  );
  // Each room view's bootstrap, rebuilt only when what it is made of changes.
  const viewBootstraps = useRef(
    new Map<
      number,
      { member: ChatMember | null; from: ChatBootstrap | undefined; value: ChatBootstrap | undefined }
    >(),
  );
  const roomView = (view: RoomSelection, shown: boolean) => {
    const from = view.snapshot?.bootstrap ?? props.bootstrap;
    let made = viewBootstraps.current.get(view.id);
    if (!made || made.member !== member || made.from !== from) {
      const value = view.snapshot
        ? { ...view.snapshot.bootstrap, member }
        : view.initial && props.bootstrap?.room === view.room
          ? { ...props.bootstrap, member }
          : props.bootstrap
            ? { ...props.bootstrap, member, room: view.room, messages: [], reactions: [], counts: {} }
            : undefined;
      made = { member, from, value };
      viewBootstraps.current.set(view.id, made);
    }
    for (const id of viewBootstraps.current.keys())
      if (id !== selection.id && id !== kept?.selection.id) viewBootstraps.current.delete(id);
    const bootstrap = made.value;
    const content = (
      <RoomView
        viewId={view.id}
        viewHidden={!shown}
        cold={!view.initial && !view.snapshot}
        {...props}
        room={view.room}
        bootstrap={bootstrap}
        snapshot={view.snapshot}
        onSnapshot={save}
        deviceOwner={deviceOwner}
        deviceReady={!!deviceOwner && deviceContents?.owner === deviceOwner}
        onDeviceSave={persistRoom}
        onNavigate={navigate}
        onRoomsUpdated={roomsUpdated}
        clearSession={clearSession}
        focusFindDestination={focusFindDestination}
        findDms={findDms && findDms.owner === member?.id ? findDms.rows : EMPTY_FIND_DMS}
        onAsk={helperEnabled ? askFromFind : undefined}
        helperActionsRef={helperEnabled ? helperActionsRef : undefined}
        helpOpen={helperEnabled ? helperOpen : false}
        onToggleHelp={helperEnabled ? toggleHelp : undefined}
      />
    );
    return view.id === 0 ? (
      <ReactModule.Fragment key={0}>{content}</ReactModule.Fragment>
    ) : (
      <Activity key={view.id} mode={shown ? "visible" : "hidden"}>
        {content}
      </Activity>
    );
  };
  // The room on screen comes first in the document, so lookups by id or label find it, not the
  // kept one. It is the one moved: shown again (or new) it has no layout yet, so moving it is
  // cheap; React moving the room just hidden would move its whole laid-out page. Insertion effects
  // run after this commit's DOM changes and before anything is laid out.
  const shownView = selection.id,
    keptView = kept?.selection.id;
  useInsertionEffect(() => {
    if (keptView === undefined || keptView === shownView) return;
    const shown = document.querySelector(`main[data-chat-view="${shownView}"]`),
      hidden = document.querySelector(`main[data-chat-view="${keptView}"]`);
    if (
      shown &&
      hidden &&
      shown.parentNode === hidden.parentNode &&
      hidden.compareDocumentPosition(shown) & Node.DOCUMENT_POSITION_FOLLOWING
    )
      hidden.parentNode!.insertBefore(shown, hidden);
  }, [shownView, keptView]);
  const canAccessSuperstar = !props.pane && !!props.accountId && !!member && !!props.apps?.includes("superstar");
  // The Goal Grid is a page of its own; the Helper opens it only for whom the server said yes.
  const showGoalGrid = !props.pane && !!props.accountId && !!member && !!props.goalGrid;
  const openSuperstarPage = useCallback(() => {
    helperActionsRef.current?.closeSearch();
    openChatPage(SUPERSTAR_PAGE);
  }, [openChatPage]);
  const helperContext = useMemo<HelperActionContext>(
    () => ({
      allowedRooms: currentRooms ?? [],
      isPopout: props.popout,
      isSmallScreen: () => !window.matchMedia(DUAL_VIEW_MEDIA).matches,
      hasAccount: Boolean(props.accountId),
      hasMember: Boolean(member),
      showFaq,
      showGoalGrid,
      canAccessSuperstar,
      openView: (view, path) => {
        if (view === "single") chooseDualView(false);
        else if (view === "dual") chooseDualView(true);
        if (window.location.pathname !== path) window.location.assign(path);
      },
      setTheme,
      getTextSize: getChatTextSize,
      setTextSize: setChatTextSize,
      setPopupAlert: (alert, on) => saveToastPreference(alert, on),
      openRoom: (slug) => {
        helperActionsRef.current?.closeSearch();
        navigate(slug);
      },
      openSettings: (panel) => {
        if (panel === "profile") {
          window.dispatchEvent(new Event("chat-open-profile-settings"));
          return true;
        }
        if (panel === "themes") {
          window.dispatchEvent(new CustomEvent("chat-open-profile-settings", { detail: "look" }));
          return true;
        }
        if (panel === "location") {
          window.dispatchEvent(new CustomEvent("chat-open-profile-settings", { detail: "location" }));
          return true;
        }
        if (panel === "notifications") {
          window.dispatchEvent(new Event("chat-open-push-settings"));
          return true;
        }
        if (panel === "install") {
          window.dispatchEvent(new Event("chat-open-install-guide"));
          return true;
        }
        if (panel === "dm") {
          if (!helperActionsRef.current) return false;
          helperActionsRef.current.openDmSettings();
          return true;
        }
        return false;
      },
      openSearch: () => {
        if (!helperActionsRef.current) return false;
        helperActionsRef.current.openSearch();
        return true;
      },
      openPopout: () => {
        if (!helperActionsRef.current) return "unavailable";
        return helperActionsRef.current.openPopout();
      },
      openQuickSwitcher: () => {
        if (!helperActionsRef.current) return false;
        helperActionsRef.current.openQuickSwitcher();
        return true;
      },
      openPage: (page) => {
        if (page === "faq") {
          if (!showFaq) return false;
          helperActionsRef.current?.closeSearch();
          openChatPage(FAQ_CHAT_PAGE);
          return true;
        }
        if (page === "webinar-calendar") {
          const cal = chatPagesNow.current?.find((p) => p.kind === "webinar-calendar");
          if (cal) {
            helperActionsRef.current?.closeSearch();
            openChatPage(cal.id);
          } else {
            window.location.assign("/chat/calendar");
          }
          return true;
        }
        if (page === "goal-grid") {
          if (!showGoalGrid) return false;
          window.location.assign(GOAL_GRID_ROW.href);
          return true;
        }
        return false;
      },
      jumpToLatest: () => {
        if (!helperActionsRef.current) return false;
        helperActionsRef.current.jumpToLatest();
        return true;
      },
    }),
    [currentRooms, props.popout, props.accountId, member, showFaq, showGoalGrid, canAccessSuperstar, setTheme, navigate, openChatPage],
  );
  const realtime =
    !props.serverSession &&
    (props.realtimeRooms?.includes(room) ?? (room === props.room && !!props.roomRealtime));
  const contents = (
    <TourLauncher.Provider value={tour.launch}>
    <ChatSessionContext.Provider value={bridge}>
      <MemberLinkProvider value={memberLink}>
      <MemberPictureProvider theme={theme} palette={palette}>
      <AttachmentMetadataProvider owner={revoked.current ? "" : (props.accountId ?? "")}>
        <MessageReactionProvider>
        <ChatPollProvider>
          <ChatActivityProvider memberId={member?.id}>
            {!props.pane && (
              <div
                className={styles.themeScope}
                data-theme={theme}
                data-palette={palette}
                style={{ display: "contents" }}
              >
                {/* #420: the Look section is for everyone; the name and picture need a linked member. */}
                <ChatProfileSettings accountId={props.accountId} member={member ?? null} showYourAi={props.showYourAi} />
                <ChatInstallGuide signedIn={!!props.accountId} />
                <ChatAppControls version={props.appVersion ?? "development"} />
                {props.accountId && <ChatPushSettings accountId={props.accountId} />}
                {props.accountId && <ChatPushPromptSheet />}
                {tour.session && (
                  <PanelErrorBoundary name="Tour" fallbackFrame={() => null} onError={tour.close}>
                    <ChatTour onOpened={tour.opened} account={tour.session.account} automatic={tour.session.auto} phone={phone}
                      compactQuery={COMPACT_LAYOUT} showList={setMobileNavOpen} close={tour.close} />
                  </PanelErrorBoundary>
                )}
                {/* Big news: one card under the header, until it is opened or closed. */}
                {!props.popout && member && (
                  <PanelErrorBoundary key={`news-${member.id}`} name="Big news" label="Big news" variant="floating">
                    <BigNewsLater
                      blocked={mobileNavOpen || touring}
                      openPage={(name) => {
                        const id = chatPageId(name, chatPagesNow.current, CHAT_PAGE_NAMES);
                        if (!id || !appPageAllowedNow.current(id)) return false;
                        helperActionsRef.current?.closeSearch();
                        openChatPage(id);
                        return true;
                      }}
                    />
                  </PanelErrorBoundary>
                )}
                {/* #669: the count in the browser tab's title and the red dot on its icon. */}
                {!props.popout && member && <ChatTabCount key={`tab-${member.id}`} memberName={member.display_name} listsBy="after" />}
                {!props.popout && member && (
                  <PanelErrorBoundary key={member.id} name="Pop-up alerts" label="Pop-up alerts" variant="floating">
                  <ChatToasts
                    key={member.id}
                    memberId={member.id}
                    accountId={props.accountId}
                    currentRoom={dmView !== null || mobileNavOpen || chatPage !== null ? null : room}
                    currentDmId={dmView !== null ? dmConversationId : null}
                    allowedRooms={currentRooms}
                    canAccessSuperstar={canAccessSuperstar}
                    goLive={!phone}
                    onOpenMention={openChatMentionTarget}
                    onOpenDm={openChatDmTarget}
                    onOpenStage={openChatStageTarget}
                    onOpenSuperstar={openSuperstarPage}
                    onOpenClubAlert={openChatClubAlertTarget}
                  />
                  </PanelErrorBoundary>
                )}
                {!props.popout && member && props.accountId && props.apps?.includes("live-chart") && (
                  <PanelErrorBoundary name="Price alerts" variant="floating">
                    <PriceAlerts key={props.accountId} me={props.accountId} open={() => openChatPage(LIVE_CHART_PAGE)} />
                  </PanelErrorBoundary>
                )}
                {helperEnabled && helperMounted && (
                  <PanelErrorBoundary name="Booker Bot" label="Booker Bot" variant="floating" onDismiss={closeHelp} resetKey={helperOpen}>
                  <ChatHelper
                    open={helperOpen}
                    question={question}
                    onQuestionTaken={questionTaken}
                    onClose={closeHelp}
                    triggerRef={helperTriggerRef}
                    phone={phone}
                    context={helperContext}
                  />
                  </PanelErrorBoundary>
                )}
              </div>
            )}
            {/* In mount order, so React never moves a room view (moving one is costly); the
                effect above puts the one on screen first in the document instead. */}
            {kept && kept.selection.id < selection.id && roomView(kept.selection, false)}
            {roomView(selection, true)}
            {kept && kept.selection.id > selection.id && roomView(kept.selection, false)}
            {member && props.canUseDms !== false && (!props.pane || props.pane.conversationId) && (
              // The inbox draws only through its hosts, so its fallback goes where its list (or, on
              // a DM pane, its conversation) was; the room comes back if a DM was open over it.
              <PanelErrorBoundary
                key={member.id}
                name="DM inbox"
                label="Direct messages"
                variant={props.pane ? "panel" : "inline"}
                fallbackHost={props.pane ? dmConversationHost : dmSidebarHost}
                onError={onDmInboxError}
              >
              <DirectInbox
                juniper={!!chatLayoutOf(theme)}
                notificationActive={props.pane?.active !== false}
                skipLatestRef={dmSkipLatest}
                onAtLatestChange={setDmAtLatest}
                controlledConversation={props.pane?.conversationId}
                key={member.id}
                member={member}
                isAdmin={props.isAdmin}
                deviceOwner={deviceOwner}
                deviceContents={deviceContents}
                target={dmTarget}
                onTargetClosed={onTargetClosed}
                fallbackFocus={navTrigger}
                sidebarHost={dmSidebarHost}
                foldable={!props.pane}
                yourAiAccount={!props.pane && props.showYourAi ? props.accountId : null}
                yourAiOpen={!!chatPage && isBotPage(chatPage.id) && chatPage.at === roomSelection && dmView === null && !(phone && mobileNavOpen) && chatPage.id}
                onOpenYourAi={props.pane ? undefined : openYourAi}
                conversationHost={dmConversationHost}
                conversationVisible={!mobileNavOpen && props.pane?.visible !== false}
                settingsHost={props.pane ? undefined : dmSettingsHost}
                globalSettingsHost={props.pane ? undefined : dmGlobalHost}
                showDrafts={phone}
                roomSelection={roomSelection}
                onViewChange={onDmViewChange}
                onActiveConversation={props.pane ? undefined : setDmConversationId}
                onLinkedConversation={props.pane ? undefined : onLinkedConversation}
                onConversations={props.pane ? undefined : updateDmList}
              />
              </PanelErrorBoundary>
            )}
          </ChatActivityProvider>
        </ChatPollProvider>
        </MessageReactionProvider>
      </AttachmentMetadataProvider>
      </MemberPictureProvider>
      </MemberLinkProvider>
    </ChatSessionContext.Provider>
    </TourLauncher.Provider>
  );
  return sharedUpdates ? (
    contents
  ) : (
    <ChatUpdatesProvider
      accountId={props.accountId}
      initialMember={props.bootstrap?.member ?? null}
      onUnauthorized={clearSession}
      room={room}
      serverSession={!!props.serverSession}
      pollingRoom={!realtime}
    >
      {contents}
    </ChatUpdatesProvider>
  );
}
