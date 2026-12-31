"use client";
import { Bar, Face, Members } from "../juniper/lazy";
import type { PublicChatMessage } from "@/lib/publicChat";
import { clearChatOutbox } from "@/lib/chatOutbox";
import { clearChatDeviceStore } from "@/lib/chatDeviceStore";
import type { ChatActivity } from "@/lib/chatActivity";
import type { ChatMember } from "@/lib/chatDirectMessages";
import { disableCurrentChatPush } from "@/lib/chatPushBrowser";
import { WHATS_NEW_DESCRIPTION, type ChatRoom } from "@/lib/publicChat";
import { headerMenuSurface } from "@/lib/chatHeaderMenu";
import { CLUB_DESCRIPTION } from "@/lib/stockClub";
import { AI_INSIGHTS_DESCRIPTION } from "@/lib/chatAiInsightsText";
import Link from "next/link";
import { TourLauncher } from "../tour/useTour";
import { useContext, memo, type Dispatch, type RefObject, type SetStateAction } from "react";
import { createPortal } from "react-dom";
import ChatActivityBell from "../ChatActivityBell";
import ChatFavorite from "../ChatFavorite";
import ChatHeaderMenu from "../ChatHeaderMenu";
import { setSidebarArranging } from "../SidebarFold";
import ChatIcon from "../ChatIcon";
import DirectAiFace from "../DirectAiFace";
import ChatPins from "../ChatPins";
import ChatOnlyPopoutButton from "../popout/ChatOnlyPopoutButton";
// #573: a plain import like its sibling above. A lazily fetched button took the whole room down
// when the connection dropped before its file arrived (chat-offline-outbox).
import HostPanelPopoutButton from "../popout/HostPanelPopoutButton";
import { isStageRoom } from "@/lib/chatStageLive";

import ChatRadio from "../ChatRadio";
import { ChatPushPromptButton } from "../ChatPushPrompt";
import { usePushPrompt } from "../usePushPrompt";
import RoomNotifyChoice from "../RoomNotifyChoice";
import SkipLatestButton from "../SkipLatestButton";
import StockClubJournalLink from "../StockClubJournalLink";
import StageWatchLive from "../StageWatchLive";
import SocialCommunityIcon from "../SocialCommunityIcon";
import UnreadDmsButton from "../UnreadDmsButton";
import { CHAT_SHOW_DMS_EVENT } from "@/lib/chatUnreadDms";
import { useDirectAi } from "../yourAi/useDirectBots";
import { isBotPage, pageBotId, botSettingsHref } from "@/lib/bringAi/yourAiState";
import styles from "../PublicChat.module.css";
import type { ActionState, IdentityStatus } from "./types";

type Setter<T> = Dispatch<SetStateAction<T>>;

/** Below this width the room navigation (and the DM list in it) is hidden until opened. */
/** Windows too narrow for the sidebar: the room list (and the DM list) is in the navigation. */
export const COMPACT_LAYOUT = "(max-width: 1099px)";

