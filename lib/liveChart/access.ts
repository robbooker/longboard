import { isChatOwner, type OwnerCheckAuth } from "@/lib/chatOwner";

/** Who may open the live chart (its Apps row, page, card and routes): the chat's owner alone, for now. */
export const canUseLiveChart = (auth: OwnerCheckAuth) => isChatOwner(auth);
