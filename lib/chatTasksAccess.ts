import { isPublicOnlyAccount } from "@/lib/chatAccess";
import { isChatOwner, type OwnerCheckAuth } from "@/lib/chatOwner";

/**
 * Tasks is the chat owner's alone for now. To open it to every member, set this to false: nothing
 * else changes (the list is already stored per member, and the rule below is already written).
 */
export const TASKS_OWNER_ONLY = true;

/**
 * Who may use Tasks (the card, its Apps row and every /api/chat/tasks route).
 *  - Owner only (today): the chat's owner on his own signed-in browser (isChatOwner).
 *  - Opened to members (later): any real member on their own signed-in browser, by the Crossword's
 *    rule (never a bot account, never a public-webinar-only guest).
 * Either way a personal API token or an agent's token is refused: Tasks is used from a browser,
 * and the owner's assistant has its own key and routes (/api/chat/tasks/agent).
 */
export function canUseTasks(auth: OwnerCheckAuth, env: Record<string, string | undefined> = process.env, ownerOnly: boolean = TASKS_OWNER_ONLY): boolean {
  if (!auth?.access || auth.apiToken || auth.agent) return false;
  if (ownerOnly) return isChatOwner(auth, env);
  return !auth.access.botRooms && !isPublicOnlyAccount(auth.access);
}
