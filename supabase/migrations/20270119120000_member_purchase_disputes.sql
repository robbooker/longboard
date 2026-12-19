-- Chargebacks (Stripe disputes) on member purchases (Liz, 12-18: flag the customer and the
-- purchase, tell us, switch off access for the disputed purchase only, keep anything else the
-- customer paid for, and handle access correctly when the dispute ends).
--
-- The app (lib/members/stripeEvents.ts) records charge.dispute.* events on the purchase the
-- disputed charge paid for (and on the Inner Circle add-on bought in the same checkout, which the
-- same charge paid for). Access rule, applied wherever the app syncs a purchase's access:
--  * dispute_status open (needs_response, under_review, warning_needs_response,
--    warning_under_review, or anything not listed below) -> the purchase grants nothing;
--  * 'lost' -> the purchase grants nothing, for good;
--  * 'won', 'warning_closed' (an inquiry that never became a chargeback) or 'prevented' -> access
--    follows the usual rules again (refunds, cancels and lapses still apply).
-- Every renewal, resend or subscription event goes through the same rule, so none of them brings a
-- disputed purchase back.
--
--  * dispute_id: Stripe's dispute id (du_...), the latest one on this purchase.
--  * dispute_status: Stripe's dispute status, as last received.
--  * dispute_reason: Stripe's reason (fraudulent, product_not_received, ...).
--  * dispute_amount: the disputed amount, in the smallest currency unit (cents).
--  * disputed_at: when the dispute was opened (Stripe's created time).
--  * dispute_evidence_due_by: when the evidence is due in Stripe.
--  * dispute_closed_at: when we first received a final status (won, lost, warning_closed, prevented).
--
-- Additive only: nullable columns, no default, no backfill (every existing purchase stays
-- undisputed and keeps its access). No existing column, function, policy or grant changes;
-- member_purchases keeps its RLS (on, no policies) and its grants (service_role only).
-- Safe in either order: an older app never writes or reads these; if the newer app lands first, a
-- dispute event fails and Stripe delivers it again once this is applied.
--
-- Rollback: supabase/rollbacks/20270119120000_member_purchase_disputes.down.sql

set local lock_timeout = '5s';

alter table public.member_purchases
  add column dispute_id text check (dispute_id is null or dispute_id ~ '^(du|dp)_[A-Za-z0-9_]{1,200}$'),
  add column dispute_status text check (dispute_status is null or char_length(dispute_status) between 1 and 40),
  add column dispute_reason text check (dispute_reason is null or char_length(dispute_reason) <= 80),
  add column dispute_amount bigint,
  add column disputed_at timestamptz,
  add column dispute_evidence_due_by timestamptz,
  add column dispute_closed_at timestamptz;

-- The admin side and support look up the few disputed purchases.
create index member_purchases_dispute_idx on public.member_purchases (dispute_id) where dispute_id is not null;
