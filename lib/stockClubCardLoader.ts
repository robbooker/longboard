import type { Postcard } from "@/lib/club/postcards/cards";
import type { ClubPick } from "@/lib/stockClub";
import { cardLoader } from "@/lib/postcards/loader";
export { CARDS_RETRY_MS as CLUB_CARDS_RETRY_MS } from "@/lib/postcards/loader";

export const { load: loadClubPick, forget: forgetClubPicksForTests } = cardLoader<ClubPick | Postcard>(
  "/api/chat/club/pick",
);
