import { redirect } from "next/navigation";
import { canAccessChatRoom } from "@/lib/chatAccess";
import { requireChatUser } from "@/lib/chatAuth";

export const SHORT_SELLING_NEWS_LOGIN_URL = "/chat/login?room=short-selling-news";
export const SHORT_SELLING_NEWS_ACCESS_URL = "/chat/access?product=ic";

export async function requireShortSellingNewsAccess() {
  const auth = await requireChatUser();
  if (!auth.ok) {
    redirect(SHORT_SELLING_NEWS_LOGIN_URL);
  }
  if (!canAccessChatRoom(auth.access, "short-selling-news")) {
    redirect(SHORT_SELLING_NEWS_ACCESS_URL);
  }
  return auth;
}
