-- Promotional email opt-out for members (Liz, 12-18).
--
--  * member_people.promo_opted_out_at: set the first time a member taps "Unsubscribe from
--    promotional emails" under the Inner Circle P.S. in the club welcome (Email 01), or uses their
--    mail app's one-click unsubscribe on that email (/api/members/unsubscribe, a signed link with
--    only the member's id). Never cleared by the app, never deletes anything.
--  * Only promotional content reads it (today: Email 01's P.S.). Transactional emails (the
--    welcome itself, sign-in codes, the Inner Circle upgrade email) are sent as before.
--  * Additive only. member_people keeps its RLS (on, no policies) and its grants (service_role
--    only); nothing new for anon/authenticated.
--
-- Rollback: supabase/rollbacks/20270116120000_member_promo_opt_out.down.sql

set local lock_timeout = '5s';

alter table public.member_people
  add column promo_opted_out_at timestamptz;