export type ChatHeaderProps = {
  juniper?: { theme: string; jump: () => void; host: HTMLElement | null; caption: string; online: Set<string>; messages: PublicChatMessage[]; search: (q: string) => void };
  inlineDm: boolean;
  navTrigger: RefObject<HTMLButtonElement | null>;
  room: ChatRoom;
  roomLabel: string;
  dmView: string | null;
  gainers: boolean;
  announcement: boolean;
  shortScoutRoom: boolean;
  roomPaused: boolean;
  presenceReady: boolean;
  chatterCount: number;
  popout: boolean;
  popoutState: ActionState;
  openPopout: () => void;
  loading: boolean;
  openingReady: boolean;
  skippingLatest: boolean;
  jumpToLatest: () => void;
  /** #477: the newest message is on screen, so Latest is grayed out and does nothing. */
  latestShown: boolean;
  searchOpen: boolean;
  /** LB-PAGES (#321): the open sidebar page's name, shown instead of the room. */
  pageTitle?: string | null;
  /** #628: the open sidebar page's id, if any (e.g. "gainers-table"), so pinnable pages can be pinned. */
  openPageId?: string | null;
  mobileNavOpen: boolean;
  member: ChatMember | null;
  accountId: string | undefined;
  displayName: string;
  identityStatus: IdentityStatus;
  featureChannel: boolean;
  activityData: ChatActivity;
  activityError: string;
  readActivity: (body: Record<string, unknown>) => Promise<void>;
  canAccessSuperstar?: boolean;
  isOwner: boolean;
  /** #501: opens stage mode; given only to accounts that may (chat admins), so members have no such item. */
  onGoLive?: () => void;
  /** #502/#505: the room to watch live (its stage opens in a tab of its own); given only while its live video is live. */
  watchLive?: ChatRoom;
  /** #509: on a phone, opens the viewing room in place; given only while the room's live video is live (then `watchLive` is not). */
  onWatchLive?: () => void;
  /** #542: a chat admin's "Chat only" button (this room's chat by itself in a small window); members have none. */
  chatOnly?: boolean;
  adminOpen: boolean;
  setAdminOpen: Setter<boolean>;
  hasSeparateShortScoutProfile: boolean;
  shortScoutProfilesMerged?: boolean;
  canLinkShortScout: boolean;
  serverSession: boolean;
  loginHref: string;
  saveSnapshot: () => void;
  onNavigate: (room: ChatRoom) => void;
  setRoomSelection: Setter<number>;
  setDmTarget: Setter<{ id: string; name: string } | null>;
  setSearchOpen: Setter<boolean>;
  setMobileNavOpen: Setter<boolean>;
  setIdentityStatus: Setter<IdentityStatus>;
  setError: Setter<string>;
  setNameState: Setter<ActionState>;
  /** UI-PHONE-NAV: a phone gets back, a centered title and one info button. */
  phone: boolean;
  phoneBack: () => void;
  infoOpen: boolean;
  openInfo: () => void;
  /** SIDEBAR-REST: sounds and message requests for all DMs, in their own sheet. */
  openDmSettings: () => void;
  infoTrigger: RefObject<HTMLButtonElement | null>;
  /** The phone list's top bar, where the bell and the ••• menu go. */
  listBarHost: HTMLDivElement | null;
  /** #584: opens the built-in Calendar of Events page inside the chat (falls back to /chat/calendar when absent). */
  onOpenWebinarCalendar?: () => void;
  webinarCalendarHref?: string;
  /** Admin-only in-app helper toggle rendered alongside the header buttons (absent for members and pop-outs). */
  helpOpen?: boolean;
  onToggleHelp?: (trigger: HTMLButtonElement) => void;
  /** The Journal link at the top of the Booker Stock Club room: true only when this viewer's rooms include it. */
  clubJournal?: boolean;
};

