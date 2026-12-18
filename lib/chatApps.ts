// #406 Apps: things in the chat that aren't conversations, listed in their own "Apps" section of the
// sidebar (computer and phone) and offered on Quad panes and Six cards. The Reader is the first.
//
// Adding an app:
//   1. add it to CHAT_APPS below (its sidebar row and its /chat?page=<page> link);
//   2. say who may use it in APP_ACCESS (lib/chatApps.server.ts), the only place that decides it;
//   3. draw it in the chat (PublicChat, by its page id) and on a pane (APP_COMPONENTS in
//      components/chat/cards/cardComponents.tsx; TypeScript fails until it has one).
// An app that is already a built-in chat page (lib/chatPages.ts) names that page's kind in
// `chatPageKind` instead: the page keeps its own sidebar row and link, so the app has no Apps row
// and no /chat?page=<id> link of its own, and is only offered on Quad panes and Six cards.
// Nothing here touches the database or the browser, so it is safe on both sides.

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
    // #468: your own TradeZero account. Who has it: canConnectTradeZero (lib/tradeZeroConnect.ts).
    id: "trading-desk",
    label: "Trading Desk",
    initials: "TD",
    description: "Your TradeZero account: P&L, positions, orders and short locates",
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
    id: "crossword",
    label: "Crossword",
    initials: "Cw",
    description: "A new finance-flavored crossword every Sunday",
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
  // Booker Stock Club apps (lib/clubApps.ts): for whoever can open the Booker Stock Club room.
  {
    id: "free-willy",
    label: "Free Willy Indicator",
    initials: "FW",
    description: "Rob's TradingView indicator: the code and how to add it to your chart",
  },
  {
    id: "project-5k",
    label: "The $5,000 Project",
    initials: "5K",
    description: "Follow Rob trading a real $5,000 account. Starts January 10",
  },
  {
    id: "big-trades",
    label: "Big Trades Newsletter",
    initials: "BT",
    description: "Rob's monthly newsletter. First issue January 1",
  },
] as const;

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

/** The apps in `ids` that have a row in the sidebar's Apps section (and a /chat?page=<id> link). */
export function sidebarAppsIn(ids: readonly string[] | null | undefined): ChatApp[] {
  return chatAppsIn(ids).filter((app) => !isPageApp(app));
}
