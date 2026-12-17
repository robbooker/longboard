/**
 * The offer link for one registration. A Stripe Payment Link (https://buy.stripe.com/...) gets
 * client_reference_id=<the registration's id>, which Stripe hands back on the completed checkout,
 * so the purchase is linked to the registration even when the buyer pays with another email
 * (lib/members/stripeEvents.ts). Only the registration's UUID goes in the link: never an email,
 * a name or a token. Any other link, or an id that is not a UUID, is returned unchanged; the
 * link's own parameters are kept.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const STRIPE_PAYMENT_LINK_HOSTS: ReadonlySet<string> = new Set(["buy.stripe.com"]);

export const OFFER_REFERENCE_PARAM = "client_reference_id";

export function offerUrlForRegistration(offerUrl: string | null | undefined, registrationId: string | null | undefined): string | null {
  if (!offerUrl) return null;
  const id = typeof registrationId === "string" ? registrationId.trim().toLowerCase() : "";
  if (!UUID_RE.test(id)) return offerUrl;
  let url: URL;
  try {
    url = new URL(offerUrl);
  } catch {
    return offerUrl;
  }
  if (url.protocol !== "https:" || !STRIPE_PAYMENT_LINK_HOSTS.has(url.hostname)) return offerUrl;
  url.searchParams.set(OFFER_REFERENCE_PARAM, id);
  return url.toString();
}
