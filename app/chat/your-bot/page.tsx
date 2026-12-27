import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import YourAiClient from "@/components/chat/yourAi/YourAiClient";
import { bookerTitle } from "@/lib/bookerTitle";
import { canOpenYourAiPage, yourAiCanonicalRedirect } from "@/lib/bringAi/access";
import { cold, resource } from "@/lib/bringAi/server";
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

export default async function YourAiPage() {
  if (cold()) notFound();
  const h = await headers();
  const target = yourAiCanonicalRedirect(h.get("x-forwarded-host") ?? h.get("host"));
  if (target) redirect(target);
  const auth = await requireChatUser();
  if (!auth.ok) redirect(auth.status === 401 ? "/chat/login" : "/chat");
  if (!canOpenYourAiPage(auth)) notFound();
  return (
    <YourAiClient
      key={auth.user.id}
      initialTheme={chatLookFromCookies(await cookies())}
      accountId={auth.user.id}
      fontVariableClass={`${michroma.variable} ${jetbrainsMono.variable}`}
      address={resource}
    />
  );
}
