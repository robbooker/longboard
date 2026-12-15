import { isPublicOnlyAccount, type ChatEntitlements } from "@/lib/chatAccess";

export type CrosswordAccessAuth = {
  access: ChatEntitlements;
};

/**
 * Who may open Crossword (the puzzle, the archive, saving progress).
 * Same rule as the Reader: signed-in non-public members, never bots or public-only guests.
 */
export function canUseCrossword(auth: CrosswordAccessAuth): boolean {
  return !!auth?.access && !auth.access.botRooms && !isPublicOnlyAccount(auth.access);
}

/** Admins (not bots) can also preview puzzles whose publish_on date is still in the future. */
export function canSeeUpcomingCrosswords(auth: CrosswordAccessAuth): boolean {
  return !!auth?.access && !auth.access.botRooms && auth.access.admin;
}
