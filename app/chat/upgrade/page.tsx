import type { Metadata } from "next";
import { cookies } from "next/headers";
import ChatUpgrade from "@/components/members/ChatUpgrade";
import { bookerTitle } from "@/lib/bookerTitle";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { chatLookFromCookies } from "@/lib/chatTheme";
import { innerCircleItems } from "@/lib/members/welcome";
import { CLUB_ROOM_ENTITLEMENT, INNER_CIRCLE_ENTITLEMENT, memberPersonIdForChatUser, parseUpgradeSource, upgradeView } from "@/lib/members/upgrade";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: bookerTitle("Inner Circle"),
  referrer: "no-referrer",
  robots: { index: false },
};

/**
 * The Inner Circle upgrade for existing Booker Stock Club members (Liz, 12-18). ?src=email when
 * opened from the club welcome's P.S. (anything else counts as 'app'). The buy button goes to the
 * Inner Circle-only Payment Link with the member's record id (lib/members/upgrade.ts), so the
 * webhook attaches the purchase to them whatever email they pay with.
 */
export default async function ChatUpgradePage({ searchParams }: { searchParams: Promise<{ src?: string | string[] }> }) {
  const params = await searchParams;
  const source = parseUpgradeSource(params.src);
  const auth = await requireChatUser();
  const keys = auth.ok && !auth.access.botRooms && Array.isArray(auth.access.member) ? auth.access.member : [];
  let personId: string | null = null;
  // Only a club member without the Inner Circle gets a buy link, so only they need their record.
  if (auth.ok && keys.includes(CLUB_ROOM_ENTITLEMENT) && !keys.includes(INNER_CIRCLE_ENTITLEMENT)) {
    const db = createChatAdminClient();
    personId = db ? await memberPersonIdForChatUser(db, auth.user).catch(() => null) : null;
  }
  const view = upgradeView({ signedIn: auth.ok, keys, personId, source });
  return <ChatUpgrade initialTheme={chatLookFromCookies(await cookies())} accountId={auth.ok ? auth.user.id : ""} view={view} items={innerCircleItems()} />;
}
