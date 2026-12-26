import type { Metadata } from "next";
import { cookies } from "next/headers";
import BackgammonGame from "@/components/chat/games/backgammon/BackgammonGame";
import GamesShell from "@/components/chat/games/GamesShell";
import { bookerTitle } from "@/lib/bookerTitle";
import { chatLookFromCookies } from "@/lib/chatTheme";
import { michroma } from "@/lib/fonts/chatBladeFont";
import { jetbrainsMono } from "@/lib/fonts/chatTerminalFont";
import { requireGamesMember } from "@/lib/games/gate.server";
import { gamesReturnRoom } from "@/lib/games/returnRoom";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: bookerTitle("Backgammon"),
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

/** Backgammon against the computer. Its code loads on this page only. */
export default async function ChatGamesBackgammonPage({ searchParams }: { searchParams: Promise<{ from?: string | string[] }> }) {
  const { accountId } = await requireGamesMember();
  // The room the member came from, for the way back (a known room name or nothing).
  const from = gamesReturnRoom((await searchParams).from);
  return (
    <GamesShell initialTheme={chatLookFromCookies(await cookies())} accountId={accountId} fontVariableClass={`${michroma.variable} ${jetbrainsMono.variable}`} title="Backgammon" from={from} back="games">
      <BackgammonGame />
    </GamesShell>
  );
}
