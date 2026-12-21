// Trading Desk access rules: who the desk is open to, and who may connect, trade, use locates
// and wind down. Pure yes/no rules read from the verified sign-in and the TRADING_DESK_AUDIENCE
// setting. Kept apart from lib/tradeZeroConnect.ts (the TradeZero sign-in signing code) so the
// Apps list can ask "may this member see the desk?" without loading node:crypto.
// Import nothing here but small access rules (lib/__tests__/chatAppsImportGraph.test.ts checks).
import { isPublicOnlyAccount, type ChatEntitlements } from "@/lib/chatAccess";
import { ENTITLEMENTS, accessHasEntitlement } from "@/lib/memberAccess";
import { INNER_CIRCLE_ENTITLEMENT } from "@/lib/members/upgrade";
import { isChatAdminBrowser, isChatOwner, type OwnerCheckAuth } from "@/lib/chatOwner";

export const TRADING_DESK_AUDIENCE_ENV = "TRADING_DESK_AUDIENCE";

export type TradingDeskAudience = "admins" | "members";

/**
 * Who the Trading Desk is open to, from the TRADING_DESK_AUDIENCE setting:
 * - "members" (any letter case, spaces or a trailing newline around it ignored) -> real members
 *   who hold one of the Trading Desk memberships (holdsTradingDeskMembership), plus the owner
 *   and admins
 * - anything else, including unset -> "admins" (the owner and admins only)
 */
export function tradingDeskAudience(env: Record<string, string | undefined> = process.env): TradingDeskAudience {
  return env[TRADING_DESK_AUDIENCE_ENV]?.trim().toLowerCase() === "members" ? "members" : "admins";
}

/**
 * A real member on their own signed-in browser: the same member rule as the Reader and the
 * Crossword (never a bot account, never a public-webinar-only guest), and never a personal API
 * token or an agent's token.
 */
export function isTradingDeskMemberBrowser(auth: OwnerCheckAuth): boolean {
  if (auth.apiToken || auth.agent) return false;
  if (!auth.access || auth.access.botRooms) return false;
  return !isPublicOnlyAccount(auth.access);
}

/**
 * Rob 12-21: the memberships that open the Trading Desk when the audience is "members". Holding
 * any one is enough:
 *  - Booker Stock Club Inner Circle: an active "bsc-inner-circle" entitlement (the $99 add-on).
 *  - IC Short Sellers: an active "ic" entitlement (the Inner Circle list given on /admin/members).
 *  - Short Selling Mastermind / ShortScout: access.shortscout, the SS chat's rule (the verified
 *    mastermind level, or an "ss-mastermind" entitlement given by hand).
 *  - Longboard: access.longboard, every Longboard member, in the Boardroom or not.
 * Not enough on their own: the $1 Booker Stock Club ("gainers" / "club-room"), another paid
 * ShortScout tier (shortscoutMember), Rockwell, and anything else. A bot account never holds one.
 * To drop a group, delete its line below.
 */
export function holdsTradingDeskMembership(access: ChatEntitlements | null | undefined): boolean {
  if (!access || access.botRooms) return false;
  return (
    accessHasEntitlement(access, INNER_CIRCLE_ENTITLEMENT) ||
    accessHasEntitlement(access, ENTITLEMENTS.ic) ||
    access.shortscout === true ||
    access.longboard === true
  );
}

/** The one rule the three gates below share today (and, through canConnectTradeZero, the Apps list). */
function tradingDeskAllowed(auth: OwnerCheckAuth, env: Record<string, string | undefined>): boolean {
  if (isChatOwner(auth, env) || isChatAdminBrowser(auth)) return true;
  if (tradingDeskAudience(env) !== "members") return false;
  return isTradingDeskMemberBrowser(auth) && holdsTradingDeskMembership(auth.access);
}

/**
 * Gate for the Trading Desk and for connecting a TradeZero account.
 * #617 (Rob 12-09): the owner and any admin, each on their own signed-in browser and each with their
 * own connection. Rob 12-15 and 12-21: with TRADING_DESK_AUDIENCE=members, also real members who
 * hold a Trading Desk membership (holdsTradingDeskMembership: BSC Inner Circle, IC Short Sellers,
 * SS Mastermind or Longboard), each with their own connection. Never bots, personal API tokens, agents or public-webinar-only guests.
 */
export function canConnectTradeZero(
  auth: OwnerCheckAuth,
  env: Record<string, string | undefined> = process.env,
): boolean {
  return tradingDeskAllowed(auth, env);
}

/**
 * Gate for placing or canceling TradeZero orders from the Trading Desk.
 * Follows the same TRADING_DESK_AUDIENCE switch as canConnectTradeZero today; kept separate so it
 * can be narrowed or widened on its own later.
 */
export function canTradeTradeZero(
  auth: OwnerCheckAuth,
  env: Record<string, string | undefined> = process.env,
): boolean {
  return tradingDeskAllowed(auth, env);
}

/**
 * Gate for short locates on the Trading Desk.
 * Follows the same TRADING_DESK_AUDIENCE switch as canTradeTradeZero today; kept separate so it can
 * be narrowed or widened on its own later. Never bots, personal API tokens, or agents.
 */
export function canUseTradeZeroLocates(
  auth: OwnerCheckAuth,
  env: Record<string, string | undefined> = process.env,
): boolean {
  return tradingDeskAllowed(auth, env);
}

/**
 * Gate for winding down: disconnecting your own TradeZero connection and canceling your own open
 * orders (one order, or all of them). Everyone the desk is open to, plus, when the audience is
 * "members", any real member on their own signed-in browser whatever their membership. So a member
 * who connected and no longer holds a Trading Desk membership (the $1 club on its own) can still
 * cancel a working order and remove their stored connection. It opens nothing else: no connect, no
 * placing or changing orders, no locates, no account choice, no desk page and no Apps row.
 * Never bots, personal API tokens, agents or public-webinar-only guests. With the audience on
 * "admins" it is the owner and admins only, as before.
 */
export function canWindDownTradeZero(
  auth: OwnerCheckAuth,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (tradingDeskAllowed(auth, env)) return true;
  return tradingDeskAudience(env) === "members" && isTradingDeskMemberBrowser(auth);
}
