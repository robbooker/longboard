import type { SupabaseClient } from "@supabase/supabase-js";
import {
  hasReachedOffer,
  loadClubPurchaseEmails,
  matchRegistrationBoughtAt,
  type PurchaseTimeMap,
  type WebinarRegistrationRow,
} from "@/lib/webinar/adminStats";

/**
 * After the webinar: which group each registrant is in, by what they did. Pure, no mail and no
 * outside service. (Copied from the closed Kit branch, lb-webinar-kit, without its Kit parts.)
 *
 *   bought         a completed Booker Stock Club checkout by the same email at or after the start,
 *                  or one that came from this registration's own offer link (any email)
 *   clicked_offer  clicked the offer button, did not buy
 *   reached_offer  watched to the offer point, did not click
 *   left_early     opened the watch page, left before the offer point
 *   no_show        never opened the watch page
 *
 * Flagged registrations are skipped, and so is anyone who was already a club member before the
 * start (a qualifying purchase created before it): they get no segment at all.
 */

export type WebinarSegment = "bought" | "clicked_offer" | "reached_offer" | "left_early" | "no_show";

/** Highest first: the first segment that fits a person wins. */
export const WEBINAR_SEGMENTS: readonly WebinarSegment[] = ["bought", "clicked_offer", "reached_offer", "left_early", "no_show"];

/** Plain names for the admin page. */
export const WEBINAR_SEGMENT_LABELS: Readonly<Record<WebinarSegment, string>> = {
  bought: "Bought",
  clicked_offer: "Clicked the offer",
  reached_offer: "Reached the offer",
  left_early: "Left early",
  no_show: "Did not watch",
};

export type WebinarSegmentCounts = Record<WebinarSegment, number>;

export type WebinarSegmentContext = { startsAtIso: string; offerThreshold: number | null; purchases: PurchaseTimeMap };

export type WebinarSegmentInput = Pick<WebinarRegistrationRow, "email" | "flagged" | "first_watched_at" | "max_position_seconds" | "offer_clicked_at"> & { id?: string };

/** All club purchases, before and after the start: before = already a member, after = bought. */
const ALL_PURCHASES_SINCE = "1970-01-01T00:00:00.000Z";

export function emptySegmentCounts(): WebinarSegmentCounts {
  return { bought: 0, clicked_offer: 0, reached_offer: 0, left_early: 0, no_show: 0 };
}

export function isWebinarSegment(value: unknown): value is WebinarSegment {
  return typeof value === "string" && (WEBINAR_SEGMENTS as readonly string[]).includes(value);
}

/** True when this email has a qualifying club purchase created before the start. */
export function wasMemberBeforeStart(email: string, startsAtIso: string, purchases: PurchaseTimeMap): boolean {
  const entry = purchases.get(email.trim().toLowerCase());
  const startMs = Date.parse(startsAtIso);
  if (!entry || !Number.isFinite(startMs)) return false;
  const times = typeof entry === "string" ? [entry] : entry;
  return times.some((iso) => {
    const ms = Date.parse(iso);
    return Number.isFinite(ms) && ms < startMs;
  });
}

/** Why a registration is left out entirely, or null when it gets a segment. */
export function skipReasonForRegistration(row: Pick<WebinarRegistrationRow, "email" | "flagged">, context: WebinarSegmentContext): "flagged" | "member" | null {
  if (row.flagged) return "flagged";
  if (wasMemberBeforeStart(row.email, context.startsAtIso, context.purchases)) return "member";
  return null;
}

/**
 * The one segment for a registration, or null when it is skipped entirely (flagged, or already
 * a club member before the start).
 * Bought = a purchase by the same email (case-insensitive) at or after the webinar start, or a
 * purchase linked to this registration through its offer link (client_reference_id).
 * Reached offer uses the admin page's rule (furthest position at or past the offer point).
 */
export function segmentForRegistration(row: WebinarSegmentInput, context: WebinarSegmentContext): WebinarSegment | null {
  if (skipReasonForRegistration(row, context) !== null) return null;
  if (matchRegistrationBoughtAt(row, context.startsAtIso, context.purchases) !== null) return "bought";
  if (row.offer_clicked_at) return "clicked_offer";
  if (hasReachedOffer(row.max_position_seconds, context.offerThreshold)) return "reached_offer";
  if (row.first_watched_at) return "left_early";
  return "no_show";
}

/** Segment counts plus how many were left out, and why. */
export function countSegments(
  rows: readonly WebinarSegmentInput[],
  context: WebinarSegmentContext,
): { segments: WebinarSegmentCounts; flaggedSkipped: number; alreadyMembers: number } {
  const segments = emptySegmentCounts();
  let flaggedSkipped = 0;
  let alreadyMembers = 0;
  for (const row of rows) {
    const skip = skipReasonForRegistration(row, context);
    if (skip === "flagged") flaggedSkipped += 1;
    else if (skip === "member") alreadyMembers += 1;
    else segments[segmentForRegistration(row, context) as WebinarSegment] += 1;
  }
  return { segments, flaggedSkipped, alreadyMembers };
}

/**
 * Lower-cased email -> every qualifying Booker Stock Club purchase time (before and after the
 * start), with the admin page's own loader so "bought" means the same thing everywhere.
 */
export function loadAllClubPurchases(db: SupabaseClient): Promise<Map<string, string[]>> {
  return loadClubPurchaseEmails(db, ALL_PURCHASES_SINCE);
}
