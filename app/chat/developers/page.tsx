import { redirect } from "next/navigation";
import { bookerTitle } from "@/lib/bookerTitle";
import { isPublicOnlyAccount } from "@/lib/chatAccess";
import { requireChatUser } from "@/lib/chatAuth";
import ChatDevelopers from "@/components/chat/ChatDevelopers";
import ChatUsageBeacon from "@/components/chat/ChatUsageBeacon";
export const dynamic = "force-dynamic";
export const metadata = { title: bookerTitle("Developers"), referrer: "no-referrer" };

// CHAT-API: signed in through chat in a browser; tokens are listed and made by the client part.
export default async function Developers() {
  const auth = await requireChatUser();
  if (!auth.ok) redirect("/chat/login");
  if (isPublicOnlyAccount(auth.access)) redirect("/chat");
  return (
    <>
      <ChatUsageBeacon feature="developers" />
      <ChatDevelopers />
    </>
  );
}
