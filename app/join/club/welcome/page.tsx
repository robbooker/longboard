import type { Metadata } from "next";
import { redirect } from "next/navigation";
import ClubWelcome from "@/components/members/ClubWelcome";
import { bookerTitle } from "@/lib/bookerTitle";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { accessHasEntitlement } from "@/lib/memberAccess";
import { CLUB_PATH, clubItems, membershipExtras, parseWelcomeNext, supabaseWelcomeStore, welcomeTokenState } from "@/lib/members/welcome";
import { gainersBody, gainersHead } from "@/lib/fonts/gainersFonts";
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: bookerTitle("Club Welcome"),
  description: "Open your Booker Stock Club chat.",
  robots: { index: false },
  // The token is in this page's address: never send it on to another site.
  referrer: "no-referrer",
};

/**
 * #390: where the welcome email's button lands: /join/club/welcome?t=<token>. Opening it only
 * checks the token; the "Open the club chat" button here (a POST) is what uses it, so a mail
 * scanner that opens links can't spend it.
 */
export default async function ClubWelcomePage({ searchParams }: { searchParams: Promise<{ t?: string | string[]; next?: string | string[] }> }) {
  const params = await searchParams;
  const auth = await requireChatUser();
  const next = parseWelcomeNext(params.next);
  if (auth.ok && accessHasEntitlement(auth.access, "club-room")) redirect(next ?? CLUB_PATH);
  const token = typeof params.t === "string" ? params.t : "";
  const db = createChatAdminClient();
  let state: "ready" | "used" | "expired" | "invalid" | "unavailable" = "unavailable";
  // The person, when the page knows them (the token's, else the signed-in user's): their keys pick
  // the extras under the list (Inner Circle items, or the upgrade link). Never fails the page.
  let keys: string[] | null = auth.ok && Array.isArray(auth.access.member) ? auth.access.member : null;
  if (db) {
    try {
      const store = supabaseWelcomeStore(db);
      const found = await welcomeTokenState(store, token);
      state = found.state;
      if ("token" in found) keys = await store.accessKeys(found.token.email).catch(() => keys);
    } catch {
      state = "unavailable";
    }
  }
  const extras = membershipExtras(keys);
  return (
    <ClubWelcome
      token={state === "invalid" ? null : token}
      initialState={state}
      fontClass={`${gainersHead.variable} ${gainersBody.variable}`}
      items={clubItems()}
      innerCircle={extras.innerCircle}
      upgradeHref={extras.upgradeHref}
      next={next}
    />
  );
}
