"use client";
import { recentOnline, studioLink } from "../juniper/layout";
import { Brand, Navigation } from "../juniper/lazy";
import { chatAvatarColor } from "@/lib/chatAvatar";
import type { ChatMember } from "@/lib/chatDirectMessages";
import { AvatarTile } from "../ChatAvatar";
import { CHAT_ROOMS, type ChatRoom, type PublicChatMessage } from "@/lib/publicChat";
import { roomNotifyLevel } from "@/lib/chatRoomNotify";
import { DEV_BOARD_LINK, showFeaturesLink } from "@/lib/chatDevBoard";
import { CHAT_USAGE_LINK, showChatUsageLink } from "@/lib/chatUsageLink";
import Link from "next/link";
import FindBox, { type FindActions } from "./FindBox";
import type { FindItem } from "@/lib/chatFind";
import dynamic from "next/dynamic";
import { readChatDraft } from "@/lib/chatRefreshDrafts";
import { Fragment, memo, useCallback, useLayoutEffect, useMemo, useState, type MouseEvent, type ReactNode, type RefObject } from "react";
import { foldedRoomTotals, isSidebarFoldGroup, type SidebarFoldGroup } from "@/lib/chatSidebarFold";
import { SIDEBAR_SECTIONS, SIDEBAR_ZONES, orderSidebarSections, sidebarZoneStarts, type SidebarSection } from "@/lib/chatSidebarOrder";
import { SIDEBAR_TOP_ROOM, firstWebinarRow, sidebarGroupsFor, sidebarSectionsFor, type SidebarProductRow } from "@/lib/chatSidebarGroups";
import { useSharedChatActivity } from "../ChatActivityContext";
import { chooseDualView } from "@/lib/chatDualView";
import ChatIcon from "../ChatIcon";
import ChatPins from "../ChatPins";
import StartDirectMessage from "../StartDirectMessage";
import {
  FoldHeading,
  setSidebarArranging,
  useSidebarArranging,
  useSidebarFolds,
  useSidebarOrder,
} from "../SidebarFold";
import SidebarArrange, { ArrangeButton } from "../SidebarArrange";
import type { ChatPage, ChatPageSuggestion } from "@/lib/chatPages";
import type { SidebarPins } from "@/lib/chatFavorite";
import { isResearchPage, RESEARCH_PAGE } from "@/lib/club/reports";
import {
  FAQ_CHAT_PAGE,
  GAINERS_TABLE_PAGE,
  NEW_CHAT_PAGE,
  NEWS_FEED_PAGE,
  WAITING_CHAT_PAGES,
} from "../hooks/useChatPages";
import { chatAppsIn, GOAL_GRID_ROW, INNER_CIRCLE_UPGRADE_ROW, isGamesApp, sidebarRowsIn, type ChatAppId } from "@/lib/chatApps";
import { DEVELOPERS_LINK_LABEL, DEVELOPERS_PAGE_HREF } from "@/lib/chatDeveloperAccess";
import type { GoLiveScheduleInput } from "@/lib/chatWebinarSchedule";
import styles from "../PublicChat.module.css";

// #563: admin-only "Go live" webinar list; loaded dynamically so members download none of its code or data.
// Rendered with the page (not after it), so the sidebar never grows under a page that has already
// scrolled to a linked message.
const GoLiveNav = dynamic(() => import("./GoLiveNav"));

// #546: room navigation groups live in lib/chatSidebarGroups.ts (shared with RoomQuickSwitcher).
const WHATS_NEW_LABEL = CHAT_ROOMS.find((option) => option.slug === SIDEBAR_TOP_ROOM)?.label ?? "What's New?";
// #601: remember sidebar scrollTop across room-view remounts and hidden <Activity> switches.
// One value for the page: the phone and desktop lists are the same element, and the page can
// switch between the two layouts while it starts up.
let savedNavScrollTop = 0;
// Juniper: the room last seen on air, so its row does not blink while a newly opened room asks again.
let lastBroadcast: ChatRoom | undefined;
// Where each list element was when this code last looked, to spot a scroll made in between.
const navLastSeen = new WeakMap<HTMLElement, number>();

/** Short sidebar name: the group heading already names the product. */
function NavRoomLabel({ slug, label, short }: { slug: string; label: string; short?: string }) {
  // #541: a group's own short name for the room ("Webinar" under Rockwell Team). A screen reader
  // hears the rest of the full name too, as "LB announcements" does below.
  if (short)
    return (
      <>
        {short}
        <span className={styles.srOnly}> ({label})</span>
      </>
    );
  if (slug === "social")
    return (
      <span className={styles.socialRoomLabel}>
        Social <small>(LB + SS)</small>
      </span>
    );
  if (slug === "gainers") return <>Gainers</>;
  const kind = slug.endsWith("-announcements")
    ? " announcements"
    : slug.endsWith("-recordings")
      ? " recordings"
      : "";
  return kind ? (
    <>
      {/* #537: "Booker Stock Club Recordings" is "Booker Stock Club" here; "LB Recordings" is "LB". */}
      {label.replace(/ (Announcements|Recordings)$/, "")}
      <span className={styles.srOnly}>{kind}</span>
    </>
  ) : (
    <>{label}</>
  );
}

type DmTarget = { id: string; name: string };

