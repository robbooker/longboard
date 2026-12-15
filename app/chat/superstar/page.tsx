import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import SuperstarStandalonePage from "@/components/chat/superstar/SuperstarStandalonePage";
import { bookerTitle } from "@/lib/bookerTitle";
import { requireChatUser } from "@/lib/chatAuth";
import { chatLookFromCookies } from "@/lib/chatTheme";
import { michroma } from "@/lib/fonts/chatBladeFont";
import { jetbrainsMono } from "@/lib/fonts/chatTerminalFont";
import { canAccessSuperstarShorts } from "@/lib/superstarShortsServer";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: bookerTitle("Superstar Shorts"),
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

/** Admin-only standalone route for Superstar Shorts, respecting the member's chat theme. */
export default async function ChatSuperstarPage() {
  const auth = await requireChatUser();
  if (!auth.ok) {
    if (auth.status === 401) redirect("/chat/login");
    notFound();
  }
  if (!canAccessSuperstarShorts(auth)) {
    notFound();
  }

  return (
    <SuperstarStandalonePage
      initialTheme={chatLookFromCookies(await cookies())}
      accountId={auth.user.id}
      fontVariableClass={`${michroma.variable} ${jetbrainsMono.variable}`}
    />
  );
}
