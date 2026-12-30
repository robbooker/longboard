// #406 Apps: things in the chat that aren't conversations, listed in their own "Apps" section of the
// sidebar (computer and phone) and offered on Quad panes and Six cards. The Reader is the first.
//
// Adding an app:
//   1. add it to CHAT_APPS below (its sidebar row and its /chat?page=<page> link);
//      a game goes in lib/games/registry.ts instead (one entry there, nothing here);
//   2. say who may use it in APP_ACCESS (lib/chatApps.server.ts), the only place that decides it;
//   3. draw it in the chat (PublicChat, by its page id) and on a pane (APP_COMPONENTS in
//      components/chat/cards/cardComponents.tsx; TypeScript fails until it has one).
// An app that is already a built-in chat page (lib/chatPages.ts) names that page's kind in
// `chatPageKind` instead: the page keeps its own sidebar row and link, so the app has no Apps row
// and no /chat?page=<id> link of its own, and is only offered on Quad panes and Six cards.
// Nothing here touches the database or the browser, so it is safe on both sides.

import { CLUB_APP_ROWS } from "@/content/bscOfferCopy";

export const CHAT_APPS = [
  {
    id: "reader",
    label: "Reader",
    /** The square mark's letters in the sidebar. */
    initials: "RD",
    /** One line under the name in the Six card picker. */
    description: "Books from Rob: read in this card, your place is saved",
  },
  {
    // #468: your own TradeZero account. Who has it: canConnectTradeZero (lib/tradingDeskAccess.ts).
    id: "trading-desk",
    label: "Trading Desk",
    initials: "TD",
    description: "Your TradeZero account: P&L, positions, orders and short locates",
  },
  {
    // Your own weekly task list. Who has it: canUseTasks (lib/chatTasksAccess.ts), the owner for now.
    id: "tasks",
    label: "Tasks",
    initials: "Tk",
    description: "Your task list for the week: small things and projects",
    // The owner's task list lives on a site of its own. The Apps row (and a pin of it) is a link
    // that opens the site in a new tab; a card, a pane and /chat?page=tasks show the site in a frame.
    // The site's address is not here: it stays on the server (lib/chatAppSites.server.ts).
    site: { title: "Rob's Week" },
  },
  {
    // Any stock's live chart, from 1-minute to 4-hour candles. Who has it: canUseLiveChart (lib/liveChart/access.ts).
    id: "live-chart",
    label: "Live Chart",
    initials: "LC",
    description: "Any stock's live 2-minute chart, with VWAP, the 200 SMA, pivots and drawing tools",
  },
  {
    // #528: the day's gainers as balloons, for the members with the Gainers room.
    id: "balloons",
    label: "Gainer Balloons",
    initials: "GB",
    description: "The day's gainers as balloons: size is volume, height is percent change",
  },
  {
    id: "superstar",
    label: "Superstar Shorts",
    initials: "SS",
    description: "Today's Stock Club alerts with live price vs alert gauge",
  },
  {
    // The Crossword is listed inside Games (GAMES_ROW below, lib/games/registry.ts), so it has no
    // Apps row of its own. Its /chat?page=crossword link, its Quad pane and its Six card are unchanged.
    id: "crossword",
    label: "Crossword",
    initials: "Cw",
    description: "A new finance-flavored crossword every Sunday",
    inGames: true,
  },
  {
    // The Calendar of Events page (chat_pages kind "webinar-calendar") on a card or pane. Its sidebar
    // row stays the page's own, at the top under What's New, and opens /chat?page=<the page's slug>.
    id: "calendar",
    label: "Calendar of Events",
    initials: "CE",
    description: "Upcoming webinars and live sessions",
    chatPageKind: "webinar-calendar",
  },
  // Booker Stock Club apps (lib/clubApps.ts). Their names and lines: content/bscOfferCopy.ts.
  { id: "free-willy", ...CLUB_APP_ROWS["free-willy"] },
  { id: "project-5k", ...CLUB_APP_ROWS["project-5k"] },
  { id: "big-trades", ...CLUB_APP_ROWS["big-trades"] },
] as const;

/**
 * The "Upgrade to Inner Circle" row, last in the sidebar's Apps section. It is a link to the upgrade
 * page (/chat/upgrade, a page of its own outside the chat frame), not an app: it has no pane or card
 * and is not in CHAT_APPS. Who sees it is decided on the server by the upgrade page's own rule
 * (canSeeUpgradeRow, lib/members/upgrade.ts); the browser is only told yes or no. No price here.
 */
