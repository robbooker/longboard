import { canUseCrossword, type CrosswordAccessAuth } from "@/lib/crosswordAccess";

/**
 * Who may open Games and every game in it: exactly the members who can use the Crossword
 * (signed-in real members, never bots or public-only guests). One rule, so the Games row in the
 * sidebar, the library and each game's page always agree.
 */
export function canUseGames(auth: CrosswordAccessAuth): boolean {
  return canUseCrossword(auth);
}
