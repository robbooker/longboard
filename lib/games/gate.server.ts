import { redirect } from "next/navigation";
import { requireChatUser } from "@/lib/chatAuth";
import { GAMES_LOGIN_PAGE } from "@/lib/chatLoginPage";
import { canUseGames } from "@/lib/games/access";

/**
 * The door on every Games page. It behaves as the Crossword's link does: a signed-out visitor goes
 * to the chat's sign-in and comes back to Games afterwards; a signed-in account without the games
 * (a bot, a public-only guest, an account that cannot be verified) lands in the chat instead.
 */
export async function requireGamesMember(): Promise<{ accountId: string }> {
  const auth = await requireChatUser();
  if (!auth.ok) redirect(auth.status === 401 ? `/chat/login?page=${GAMES_LOGIN_PAGE}` : "/chat");
  if (!canUseGames(auth)) redirect("/chat");
  return { accountId: auth.user.id };
}