export type RoomNavProps = FindActions & {
  linden: boolean;
  juniper?: boolean;
  layout?: string | null;
  onlineRows?: { ids: Set<string>; messages: readonly PublicChatMessage[] };
  liveHere?: boolean;
  phoneWatch?: () => void;
  watchHost?: HTMLElement | null;
  navRef: RefObject<HTMLElement | null>;
  room: ChatRoom;
  roomCaption: string;
  roomPaused: boolean;
  roomDenied: boolean;
  gainers: boolean;
  announcement: boolean;
  popout: boolean;
  member: ChatMember | null;
  allowedRooms: ChatRoom[];
  /** Chat admin (profiles.role); only admins get the Features link to the dev board (D-242). */
  isAdmin: boolean;
  /** #563: whether live video is configured on the server (passed from PublicChat). */
  stageVideo?: boolean;
  /** Server-verified chat owner who may open the browser Studio. */
  studioHost?: boolean;
  /** Rooms whose members can watch the Studio. */
  studioMemberRooms?: readonly ChatRoom[];
  /** Admin-only real webinar schedule for the sidebar Go live list; undefined for members or on DB fallback. */
  goLiveSchedule?: GoLiveScheduleInput;
  /** The member's pins as the server read them for the first drawing (the first chat page only). */
  initialPins?: SidebarPins;
  canLinkShortScout: boolean;
  hasShortScoutSignIn?: boolean;
  roomCounts: Partial<Record<ChatRoom, number>> | undefined;
  presenceReady: boolean;
  chatterCount: number;
  mobileReplies: boolean;
  mobileNavOpen: boolean;
  replyOpen: boolean;
  inlineDm: boolean;
  searchOpen: boolean;
  /** A send or admin action is running, so room links stay put. */
  navigationBusy: boolean;
  saveSnapshot: () => void;
  onNavigate: (room: ChatRoom) => void;
  findDms: readonly DmTarget[];
  focusFindDestination: RefObject<boolean>;
  setSearchOpen: (open: boolean) => void;
  setMobileNavOpen: (open: boolean) => void;
  setRoomSelection: (update: (value: number) => number) => void;
  setDmTarget: (target: DmTarget | null) => void;
  setDmSidebarHost: (node: HTMLDivElement | null) => void;
  /** UI-PHONE-NAV: on a phone this list is the home screen, with its own top bar. */
  phone: boolean;
  /**
   * Plain /chat before the page knows its screen (the server's drawing): the phone's top bar and
   * the sidebar's own top are both drawn, and the stylesheet shows the one for this screen
   * (PublicChat.module.css, data-phone-start). So a phone's first drawing is already its list.
   */
  phoneStart?: boolean;
  setListBarHost: (node: HTMLDivElement | null) => void;
  /** An info or settings sheet is open over the page (it is modal). */
  sheetOpen: boolean;
  /** LB-PAGES (#321): the Pages section below Recordings (null: not shown). */
  pages: ChatPage[] | null;
  canManagePages: boolean;
  /** #329: this member's own suggestions, marked in their list. */
  pageSuggestions: ChatPageSuggestion[];
  /** #329: for an admin, how many suggestions are waiting for approval. */
  waitingPageCount: number;
  /** #332: the FAQ row directly under What's New (members, not guests). */
  showFaq: boolean;
  /** #384: the Gainers Table and News Feed rows under Gainers (anyone with the Gainers room and a name). */
  showGainersPages?: boolean;
  /** The Research row under Booker Stock Club (whoever has the club room and a name). */
  showResearch?: boolean;
  showJournal?: boolean;
  showSecurityChecks?: boolean;
  /**
   * #406: the apps this member may use (the server decided, lib/chatApps.server.ts), listed in the
   * Apps section below the rooms. Each opens as a page with its own id (the Reader: "reader").
   */
  apps?: readonly ChatAppId[];
  /** The "Upgrade to Inner Circle" link, last in Apps (the server decided: canSeeUpgradeRow). */
  showInnerCircleUpgrade?: boolean;
  /** The "Goal Grid" link in Apps, after the apps (the server decided: canUseGoalGrid). */
  showGoalGrid?: boolean;
  /** #454: the Developers link (/chat/developers) in Pages, for accounts with developer access. */
  showDevelopersLink?: boolean;
  /** #549: false for public-webinar-only sign-ins (hides Start New DM). */
  canUseDms?: boolean;
  /** The page on screen, if any. */
  openPageId: string | null;
  onOpenPage: (id: string) => void;
};

/** First two visible words, skipping standalone punctuation such as the + in Chat + Webinars. */
function roomInitials(label: string) {
  return label.split(/\s+/).filter((word) => word && word !== "+" && word !== "&")
    .slice(0, 2).map((word) => word[0]).join("").toUpperCase();
}

function LindenBrand() {
  return (
    <a className={styles.lindenLogo} href="/chat" onClick={() => chooseDualView(false)}>
      {/* Juniper's chat path, kept inline because its icon module is private to that layout. */}
      <i>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 4h18v13H9l-5 4v-4H3Z" />
        </svg>
      </i>
      Booker App
    </a>
  );
}

/** The room sidebar: pins, room groups, search, new DM and the DM list host. Members and
 * settings live in the info sheets (SIDEBAR-REST). */
