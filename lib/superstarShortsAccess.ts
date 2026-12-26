// Superstar Shorts: who may open it. Kept on its own, away from the server loader
// (lib/superstarShortsServer.ts), so the Apps list, the notification bell and the Helper can ask
// "may this member open Superstar Shorts?" without loading Stock Club's server code or Polygon.
// Import nothing here but small access rules (lib/__tests__/chatAppsImportGraph.test.ts checks).
import type { ChatEntitlements } from "@/lib/chatAccess";
import { canUseCrossword } from "@/lib/crosswordAccess";

export type SuperstarAccessAuth = { ok?: true; access: ChatEntitlements } | { ok: false };

/**
 * Who may open Superstar Shorts: every member. One rule for the sidebar (chatAppsFor), the
 * standalone page (/chat/superstar), the API (/api/chat/superstar), the pop-up alert and the Helper.
 * It is the Crossword's rule (canUseCrossword, itself the Reader's): any signed-in account with a
 * real membership or entitlement; never bots, public-webinar-only guests or signed-out visitors.
 */
export function canAccessSuperstarShorts(auth: SuperstarAccessAuth): boolean {
  if (!auth || ("ok" in auth && auth.ok === false)) return false;
  return canUseCrossword({ access: (auth as { access: ChatEntitlements }).access });
}
