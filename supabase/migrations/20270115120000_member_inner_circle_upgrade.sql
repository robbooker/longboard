-- Inner Circle upgrade for existing Booker Stock Club members (Liz, 12-18).
--
--  * The upgrade page (/chat/upgrade) sends a signed-in club member to the Inner Circle-only
--    Payment Link with client_reference_id=icup_<member_people.id>_<app|email>. The webhook
--    attaches that checkout to that person even when they pay with another email.
--  * member_purchases.source: where an Inner Circle purchase came from: 'checkout' (the box on
--    the $1 club checkout), 'app' (the upgrade page from inside the app) or 'email' (the P.S. in
--    the club welcome). Null for everything else.
--  * member_purchases.checkout_email: the email typed at checkout when the purchase was attached
--    to another person by the upgrade reference (null otherwise).
--  * member_purchases.upgrade_email_status / upgrade_email_at: the Inner Circle upgrade email
--    (Email 03) for that purchase: claimed 'pending' once, then 'sent' or 'failed', so a resent
--    webhook never sends it twice.
--  * Additive only. member_purchases keeps its RLS (on, no policies) and its grants (service_role
--    only); nothing new for anon/authenticated.
--
-- Rollback: supabase/rollbacks/20270115120000_member_inner_circle_upgrade.down.sql

set local lock_timeout = '5s';

alter table public.member_purchases
  add column source text check (source is null or source in ('checkout', 'app', 'email')),
  add column checkout_email text check (checkout_email is null or char_length(checkout_email) <= 320),
  add column upgrade_email_status text check (upgrade_email_status is null or upgrade_email_status in ('pending', 'sent', 'failed')),
  add column upgrade_email_at timestamptz;
