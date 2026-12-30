import type { SupabaseClient } from "@supabase/supabase-js";
import type { ChatEntitlements } from "@/lib/chatAccess";
import { canUseInnerCircleApps } from "@/lib/clubAppsAccess";
import { INNER_CIRCLE_ENTITLEMENT, normalizeEmail } from "@/lib/memberAccess";
import { clubPricing } from "@/lib/members/clubPricing";

/**
 * The Inner Circle upgrade for existing Booker Stock Club members (Liz, 12-18).
 *
 * The page (/chat/upgrade) sends a signed-in club member to Liz's Inner Circle-only Payment Link
 * with client_reference_id=icup_<member_people.id>_<source>. Stripe hands it back on the completed
 * checkout, and the webhook (lib/members/stripeEvents.ts) attaches the purchase to that person even
 * when they pay with another email, then sends the upgrade email (Email 03). Only the person's id
 * and the source go in the link: never an email, a name or a token.
 */
export const UPGRADE_PATH = "/chat/upgrade";
// The prices and the Payment Links live in lib/members/clubPricing.ts.
export { CLUB_PAYMENT_LINK, UPGRADE_PAYMENT_LINK } from "@/lib/members/clubPricing";
// Named in the front door (lib/memberAccess.ts) and passed on, so the member code reads it here as before.
export { INNER_CIRCLE_ENTITLEMENT };
export const CLUB_ROOM_ENTITLEMENT = "club-room";

/** Where an upgrade came from: the page inside the app, or the P.S. in the club welcome email. */
export type UpgradeSource = "app" | "email";
/** member_purchases.source: the two above, or the box on the club checkout. */
export type PurchaseSource = UpgradeSource | "checkout";

/** ?src= on the page: only 'email' is taken as is; anything else is 'app'. */
export function parseUpgradeSource(value: unknown): UpgradeSource {
  return value === "email" ? "email" : "app";
}

const REF_RE = /^icup_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})_(app|email)$/;

export function upgradeReference(personId: string, source: UpgradeSource): string {
  return `icup_${personId.toLowerCase()}_${source}`;
}

/** The person and source in an upgrade client_reference_id, or null for anything else. */
export function parseUpgradeRef(value: unknown): { personId: string; source: UpgradeSource } | null {
  if (typeof value !== "string") return null;
  const match = REF_RE.exec(value.trim().toLowerCase());
  return match ? { personId: match[1], source: match[2] as UpgradeSource } : null;
}

function buyUrl(link: string, personId: string, source: UpgradeSource): string {
  const url = new URL(link);
  url.searchParams.set("client_reference_id", upgradeReference(personId, source));
  return url.toString();
}

export type UpgradeView =
  | { state: "sign_in"; signInUrl: string; emailSignInUrl: string }
  | { state: "already" }
  | { state: "join_first"; joinUrl: string; price: string; yearly: boolean }
  | { state: "buy"; buyUrl: string; price: string; yearly: boolean }
  | { state: "soon" };

/**
 * What the upgrade page shows. Signed out: sign in (by email code or a Rob Booker account; both come back here).
 * Already holds the Inner Circle: no buy button. Not a club member (or no member record to attach
 * the purchase to): join the club first. Otherwise the buy button, tied to their member record.
 * Prices and links are the ones of that moment (clubPricing); without a link for now, "soon": never an old price.
 */
export function upgradeView(input: { signedIn: boolean; keys: readonly string[]; personId: string | null; source: UpgradeSource; now?: Date }): UpgradeView {
  if (!input.signedIn) {
    // Both sign-ins come back here with the same source (the club door checks it: parseJoinNext).
    const next = encodeURIComponent(`${UPGRADE_PATH}?src=${input.source}`);
    return { state: "sign_in", signInUrl: `/login?next=${next}`, emailSignInUrl: `/join/club?next=${next}` };
  }
  if (input.keys.includes(INNER_CIRCLE_ENTITLEMENT)) return { state: "already" };
  const { yearly, clubPrice, clubLink, upgradePrice, upgradeLink } = clubPricing(input.now);
  if (!input.keys.includes(CLUB_ROOM_ENTITLEMENT) || !input.personId) return clubLink ? { state: "join_first", joinUrl: clubLink, price: clubPrice, yearly } : { state: "soon" };
  return upgradeLink ? { state: "buy", buyUrl: buyUrl(upgradeLink, input.personId, input.source), price: upgradePrice, yearly } : { state: "soon" };
}