function RoomNav({
  linden, juniper, layout, onlineRows, liveHere, watchHost, phoneWatch,
  navRef,
  room,
  roomCaption,
  roomPaused,
  roomDenied,
  gainers,
  announcement,
  popout,
  member,
  allowedRooms,
  isAdmin,
  stageVideo = false,
  studioHost = false,
  studioMemberRooms,
  goLiveSchedule,
  initialPins,
  canLinkShortScout,
  hasShortScoutSignIn = false,
  roomCounts,
  presenceReady,
  chatterCount,
  mobileReplies,
  mobileNavOpen,
  replyOpen,
  inlineDm,
  searchOpen,
  navigationBusy,
  saveSnapshot,
  onNavigate,
  onFindSearch,
  onAsk,
  findDms,
  focusFindDestination,
  setSearchOpen,
  setMobileNavOpen,
  setRoomSelection,
  setDmTarget,
  setDmSidebarHost,
  phone,
  phoneStart = false,
  setListBarHost,
  sheetOpen,
  pages,
  canManagePages,
  pageSuggestions,
  waitingPageCount,
  showFaq,
  showGainersPages,
  showResearch = false,
  showJournal = false,
  showSecurityChecks = false,
  apps,
  showInnerCircleUpgrade = false,
  showGoalGrid = false,
  showDevelopersLink = false,
  canUseDms = true,
  openPageId,
  onOpenPage,
}: RoomNavProps) {
  // The Games link is fetched ahead only once the pointer or a finger reaches its row. The link does
  // that itself (prefetch on), so the room list needs no router of its own and still draws without one.
  const [gamesWarm, setGamesWarm] = useState(false);
  // The Calendar of Events app is not listed here: its page has its own row at the top.
  // The games (the Crossword among them) share one Games row, a link to the games library.
  const appRows = sidebarRowsIn(apps);
  // A game open as a chat page (the Crossword's own link) counts as the Games row being open.
  const gameOpen = !!openPageId && chatAppsIn([openPageId]).some(isGamesApp);
  // ROOM-NOTIFY: muted rooms are dimmed with a small mark; their badge is already 0 in roomCounts.
  const activityData = useSharedChatActivity().data;
  const roomLevels = activityData.roomLevels;
  const mentionCounts = activityData.roomCounts;
  const { visibleGroups, more } = useMemo(
    () => sidebarSectionsFor(sidebarGroupsFor(allowedRooms, { isAdmin, hasShortScoutSignIn }).map(group =>
      showJournal && group.fold === "rockwell" && group.lockedProduct
        ? { ...group, lockedProduct: false, rows: [] } : group)),
    [allowedRooms, isAdmin, hasShortScoutSignIn, showJournal],
  );
  const groupTotals = useMemo(
    () =>
      Object.fromEntries(
        visibleGroups.map((group) => [
          group.fold,
          foldedRoomTotals(group.slugs, roomCounts, mentionCounts, allowedRooms),
        ]),
      ),
    [visibleGroups, roomCounts, mentionCounts, allowedRooms],
  );
  const roomHref = (slug: ChatRoom) => `/chat?room=${slug}${popout ? "&popout=1" : ""}`;
  // #644: the Calendar of Events sits at the top, right under What's New and above FAQ, for everyone
  // who has it; it leaves the Pages list so it shows once.
  const calendarPage = pages?.find((page) => page.kind === "webinar-calendar") ?? null;
  // #663: the group holding the row that is marked as the current one (none for the rows without a
  // heading, a DM, or search). It shows open so the mark can be seen.
  // Only a page with a row under the Pages heading opens that group: the Calendar of Events and the FAQ
  // have their rows at the top, and a page opened some other way has no row to mark.
  const pageRowIds = new Set<string>(
    pages
      ? [
          ...pages.filter((page) => page.id !== calendarPage?.id).map((page) => page.id),
          ...pageSuggestions.map((page) => page.id),
          ...(waitingPageCount > 0 ? [WAITING_CHAT_PAGES] : []),
          NEW_CHAT_PAGE,
        ]
      : [],
  );
  const hasGainersGroup = visibleGroups.some((group) => group.fold === "gainers");
  const roomGroup =
    visibleGroups.find((group) => group.rows.some((row) => row.slug === room && !row.locked))?.fold ?? null;
  const currentGroup: SidebarFoldGroup | null = openPageId
    ? gameOpen || appRows.some((app) => app.id === openPageId)
      ? "apps"
      : openPageId === GAINERS_TABLE_PAGE || openPageId === NEWS_FEED_PAGE
        ? hasGainersGroup
          ? "gainers"
          : null
        : openPageId === "rockwell-journal" ? "rockwell"
        : isResearchPage(openPageId)
          ? "club"
        : pageRowIds.has(openPageId)
          ? "pages"
          : null
    : searchOpen || inlineDm
      ? null
      : roomGroup;
  // D-324: folded groups (this person, this device) and what a folded heading adds up.
  const { folded, setFolded, setAllFolded } = useSidebarFolds(member?.id, currentGroup);
  // #663: this person's own order of the sections, and whether the Arrange panel is open.
  const order = useSidebarOrder(member?.id);
  const arranging = useSidebarArranging();
  const [broadcast, setBroadcast] = useState(lastBroadcast);
  const showBroadcast = useCallback((slug?: ChatRoom) => setBroadcast((lastBroadcast = slug)), []);
  const desktopJuniper = juniper && !mobileReplies && !phone;
  const live = desktopJuniper ? broadcast : undefined;
  const studio = desktopJuniper && studioLink(studioHost, studioMemberRooms, allowedRooms);
  const [known, setKnown] = useState<Partial<Record<ChatRoom, boolean>>>({});
  // Go live and Pinned draw nothing when there is nothing in them; each says whether it is on screen.
  const [goLiveShown, setGoLiveShown] = useState(false);
  const [pinsShown, setPinsShown] = useState(false);
  const listedPages = calendarPage
    ? (pages ?? []).filter((page) => page.id !== calendarPage.id)
    : (pages ?? []);
  const renderPageRow = (page: ChatPage) => (
    <a
      key={page.id}
      href={`/chat?page=${encodeURIComponent(page.slug)}`}
      onClick={(event) => {
        event.preventDefault();
        if (navigationBusy) return;
        if (openPageId !== page.id) saveSnapshot();
        setSearchOpen(false);
        onOpenPage(page.id);
      }}
      aria-current={openPageId === page.id ? "page" : undefined}
      data-chat-page={page.slug}
    >
      <span
        className={styles.roomMark}
        aria-hidden="true"
        data-initials={roomInitials(page.name)}
        style={{ background: chatAvatarColor(page === calendarPage ? "group:top" : "group:pages") }}
      />
      <span className={styles.roomRowText}>{page.name}</span>
    </a>
  );
  // A phone's list shows each room's unsent draft, read when the list opens.
  const [drafts, setDrafts] = useState<Partial<Record<ChatRoom, string>>>({});
  useLayoutEffect(() => {
    if (!phone || !mobileNavOpen || !member) return;
    const next: Partial<Record<ChatRoom, string>> = {};
    try {
      for (const slug of allowedRooms) {
        const text = readChatDraft(window.sessionStorage, member.id, `room:${slug}`).trim();
        if (text) next[slug] = text;
      }
    } catch {
      /* Storage can be disabled; the list just shows no drafts. */
    }
    setDrafts((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
  }, [phone, mobileNavOpen, member, allowedRooms]);
  // #601: restore the sidebar's last scroll position on mount, when the list opens, or when a kept room view becomes visible.
  useLayoutEffect(() => {
    const node = navRef.current;
    if (!node) return;
    // Only a visible list can take a scroll position (a closed compact list is display:none),
    // so this runs again when the list opens. Zero is restored too: it is the member's latest choice.
    if (node.clientHeight > 0) {
      const seen = navLastSeen.get(node);
      // The list was scrolled since we last looked (or before the page finished starting up, on a
      // slow device) and its scroll event has not arrived yet: that is the newest position, so keep
      // it instead of putting an old one back.
      if (node.scrollTop !== 0 && node.scrollTop !== seen) savedNavScrollTop = node.scrollTop;
      else node.scrollTop = savedNavScrollTop;
      navLastSeen.set(node, node.scrollTop);
    }
    const remember = () => {
      if (node.clientHeight <= 0) return;
      savedNavScrollTop = node.scrollTop;
      navLastSeen.set(node, node.scrollTop);
    };
    node.addEventListener("scroll", remember, { passive: true });
    return () => {
      remember();
      node.removeEventListener("scroll", remember);
    };
  }, [navRef, phone, mobileNavOpen]);
  // #663: the list as sections, so each person can put them in their own order. Standard order:
  // lib/chatSidebarOrder.ts. A section is only here when this person may see it, as before.
  const sections: Partial<Record<SidebarSection, { label: string; node: ReactNode; unlisted?: boolean }>> =
    {};
  if (isAdmin && !popout)
    sections.golive = {
      label: "Go live",
      unlisted: !goLiveShown,
      node: (
        <GoLiveNav
          memberId={member?.id}
          stageVideo={stageVideo}
          studioHost={studioHost}
          studioMemberRooms={studioMemberRooms}
          allowedRooms={allowedRooms}
          schedule={goLiveSchedule}
          onChecked={juniper ? setKnown : undefined}
          onShown={setGoLiveShown}
        />
      ),
    };
  if (member)
    sections.pinned = {
      label: "Pinned",
      unlisted: !pinsShown,
      node: (
        <ChatPins
          key={`pins:${member.id}`}
          memberId={member.id}
          initial={initialPins}
          onShown={setPinsShown}
          onNavigate={(pin) => {
            if (pin.kind === "page") {
              if (navigationBusy) return;
              if (openPageId !== pin.page) saveSnapshot();
              setSearchOpen(false);
              onOpenPage(pin.page);
              return;
            }
            saveSnapshot();
            setSearchOpen(false);
            setMobileNavOpen(false);
            if (pin.kind === "room") {
              setRoomSelection((value) => value + 1);
              setDmTarget(null);
              onNavigate(pin.room);
            } else window.dispatchEvent(new CustomEvent("chat-open-dm", { detail: pin.conversationId }));
          }}
        />
      ),
    };
  const selectRoom = (event: MouseEvent<HTMLAnchorElement> | null, slug: ChatRoom) => {
    setRoomSelection((value) => value + 1);
    setDmTarget(null);
    if (slug === room) {
      event?.preventDefault();
      setSearchOpen(false);
      setMobileNavOpen(false);
      return;
    }
    if (navigationBusy) {
      event?.preventDefault();
      return;
    }
    if (event && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) return;
    event?.preventDefault();
    saveSnapshot();
    onNavigate(slug);
    setMobileNavOpen(false);
  };
  const webinar = useMemo(() => {
    const sections = orderSidebarSections(order.saved, visibleGroups.map(group => group.fold));
    return firstWebinarRow(sections.flatMap(id => visibleGroups.filter(group => group.fold === id)), roomDenied ? room : undefined);
  }, [order.saved, visibleGroups, roomDenied, room]);
  const renderRoomRow = (option: SidebarProductRow, productFold = "top", membership = false) => {
    const isLocked = option.locked || (roomDenied && option.slug === room);
    const lockedHref =
      option.lockedTarget === "access" && productFold
        ? `/chat/access?product=${productFold}${popout ? "&popout=1" : ""}`
        : option.lockedTarget === "shortscout-recovery" ||
            ((option.slug === "shortscout" || option.slug === "ai-insights") &&
              option.lockedTarget !== "access")
          ? `/api/chat/login/start?${canLinkShortScout ? "link=1&" : ""}room=${option.slug}${popout ? "&popout=1" : ""}`
          : `/login?next=${encodeURIComponent(roomHref(option.slug))}`;
    const lockedTitle =
      option.lockedTarget === "access" ? "Get access to this product" : "Sign in with this membership";
    return (
      <Fragment key={option.slug}>
        {isLocked ? (
          <Link key={option.slug} href={lockedHref} title={lockedTitle} data-membership={membership || undefined} aria-label={membership ? `${option.label}, locked` : undefined} data-locked="true">
            <span
              className={styles.roomMark}
              aria-hidden="true"
              data-initials={roomInitials(option.short ?? option.label)}
              style={{ background: chatAvatarColor(membership ? "group:more" : `group:${productFold}`) }}
            />
            {/* The same text wrapper as an open room, so a locked row lines up with the rest. */}
            <span className={styles.roomRowText}>
              <NavRoomLabel slug={option.slug} label={option.label} short={option.short} />
            </span>{" "}
            <ChatIcon name="lock" size={14} />
          </Link>
        ) : (
          <Link
            key={option.slug}
            data-tour={webinar?.slug === option.slug && !folded.has(webinar.fold) ? "live" : undefined}
            data-tour-label={webinar?.slug === option.slug ? webinar.label : undefined}
            href={roomHref(option.slug)}
            scroll={false}
            onClick={(event) => selectRoom(event, option.slug)}
            aria-current={
              !searchOpen && !inlineDm && !openPageId && room === option.slug ? "page" : undefined
            }
            data-live={live === option.slug || undefined}
            data-unread={(roomCounts?.[option.slug] ?? 0) > 0 || undefined}
            data-muted={roomNotifyLevel(roomLevels, option.slug) === "muted" || undefined}
          >
            <span
              className={styles.roomMark}
              aria-hidden="true"
              data-initials={roomInitials(option.short ?? option.label)}
              style={{ background: chatAvatarColor(membership ? "group:more" : `group:${productFold}`) }}
            />
            <span className={styles.roomRowText}>
              <NavRoomLabel slug={option.slug} label={option.label} short={option.short} />
              {phone && drafts[option.slug] && (
                <small className={styles.roomDraft}>
                  <span>Draft:</span> {drafts[option.slug]}
                </small>
              )}
              {option.slug === room && (
                <small className={styles.roomCaption} aria-live="polite">
                  {roomCaption}
                  {(roomPaused || !(gainers || announcement)) && (
                    <span className={styles.roomOnline}>
                      {" · "}
                      {roomPaused ? "Paused" : presenceReady ? `${chatterCount} online` : "Connecting…"}
                    </span>
                  )}
                </small>
              )}
            </span>
            {live === option.slug && (
              <span className={styles.activityBadge} data-broadcast={layout === "rowan" || undefined}>{live === room && layout !== "rowan" ? "Live" : "On air"}</span>
            )}
            {roomNotifyLevel(roomLevels, option.slug) === "muted" && (
              <span className={styles.roomMuted} title="Muted" aria-label="Muted">
                <ChatIcon name="bellOff" size={14} />
              </span>
            )}
            {(roomCounts?.[option.slug] ?? 0) > 0 && (
              <span
                className={styles.activityBadge}
                aria-label={`${roomCounts?.[option.slug]} unread messages`}
              >
                {roomCounts?.[option.slug]}
              </span>
            )}
          </Link>
        )}
        {/* #371: the Gainers Table sits directly under the Gainers room, for the same members. */}
        {option.slug === "gainers" && (showGainersPages ?? showFaq) && !option.locked && (
          <a
            href={`/chat?page=${GAINERS_TABLE_PAGE}`}
            onClick={(event) => {
              event.preventDefault();
              if (navigationBusy) return;
              if (openPageId !== GAINERS_TABLE_PAGE) saveSnapshot();
              setSearchOpen(false);
              onOpenPage(GAINERS_TABLE_PAGE);
            }}
            aria-current={openPageId === GAINERS_TABLE_PAGE ? "page" : undefined}
            data-chat-gainers-table
          >
            <span
              className={styles.roomMark}
              aria-hidden="true"
              data-initials="GT"
              style={{ background: chatAvatarColor("group:gainers") }}
            />
            <span className={styles.roomRowText}>Gainers Table</span>
          </a>
        )}
        {/* #383: the News Feed sits right under the Gainers Table, for the same members. */}
        {option.slug === "gainers" && (showGainersPages ?? showFaq) && !option.locked && (
          <a
            href={`/chat?page=${NEWS_FEED_PAGE}`}
            onClick={(event) => {
              event.preventDefault();
              if (navigationBusy) return;
              if (openPageId !== NEWS_FEED_PAGE) saveSnapshot();
              setSearchOpen(false);
              onOpenPage(NEWS_FEED_PAGE);
            }}
            aria-current={openPageId === NEWS_FEED_PAGE ? "page" : undefined}
            data-chat-news-feed
          >
            <span
              className={styles.roomMark}
              aria-hidden="true"
              data-initials="NF"
              style={{ background: chatAvatarColor("group:gainers") }}
            />
            <span className={styles.roomRowText}>News Feed</span>
          </a>
        )}
      </Fragment>
    );
  };
  if (allowedRooms.includes(SIDEBAR_TOP_ROOM) || calendarPage || showFaq || studio)
    sections.top = {
      label: "Top links",
      node: (
        <>
          {allowedRooms.includes(SIDEBAR_TOP_ROOM) &&
            renderRoomRow({ slug: SIDEBAR_TOP_ROOM, label: WHATS_NEW_LABEL, locked: false })}
          {studio && (
            <a href={"/chat/studio?room=" + studio} data-juniper-studio>
              <span
                className={styles.roomMark}
                aria-hidden="true"
                data-initials="TS"
                style={{ background: chatAvatarColor("group:top") }}
              />
              <span className={styles.roomRowText}>The Studio</span>
            </a>
          )}
          {calendarPage && renderPageRow(calendarPage)}
          {showFaq && (
            <a
              href={`/chat?page=${FAQ_CHAT_PAGE}`}
              onClick={(event) => {
                event.preventDefault();
                if (navigationBusy) return;
                if (openPageId !== FAQ_CHAT_PAGE) saveSnapshot();
                setSearchOpen(false);
                onOpenPage(FAQ_CHAT_PAGE);
              }}
              aria-current={openPageId === FAQ_CHAT_PAGE ? "page" : undefined}
              data-chat-faq
            >
              <span
                className={styles.roomMark}
                aria-hidden="true"
                data-initials="F"
                style={{ background: chatAvatarColor("group:top") }}
              />
              <span className={styles.roomRowText}>FAQ</span>
            </a>
          )}
        </>
      ),
    };
  for (const group of visibleGroups) {
    const groupFolded = folded.has(group.fold);
    sections[group.fold] = {
      label: group.label,
      node: (
        <>
          <div className={styles.navHeading}
            data-tour={SIDEBAR_ZONES[group.fold] === "membership" && group.rows.some(row => !row.locked) ? "rooms" : undefined}
            data-sidebar-group={group.fold}>
            <FoldHeading
              tourLive={groupFolded && webinar?.fold === group.fold ? webinar.label : undefined}
              group={group.fold}
              label={group.label}
              folded={groupFolded}
              onToggle={(value) => setFolded(group.fold, value)}
              current={currentGroup === group.fold}
              unread={groupTotals[group.fold]?.unread}
              mention={groupTotals[group.fold]?.mention}
            />
          </div>
          {/* Keep the live room reachable even when its section is folded. */}
          {group.rows.map((row) => (!groupFolded || row.slug === live) && renderRoomRow(row, group.fold))}
          {!groupFolded && group.fold === "rockwell" && showJournal && (
            <a href="/chat?page=rockwell-journal" aria-current={openPageId === "rockwell-journal" ? "page" : undefined}
              onClick={(event) => {
                event.preventDefault();
                if (navigationBusy) return;
                if (openPageId !== "rockwell-journal") saveSnapshot();
                setSearchOpen(false);
                onOpenPage("rockwell-journal");
              }}>
              <span className={styles.roomMark} aria-hidden="true" data-initials="J" style={{ background: "var(--chat-palm)" }} />
              <span className={styles.roomRowText}>Journal</span>
            </a>
          )}
          {!groupFolded && group.fold === "club" && showResearch && (
            <a
              href={`/chat?page=${RESEARCH_PAGE}`}
              onClick={(event) => {
                event.preventDefault();
                if (navigationBusy) return;
                if (openPageId !== RESEARCH_PAGE) saveSnapshot();
                setSearchOpen(false);
                onOpenPage(RESEARCH_PAGE);
              }}
              aria-current={isResearchPage(openPageId) ? "page" : undefined}
              data-chat-research
            >
              <span
                className={styles.roomMark}
                aria-hidden="true"
                data-initials="R"
                style={{ background: chatAvatarColor("group:club") }}
              />
              <span className={styles.roomRowText}>Research</span>
            </a>
          )}
          {!groupFolded && group.fold === "community" && showFeaturesLink(isAdmin) && (
            <a {...DEV_BOARD_LINK} data-locked="true" aria-label="Features (private, opens in a new tab)">
              <span
                className={styles.roomMark}
                aria-hidden="true"
                data-initials="F"
                style={{ background: chatAvatarColor("group:community") }}
              />
              <span className={styles.roomRowText}>Features</span> <ChatIcon name="lock" size={14} />
            </a>
          )}
          {!groupFolded && group.fold === "admin" && showChatUsageLink(isAdmin) && (
            <a
              {...CHAT_USAGE_LINK}
              data-locked="true"
              data-sidebar-chat-usage="true"
              aria-label="Chat usage (admins only, opens in a new tab)"
            >
              <span
                className={styles.roomMark}
                aria-hidden="true"
                data-initials="CU"
                style={{ background: chatAvatarColor("group:admin") }}
              />
              <span className={styles.roomRowText}>Chat usage</span> <ChatIcon name="lock" size={14} />
            </a>
          )}
          {!groupFolded && group.fold === "admin" && isAdmin && (
            <a
              href="/chat/pairs"
              target="_blank"
              rel="noopener noreferrer"
              data-locked="true"
              data-sidebar-pairs="true"
              aria-label="Pairs (admins only, opens in a new tab)"
            >
              <span
                className={styles.roomMark}
                aria-hidden="true"
                data-initials="P"
                style={{ background: chatAvatarColor("group:admin") }}
              />
              <span className={styles.roomRowText}>Pairs</span> <ChatIcon name="lock" size={14} />
            </a>
          )}
        </>
      ),
    };
  }
  if (appRows.length > 0 || showInnerCircleUpgrade || showGoalGrid)
    sections.apps = {
      label: "Apps",
      node: (
        <>
          <div className={styles.navHeading} data-sidebar-group="apps">
            <FoldHeading
              group="apps"
              label="Apps"
              folded={folded.has("apps")}
              current={currentGroup === "apps"}
              onToggle={(value) => setFolded("apps", value)}
            />
          </div>
          {!folded.has("apps") &&
            appRows.map((app) => !app.app ? (
              // The games library is a page of its own. An in-app link (no whole-page reload), fetched
              // ahead when the pointer or a finger reaches the row; it carries the room to come back to.
              <Link key={app.id} href={`${app.href}?from=${room}`} prefetch={gamesWarm} onPointerEnter={() => setGamesWarm(true)} onFocus={() => setGamesWarm(true)} data-chat-games aria-current={gameOpen ? "page" : undefined}>
                <span
                  className={styles.roomMark}
                  aria-hidden="true"
                  data-initials={roomInitials(app.label)}
                  style={{ background: chatAvatarColor("group:apps") }}
                />
                <span className={styles.roomRowText}>{app.label}</span>
              </Link>
            ) : (
              <a
                key={app.id}
                href={app.href}
                // An app that is a site of its own opens there, in a new tab.
                {...(app.newTab ? { target: "_blank", rel: "noopener" } : {})}
                onClick={(event) => {
                  if (app.newTab || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  if (navigationBusy) return;
                  if (openPageId !== app.id) saveSnapshot();
                  setSearchOpen(false);
                  onOpenPage(app.id);
                }}
                aria-current={openPageId === app.id ? "page" : undefined}
                data-chat-app={app.id}
              >
                <span
                  className={styles.roomMark}
                  aria-hidden="true"
                  data-initials={roomInitials(app.label)}
                  style={{ background: chatAvatarColor("group:apps") }}
                />
                <span className={styles.roomRowText}>{app.label}</span>
              </a>
            ))}
          {/* The Goal Grid is a page of its own (never the current item here): an in-app link, not fetched ahead. */}
          {!folded.has("apps") && showGoalGrid && (
            <Link href={GOAL_GRID_ROW.href} prefetch={false} data-chat-app-link={GOAL_GRID_ROW.id}>
              <span
                className={styles.roomMark}
                aria-hidden="true"
                data-initials={roomInitials(GOAL_GRID_ROW.label)}
                style={{ background: chatAvatarColor("group:apps") }}
              />
              <span className={styles.roomRowText}>{GOAL_GRID_ROW.label}</span>
            </Link>
          )}
          {/* A plain link to the upgrade page, which is a page of its own (never the current item here). */}
          {!folded.has("apps") && showInnerCircleUpgrade && (
            <a href={INNER_CIRCLE_UPGRADE_ROW.href} data-chat-app-link={INNER_CIRCLE_UPGRADE_ROW.id}>
              <span
                className={styles.roomMark}
                aria-hidden="true"
                data-initials={roomInitials(INNER_CIRCLE_UPGRADE_ROW.label)}
                style={{ background: chatAvatarColor("group:apps") }}
              />
              <span className={styles.roomRowText}>{INNER_CIRCLE_UPGRADE_ROW.label}</span>
            </a>
          )}
        </>
      ),
    };
  if (pages)
    sections.pages = {
      label: "Pages",
      node: (
        <>
          <div className={styles.navHeading} data-sidebar-group="pages">
            {/* Pages carry no unread counts; a folded heading shows only an admin's waiting count (#329). */}
            <FoldHeading
              group="pages"
              label="Pages"
              folded={folded.has("pages")}
              current={currentGroup === "pages"}
              onToggle={(value) => setFolded("pages", value)}
            >
              {folded.has("pages") && waitingPageCount > 0 && (
                <span className={styles.pagesWaitingCount} data-pages-waiting-count={waitingPageCount}>
                  {waitingPageCount}
                  <span className={styles.srOnly}> waiting for approval</span>
                </span>
              )}
            </FoldHeading>
          </div>
          {!folded.has("pages") && listedPages.map(renderPageRow)}
          {!folded.has("pages") &&
            pageSuggestions.map((page) => (
              <a
                key={page.id}
                href="/chat"
                onClick={(event) => {
                  event.preventDefault();
                  if (navigationBusy) return;
                  if (openPageId !== page.id) saveSnapshot();
                  setSearchOpen(false);
                  onOpenPage(page.id);
                }}
                aria-current={openPageId === page.id ? "page" : undefined}
                data-chat-page-suggestion={page.status}
              >
                <span
                  className={styles.roomMark}
                  aria-hidden="true"
                  data-initials={roomInitials(page.name)}
                  style={{ background: chatAvatarColor("group:pages") }}
                />
                <span className={styles.roomRowText}>
                  {page.name}
                  <small className={styles.pageSuggestionStatus}>
                    {page.status === "pending" ? "Waiting for approval" : "Declined"}
                  </small>
                </span>
              </a>
            ))}
          {/* #454: the developers page (API tokens, agents) is its own route, so this is a plain link. A key,
              not a room's colour mark, so it reads as personal settings beside the Developers room. */}
          {showDevelopersLink && !folded.has("pages") && (
            <a href={DEVELOPERS_PAGE_HREF} title={DEVELOPERS_LINK_LABEL} data-chat-developers-link>
              <span className={styles.navKeyMark} aria-hidden="true">
                <ChatIcon name="key" size={14} />
              </span>
              <span className={styles.roomRowText}>
                <span className={styles.navRowLabel}>{DEVELOPERS_LINK_LABEL}</span>
              </span>
            </a>
          )}
          {waitingPageCount > 0 && !folded.has("pages") && (
            <a
              href="/chat?page=waiting"
              onClick={(event) => {
                event.preventDefault();
                if (navigationBusy) return;
                if (openPageId !== WAITING_CHAT_PAGES) saveSnapshot();
                setSearchOpen(false);
                onOpenPage(WAITING_CHAT_PAGES);
              }}
              aria-current={openPageId === WAITING_CHAT_PAGES ? "page" : undefined}
              data-chat-page="waiting"
            >
              <span
                className={styles.roomMark}
                aria-hidden="true"
                data-initials="WF"
                style={{ background: chatAvatarColor("group:pages") }}
              />
              <span className={styles.roomRowText}>Waiting for approval</span>
              <span className={styles.pagesWaitingCount} data-pages-waiting-count={waitingPageCount}>
                {waitingPageCount}
              </span>
            </a>
          )}
          {!folded.has("pages") && (
            <a
              href="/chat?page=new"
              onClick={(event) => {
                event.preventDefault();
                if (navigationBusy) return;
                setSearchOpen(false);
                onOpenPage(NEW_CHAT_PAGE);
              }}
              aria-current={openPageId === NEW_CHAT_PAGE ? "page" : undefined}
              data-chat-page="new"
            >
              <span
                className={styles.roomMark}
                aria-hidden="true"
                data-initials={canManagePages ? "AA" : "SA"}
                style={{ background: chatAvatarColor("group:pages") }}
              />
              <span className={styles.roomRowText}>{canManagePages ? "Add a page" : "Suggest a page"}</span>
            </a>
          )}
        </>
      ),
    };
  if (more.length) {
    const moreFolded = folded.has("more");
    sections.more = {
      label: "More memberships",
      node: (
        <>
          <div className={styles.navHeading} data-tour="more" data-sidebar-group="more">
            <FoldHeading
              group="more"
              label="More memberships"
              folded={moreFolded}
              onToggle={(value) => setFolded("more", value)}
            />
          </div>
          {canLinkShortScout && more.some(({ fold }) => fold === "ss") && (
            <div className={styles.connectShortScoutBox} data-sidebar-connect-shortscout="true">
              <a
                className={styles.connectShortScoutBtn}
                href={`/api/chat/login/start?link=1&room=shortscout${popout ? "&popout=1" : ""}`}
                data-connect-shortscout-link="true"
              >
                <ChatIcon name="link" size={14} /> Connect ShortScout
              </a>
              {!moreFolded && (
                <p className={styles.connectShortScoutCopy}>
                  Already a ShortScout Mastermind member? Connect your ShortScout account and these rooms open.
                </p>
              )}
            </div>
          )}
          {!moreFolded && more.map(({ fold, row }) => renderRoomRow(row, fold, true))}
        </>
      ),
    };
  }

  // The DM list's place is always in the list (the DM code draws into it); it can be moved once signed in.
  sections.dms = {
    label: "Direct messages",
    unlisted: !member,
    node: (
      <>
        {member && canUseDms && (
          <StartDirectMessage
            key={member.id}
            onSelect={(target) => {
              setDmTarget(target);
              setMobileNavOpen(false);
            }}
          />
        )}
        <div ref={setDmSidebarHost} className={styles.dmSidebarHost} />
      </>
    ),
  };
  // Build from the same access-filtered data, including rows inside closed folds.
  const findItems: FindItem[] = [];
  const addRoom = (row: SidebarProductRow, hint: string) => findItems.push({
    label: row.short ?? (row.slug === "social" ? "Social (LB + SS)" : row.label),
    fullLabel: row.label,
    hint,
    locked: row.locked || (roomDenied && row.slug === room),
    select: (keyboard) => {
      focusFindDestination.current = keyboard && (!navigationBusy || row.slug === room);
      selectRoom(null, row.slug);
    },
  });
  const addPage = (label: string, id: string, hint = "Pages") => findItems.push({
    label, hint,
    select: (keyboard) => {
      if (navigationBusy) return;
      focusFindDestination.current = keyboard;
      if (openPageId !== id) saveSnapshot();
      setSearchOpen(false);
      onOpenPage(id);
    },
  });
  const addLink = (label: string, href: string, hint: string, newTab = false, internal = false) =>
    findItems.push({ label, hint, select: () => {
      if (newTab) window.open(href, "_blank", "noopener");
      else {
        const link = internal && navRef.current?.querySelector<HTMLAnchorElement>(
          `:scope > a[href="${CSS.escape(href)}"]`,
        );
        if (link) link.click();
        else window.location.assign(href);
      }
    } });
  if (allowedRooms.includes(SIDEBAR_TOP_ROOM))
    addRoom({ slug: SIDEBAR_TOP_ROOM, label: WHATS_NEW_LABEL, locked: false }, "Updates");
  if (studio) addLink("The Studio", "/chat/studio?room=" + studio, "Top links");
  if (calendarPage) addPage(calendarPage.name, calendarPage.id);
  if (showSecurityChecks) addPage("Security checks", "security-checks");
  if (showFaq) addPage("FAQ", FAQ_CHAT_PAGE);
  for (const group of visibleGroups) {
    for (const row of group.rows) addRoom(row, group.label);
    if (group.fold === "gainers" && (showGainersPages ?? showFaq)) {
      addPage("Gainers Table", GAINERS_TABLE_PAGE, group.label);
      addPage("News Feed", NEWS_FEED_PAGE, group.label);
    }
    if (group.fold === "club" && showResearch) addPage("Research", RESEARCH_PAGE, group.label);
    if (group.fold === "rockwell" && showJournal) addPage("Journal", "rockwell-journal", group.label);
  }
  for (const app of appRows) {
    if (!app.app) addLink(app.label, app.href + "?from=" + room, "Apps", false, true);
    else if (app.newTab) addLink(app.label, app.href, "Apps", true);
    else addPage(app.label, app.id, "Apps");
  }
  if (showGoalGrid) addLink(GOAL_GRID_ROW.label, GOAL_GRID_ROW.href, "Apps", false, true);
  if (showInnerCircleUpgrade) addLink(INNER_CIRCLE_UPGRADE_ROW.label, INNER_CIRCLE_UPGRADE_ROW.href, "Apps");
  if (pages) {
    for (const page of [...listedPages, ...pageSuggestions]) addPage(page.name, page.id);
    if (showDevelopersLink) addLink(DEVELOPERS_LINK_LABEL, DEVELOPERS_PAGE_HREF, "Pages");
    if (waitingPageCount > 0) addPage("Waiting for approval", WAITING_CHAT_PAGES);
    addPage(canManagePages ? "Add a page" : "Suggest a page", NEW_CHAT_PAGE);
  }
  if (member && canUseDms) for (const dm of findDms) {
    findItems.push({ label: dm.name, hint: "Direct message", select: () => {
      setSearchOpen(false);
      setMobileNavOpen(false);
      window.dispatchEvent(new CustomEvent("chat-open-dm", { detail: dm.id }));
    } });
  }
  const present = SIDEBAR_SECTIONS.filter((id) => sections[id]);
  const shown = orderSidebarSections(order.saved, present);
  // The Arrange panel lists what is on screen; a section that is empty for now keeps its saved place.
  const movable = shown.filter((id) => !sections[id]?.unlisted);
  const canArrange = movable.length > 1;
  // A DM host can exist without an inbox. Empty hosts do not start zones or take fold choices.
  const visible = movable.filter((id) => id !== "dms" || canUseDms);
  const zoneStarts = sidebarZoneStarts(visible);
  const foldable = visible.filter(isSidebarFoldGroup);
  const collapse = foldable.some((id) => !folded.has(id));
  const conversation = !searchOpen && !inlineDm && !openPageId && !roomDenied;
  const people = useMemo(() => onlineRows && conversation && !replyOpen
    ? recentOnline(onlineRows.ids, onlineRows.messages, 8) : undefined,
    [onlineRows, conversation, replyOpen]);
  const stageRooms = juniper ? shown.flatMap((id): SidebarProductRow[] =>
    id === "top" ? [{ slug: SIDEBAR_TOP_ROOM, label: WHATS_NEW_LABEL, locked: false }]
      : visibleGroups.find(group => group.fold === id)?.rows ?? []
  ).filter(row => !row.locked && allowedRooms.includes(row.slug) && !(roomDenied && row.slug === room)) : [];
  return (
    <>
    <nav
      ref={navRef}
      id="chat-room-navigation"
      data-juniper-table={layout === "juniper" && conversation && !replyOpen && showGainersPages || undefined}
      data-layout-table={(layout === "rowan" || layout === "alder") && conversation && !replyOpen && (showGainersPages || !!people?.length) || undefined}
      className={styles.roomTabs}
      aria-label="Chat rooms"
      inert={sheetOpen || (mobileReplies && (!mobileNavOpen || (replyOpen && !inlineDm)))}
      onKeyDown={(event) => {
        if (!mobileReplies || !mobileNavOpen) return;
        // The phone list is the home screen: Escape has nothing to close.
        if (event.key === "Escape" && !phone) {
          event.preventDefault();
          setMobileNavOpen(false);
          return;
        }
        if (event.key !== "Tab") return;
        const controls = Array.from(
          navRef.current?.querySelectorAll<HTMLElement>(
            "a[href],button:not(:disabled),input:not(:disabled)",
          ) ?? [],
        ).filter((control) => control.getClientRects().length > 0);
        const first = controls[0],
          last = controls[controls.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        }
        if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }}
    >
      {layout === "rowan" && <div className={styles.rowanBrand}><Brand theme={layout} /></div>}
      {linden && !phone && <div className={styles.lindenDesktop}><LindenBrand /></div>}
      {(phone || phoneStart) && (
        <>
          <div className={styles.phoneListBar} data-tour="list-bar">
            <h1>{linden ? <LindenBrand /> : juniper ? <Brand theme={layout ?? undefined} /> : "Chat"}</h1>
            {/* The bell and the ••• menu render here from the header (one instance each), once this is a phone. */}
            <div ref={phone ? setListBarHost : undefined} className={styles.phoneListActions} />
          </div>
        </>
      )}
      {!phone && (
        <button type="button" className={styles.mobileNavBack} onClick={() => setMobileNavOpen(false)}>
          Back to chat →
        </button>
      )}
      <FindBox items={findItems} onFindSearch={onFindSearch} onAsk={onAsk} />
      {foldable.length > 0 && (
        <button
          type="button"
          className={styles.foldAll}
          data-sidebar-fold-all={collapse ? "collapse" : "expand"}
          onClick={() => setAllFolded(foldable, collapse)}
        >
          {collapse ? "Collapse all" : "Expand all"}
        </button>
      )}
      {arranging && canArrange && (
        <SidebarArrange
          sections={movable.map((id) => ({ id, label: sections[id]?.label ?? id }))}
          custom={order.saved.length > 0}
          onMove={(id, by) => order.move(id, by, movable)}
          onReset={order.reset}
          onDone={() => {
            setSidebarArranging(false);
            navRef.current?.querySelector<HTMLElement>("[data-sidebar-arrange-open]")?.focus();
          }}
        />
      )}
      {shown.map((id) => (
        <Fragment key={id}>
          {zoneStarts.includes(id) && <hr className={styles.zoneLine} data-zone-start={id} aria-hidden="true" />}
          {sections[id]?.node}
        </Fragment>
      ))}
      {showSecurityChecks && (
        <a
          href="/chat?page=security-checks"
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey) return;
            event.preventDefault();
            if (navigationBusy) return;
            if (openPageId !== "security-checks") saveSnapshot();
            setSearchOpen(false);
            onOpenPage("security-checks");
          }}
          aria-current={openPageId === "security-checks" ? "page" : undefined}
        >
          <span
            className={styles.roomMark}
            aria-hidden="true"
            data-initials="SC"
            style={{ background: chatAvatarColor("security-checks") }}
          />
          <span className={styles.roomRowText}>Security checks</span>
        </a>
      )}
      {canArrange && <ArrangeButton open={arranging} onToggle={() => setSidebarArranging(!arranging)} />}
      {layout === "rowan" && member && <button className={styles.rowanAccount}
        onClick={() => window.dispatchEvent(new Event("chat-open-profile-settings"))}>
        <AvatarTile memberId={member.id} path={member.avatar_path} name={member.display_name || "Member"} colorKey={member.id} />
        {member.display_name || "Profile settings"} <ChatIcon name="settings" />
      </button>}
    </nav>
    {/* After the navbar: it measures the navbar, which has to be on the page first. */}
    {juniper && (phone || !mobileReplies) && (
      <Navigation onlineRows={people} theme={layout ?? undefined} rows={stageRooms} room={room} active={conversation}
        navRef={navRef} onLive={showBroadcast}
        gainers={!!showGainersPages} stage={!!stageVideo} here={!!liveHere} known={known}
        watchHere={phoneWatch}
        showRail={!replyOpen}
        phone={phone}
        host={watchHost ?? null}
        table={() => { if (!navigationBusy) { saveSnapshot(); setSearchOpen(false); onOpenPage(GAINERS_TABLE_PAGE); } }}
      />
    )}
    </>
  );
}

export default memo(RoomNav);
