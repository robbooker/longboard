import type { Metadata } from "next";
import { redirect } from "next/navigation";
import JoinClub from "@/components/members/JoinClub";
import { bookerTitle } from "@/lib/bookerTitle";
import { requireChatUser } from "@/lib/chatAuth";
import { accessHasEntitlement, normalizeEmail } from "@/lib/memberAccess";
import { CHECKOUT_SESSION_RE } from "@/lib/members/join";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { clubItems, membershipExtras, supabaseWelcomeStore } from "@/lib/members/welcome";
import { gainersBody, gainersHead } from "@/lib/fonts/gainersFonts";
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: bookerTitle("Join the Club"),
  description: "Create your Booker Stock Club chat sign-in with the email you bought with.",
  robots: { index: false },
};

/**
 * #384: where the club's thank-you page sends a buyer:
 *   /join/club?session_id={CHECKOUT_SESSION_ID}   (Stripe fills it in on the success URL)
 *   /join/club?email=buyer@example.com            (or just /join/club, they type it)
 */
export default async function JoinClubPage({
  searchParams,
}: {
  searchParams: Promise<{ session_id?: string | string[]; email?: string | string[] }>;
}) {
  const params = await searchParams;
  const auth = await requireChatUser();
  if (auth.ok && accessHasEntitlement(auth.access, "club-room")) redirect("/chat?room=club");
  const sessionId = typeof params.session_id === "string" && CHECKOUT_SESSION_RE.test(params.session_id) ? params.session_id : null;
  const email = normalizeEmail(typeof params.email === "string" ? params.email : null);
  // The person, when the page knows them (the checkout session's buyer, else the signed-in user):
  // their keys pick the extras under the list. Never fails the page.
  let keys: string[] | null = auth.ok && Array.isArray(auth.access.member) ? auth.access.member : null;
  const db = sessionId ? createChatAdminClient() : null;
  if (db && sessionId) {
    try {
      const store = supabaseWelcomeStore(db);
      const purchase = await store.checkoutPurchase(sessionId);
      const person = purchase ? await store.person(purchase.person_id) : null;
      if (person) keys = await store.accessKeys(person.email);
    } catch {
      // keep what we had
    }
  }
  const extras = membershipExtras(keys);
  return (
    <JoinClub
      sessionId={sessionId}
      initialEmail={email}
      fontClass={`${gainersHead.variable} ${gainersBody.variable}`}
      leadItems={clubItems()}
      innerCircle={extras.innerCircle}
      upgradeHref={extras.upgradeHref}
    />
  );
}
