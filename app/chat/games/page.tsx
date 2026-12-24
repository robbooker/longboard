import type { Metadata } from "next";
import { cookies } from "next/headers";
import GamesLibrary from "@/components/chat/games/GamesLibrary";
import GamesShell from "@/components/chat/games/GamesShell";
import { bookerTitle } from "@/lib/bookerTitle";
import { chatLookFromCookies } from "@/lib/chatTheme";
import { michroma } from "@/lib/fonts/chatBladeFont";
import { jetbrainsMono } from "@/lib/fonts/chatTerminalFont";
import { requireGamesMember } from "@/lib/games/gate.server";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: bookerTitle("Games"),
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

/** The games library: one card per game in lib/games/registry.ts. */
export default async function ChatGamesPage() {
  const { accountId } = await requireGamesMember();
  return (
    <GamesShell initialTheme={chatLookFromCookies(await cookies())} accountId={accountId} fontVariableClass={`${michroma.variable} ${jetbrainsMono.variable}`} title="Games" back="chat">
      <GamesLibrary />
    </GamesShell>
  );
}
