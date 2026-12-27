import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import YourAiChatClient from "@/components/chat/yourAi/YourAiChatClient";
import { bookerTitle } from "@/lib/bookerTitle";
import { canOpenYourAiPage, yourAiCanonicalRedirect } from "@/lib/bringAi/access";
import { yourAiBackHref } from "@/lib/bringAi/yourAiState";
import { cold } from "@/lib/bringAi/server";
import { requireChatUser } from "@/lib/chatAuth";
import { chatLookFromCookies } from "@/lib/chatTheme";
import { michroma } from "@/lib/fonts/chatBladeFont";
import { jetbrainsMono } from "@/lib/fonts/chatTerminalFont";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: bookerTitle("Your AI Chat"),
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default async function YourAiChatPage({ searchParams }: { searchParams: Promise<{ from?: string | string[] }> }) {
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
  return (
    <YourAiChatClient
      key={auth.user.id}
      initialTheme={chatLookFromCookies(await cookies())}
      accountId={auth.user.id}
      backHref={yourAiBackHref((await searchParams).from)}
      fontVariableClass={`${michroma.variable} ${jetbrainsMono.variable}`}
    />
  );
}
