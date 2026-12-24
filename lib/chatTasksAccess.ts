import { isChatOwner, type OwnerCheckAuth } from "@/lib/chatOwner";

/**
 * Who may use Tasks (the card, its Apps row and every /api/chat/tasks route): the chat's owner on
 * his own signed-in browser, and nobody else, for now. Never a bot account, a personal API token
 * or an agent's token (isChatOwner refuses those).
 *
 * To open Tasks to every member later, change this one function (for example to the Crossword's
 * rule, canUseCrossword). The list is already stored per member.
 */
export function canUseTasks(auth: OwnerCheckAuth, env: Record<string, string | undefined> = process.env): boolean {
  return isChatOwner(auth, env);
}
