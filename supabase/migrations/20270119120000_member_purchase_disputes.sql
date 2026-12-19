-- Chargebacks (Stripe disputes) on member purchases (Liz, 12-18: flag the customer and the
-- purchase, tell us, switch off access for the disputed purchase only, keep anything else the
-- customer paid for, and handle access correctly when the dispute ends).
--
-- The app (lib/members/stripeEvents.ts) records each charge.dispute.* dispute, one row per dispute
-- per purchase, on the purchase the disputed charge paid for (and on the Inner Circle add-on bought
-- in the same checkout, which the same charge paid for). A purchase can have several disputes
-- (e.g. two renewals of one subscription); each is tracked on its own.
--
--  * member_purchase_disputes: one row per (dispute_id, purchase_id): Stripe's status, whether it is
--    an inquiry (the bank asking, not a chargeback yet: warning_* statuses or a still-refundable
--    charge), reason, amount, charge and payment intent, opened / evidence due / closed times, and
--    the Stripe event ids that touched it.
--  * member_purchases.dispute_hold: the access rule from all the purchase's disputes:
--    'lost' if any chargeback on it was lost, else 'open' if any chargeback on it is open (any
--    status other than won, warning_closed, prevented or lost, so a new Stripe status is safe),
--    else null (no dispute, all won or closed, or only inquiries). While it is set, the purchase
--    grants nothing; every renewal, resend or subscription event goes through the same rule, so
--    none of them brings a held purchase back. Inquiries never set it.
--  * member_purchases.dispute_id / dispute_status / dispute_inquiry / dispute_reason /
--    dispute_amount / disputed_at / dispute_evidence_due_by / dispute_closed_at: the dispute the
--    admin page shows (a lost one, else an open chargeback, else an open inquiry, else the latest).
--
-- Additive only: a new table and nullable columns with no default and no backfill (every existing
-- purchase stays undisputed and keeps its access). No existing column, function, policy or grant
-- changes. The new table, like the other members tables: RLS on, no policies, service_role only.
-- Safe in either order: an older app never writes or reads these; if the newer app lands first, a
-- dispute event fails and Stripe delivers it again once this is applied.
--
-- Rollback: supabase/rollbacks/20270119120000_member_purchase_disputes.down.sql

set local lock_timeout = '5s';

create table public.member_purchase_disputes(
 dispute_id text not null check (dispute_id ~ '^(du|dp)_[A-Za-z0-9_]{1,200}$'),
 purchase_id uuid not null references public.member_purchases(id) on delete cascade,
 status text not null check (char_length(status) between 1 and 40),
 inquiry boolean not null default false,
 reason text check (reason is null or char_length(reason) <= 80),
 amount bigint,
 currency text,
 charge_id text,
 payment_intent_id text,
 disputed_at timestamptz,
 evidence_due_by timestamptz,
 closed_at timestamptz,
 event_ids text[] not null default '{}',
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 primary key (dispute_id, purchase_id)
);
create index member_purchase_disputes_purchase_idx on public.member_purchase_disputes (purchase_id);
alter table public.member_purchase_disputes enable row level security;
revoke all on public.member_purchase_disputes from public, anon, authenticated;
grant select, insert, update, delete on public.member_purchase_disputes to service_role;

alter table public.member_purchases
  add column dispute_hold text check (dispute_hold is null or dispute_hold in ('open', 'lost')),
  add column dispute_id text check (dispute_id is null or dispute_id ~ '^(du|dp)_[A-Za-z0-9_]{1,200}$'),
  add column dispute_status text check (dispute_status is null or char_length(dispute_status) between 1 and 40),
  add column dispute_inquiry boolean,
  add column dispute_reason text check (dispute_reason is null or char_length(dispute_reason) <= 80),
  add column dispute_amount bigint,
  add column disputed_at timestamptz,
  add column dispute_evidence_due_by timestamptz,
  add column dispute_closed_at timestamptz;

-- The admin side and support look up the few disputed purchases.
create index member_purchases_dispute_idx on public.member_purchases (dispute_id) where dispute_id is not null;
