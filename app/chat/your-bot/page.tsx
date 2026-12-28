import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import YourAiClient from "@/components/chat/yourAi/YourAiClient";
import { bookerTitle } from "@/lib/bookerTitle";
import { canOpenYourAiPage, yourAiCanonicalRedirect } from "@/lib/bringAi/access";
import { cold, resource } from "@/lib/bringAi/server";
import { isChatAdmin } from "@/lib/chatRole";
import { requireChatUser } from "@/lib/chatAuth";
import { chatLookFromCookies } from "@/lib/chatTheme";
import { michroma } from "@/lib/fonts/chatBladeFont";
import { jetbrainsMono } from "@/lib/fonts/chatTerminalFont";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: bookerTitle("Your Bot"),
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default async function YourAiPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (cold()) notFound();
  const { bot, add, wake } = await searchParams;
  if ((bot !== undefined && typeof bot !== "string") || (add !== undefined && typeof add !== "string")) notFound();
  const query = new URLSearchParams();
  if (bot) query.set("bot", bot);
  if (add) query.set("add", add);
  if (wake === "1") query.set("wake", "1");
  const h = await headers();
  const target = yourAiCanonicalRedirect(h.get("x-forwarded-host") ?? h.get("host"));
  if (target) redirect(target + (query.size ? "?" + query : ""));
  const auth = await requireChatUser();
  if (!auth.ok) redirect(auth.status === 401 ? "/chat/login" : "/chat");
  if (!canOpenYourAiPage(auth)) notFound();
  return (
    <YourAiClient
      key={auth.user.id + query.toString()}
      showMuse={isChatAdmin(auth)}
      botId={bot}
      addingTo={add}
      initialTheme={chatLookFromCookies(await cookies())}
      accountId={auth.user.id}
      fontVariableClass={`${michroma.variable} ${jetbrainsMono.variable}`}
      address={resource}
    />
  );
}
