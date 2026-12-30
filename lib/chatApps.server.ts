import { canAccessChatRoom, type ChatEntitlements } from "@/lib/chatAccess";
import { CHAT_APPS, type ChatAppId } from "@/lib/chatApps";
import { type OwnerCheckAuth } from "@/lib/chatOwner";
import { canAccessSuperstarShorts } from "@/lib/superstarShortsAccess";
import { canConnectTradeZero } from "@/lib/tradingDeskAccess";
import { canUseTasks } from "@/lib/chatTasksAccess";
import { canUseLiveChart } from "@/lib/liveChart/access";
import { canUseReader } from "@/lib/readerAccess";
import { canUseCrossword } from "@/lib/crosswordAccess";
import { canUseChatPages } from "@/lib/chatPages";
import { canUseClubApps, canUseFreeWilly, canUseInnerCircleApps } from "@/lib/clubAppsAccess";

/** The verified sign-in (requireChatUser's ok result), as the app rules read it. */
export type AppAccessAuth = OwnerCheckAuth & {
  access: ChatEntitlements;
  user: { id: string; role?: "user" | "admin" };
};

/**
 * #406 Who may use each app (lib/chatApps.ts), decided on the server from the verified sign-in.
 * The sidebar's Apps section, the Quad and Six pickers and the apps' own routes all follow it.
 */
const APP_ACCESS: Record<ChatAppId, (auth: AppAccessAuth) => Promise<boolean>> = {
  // Non-public signed-in members (LB, SS, club, Rockwell, IC, admins); never bots or public-only guests.
  reader: (auth) => canUseReader(auth.user.id, auth.access),
  // #468/#617: Rob and admins on their own signed-in browser; with TRADING_DESK_AUDIENCE=members,
  // also members with BSC Inner Circle, IC Short Sellers, SS Mastermind or Longboard (Rob 12-21;
  // a $1 club-only member has no row). Never bots, tokens or agents.
  "trading-desk": async (auth) => canConnectTradeZero(auth),
  // Tasks: the owner's own signed-in browser only, for now (one rule: canUseTasks).
  tasks: async (auth) => canUseTasks(auth),
  // Live Chart: BSC Inner Circle, IC Short Sellers, SS Mastermind, Longboard and admins, each on
  // their own signed-in browser (one rule: canUseLiveChart).
  "live-chart": async (auth) => canUseLiveChart(auth),
  // #528: the same members as the Gainers Table: whoever can open the Gainers room.
  balloons: async (auth) => canAccessChatRoom(auth.access, "gainers"),
  // Superstar Shorts: every member, by the Crossword rule (no bots, no public-only guests).
  superstar: async (auth) => canAccessSuperstarShorts(auth),
  // Weekly Crossword: same member rule as the Reader (no bots, no public-only guests).
  crossword: async (auth) => canUseCrossword(auth),
  // Calendar of Events: the members who see its page in the sidebar today, i.e. who can read Pages
  // (canUseChatPages, the /api/chat/pages rule, which is also who has the Social room). Never bots.
  calendar: async (auth) => !auth.access.botRooms && canUseChatPages(auth.access),
  // Booker Stock Club apps, one rule for Free Willy and The $5,000 Project: club buyers, every LB member,
  // SS Mastermind and admins; not the lower paid ShortScout tiers on their own, bots, guests, or
  // IC-only and Rockwell-only accounts.
  "free-willy": async (auth) => canUseFreeWilly(auth.access),
  "project-5k": async (auth) => canUseClubApps(auth.access),
  // Big Trades is an Inner Circle benefit: the bsc-inner-circle entitlement, admins, LB and SS
  // Mastermind members (not the lower paid ShortScout tiers).
  "big-trades": async (auth) => canUseInnerCircleApps(auth.access),
};

/** The apps this member may use, in sidebar order. */
export async function chatAppsFor(auth: AppAccessAuth): Promise<ChatAppId[]> {
  const allowed = await Promise.all(CHAT_APPS.map((app) => APP_ACCESS[app.id](auth)));
  return CHAT_APPS.filter((_, i) => allowed[i]).map((app) => app.id);
}
