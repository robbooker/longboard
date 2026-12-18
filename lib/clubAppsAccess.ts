// Who has the Booker Stock Club apps (lib/clubApps.ts). Server side: lib/chatAccess.ts reads member
// entitlements through server-only modules, so the browser never imports this file.
import { canAccessChatRoom, type ChatEntitlements } from "@/lib/chatAccess";

/**
 * Who has the club apps: whoever can open the Booker Stock Club room (clubRoomAccess: a club buyer's
 * "club-room" or "gainers" entitlement, and every Longboard and ShortScout member, admins included).
 * Never bots (they have no club room), public-webinar guests, or IC-only and Rockwell-only accounts.
 */
export function canUseClubApps(access: ChatEntitlements | null | undefined): boolean {
  return !!access && !access.botRooms && canAccessChatRoom(access, "club");
}
