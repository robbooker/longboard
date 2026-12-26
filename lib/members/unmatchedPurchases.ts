// Paid checkouts the Stripe webhook could not turn into access: no email on the checkout, or a
// product that is not in our product list. The webhook records each as processed with one of these
// outcomes on member_stripe_events (lib/members/stripeEvents.ts) and answers Stripe as before; this
// file only lists them, for the watchdog. It returns the event id and times, never who paid.
import type { SupabaseClient } from "@supabase/supabase-js";

export const UNMATCHED_OUTCOMES: readonly string[] = ["no_email", "unmapped_product", "unknown_product"];
const CHECKOUT_TYPES = ["checkout.session.completed", "checkout.session.async_payment_succeeded"];

/** "unmapped_product", or the same with its add-ons listed after it ("unmapped_product addons:…"). */
export function isUnmatchedOutcome(outcome: string | null | undefined): boolean {
  return !!outcome && UNMATCHED_OUTCOMES.includes(outcome.split(" ")[0]);
}

export type UnmatchedPurchaseEvent = { eventId: string; processedAt: string; purchasedAt: string | null };

/** Live-mode checkouts processed after `since` that matched nothing, oldest first. Throws when the read fails. */
export async function listUnmatchedPurchases(db: SupabaseClient, since: Date, limit = 20): Promise<UnmatchedPurchaseEvent[]> {
  const { data, error } = await db
    .from("member_stripe_events")
    .select("event_id,processed_at,stripe_created_at,outcome")
    .eq("livemode", true)
    .in("type", CHECKOUT_TYPES)
    .gt("processed_at", since.toISOString())
    .or("outcome.eq.no_email,outcome.like.unmapped_product*,outcome.like.unknown_product*")
    .order("processed_at", { ascending: true })
    .limit(limit);
  if (error) throw new Error("unmatched_purchases_unavailable");
  return ((data ?? []) as { event_id: string; processed_at: string; stripe_created_at: string | null; outcome: string | null }[])
    .filter((row) => isUnmatchedOutcome(row.outcome))
    .map((row) => ({ eventId: row.event_id, processedAt: row.processed_at, purchasedAt: row.stripe_created_at }));
}
