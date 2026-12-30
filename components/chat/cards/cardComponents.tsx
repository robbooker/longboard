"use client";
// #379: how each card type in lib/chatCards.ts draws its body. The record below is typed by
// CardType, so adding a type there fails to compile until it has a component here.
// Future cards ("shortscout-stock", "chart") get their own file in this folder and a line below.
import { useEffect, type ComponentType } from "react";
import { noteFeature } from "@/lib/chatUsage";
import { featureKeyForChatPage } from "@/lib/chatUsageKeys";
import dynamic from "next/dynamic";
import type { CardType } from "@/lib/chatCards";
import type { ChatAppId } from "@/lib/chatApps";
import type { ClubAppId } from "@/lib/clubApps";
import type { ChatRoom } from "@/lib/publicChat";
import PublicChat, { type PublicChatProps } from "../PublicChat";
import PanelErrorBoundary from "../PanelErrorBoundary";
import { DESK_FALLBACK, OTHER_PANES_RELOAD_NOTE } from "@/lib/chatPanelErrors";
import { chatLayoutOf } from "../juniper/layout";
import { useChatTheme } from "../room/useChatTheme";
// Tasks (whoever canUseTasks allows) on a pane or card: its own site, in a frame.
import AppSiteFrame from "../AppSiteFrame";
const LiveVideoCard = dynamic(() => import("./LiveVideoCard"), { ssr: false });
import publicStyles from "../PublicChat.module.css";
import styles from "./cards.module.css";
import DmInboxCard, { type DmInboxCardProps } from "./DmInboxCard";
import type { CardResume } from "./CardStackFrame";

// Loaded only when someone puts the table on a card, as the single chat does.
const ChatGainersTable = dynamic(() => import("../ChatGainersTable"), { ssr: false });
const ChatNewsFeed = dynamic(() => import("../ChatNewsFeed"), { ssr: false });
// #406: the Reader (shelf and books) only downloads when a pane or card shows it.
const ReaderPane = dynamic(() => import("../../reader/ReaderPane"), { ssr: false });
// #468: the Trading Desk (whoever canConnectTradeZero allows) on a pane or card.
const TradingDesk = dynamic(() => import("../tradingDesk/TradingDesk"), { ssr: false });
// The live chart (whoever canUseLiveChart allows) on a pane or card.
const LiveChart = dynamic(() => import("../liveChart/LiveChart"), { ssr: false });
// #528: Gainer Balloons on a pane or card (its three.js scene is a further download, made when shown).
const GainerBalloons = dynamic(() => import("../balloons/GainerBalloons"), { ssr: false });
// Superstar Shorts (every member) on a pane or card.
const SuperstarShorts = dynamic(() => import("../superstar/SuperstarShorts"), { ssr: false });
// Weekly Crossword on a pane or card.
const CrosswordApp = dynamic(() => import("../crossword/CrosswordApp"), { ssr: false });
// Booker Stock Club apps on a pane or card.
const ClubAppPage = dynamic(() => import("../clubApps/ClubAppPage"), { ssr: false });
// The Calendar of Events page on a pane or card (it reads the same route the page does).
const WebinarCalendarPage = dynamic(() => import("../webinarCalendar/WebinarCalendarPage"), { ssr: false });

/** Everything a card body gets from the view around it. */
export type CardBodyProps = {
  type: CardType;
  source: string;
  /** Shown on screen right now (a phone shows one card at a time). */
  visible: boolean;
  /** The card the member last touched. Chat cards mark messages read only while active. */
  active: boolean;
  /** The page's own chat props (bootstrap, account, version). */
  chat: PublicChatProps;
  /** Rooms the member can open, for links inside chat cards. */
  allowedRooms: ChatRoom[];
  /** Chat cards hand the header their "skip to latest" action here. */
  onSkipLatest: (handler: (() => void) | null) => void;
  /** A name in a chat card was asked to message privately. */
  onPrivateMessage: (otherId: string) => void;
  /** Card stacks: where a chat card was left, so it comes back there (CardStackFrame). */
  resume?: CardResume;
  /** #660: for a Direct messages card: the conversations, and which one this card has open. */
  dms?: Pick<DmInboxCardProps, "conversations" | "openId" | "onOpen" | "onBack">;
};

export type CardComponent = {
  Body: ComponentType<CardBodyProps>;
  /** The header shows "skip to latest" (chat cards only). */
  skipLatest?: boolean;
};

/** A room or a DM: the same PublicChat pane Quad shows. */
function ChatCardBody({ type, source, visible, active, chat, allowedRooms, onSkipLatest, onPrivateMessage, resume }: CardBodyProps) {
  const room = type === "room" ? (source as ChatRoom) : chat.room;
  return (
    <PanelErrorBoundary reloadNote={OTHER_PANES_RELOAD_NOTE} name={type === "dm" ? "DM card" : "Room card"} detail={source}>
    <PublicChat
      {...chat}
      allowedRooms={allowedRooms}
      room={room}
      bootstrap={{
        ...chat.bootstrap!,
        room,
        // The landing spot found when the page loaded is out of date by the time a card is stepped
        // to or comes back, so a card asks for its own each time it opens (D-676).
        opening: undefined,
        messages: [],
        reactions: [],
        counts: {},
      }}
      pane={{
        visible,
        active,
        onSkipLatest,
        conversationId: type === "dm" ? source : undefined,
        onPrivateMessage,
        ...resume,
      }}
    />
    </PanelErrorBoundary>
  );
}

