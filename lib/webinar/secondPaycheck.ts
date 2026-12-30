export interface WebinarConfig {
  slug: string;
  title: string;
  dateLabel: string;
  startsAtIso: string | null;
  timeLabel: string | null;
  durationMinutes: number;
  watchPath: string;
  registrationOpen: boolean;
  /** Google tag for this webinar's pages (sign-ups and watch events are reported to it). */
  googleTagId: string | null;
  /** Meta (Facebook) Pixel for this webinar's pages. */
  metaPixelId: string | null;
  /**
   * When the briefing closes for good (UTC). From then on the landing page and every watch link
   * show "This briefing has ended" and new sign-ups are refused. Unset means it never closes.
   */
  closesAtIso?: string | null;
  /**
   * When the special price named in the video ends (UTC). The briefing goes on: from then on the
   * watch page says that price has ended and sells at the price of the day
   * (secondPaycheckMedia.ts, afterOffer), and no follow-up email goes out, since each one sells
   * the special price. Unset means it never ends.
   */
  offerEndsAtIso?: string | null;
  /** Shown once the premiere has started, e.g. "Available through January 2". Unset: not shown. */
  availableThroughLabel?: string | null;
}

export const TIME_TBA_LABEL = "Time to be announced";

export const WEBINAR_RISK_DISCLOSURE =
  "Standard Risk Disclosure: Trading micro-cap and small-cap stocks involves substantial risk of loss and is not suitable for every investor. Nothing presented in this briefing is personalized financial advice or a guarantee of future results. We’re here to teach process, risk management, and market mechanics—not magic.";

/** Return a validated https:// URL, or null for anything else (empty, non-https, invalid). */
export function safeHttpsUrl(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export const SECOND_PAYCHECK_WEBINAR: WebinarConfig = {
  slug: "second-paycheck",
  title: 'The "Second Paycheck" Protocol',
  dateLabel: "Friday, December 18",
  startsAtIso: "2026-12-18T17:00:00Z",
  timeLabel: "12:00 PM Eastern",
  durationMinutes: 90,
  watchPath: "/webinar/watch",
  registrationOpen: true,
  googleTagId: "G-B2XNPMDPJT",
  metaPixelId: "1828127695082775",
  // Liz 12-30: the video stays up, and people can still sign up for it, after the $1 price ends.
  closesAtIso: null,
  // End of Thursday December 31, 2026, Central (midnight CST = 06:00 UTC on January 1): the second the
  // yearly prices start (YEARLY_PRICES_FROM_ISO in lib/members/clubPricing.ts).
  offerEndsAtIso: "2027-01-01T06:00:00Z",
  // Liz 12-16: no "available through" date on the page or in emails (it takes the urgency away).
  availableThroughLabel: null,
};

/** The one line shown on the landing page and on watch links once the briefing has closed. */
export const BRIEFING_ENDED_MESSAGE =
  "The Second Paycheck Protocol briefing has ended. Thank you for your interest.";

/**
 * True once `now` reaches or passes the webinar's close time (the Second Paycheck briefing when no
 * config is given). False when the config has no close time or it does not parse.
 */
export function hasBriefingClosed(
  now: Date = new Date(),
  config: Pick<WebinarConfig, "closesAtIso"> = SECOND_PAYCHECK_WEBINAR,
): boolean {
  const closesAtIso = config.closesAtIso;
  if (!closesAtIso) return false;
  const closeMs = Date.parse(closesAtIso);
  if (!Number.isFinite(closeMs)) return false;
  return now.getTime() >= closeMs;
}

/** How long the special price named in the video still holds (offerEndsAtIso): 0 once it has ended, null when it has no end. */
export function offerLeftMs(now: Date = new Date(), config: Pick<WebinarConfig, "offerEndsAtIso"> = SECOND_PAYCHECK_WEBINAR): number | null {
  const endMs = config.offerEndsAtIso ? Date.parse(config.offerEndsAtIso) : Number.NaN;
  return Number.isFinite(endMs) ? Math.max(0, endMs - now.getTime()) : null;
}

/** True once the special price named in the video has ended. */
export function hasOfferEnded(now: Date = new Date(), config: Pick<WebinarConfig, "offerEndsAtIso"> = SECOND_PAYCHECK_WEBINAR): boolean {
  return offerLeftMs(now, config) === 0;
}

/** The small line above the title. Nothing about it is limited once the special price has ended and the video stays up (Liz, 12-30). */
export function briefingLabel(now: Date = new Date(), config: Pick<WebinarConfig, "offerEndsAtIso"> = SECOND_PAYCHECK_WEBINAR): string {
  return hasOfferEnded(now, config) ? "Free briefing" : "Limited-time briefing";
}

/** True once the premiere has started: the landing page then says "Watch now" instead of the premiere date. */
export function isBriefingOnDemand(config: Pick<WebinarConfig, "startsAtIso">, now: Date = new Date()): boolean {
  if (!config.startsAtIso) return false;
  const startMs = Date.parse(config.startsAtIso);
  return Number.isFinite(startMs) && now.getTime() >= startMs;
}

/** "Watch now · Available through January 2" (or just "Watch now"). */
export function onDemandWhenLabel(config: Pick<WebinarConfig, "availableThroughLabel">): string {
  return config.availableThroughLabel ? `Watch now · Available through ${config.availableThroughLabel}` : "Watch now";
}
