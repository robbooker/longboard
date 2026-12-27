import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { canOpenYourAiPage, yourAiCanonicalRedirect } from "@/lib/bringAi/access";
import { YOUR_AI_CHAT_HREF } from "@/lib/bringAi/yourAiState";
import { cold } from "@/lib/bringAi/server";
import { requireChatUser } from "@/lib/chatAuth";

export const dynamic = "force-dynamic";

/** The private chat's first address. It now opens inside the chat, as one of the direct messages. */
export default async function YourAiChatPage() {
  if (cold()) notFound();
  const h = await headers();
  const target = yourAiCanonicalRedirect(
    h.get("x-forwarded-host") ?? h.get("host"),
    process.env.BRING_AI_AUDIENCE,
    process.env.VERCEL_ENV,
    "/chat/your-ai/chat",
  );
  if (target) redirect(target);
  const auth = await requireChatUser();
  if (!auth.ok) redirect(auth.status === 401 ? "/chat/login" : "/chat");
  if (!canOpenYourAiPage(auth)) notFound();
  redirect(YOUR_AI_CHAT_HREF);
}
