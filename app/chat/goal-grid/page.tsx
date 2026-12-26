import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import GoalGridApp from "@/components/chat/goalGrid/GoalGridApp";
import { bookerTitle } from "@/lib/bookerTitle";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { chatLookFromCookies } from "@/lib/chatTheme";
import { michroma } from "@/lib/fonts/chatBladeFont";
import { jetbrainsMono } from "@/lib/fonts/chatTerminalFont";
import { canUseGoalGrid } from "@/lib/goalGrid/access";
import { emptyGoalGrid } from "@/lib/goalGrid/model";
import { loadGoalGrid } from "@/lib/goalGrid/store.server";
import { goalGridTipsOn } from "@/lib/goalGrid/tipsModel.server";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: bookerTitle("Goal Grid"),
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

/**
 * The Goal Grid: a member's own 9x9 goal grid, with Tips beside it. A page of its own, reached
 * by a plain link (the Apps row, the quick switcher, the Helper), so none of its code is part of the
 * chat screen. A signed-out visitor goes to the
 * chat's sign-in; an account without it (a bot, a public-only guest) lands in the chat.
 */
export default async function GoalGridPage() {
  const auth = await requireChatUser();
  if (!auth.ok) redirect(auth.status === 401 ? "/chat/login" : "/chat");
  if (!canUseGoalGrid(auth)) redirect("/chat");
  const db = createChatAdminClient();
  const loaded = db ? await loadGoalGrid(db, auth.user.id) : ({ ok: false } as const);
  return (
    <GoalGridApp
      key={auth.user.id}
      initialTheme={chatLookFromCookies(await cookies())}
      accountId={auth.user.id}
      fontVariableClass={`${michroma.variable} ${jetbrainsMono.variable}`}
      initialGrid={loaded.ok ? loaded.grid : emptyGoalGrid()}
      // A grid that could not be read is never saved over: the page says so and keeps what is typed on screen only.
      canSave={loaded.ok}
      tipsOn={goalGridTipsOn()}
    />
  );
}
