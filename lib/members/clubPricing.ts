/**
 * What the Booker Stock Club and the Inner Circle cost, and from when (Liz, 12-19; the hour 12-30):
 *  - until midnight Central going into January 1, 2027: $1 and $99, each paid once;
 *  - from January 1, 2027: $99 and $299 a year, renewing. Whoever bought before keeps what they have.
 *
 * Everything on our side that names a price or sends someone to pay asks here, so it all changes at
 * the same second. No database, no network. Turning the old links off in Stripe is done by hand.
 */
export const YEARLY_PRICES_FROM_ISO = "2027-01-01T06:00:00Z";

/** The one-time Payment Links: the club for $1 (the same as the briefing's offer), and the Inner Circle alone for $99. */
export const CLUB_PAYMENT_LINK = "https://buy.stripe.com/4gMeVd8iF3Vjdie0yy4Vy07";
export const UPGRADE_PAYMENT_LINK = "https://buy.stripe.com/6oU8wP9mJgI55PM0yy4Vy08";
/** The yearly Payment Links, made by Liz in Stripe: the club with the Inner Circle as the tick box, and the Inner Circle alone. Null: nobody is offered a button to pay. */
export const YEARLY_CLUB_PAYMENT_LINK: string | null = "https://buy.stripe.com/fZu8wP9mJfE1fqmgxw4Vy09";
export const YEARLY_UPGRADE_PAYMENT_LINK: string | null = "https://buy.stripe.com/6oUdR956tajH5PM1CC4Vy0a";

export type ClubPricing = {
  yearly: boolean;
  clubPrice: string;
  upgradePrice: string;
  clubLink: string | null;
  upgradeLink: string | null;
};

export function clubPricing(now: Date = new Date()): ClubPricing {
  return now.getTime() >= Date.parse(YEARLY_PRICES_FROM_ISO)
    ? { yearly: true, clubPrice: "$99 a year", upgradePrice: "$299 a year", clubLink: YEARLY_CLUB_PAYMENT_LINK, upgradeLink: YEARLY_UPGRADE_PAYMENT_LINK }
    : { yearly: false, clubPrice: "$1", upgradePrice: "$99", clubLink: CLUB_PAYMENT_LINK, upgradeLink: UPGRADE_PAYMENT_LINK };
}

/** Said next to every yearly price, before anyone pays. */
export const YEARLY_RENEWAL_LINE = "Renews automatically each year. Cancel anytime by emailing support@robbooker.com.";
/** Said wherever the yearly Inner Circle is offered (Liz, 12-30): it comes on top of the club, and needs it. */
export const INNER_CIRCLE_ON_TOP_LINE = "The Inner Circle is an upgrade to the Booker Stock Club. The price is in addition to your club membership, and you need an active club membership to keep it.";
export const BOTH_YEARLY_PRICES_LINE = "The Booker Stock Club is $99 a year. The Inner Circle is $299 a year, in addition to that.";
