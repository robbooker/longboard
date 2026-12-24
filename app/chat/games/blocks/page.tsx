import type { Metadata } from "next";
import { cookies } from "next/headers";
import BlocksGame from "@/components/chat/games/blocks/BlocksGame";
import GamesShell from "@/components/chat/games/GamesShell";
import { bookerTitle } from "@/lib/bookerTitle";
import { chatLookFromCookies } from "@/lib/chatTheme";
import { michroma } from "@/lib/fonts/chatBladeFont";
import { jetbrainsMono } from "@/lib/fonts/chatTerminalFont";
import { requireGamesMember } from "@/lib/games/gate.server";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: bookerTitle("Blocks"),
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

/** Blocks, the falling-blocks puzzle. Its code loads on this page only. */
export default async function ChatGamesBlocksPage() {
  const { accountId } = await requireGamesMember();
  return (
    <GamesShell initialTheme={chatLookFromCookies(await cookies())} accountId={accountId} fontVariableClass={`${michroma.variable} ${jetbrainsMono.variable}`} title="Blocks" back="games">
      <BlocksGame />
    </GamesShell>
  );
}
