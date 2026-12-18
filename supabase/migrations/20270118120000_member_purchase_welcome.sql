-- The welcome email, once per purchase (Liz, 12-18: a successful purchase of a new membership
-- sends its welcome whether or not the buyer already has a chat account).
--
-- Until now the welcome was tracked per person (member_people.welcome_status): a buyer who already
-- had a chat account was marked 'not_needed' and got nothing, and a person welcomed once never got
-- another for a later purchase. Now each purchase carries its own welcome, like Email 03
-- (upgrade_email_status):
--  * member_purchases.welcome_email_status: null = not a per-purchase welcome (recorded before
--    this change, or by the older app, or an add-on row): never emailed by it; 'due' = a new
--    purchase whose welcome has not been claimed (set by the app when it first records a
--    qualifying purchase); 'pending' = being sent; 'sent'; 'failed'; 'not_needed' (no access to
--    welcome into).
--  * member_purchases.welcome_email_attempts / welcome_email_at: sends started, and when the
--    status last changed (a failed send gets one automatic retry; a stuck 'pending' is re-taken).
--
-- Backfill rule: every purchase already recorded stays NULL, and only 'due' rows are ever
-- claimed, so NO existing purchase gets an email when this goes live. The column has NO default:
-- a row written by the older app (migration applied first) is NULL too, and that app keeps sending
-- its per-person welcome as before. Only the newer app writes 'due', on the insert that first
-- records a qualifying purchase. Safe in either order: applied before the deploy nothing changes;
-- if the deploy lands first the app records the purchase without the column and falls back to the
-- per-person welcome.
--
-- Additive only: no existing column, function, policy or grant changes. member_purchases keeps
-- its RLS (on, no policies) and its grants (service_role only). member_people.welcome_* stay and
-- are still updated (the Members admin page reads them).
--
-- Rollback: supabase/rollbacks/20270118120000_member_purchase_welcome.down.sql

set local lock_timeout = '5s';

alter table public.member_purchases
  add column welcome_email_status text check (welcome_email_status is null or welcome_email_status in ('due', 'pending', 'sent', 'failed', 'not_needed')),
  add column welcome_email_attempts integer not null default 0,
  add column welcome_email_at timestamptz;

-- The sweeps read the few rows waiting, mid-send or failed.
create index member_purchases_welcome_email_open_idx on public.member_purchases (welcome_email_status, created_at)
  where welcome_email_status in ('due', 'pending', 'failed');
