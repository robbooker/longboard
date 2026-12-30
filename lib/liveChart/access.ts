import type { OwnerCheckAuth } from "@/lib/chatOwner";
import { accessHasEntitlement, ENTITLEMENTS, INNER_CIRCLE_ENTITLEMENT } from "@/lib/memberAccess";

/**
 * Who may open the live chart (its Apps row, page, card and routes). Rob, 12-30: "Everyone in the
 * system with a BSC $99 inner circle and above": BSC Inner Circle, IC Short Sellers, SS Mastermind,
 * Longboard and admins, each in their own signed-in browser. The prices are for showing on the page
 * only, so never a bot account, a personal API token or an agent's token.
 */
export function canUseLiveChart({ access, apiToken, agent }: OwnerCheckAuth): boolean {
  if (apiToken || agent || !access || access.botRooms) return false;
  return access.admin === true || access.longboard === true || access.shortscout === true || [INNER_CIRCLE_ENTITLEMENT, ENTITLEMENTS.ic].some((key) => accessHasEntitlement(access, key));
}