/** The room (or inline DM) header: brand, presence, Latest, Search, the bell and the ••• menu. */
function ChatHeader({
  juniper,
  inlineDm,
  navTrigger,
  room,
  roomLabel,
  dmView,
  gainers,
  announcement,
  shortScoutRoom,
  roomPaused,
  presenceReady,
  chatterCount,
  popout,
  popoutState,
  openPopout,
  loading,
  openingReady,
  skippingLatest,
  jumpToLatest,
  latestShown,
  searchOpen,
  pageTitle = null,
  openPageId = null,
  mobileNavOpen,
  member,
  accountId,
  displayName,
  identityStatus,
  featureChannel,
  activityData,
  activityError,
  readActivity,
  canAccessSuperstar = false,
  isOwner,
  onGoLive,
  watchLive,
  onWatchLive,
  chatOnly = false,
  adminOpen,
  setAdminOpen,
  hasSeparateShortScoutProfile,
  shortScoutProfilesMerged = false,
  canLinkShortScout,
  serverSession,
  loginHref,
  saveSnapshot,
  onNavigate,
  setRoomSelection,
  setDmTarget,
  setSearchOpen,
  setMobileNavOpen,
  setIdentityStatus,
  setError,
  setNameState,
  phone,
  phoneBack,
  infoOpen,
  openInfo,
  openDmSettings,
  infoTrigger,
  listBarHost,
  onOpenWebinarCalendar,
  webinarCalendarHref,
  helpOpen = false,
  onToggleHelp,
  clubJournal = false,
}: ChatHeaderProps) {
  const launchTour = useContext(TourLauncher);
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
  const presence = roomPaused
    ? "Paused"
    : gainers
      ? "Live Gainers alerts"
      : room === "club"
        ? CLUB_DESCRIPTION
      : room === "ai-insights"
        ? AI_INSIGHTS_DESCRIPTION
      : announcement
        ? // D-304: What's New? shows its description here instead of "Admin posts only".
          room === "whats-new"
          ? WHATS_NEW_DESCRIPTION
          : room === "short-selling-news" || room === "options-alerts" || room === "sol-alerts"
            ? "Read-only"
            : "Admin posts only"
        : presenceReady
          ? `${chatterCount} online`
          : "Connecting…";
  // The subtitle is the room's description (tests find it by this attribute).
  const describes = room === "whats-new" && !roomPaused;
  // PHONE-NOTIFY-PROMPT: a bell with a slash while phone notifications are off on this device.
  const pushPrompt = usePushPrompt(phone, accountId);
  const bell = (member || featureChannel) && (
    <ChatActivityBell
      data={activityData}
      error={activityError}
      read={readActivity}
      productUpdates={featureChannel}
      canAccessSuperstar={canAccessSuperstar}
    />
  );
  // #453: bring the sidebar's DM list into view. A phone goes back to its list (where the DMs
  // are); the compact layout opens its navigation; a computer's sidebar is already showing.
  const showDms = () => {
    if (phone) {
      if (!mobileNavOpen) phoneBack();
    } else if (window.matchMedia(COMPACT_LAYOUT).matches) setMobileNavOpen(true);
    window.dispatchEvent(new Event(CHAT_SHOW_DMS_EVENT));
  };
  const unreadDms = member && <UnreadDmsButton shape={phone ? "phone" : "header"} onShow={showDms} />;
  // The private chat with the member's own bot is a conversation: its header reads like a DM's, and
  // its info button goes to that bot's settings.
  const aiPage = !inlineDm && isBotPage(openPageId);
  const bot = useDirectAi(aiPage ? accountId : null, openPageId);
  const infoLabel = aiPage ? "Your Bot settings" : inlineDm ? "Conversation info" : "Room info";
  const openInfoOrSettings = aiPage ? () => window.location.assign(botSettingsHref(pageBotId(openPageId) ?? bot?.id)) : openInfo;
  const menuSurface = headerMenuSurface({ inlineDm, openPageId, room, roomLabel });
  const menu = (
    <ChatHeaderMenu trigger={juniper?.host ? <Face theme={juniper.theme} member={member} /> : undefined}>
      {(close) => (
        <>
          {phone ? (
            // On a phone the room's own items are in its info sheet; the favorite shortcut stays here.
            member && (
              <ChatFavorite
                key={member.id}
                memberId={member.id}
                target={null}
                label={roomLabel}
                shortcut
                onNavigate={(favorite) => {
                  saveSnapshot();
                  close();
                  setSearchOpen(false);
                  setMobileNavOpen(false);
                  if (favorite.kind === "room") onNavigate(favorite.room);
                  else
                    window.dispatchEvent(
                      new CustomEvent("chat-open-dm", { detail: favorite.conversationId }),
                    );
                }}
              />
            )
          ) : (
            <>
              {/* UI-MENUS: three groups — This room, You, App. */}
              <div className={styles.menuSectionLabel}>{menuSurface.sectionLabel}</div>
              {room === "short-selling-news" && !inlineDm && (
                <Link className={styles.menuItem} href="/chat/short-selling-news" onClick={close}>
                  <span className={styles.menuIconLabel}>
                    <ChatIcon name="external" />
                    All reports
                  </span>
                </Link>
              )}
              {member && menuSurface.pinTarget && (
                <ChatPins
                  key={`pin:${member.id}:${menuSurface.pinTarget.kind === "page" ? `page:${menuSurface.pinTarget.page}` : `room:${room}`}`}
                  memberId={member.id}
                  target={menuSurface.pinTarget}
                  label={menuSurface.pinLabel}
                />
              )}
              {member && (
                <ChatFavorite
                  key={member.id}
                  memberId={member.id}
                  target={menuSurface.favoriteTarget}
                  label={roomLabel}
                  shortcut
                  onNavigate={(favorite) => {
                    saveSnapshot();
                    close();
                    setSearchOpen(false);
                    setMobileNavOpen(false);
                    if (favorite.kind === "room") onNavigate(favorite.room);
                    else
                      window.dispatchEvent(
                        new CustomEvent("chat-open-dm", { detail: favorite.conversationId }),
                      );
                  }}
                />
              )}
              {inlineDm && (
                <button
                  type="button"
                  className={styles.menuItem}
                  aria-haspopup="dialog"
                  onClick={() => {
                    close();
                    openInfo();
                  }}
                >
                  <span className={styles.menuIconLabel}>
                    <ChatIcon name="settings" />
                    DM settings
                  </span>
                </button>
              )}
              {!popout ? (
                <button
                  type="button"
                  className={styles.menuItem}
                  disabled={popoutState === "loading"}
                  onClick={() => {
                    openPopout();
                    close();
                  }}
                >
                  <span className={styles.menuIconLabel}>
                    <ChatIcon name="external" />
                    {gainers ? "Pop out Gainers" : "Pop out chat"}
                  </span>
                </button>
              ) : (
                <Link className={styles.menuItem} href={`/chat?room=${room}`}>
                  <span className={styles.menuIconLabel}>
                    <ChatIcon name="external" />
                    {gainers ? "Return to Gainers" : "Open full page"}
                  </span>
                </Link>
              )}
              {member && !inlineDm && <RoomNotifyChoice room={room} variant="menu" />}
              {isOwner ? (
                <button
                  type="button"
                  className={styles.menuItem}
                  aria-expanded={adminOpen}
                  aria-controls="longboard-chat-admin-panel"
                  onClick={() => {
                    setAdminOpen((open) => !open);
                    close();
                  }}
                >
                  <span className={styles.menuIconLabel}>
                    <ChatIcon name="shield" />
                    Admin controls
                  </span>{" "}
                  <span aria-hidden="true">{adminOpen ? "−" : "+"}</span>
                </button>
              ) : null}
              {onGoLive && !inlineDm ? (
                <button
                  type="button"
                  className={styles.menuItem}
                  data-stage-go-live
                  onClick={() => {
                    close();
                    onGoLive();
                  }}
                >
                  <span className={styles.menuIconLabel}>
                    <ChatIcon name="video" />
                    Go live (preview)
                  </span>
                </button>
              ) : null}
              <div className={styles.menuDivider} />
            </>
          )}
          <div className={styles.menuSectionLabel}>You</div>
          <div className={styles.menuIdentity}>
            <span>Signed in</span>
            <strong>{displayName || "Welcome to Rob Booker Chat"}</strong>
          </div>
          {accountId && member && (
            <button
              type="button"
              className={styles.menuItem}
              onClick={() => {
                close();
                window.dispatchEvent(new Event("chat-open-profile-settings"));
              }}
            >
              <span className={styles.menuIconLabel}>
                <ChatIcon name="user" />
                Profile settings
              </span>
            </button>
          )}
          {member && (phone || !inlineDm) && (
            // In a conversation on a computer, "DM settings" above opens these with its own.
            <button
              type="button"
              className={styles.menuItem}
              aria-haspopup="dialog"
              onClick={() => {
                close();
                openDmSettings();
              }}
            >
              <span className={styles.menuIconLabel}>
                <ChatIcon name="settings" />
                DM settings
              </span>
            </button>
          )}
          {accountId && (
            <button
              type="button"
              className={styles.menuItem}
              onClick={() => {
                close();
                window.dispatchEvent(new Event("chat-open-push-settings"));
              }}
            >
              <span className={styles.menuIconLabel}>
                <ChatIcon name="bell" />
                Phone notifications
              </span>
            </button>
          )}
          {!member ? (
            <button
              type="button"
              className={styles.menuItem}
              onClick={() => {
                setIdentityStatus("name");
                close();
              }}
            >
              Link your member name
            </button>
          ) : null}
          {identityStatus === "ready" && !member ? (
            <button
              type="button"
              className={styles.menuItem}
              onClick={() => {
                setError("");
                setNameState("default");
                setIdentityStatus("name");
                close();
              }}
            >
              Change chat name
            </button>
          ) : null}
          {hasSeparateShortScoutProfile && (
            <a className={styles.menuItem} href="/chat/login/connected">
              Original ShortScout profile / membership settings →
            </a>
          )}
          {shortScoutProfilesMerged && !hasSeparateShortScoutProfile && (
            <a className={styles.menuItem} href="/chat/login/connected">
              ShortScout membership settings →
            </a>
          )}
          {canLinkShortScout ? (
            <a
              className={styles.menuItem}
              href={`/api/chat/login/start?link=1&room=shortscout${popout ? "&popout=1" : ""}`}
            >
              <span className={styles.menuIconLabel}>
                <ChatIcon name="link" />
                Connect ShortScout →
              </span>
            </a>
          ) : null}
          {serverSession ? (
            <button
              className={styles.menuItem}
              onClick={async () => {
                try {
                  if (accountId) await disableCurrentChatPush(accountId);
                } catch {
                  setError("Could not turn off this device's notifications. Please try signing out again.");
                  return;
                }
                const response = await fetch("/api/chat/login/logout", { method: "POST" });
                if (response.ok) {
                  // Messages waiting to send belong to this member on this device only.
                  clearChatOutbox(window.localStorage, member?.id);
                  // Recent chat kept on this device (DEVICE-STORE) goes with the session.
                  await clearChatDeviceStore();
                  window.location.replace(loginHref);
                } else setError("Could not sign out. Please try again.");
              }}
            >
              <span className={styles.menuIconLabel}>
                <ChatIcon name="signout" />
                Sign out of chat
              </span>
            </button>
          ) : null}
          <div className={styles.menuDivider} />
          <div className={styles.menuSectionLabel}>App</div>
          {launchTour && (
            <button type="button" className={styles.menuItem} data-start-tour
              onClick={() => { close(); launchTour(); }}>
              Take the tour
            </button>
          )}
          {/* #420: the themes and colour combinations are in Profile settings (its Look section). */}
          <button
            type="button"
            className={styles.menuItem}
            onClick={() => {
              close();
              window.dispatchEvent(new CustomEvent("chat-open-profile-settings", { detail: "look" }));
            }}
          >
            <span className={styles.menuIconLabel}>
              <ChatIcon name="sun" />
              Themes and colours
            </span>
          </button>
          {/* #663: each person's own order for the sections of the left column. */}
          <button
            type="button"
            className={styles.menuItem}
            data-menu-arrange-sidebar
            onClick={() => {
              close();
              // The list has to be on screen: a phone goes back to it, the compact layout opens it.
              if (phone) {
                if (!mobileNavOpen) phoneBack();
              } else if (window.matchMedia(COMPACT_LAYOUT).matches) setMobileNavOpen(true);
              setSidebarArranging(true);
            }}
          >
            <span className={styles.menuIconLabel}>
              <ChatIcon name="edit" />
              Arrange sidebar
            </span>
          </button>
          {/* #492/#493: two chats side by side, offered only where two fit (from 600px, so an open folding phone too). */}
          <Link className={`${styles.menuItem} ${styles.menuDualOnly}`} href="/chat/dual">
            <span className={styles.menuIconLabel}>
              <ChatIcon name="columns" />
              Dual view
            </span>
          </Link>
          <Link className={styles.menuItem} href="/chat/quad">
            <span className={styles.menuIconLabel}>
              <ChatIcon name="grid" />
              Quad view
            </span>
          </Link>
          {/* #379: six cards need a monitor's width, so the option shows on wide screens only. */}
          <Link className={`${styles.menuItem} ${styles.menuWideOnly}`} href="/chat/six">
            <span className={styles.menuIconLabel}>
              <ChatIcon name="grid" />
              Six view
            </span>
          </Link>
          {onOpenWebinarCalendar ? (
            <a
              className={styles.menuItem}
              href={webinarCalendarHref ?? "/chat?page=calendar-of-events"}
              data-menu-webinar-calendar="true"
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
                  return;
                }
                event.preventDefault();
                close();
                onOpenWebinarCalendar();
              }}
            >
              <span className={styles.menuIconLabel}>
                <ChatIcon name="calendar" />
                Webinar calendar
              </span>
            </a>
          ) : (
            <Link className={styles.menuItem} href="/chat/calendar" data-menu-webinar-calendar="true">
              <span className={styles.menuIconLabel}>
                <ChatIcon name="calendar" />
                Webinar calendar
              </span>
            </Link>
          )}
          <button
            type="button"
            className={styles.menuItem}
            onClick={() => {
              close();
              window.dispatchEvent(new Event("chat-refresh-app"));
            }}
          >
            <span className={styles.menuIconLabel}>
              <ChatIcon name="refresh" />
              Refresh app
            </span>
          </button>
          <button
            type="button"
            className={styles.menuItem}
            onClick={() => {
              close();
              window.dispatchEvent(new Event("chat-open-install-guide"));
            }}
          >
            <span className={styles.menuIconLabel}>
              <ChatIcon name="phone" />
              Install on phone
            </span>
          </button>
        </>
      )}
    </ChatHeaderMenu>
  );
  if (phone) {
    const page = !inlineDm && pageTitle !== null;
    const title = inlineDm ? (dmView ?? "Direct message") : page ? pageTitle : searchOpen ? "Search" : juniper && room === "main" ? "LB Room" : roomTitle;
    const subtitle = inlineDm ? "Direct message" : aiPage ? "Private to you" : page ? "Page" : searchOpen ? `From ${roomTitle}` : juniper && juniper.theme !== "rowan" && !roomPaused ? juniper.caption : presence;
    return (
      <>
        <header
          className={styles.header}
          data-phone="true"
          data-dm={inlineDm || aiPage}
          data-push-prompt={pushPrompt !== "hidden" || undefined}
          data-help={Boolean(onToggleHelp) || undefined}
        >
          <button
            ref={navTrigger}
            type="button"
            className={styles.phoneIconButton}
            aria-label="Back to all chats"
            onClick={phoneBack}
          >
            <ChatIcon name="back" size={24} />
          </button>
          {unreadDms}
          {/* Tapping the title opens the info sheet too; the info button is the labelled control. */}
          <div className={styles.phoneTitle} onClick={openInfoOrSettings}>
            <h1 title={title}>{aiPage && <><DirectAiFace picture={bot?.picture} px={20} /> </>}{title}</h1>
            {/* #509: this room's live video is on: the subtitle is the button that opens the viewing room. */}
            {!juniper && onWatchLive && !inlineDm && !page && !searchOpen ? (
              <button
                type="button"
                className={styles.stageLivePhone}
                data-stage-watch-live
                aria-label="Live now. Watch live"
                onClick={(event) => {
                  event.stopPropagation();
                  onWatchLive();
                }}
              >
                <i aria-hidden="true" />
                LIVE · Watch
              </button>
            ) : (
            <small
              className={styles.onlineCount}
              data-live={!inlineDm && !page && !searchOpen && presenceReady && !roomPaused}
              data-room-description={(describes && !inlineDm && !page && !searchOpen) || undefined}
              aria-live="polite"
            >
              {!inlineDm && !page && !searchOpen && <i aria-hidden="true" />}
              {subtitle}
            </small>
            )}
          </div>
          <ChatPushPromptButton state={pushPrompt} className={styles.phoneIconButton} />
          {onToggleHelp && (
            <button
              type="button"
              className={`${styles.phoneIconButton} ${styles.phoneHelpButton}`}
              data-tour="bot" aria-label="Ask Booker Bot"
              title="Ask Booker Bot"
              aria-haspopup="dialog"
              aria-expanded={helpOpen}
              onClick={(event) => onToggleHelp(event.currentTarget)}
            >
              ?
            </button>
          )}
          <button
            ref={infoTrigger}
            type="button"
            className={styles.phoneIconButton}
            aria-label={infoLabel}
            aria-haspopup={aiPage ? undefined : "dialog"}
            aria-expanded={aiPage ? undefined : infoOpen}
            onClick={openInfoOrSettings}
          >
            <ChatIcon name="info" size={22} />
          </button>
        </header>
        {/* #415: Trader Radio under the Gainers header; elsewhere, a marker while it plays. */}
        <ChatRadio room={gainers && !inlineDm && !page} shape="bar" />
        {/* #578: direct link to the Short Selling News reports page (this room only). */}
        {/* The Booker Stock Club journal (this room only, for whoever has the room). */}
        {clubJournal && room === "club" && !inlineDm && !page && !searchOpen && <StockClubJournalLink shape="bar" />}
        {room === "short-selling-news" && !inlineDm && !page && !searchOpen && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "flex-end",
              padding: "0 14px",
              minHeight: 44,
              borderBottom: "1px solid var(--chat-line)",
              background: "var(--chat-panel)",
            }}
          >
            <Link
              href="/chat/short-selling-news"
              style={{
                display: "inline-flex",
                alignItems: "center",
                minHeight: 44,
                padding: "0 4px",
                color: "var(--chat-palm)",
                font: "600 13px/1 var(--chat-font-ui)",
                textDecoration: "underline",
                textUnderlineOffset: 2,
              }}
            >
              All reports
            </Link>
          </div>
        )}
        {listBarHost &&
          createPortal(
            <>
              {unreadDms}
              <ChatRadio shape="pill" />
              <ChatPushPromptButton state={pushPrompt} className={styles.phoneIconButton} />
              {onToggleHelp && (
                <button
                  type="button"
                  className={`${styles.phoneIconButton} ${styles.phoneHelpButton}`}
                  aria-label="Ask Booker Bot"
                  title="Ask Booker Bot"
                  aria-haspopup="dialog"
                  aria-expanded={helpOpen}
                  onClick={(event) => onToggleHelp(event.currentTarget)}
                >
                  ?
                </button>
              )}
              {bell}
              {menu}
            </>,
            listBarHost,
          )}
      </>
    );
  }
  // A DM or page's back arrow goes to the list of chats. Closing it shows the room behind; below
  // 1100px the room list is hidden, so the navigation opens too (and takes focus).
  const backToChats = (
    <button
      ref={navTrigger}
      type="button"
      className={styles.dmRoomBack}
      aria-label="Back to all chats"
      title="Back to all chats"
      onClick={() => {
        // Any new selection closes the page (#321).
        setRoomSelection((value) => value + 1);
        setDmTarget(null);
        setSearchOpen(false);
        if (window.matchMedia(COMPACT_LAYOUT).matches) setMobileNavOpen(true);
      }}
    >
      <span aria-hidden="true">←</span>
    </button>
  );
  const help = onToggleHelp && (
          <button
            type="button"
            className={`${styles.headerSearch} ${styles.headerInfo} ${styles.headerHelp}`}
            data-tour="bot" aria-label="Ask Booker Bot"
            title="Ask Booker Bot"
            aria-haspopup="dialog"
            aria-expanded={helpOpen}
            onClick={(event) => onToggleHelp(event.currentTarget)}
          >
            ?
          </button>
        );
  return (
    <header className={styles.header} data-dm={inlineDm || aiPage}>
      <div className={styles.compactBrand}>
        {!inlineDm && pageTitle !== null ? (
          <>
            {backToChats}
            <div className={styles.communityTitle}>
              <h1 title={pageTitle}>{aiPage && <><DirectAiFace picture={bot?.picture} px={26} /> </>}{pageTitle}</h1>
              {aiPage && <span className={styles.onlineCount}>Private to you</span>}
            </div>
          </>
        ) : inlineDm ? (
          <>
            {backToChats}
            {/* Clicking the name opens conversation info too; the info button is the labelled control. */}
            <div className={`${styles.communityTitle} ${styles.headerInfoTitle}`} onClick={openInfo}>
              <h1 title={dmView ?? undefined}>{dmView}</h1>
            </div>
          </>
        ) : (
          <>
            <button
              ref={navTrigger}
              type="button"
              className={styles.mobileNavArrow}
              aria-label="Open room navigation"
              aria-expanded={mobileNavOpen}
              aria-controls="chat-room-navigation"
              onClick={() => setMobileNavOpen(true)}
            >
              ←
            </button>
            {room === "social" ? (
              <span
                className={styles.lbMark}
                role="img"
                aria-label="Social community"
                title="Social community"
              >
                <SocialCommunityIcon />
              </span>
            ) : room === "whats-new" ? null : ( // What's New is for every member, so it wears no product's mark.
              <span
                className={styles.lbMark}
                aria-label={
                  gainers
                    ? "Gainers alerts"
                    : shortScoutRoom
                      ? "SHORTSCOUT Chat"
                      : room === "developers"
                        ? "Developers room"
                        : room === "lb-review"
                          ? "LB Review room"
                        : room === "runner-watch"
                          ? "Runner Watch room"
                        : room === "club"
                          ? "Booker Stock Club room"
                        : room === "webinars"
                          ? "Webinars room"
                        : room === "public-webinar"
                          ? "Public Webinar room"
                        : room === "club-recordings"
                          ? "Booker Stock Club recordings"
                        : room === "rockwell"
                          ? "Rockwell Webinar room"
                        : room === "rockwell-announcements"
                          ? "Rockwell Announcements"
                        : room === "ic-chat"
                          ? "IC Short Sellers Chat room"
                        : room === "ic-webinar"
                          ? "IC Short Sellers Webinar room"
                        : room === "bsc-inner-circle"
                          ? "BSC Inner Circle room"
                        : room === "ic-announcements"
                          ? "IC Short Sellers Announcements"
                        : room === "short-selling-news"
                          ? "Short Selling News"
                        : room === "sol-alerts"
                          ? "SOL Alerts"
                        : room === "options-alerts"
                          ? "The Options Guy Alerts"
                        : room === "ai-insights"
                          ? "AI Insights room"
                        : room === "admins"
                          ? "Admins room"
                        : room === "mgmt"
                          ? "Mgmt chat room"
                          : "Rob Booker Chat"
                }
                title={
                  gainers
                    ? "Gainers alerts"
                    : shortScoutRoom
                      ? "SHORTSCOUT Chat"
                      : room === "developers"
                        ? "Developers room"
                        : room === "lb-review"
                          ? "LB Review room"
                        : room === "runner-watch"
                          ? "Runner Watch room"
                        : room === "club"
                          ? "Booker Stock Club room"
                        : room === "webinars"
                          ? "Webinars room"
                        : room === "public-webinar"
                          ? "Public Webinar room"
                        : room === "club-recordings"
                          ? "Booker Stock Club recordings"
                        : room === "rockwell"
                          ? "Rockwell Webinar room"
                        : room === "rockwell-announcements"
                          ? "Rockwell Announcements"
                        : room === "ic-chat"
                          ? "IC Short Sellers Chat room"
                        : room === "ic-webinar"
                          ? "IC Short Sellers Webinar room"
                        : room === "bsc-inner-circle"
                          ? "BSC Inner Circle room"
                        : room === "ic-announcements"
                          ? "IC Short Sellers Announcements"
                        : room === "short-selling-news"
                          ? "Short Selling News"
                        : room === "sol-alerts"
                          ? "SOL Alerts"
                        : room === "options-alerts"
                          ? "The Options Guy Alerts"
                        : room === "ai-insights"
                          ? "AI Insights room"
                        : room === "admins"
                          ? "Admins room"
                        : room === "mgmt"
                          ? "Mgmt chat room"
                          : "Rob Booker Chat"
                }
              >
                {gainers ? "G" : shortScoutRoom ? "SS" : room === "developers" ? "D" : room === "lb-review" ? "R" : room === "runner-watch" ? "W" : room === "club" || room === "club-recordings" || room === "bsc-inner-circle" ? "BSC" : room === "webinars" ? "WEB" : room === "public-webinar" ? "PUB" : room === "rockwell" || room === "rockwell-announcements" ? "RW" : room === "ic-chat" || room === "ic-webinar" || room === "ic-announcements" || room === "short-selling-news" ? "IC" : room === "sol-alerts" ? "SOL" : room === "options-alerts" ? "OG" : room === "ai-insights" ? "AI" : room === "admins" ? "A" : room === "mgmt" ? "L" : "LB"}
                <span aria-hidden="true">
                  {gainers ? "↗" : shortScoutRoom ? "↘" : room === "developers" ? "💻" : room === "lb-review" ? "📈" : room === "runner-watch" ? "🔎" : room === "club" || room === "club-recordings" || room === "bsc-inner-circle" ? "★" : room === "webinars" || room === "public-webinar" ? "🎥" : room === "rockwell" || room === "rockwell-announcements" ? "🎥" : room === "ic-webinar" || room === "ic-announcements" ? "🎥" : room === "short-selling-news" ? "📰" : room === "options-alerts" || room === "sol-alerts" ? "📣" : room === "ic-chat" ? "↘" : room === "ai-insights" ? "✦" : room === "admins" || room === "mgmt" ? "🔒" : "🌴"}
                </span>
              </span>
            )}
            <div
              className={`${styles.communityTitle} ${styles.roomHeaderTitle} ${styles.headerInfoTitle}`}
              onClick={openInfo}
            >
              <h1 title={roomTitle}>{juniper?.host && room === "main" ? "LB Room" : roomTitle}</h1>
              {
                <span
                  className={styles.onlineCount}
                  data-live={presenceReady && !roomPaused}
                  data-paused={roomPaused || undefined}
                  data-room-description={describes || undefined}
                  aria-live="polite"
                >
                  <i aria-hidden="true" />
                  {juniper?.host && !roomPaused ? juniper.caption : presence}
                </span>
              }
            </div>
          </>
        )}
      </div>
      {/* #415: Trader Radio in the Gainers room; elsewhere, a marker while it plays. */}
      <ChatRadio room={gainers && !inlineDm && pageTitle === null} shape="header" />
      <div className={styles.headerActions}>
        {/* #502: this room's live video is on: one button to watch it (#505: in a tab of its own). */}
        {/* #509: a phone on its side has this wide header: the same button, opening the viewing room in place. */}
        {onWatchLive && !inlineDm && pageTitle === null ? (
          <button type="button" className={styles.stageLive} data-stage-watch-live onClick={onWatchLive}>
            <b>
              <i aria-hidden="true" />
              LIVE
            </b>
            <span>Watch live</span>
          </button>
        ) : (
          watchLive && !inlineDm && pageTitle === null && <StageWatchLive room={watchLive} juniper={!!juniper?.host} />
        )}
        {!juniper?.host && unreadDms}
        {gainers && !inlineDm && !popout && (
          <button
            type="button"
            className={styles.headerSearch}
            aria-label="Pop out Gainers"
            title="Pop out Gainers"
            onClick={openPopout}
          >
            ↗ <span>Pop out</span>
          </button>
        )}
        {/* #578: direct link to the Short Selling News reports page (this room only). */}
        {room === "short-selling-news" && !inlineDm && pageTitle === null && (
          <Link
            href="/chat/short-selling-news"
            className={`${styles.headerSearch} ${styles.headerReports}`}
          >
            All reports
          </Link>
        )}
        {/* The Booker Stock Club journal (this room only, for whoever has the room). */}
        {clubJournal && room === "club" && !inlineDm && pageTitle === null && <StockClubJournalLink shape="header" />}
        {/* #542 / #573: admins only: pop out chat only or (in stage rooms) the two-column host panel.
            Shown where the header has room for it (a wide window); see ChatOnlyPopoutButton.module.css. */}
        {chatOnly && !inlineDm && pageTitle === null && (
          <>
            <ChatOnlyPopoutButton room={room} className={styles.headerSearch} wideOnly />
            {isStageRoom(room) && (
              <HostPanelPopoutButton room={room} className={styles.headerSearch} label="Host panel" wideOnly />
            )}
          </>
        )}
        <SkipLatestButton
          className={styles.headerSearch}
          label="Latest"
          disabled={!inlineDm && (loading || !openingReady || skippingLatest)}
          atLatest={latestShown}
          onClick={jumpToLatest}
        />
        {!juniper?.host && <button
          type="button"
          className={styles.headerSearch}
          aria-label="Search chat"
          aria-pressed={searchOpen && !inlineDm}
          onClick={() => {
            setRoomSelection((value) => value + 1);
            setDmTarget(null);
            setSearchOpen(true);
          }}
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="6.5" />
            <path d="m16 16 4.5 4.5" />
          </svg>
          <span>Search chat</span>
        </button>}
        {member && (
          <button
            ref={infoTrigger}
            type="button"
            className={`${styles.headerSearch} ${styles.headerInfo}`}
            aria-label={infoLabel}
            title={infoLabel}
            aria-haspopup={aiPage ? undefined : "dialog"}
            aria-expanded={aiPage ? undefined : infoOpen}
            onClick={openInfoOrSettings}
          >
            {juniper?.host && !inlineDm && !pageTitle && !searchOpen
              ? <Members theme={juniper.theme} count={presenceReady ? chatterCount : undefined} online={juniper.online} messages={juniper.messages} />
              : <ChatIcon name="info" size={18} />}
          </button>
        )}
        {juniper?.host ? createPortal(
          <Bar theme={juniper.theme} view="Single" search={juniper.search} jump={juniper.jump}
            locationLabel={inlineDm ? dmView ?? "Direct messages" : pageTitle ?? (searchOpen ? "Search" : room === "main" ? "LB Room" : roomTitle)}>{juniper.theme !== "juniper" && unreadDms}{bell}{help}{menu}</Bar>, juniper.host
        ) : <>{help}{bell}{menu}</>}
      </div>
    </header>
  );
}

export default memo(ChatHeader);