export const INNER_CIRCLE_UPGRADE_ROW = {
  id: "inner-circle-upgrade",
  label: "Upgrade to Inner Circle",
  initials: "IC",
  href: "/chat/upgrade?src=app",
} as const;

/**
 * The "Games" row in the sidebar's Apps section. Like the upgrade row it is a link to a page of its
 * own (/chat/games, the games library), not an app: it has no pane or card and is not in CHAT_APPS.
 * It stands where the Crossword's row used to, and shows for whoever has an app marked `inGames`
 * (today the Crossword, so the same members: lib/games/access.ts).
 */
export const GAMES_ROW = {
  id: "games",
  label: "Games",
  initials: "GM",
  href: "/chat/games",
} as const;

/**
 * The "Goal Grid" row in the sidebar's Apps section. Like the Games row it is a link to a page of
 * its own (/chat/goal-grid), not an app: it has no pane or card and is not in CHAT_APPS. Who sees
 * it is decided on the server by the page's own rule (canUseGoalGrid, lib/goalGrid/access.ts); the
 * browser is only told yes or no. The quick switcher and the Helper open the same address.
 */
export const GOAL_GRID_ROW = {
  id: "goal-grid",
  label: "Goal Grid",
  initials: "GG",
  href: "/chat/goal-grid",
} as const;

export type ChatApp = (typeof CHAT_APPS)[number];
export type ChatAppId = ChatApp["id"];

export function isChatAppId(value: unknown): value is ChatAppId {
  return typeof value === "string" && CHAT_APPS.some((app) => app.id === value);
}

/** The apps in `ids`, in sidebar order; unknown ids are dropped. */
export function chatAppsIn(ids: readonly string[] | null | undefined): ChatApp[] {
  return CHAT_APPS.filter((app) => !!ids?.includes(app.id));
}

/** An app drawn in the chat by a built-in page of its own (its `chatPageKind`), not by its app id. */
export function isPageApp(app: ChatApp): boolean {
  return "chatPageKind" in app;
}

/** An app that is listed inside Games, not on an Apps row of its own. */
export function isGamesApp(app: ChatApp): boolean {
  return "inGames" in app;
}

/**
 * For an app that is a site of its own and not built into the chat (its `site`): the link that
 * opens it. Its sidebar row and its pin open that link in a new tab, and its card shows it in a
 * frame. The link is the chat's own address for the app (app/api/chat/app-site/[app]/route.ts),
 * which sends a member who has the app on to the site and answers 404 to anyone else; the site's
 * real address is only on the server. Null for every app the chat draws itself.
 */
export function appSite(id: unknown): { href: string; title: string } | null {
  const app = CHAT_APPS.find((item) => item.id === id);
  return app && "site" in app ? { href: `/api/chat/app-site/${app.id}`, title: app.site.title } : null;
}

/** The apps in `ids` that have a row in the sidebar's Apps section (and a /chat?page=<id> link). */
export function sidebarAppsIn(ids: readonly string[] | null | undefined): ChatApp[] {
  return chatAppsIn(ids).filter((app) => !isPageApp(app) && !isGamesApp(app));
}

/** A row of the sidebar's Apps section: an app, or the Games link (`app` is null). `newTab`: the row is a link to the app's own site. */
export type SidebarAppRow = { id: string; label: string; initials: string; href: string; app: ChatApp | null; newTab?: boolean };

/**
 * The Apps section's rows for a member with the apps in `ids`, in order. Apps listed inside Games
 * give one Games row between them, where the first of them stands in CHAT_APPS.
 */
export function sidebarRowsIn(ids: readonly string[] | null | undefined): SidebarAppRow[] {
  const rows: SidebarAppRow[] = [];
  let games = false;
  for (const app of chatAppsIn(ids)) {
    if (isPageApp(app)) continue;
    if (isGamesApp(app)) {
      if (!games) rows.push({ ...GAMES_ROW, app: null });
      games = true;
    } else {
      const site = appSite(app.id);
      rows.push({ id: app.id, label: app.label, initials: app.initials, href: site ? site.href : `/chat?page=${app.id}`, app, ...(site ? { newTab: true } : {}) });
    }
  }
  return rows;
}
