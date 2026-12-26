import { isPublicOnlyAccount, type ChatEntitlements } from "@/lib/chatAccess";

/**
 * Who may open the Goal Grid and use its routes: a signed-in real member in their own browser.
 * Never a bot or an agent, never a public-only guest, and never a personal API token (the grid is
 * a page, and Tips cost money per request).
 */
export function canUseGoalGrid(auth: { access: ChatEntitlements; apiToken?: boolean; agent?: unknown }): boolean {
  return !!auth?.access && !auth.apiToken && !auth.agent && !auth.access.botRooms && !isPublicOnlyAccount(auth.access);
}
