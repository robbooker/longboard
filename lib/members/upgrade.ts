import type { SupabaseClient } from "@supabase/supabase-js";
import type { ChatEntitlements } from "@/lib/chatAccess";
import { canUseInnerCircleApps } from "@/lib/clubAppsAccess";
import { INNER_CIRCLE_ENTITLEMENT, normalizeEmail } from "@/lib/memberAccess";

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
/** Liz's Payment Link selling only the $99 Inner Circle price. */
export const UPGRADE_PAYMENT_LINK = "https://buy.stripe.com/6oU8wP9mJgI55PM0yy4Vy08";
/** The $1 Booker Stock Club Payment Link (the same as the webinar offer, lib/webinar/secondPaycheckMedia.ts). */
export const CLUB_PAYMENT_LINK = "https://buy.stripe.com/4gMeVd8iF3Vjdie0yy4Vy07";
// Named in the front door (lib/memberAccess.ts) and passed on, so the member code reads it here as before.
export { INNER_CIRCLE_ENTITLEMENT };
export const CLUB_ROOM_ENTITLEMENT = "club-room";

/** Where an upgrade came from: the page inside the app, or the P.S. in the club welcome email. */
export type UpgradeSource = "app" | "email";
/** member_purchases.source: the two above, or the box on the $1 club checkout. */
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

export function upgradeBuyUrl(personId: string, source: UpgradeSource): string {
  const url = new URL(UPGRADE_PAYMENT_LINK);
  url.searchParams.set("client_reference_id", upgradeReference(personId, source));
  return url.toString();
}

export type UpgradeView =
  | { state: "sign_in"; signInUrl: string; emailSignInUrl: string }
  | { state: "already" }
  | { state: "join_first"; joinUrl: string }
  | { state: "buy"; buyUrl: string };

/**
 * What the upgrade page shows. Signed out: sign in (by email code or a Rob Booker account; both come back here).
 * Already holds the Inner Circle: no buy button. Not a club member (or no member record to attach
 * the purchase to): join the club first. Otherwise the buy button, tied to their member record.
 */
export function upgradeView(input: { signedIn: boolean; keys: readonly string[]; personId: string | null; source: UpgradeSource }): UpgradeView {
  if (!input.signedIn) {
    // Both sign-ins come back here with the same source (the club door checks it: parseJoinNext).
    const next = encodeURIComponent(`${UPGRADE_PATH}?src=${input.source}`);
    return { state: "sign_in", signInUrl: `/login?next=${next}`, emailSignInUrl: `/join/club?next=${next}` };
  }
  if (input.keys.includes(INNER_CIRCLE_ENTITLEMENT)) return { state: "already" };
  if (!input.keys.includes(CLUB_ROOM_ENTITLEMENT) || !input.personId) return { state: "join_first", joinUrl: CLUB_PAYMENT_LINK };
  return { state: "buy", buyUrl: upgradeBuyUrl(input.personId, input.source) };
}

/** The member record of a signed-in chat user: linked to their chat account, else their Rob Booker account's email. */
export async function memberPersonIdForChatUser(db: SupabaseClient, user: { id: string; email: string }): Promise<string | null> {
  const linked = await db.from("member_people").select("id").eq("chat_account_id", user.id).maybeSingle();
  if (linked.error) throw new Error("member_read");
  if (linked.data) return (linked.data as { id: string }).id;
  const email = normalizeEmail(user.email);
  if (!email) return null;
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
 * the only people who need their member record.
 */
export async function upgradeViewForChatUser(auth: UpgradeAuth | null, openDb: () => SupabaseClient | null, source: UpgradeSource): Promise<UpgradeView> {
  const keys: string[] = auth && !auth.access.botRooms && Array.isArray(auth.access.member) ? auth.access.member : [];
  let personId: string | null = null;
  if (auth && keys.includes(CLUB_ROOM_ENTITLEMENT) && !keys.includes(INNER_CIRCLE_ENTITLEMENT)) {
    const db = openDb();
    personId = db ? await memberPersonIdForChatUser(db, auth.user).catch(() => null) : null;
  }
  return upgradeView({ signedIn: !!auth, keys, personId, source });
}

/**
 * Whether the sidebar's Apps section offers the upgrade. Two conditions, both needed:
 *  - the page would give this person its buy button (upgradeViewForChatUser says "buy"), and
 *  - they do not already get what the Inner Circle buys another way (canUseInnerCircleApps: Longboard,
 *    SS Mastermind and admins have its apps already), so nobody is offered an upgrade to what they have.
 * The second is for this row only: the page itself is unchanged and still follows upgradeView alone.
 */
export async function canSeeUpgradeRow(auth: UpgradeAuth & { access: ChatEntitlements }, openDb: () => SupabaseClient | null): Promise<boolean> {
  if (canUseInnerCircleApps(auth.access)) return false;
  return (await upgradeViewForChatUser(auth, openDb, "app")).state === "buy";
}
