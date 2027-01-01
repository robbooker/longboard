// Booker Stock Club apps (Dec 18): three rows in the chat's Apps section.
//  - Free Willy Indicator: Rob's TradingView indicator, its code (served by /api/chat/free-willy to
//    members only) and how to add it to a chart. Club members.
//  - The $5,000 Project: what it is; it starts January 10. Club members.
//  - Big Trades Newsletter: first issue in January. Inner Circle members.
// Who has each: lib/clubAppsAccess.ts (server side). Every word members read: content/bscOfferCopy.ts.
// Nothing here touches the database or the browser, so it is safe on both sides.
export const CLUB_APP_IDS = ["free-willy", "project-5k", "big-trades"] as const;
export type ClubAppId = (typeof CLUB_APP_IDS)[number];

export function isClubAppId(value: unknown): value is ClubAppId {
  return typeof value === "string" && (CLUB_APP_IDS as readonly string[]).includes(value);
}
