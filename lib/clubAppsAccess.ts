// Who has the Booker Stock Club apps (lib/clubApps.ts). Server side: lib/chatAccess.ts reads member
// entitlements through server-only modules, so the browser never imports this file.
import { canAccessChatRoom, type ChatEntitlements } from "@/lib/chatAccess";
import { accessHasEntitlement } from "@/lib/memberAccess";

/** The entitlement the $99 BSC Inner Circle add-on grants (product 'bsc-inner-circle'). */
export const INNER_CIRCLE_ENTITLEMENT = "bsc-inner-circle";

/**
 * Free Willy and The $5,000 Project: whoever can open the Booker Stock Club room (clubRoomAccess: a
 * club buyer's "club-room" or "gainers" entitlement, and every Longboard and ShortScout member, admins
 * included). Never bots, public-webinar guests, or IC-only and Rockwell-only accounts.
 */
export function canUseClubApps(access: ChatEntitlements | null | undefined): boolean {
  return !!access && !access.botRooms && canAccessChatRoom(access, "club");
}

/**
 * Big Trades Newsletter, an Inner Circle benefit: the "bsc-inner-circle" entitlement, or the broad
 * memberships that already see everything (admins, Longboard and every paid ShortScout tier).
 * A $1 club member without the Inner Circle does not have it (the row is not listed for them).
 */
export function canUseInnerCircleApps(access: ChatEntitlements | null | undefined): boolean {
  if (!access || access.botRooms) return false;
  return accessHasEntitlement(access, INNER_CIRCLE_ENTITLEMENT) || access.admin || access.longboard || access.shortscout || !!access.shortscoutMember;
}
