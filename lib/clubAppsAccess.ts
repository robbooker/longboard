// Who has the Booker Stock Club apps (lib/clubApps.ts). Server side: lib/chatAccess.ts reads member
// entitlements through server-only modules, so the browser never imports this file.
import type { ChatEntitlements } from "@/lib/chatAccess";
import { accessHasEntitlement } from "@/lib/memberAccess";

/** The entitlement the $99 BSC Inner Circle add-on grants (product 'bsc-inner-circle'). */
export const INNER_CIRCLE_ENTITLEMENT = "bsc-inner-circle";

/**
 * Free Willy Indicator (Rob 12-21): Booker Stock Club buyers (an active "club-room" or "gainers"
 * entitlement), every Longboard member, ShortScout Mastermind members (`shortscout`, the verified
 * mastermind flag, same field as holdsTradingDeskMembership) and admins. NOT the lower paid ShortScout
 * tiers (`shortscoutMember`): they can open the club room, so this checks the club entitlement keys
 * directly instead of "can open the club room". Never bots (accessHasEntitlement refuses them too),
 * IC-only, Rockwell-only or public-webinar guests.
 */
export function canUseFreeWilly(access: ChatEntitlements | null | undefined): boolean {
  if (!access || access.botRooms) return false;
  return (
    access.admin === true ||
    access.longboard === true ||
    access.shortscout === true ||
    accessHasEntitlement(access, "club-room") ||
    accessHasEntitlement(access, "gainers")
  );
}

/**
 * The $5,000 Project (Liz 12-21): the same rule as Free Willy, so the three apps are consistent: club
 * buyers, every Longboard member, ShortScout Mastermind and admins. The lower paid ShortScout tiers do
 * not get it through ShortScout alone (they still open the club room, unchanged); one who also bought
 * the Booker Stock Club has it through that entitlement, because every active membership is checked.
 */
export function canUseClubApps(access: ChatEntitlements | null | undefined): boolean {
  return canUseFreeWilly(access);
}

/**
 * Big Trades Newsletter, an Inner Circle benefit (Rob 12-21): the "bsc-inner-circle" entitlement,
 * admins, every Longboard member and ShortScout Mastermind members (`shortscout`, the verified
 * mastermind flag, as in canUseFreeWilly). NOT the lower paid ShortScout tiers (`shortscoutMember`).
 * A $1 club member without the Inner Circle does not have it (the row is not listed for them).
 */
export function canUseInnerCircleApps(access: ChatEntitlements | null | undefined): boolean {
  if (!access || access.botRooms) return false;
  return (
    accessHasEntitlement(access, INNER_CIRCLE_ENTITLEMENT) ||
    access.admin === true ||
    access.longboard === true ||
    access.shortscout === true
  );
}