/** #660: the member's Direct messages list; a conversation opens in the card. */
function DmInboxCardBody({ dms, visible, active, chat, allowedRooms, onSkipLatest, onPrivateMessage }: CardBodyProps) {
  if (!dms) return null;
  return <DmInboxCard {...dms} visible={visible} active={active} chat={chat} allowedRooms={allowedRooms} onSkipLatest={onSkipLatest} onPrivateMessage={onPrivateMessage} />;
}

/**
 * The Gainers Table through its own public component, untouched: it reads and refreshes itself.
 * The chat theme's colours come from the chat page class; the card only makes it smaller.
 */
export function GainersTableCardBody({ visible }: Pick<CardBodyProps, "visible">) {
  const { theme, palette } = useChatTheme();
  useEffect(() => { if (visible) noteFeature("gainers-table"); }, [visible]);
  return (
    <div className={`${publicStyles.page} ${styles.gainers}`} data-theme={theme} data-palette={palette} data-card-gainers>
      <PanelErrorBoundary reloadNote={OTHER_PANES_RELOAD_NOTE} name="Gainers Table card"><ChatGainersTable layout={chatLayoutOf(theme)} /></PanelErrorBoundary>
    </div>
  );
}

/** #383: the News Feed page, compact; it scrolls inside the card and keeps its place on refresh. */
function NewsCardBody({ visible }: Pick<CardBodyProps, "visible">) {
  const { theme, palette } = useChatTheme();
  useEffect(() => { if (visible) noteFeature("news-feed"); }, [visible]);
  return (
    <div className={`${publicStyles.page} ${styles.news}`} data-theme={theme} data-palette={palette} data-card-news>
      <PanelErrorBoundary reloadNote={OTHER_PANES_RELOAD_NOTE} name="News Feed card"><ChatNewsFeed compact /></PanelErrorBoundary>
    </div>
  );
}

/** #406 The Reader on a card or pane: its shelf, and a book read right there. Arrow keys follow the active card. */
function ReaderAppBody({ active, visible }: Pick<CardBodyProps, "active" | "visible">) {
  const { theme, palette } = useChatTheme();
  useEffect(() => { if (visible) noteFeature(featureKeyForChatPage("reader", null)); }, [visible]);
  return (
    <div className={`${publicStyles.page} ${styles.reader}`} data-theme={theme} data-palette={palette} data-card-reader>
      <PanelErrorBoundary reloadNote={OTHER_PANES_RELOAD_NOTE} name="Reader card"><ReaderPane active={active} /></PanelErrorBoundary>
    </div>
  );
}

/** #468 The Trading Desk on a card or pane: the same desk, laid out for the card's width. */
function TradingDeskAppBody({ visible }: Pick<CardBodyProps, "visible">) {
  const { theme, palette } = useChatTheme();
  useEffect(() => { if (visible) noteFeature(featureKeyForChatPage("trading-desk", null)); }, [visible]);
  return (
    <div className={`${publicStyles.page} ${styles.tradingDesk}`} data-theme={theme} data-palette={palette} data-card-trading-desk>
      <PanelErrorBoundary reloadNote={OTHER_PANES_RELOAD_NOTE} name="Trading Desk card" {...DESK_FALLBACK}><TradingDesk compact /></PanelErrorBoundary>
    </div>
  );
}

/**
 * Tasks on a card or pane: the owner's task site in a frame (lib/chatApps.ts `site`). The list the
 * chat can draw itself (components/chat/tasks/TasksApp.tsx, its routes and table) is kept, unused.
 */
function TasksAppBody() {
  const { theme, palette } = useChatTheme();
  return (
    <div className={`${publicStyles.page} ${styles.tasks}`} data-theme={theme} data-palette={palette} data-card-tasks>
      <PanelErrorBoundary reloadNote={OTHER_PANES_RELOAD_NOTE} name="Tasks card"><AppSiteFrame app="tasks" /></PanelErrorBoundary>
    </div>
  );
}

/** The live chart on a card or pane. It stops listening for prices while the card is hidden. */
function LiveChartAppBody({ visible }: Pick<CardBodyProps, "visible">) {
  const { theme, palette } = useChatTheme();
  return (
    <div className={`${publicStyles.page} ${styles.liveChart}`} data-theme={theme} data-palette={palette} data-card-live-chart>
      <PanelErrorBoundary reloadNote={OTHER_PANES_RELOAD_NOTE} name="Live Chart card"><LiveChart visible={visible} /></PanelErrorBoundary>
    </div>
  );
}

