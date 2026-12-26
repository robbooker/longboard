import type { Metadata } from "next";
import { cookies } from "next/headers";
import ChatUpgrade from "@/components/members/ChatUpgrade";
import { profileEmailIsSignInEmail } from "@/lib/auth";
import { bookerTitle } from "@/lib/bookerTitle";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { chatLookFromCookies } from "@/lib/chatTheme";
import { innerCircleItems } from "@/lib/members/welcome";
import { parseUpgradeSource, upgradeViewForChatUser } from "@/lib/members/upgrade";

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
  // Only a club member without the Inner Circle gets a buy link, so only they need their record.
  // A Rob Booker account is matched to its record by email only when that email is the one it signs in with.
  const view = await upgradeViewForChatUser(auth.ok ? auth : null, createChatAdminClient, source, profileEmailIsSignInEmail);
  return <ChatUpgrade initialTheme={chatLookFromCookies(await cookies())} accountId={auth.ok ? auth.user.id : ""} view={view} items={innerCircleItems()} />;
}