/**
 * Says whether the email on a sign-in's profile is the one that person signs in with. The page
 * passes profileEmailIsSignInEmail (lib/auth.ts), which asks the sign-in service itself.
 */
export type SignInEmailCheck = (user: { id: string; email: string }) => Promise<boolean>;

/**
 * The member record of a signed-in chat user: the one linked to their chat account, else the one
 * under their Rob Booker account's email. The email is only matched when `sameEmail` confirms it
 * is the address the person signs in with: a purchase is never tied to a record found by an email
 * the sign-in does not vouch for. No check given, or one that fails or throws: no match by email.
 */
export async function memberPersonIdForChatUser(db: SupabaseClient, user: { id: string; email: string }, sameEmail?: SignInEmailCheck): Promise<string | null> {
  const linked = await db.from("member_people").select("id").eq("chat_account_id", user.id).maybeSingle();
  if (linked.error) throw new Error("member_read");
  if (linked.data) return (linked.data as { id: string }).id;
  const email = normalizeEmail(user.email);
  if (!email || !sameEmail) return null;
  if (!(await sameEmail(user).catch(() => false))) return null;
  const byEmail = await db.from("member_people").select("id").eq("email", email).maybeSingle();
  if (byEmail.error) throw new Error("member_read");
  return (byEmail.data as { id: string } | null)?.id ?? null;
}

/** A verified chat sign-in, as far as the upgrade reads it (requireChatUser's ok result fits). */
export type UpgradeAuth = { user: { id: string; email: string }; access: { botRooms?: unknown; member?: unknown } };

/**
 * The upgrade page's decision for a chat sign-in (null: signed out). The one rule for the page
 * (/chat/upgrade) and for the "Upgrade to Inner Circle" row in the sidebar's Apps: the row is shown
 * exactly when this says "buy". `openDb` is only called for a club member without the Inner Circle,
 * the only people who need their member record. `sameEmail`: see memberPersonIdForChatUser.
 */
export async function upgradeViewForChatUser(auth: UpgradeAuth | null, openDb: () => SupabaseClient | null, source: UpgradeSource, sameEmail?: SignInEmailCheck): Promise<UpgradeView> {
  const keys: string[] = auth && !auth.access.botRooms && Array.isArray(auth.access.member) ? auth.access.member : [];
  let personId: string | null = null;
  if (auth && keys.includes(CLUB_ROOM_ENTITLEMENT) && !keys.includes(INNER_CIRCLE_ENTITLEMENT)) {
    const db = openDb();
    personId = db ? await memberPersonIdForChatUser(db, auth.user, sameEmail).catch(() => null) : null;
  }
  return upgradeView({ signedIn: !!auth, keys, personId, source });
}

/**
 * Whether the sidebar's Apps section offers the upgrade. Two conditions, both needed:
 *  - the page would give this person its buy button (upgradeViewForChatUser says "buy"), and
 *  - they do not already get what the Inner Circle buys another way (canUseInnerCircleApps: Longboard,
 *    SS Mastermind and admins have its apps already), so nobody is offered an upgrade to what they have.
 * The second is for this row only: the page itself is unchanged and still follows upgradeView alone.
 * Everyone the row is for signs in by email code and is found by their chat account, so the row's
 * callers pass no `sameEmail`; a Rob Booker sign-in (the only kind matched by email) already has
 * the Inner Circle apps and never gets this far.
 */
export async function canSeeUpgradeRow(auth: UpgradeAuth & { access: ChatEntitlements }, openDb: () => SupabaseClient | null, sameEmail?: SignInEmailCheck): Promise<boolean> {
  if (canUseInnerCircleApps(auth.access)) return false;
  return (await upgradeViewForChatUser(auth, openDb, "app", sameEmail)).state === "buy";
}