/**
 * #528 Gainer Balloons on a card or pane: the same scene with small chrome. It stops drawing while
 * the card is hidden (another pane expanded, another tab on a phone) and gives its graphics context
 * back when the card is closed.
 */
function BalloonsAppBody({ active, visible }: Pick<CardBodyProps, "active" | "visible">) {
  const { theme, palette } = useChatTheme();
  useEffect(() => { if (visible) noteFeature(featureKeyForChatPage("balloons", null)); }, [visible]);
  return (
    <div className={`${publicStyles.page} ${styles.balloons}`} data-theme={theme} data-palette={palette} data-card-balloons>
      <PanelErrorBoundary reloadNote={OTHER_PANES_RELOAD_NOTE} name="Gainer Balloons card"><GainerBalloons compact active={active} visible={visible} /></PanelErrorBoundary>
    </div>
  );
}

function SuperstarShortsAppBody({ visible }: Pick<CardBodyProps, "visible">) {
  const { theme, palette } = useChatTheme();
  return (
    <div className={`${publicStyles.page} ${styles.superstar}`} data-theme={theme} data-palette={palette} data-card-superstar>
      <PanelErrorBoundary reloadNote={OTHER_PANES_RELOAD_NOTE} name="Superstar Shorts card"><SuperstarShorts compact visible={visible} /></PanelErrorBoundary>
    </div>
  );
}

function CrosswordAppBody({ active, visible }: Pick<CardBodyProps, "active" | "visible">) {
  const { theme, palette } = useChatTheme();
  useEffect(() => { if (visible) noteFeature(featureKeyForChatPage("crossword", null)); }, [visible]);
  return (
    <div className={`${publicStyles.page} ${styles.crossword}`} data-theme={theme} data-palette={palette} data-card-crossword>
      <PanelErrorBoundary reloadNote={OTHER_PANES_RELOAD_NOTE} name="Crossword card"><CrosswordApp compact active={active} visible={visible} /></PanelErrorBoundary>
    </div>
  );
}

/** The Calendar of Events on a card or pane: the page itself, laid out for the card's width. */
function CalendarAppBody({ visible }: Pick<CardBodyProps, "visible">) {
  const { theme, palette } = useChatTheme();
  useEffect(() => { if (visible) noteFeature("calendar-of-events"); }, [visible]);
  return (
    <div className={`${publicStyles.page} ${styles.calendar}`} data-theme={theme} data-palette={palette} data-card-calendar>
      <PanelErrorBoundary reloadNote={OTHER_PANES_RELOAD_NOTE} name="Calendar card"><WebinarCalendarPage compact /></PanelErrorBoundary>
    </div>
  );
}

/** A Booker Stock Club app (Free Willy, The $5,000 Project, Big Trades) on a card or pane. */
function clubAppBody(app: ClubAppId) {
  function ClubAppBody() {
    const { theme, palette } = useChatTheme();
    return (
      <div className={`${publicStyles.page} ${styles.clubApp}`} data-theme={theme} data-palette={palette} data-card-club-app={app}>
        <PanelErrorBoundary reloadNote={OTHER_PANES_RELOAD_NOTE} name="Club app card" detail={app}><ClubAppPage app={app} compact /></PanelErrorBoundary>
      </div>
    );
  }
  return ClubAppBody;
}

/** #406 How each app (lib/chatApps.ts) draws on a Six card or a Quad pane. */
export const APP_COMPONENTS: Record<ChatAppId, ComponentType<Pick<CardBodyProps, "active" | "visible">>> = {
  reader: ReaderAppBody,
  "trading-desk": TradingDeskAppBody,
  tasks: TasksAppBody,
  "live-chart": LiveChartAppBody,
  balloons: BalloonsAppBody,
  superstar: SuperstarShortsAppBody,
  crossword: CrosswordAppBody,
  calendar: CalendarAppBody,
  "free-willy": clubAppBody("free-willy"),
  "project-5k": clubAppBody("project-5k"),
  "big-trades": clubAppBody("big-trades"),
};

function AppCardBody({ source, active, visible }: CardBodyProps) {
  const App = APP_COMPONENTS[source as ChatAppId];
  return App ? <App active={active} visible={visible} /> : null;
}

/** #506: just a room's live video. */
function LiveVideoCardBody({ source, visible }: CardBodyProps) {
  return <PanelErrorBoundary reloadNote={OTHER_PANES_RELOAD_NOTE} name="Live video card" detail={source}><LiveVideoCard room={source as ChatRoom} visible={visible} /></PanelErrorBoundary>;
}

export const CARD_COMPONENTS: Record<CardType, CardComponent> = {
  room: { Body: ChatCardBody, skipLatest: true },
  dms: { Body: DmInboxCardBody, skipLatest: true },
  dm: { Body: ChatCardBody, skipLatest: true },
  video: { Body: LiveVideoCardBody },
  "gainers-table": { Body: GainersTableCardBody },
  news: { Body: NewsCardBody },
  app: { Body: AppCardBody },
};
