-- Webinar buyers who pay with another email: link a club purchase to the briefing registration
-- it came from, so the after-briefing follow-ups stop for them too.
--
--  * The briefing page's offer button (and the follow-up emails' offer button) open the Stripe
--    Payment Link with client_reference_id=<webinar_registrations.id> (the registration's UUID
--    only, never an email or a name). Stripe hands it back on checkout.session.completed.
--  * member_purchases.webinar_registration_id: set by the Stripe webhook (service role) after the
--    purchase is saved and its access granted, only when the id is a known registration. The
--    webhook never fails or changes a grant because of it; an unknown id is ignored.
--  * The follow-up engine and the admin webinar page count a registration as "bought" when its
--    email matches a qualifying purchase (as before) OR a qualifying purchase is linked to it.
--  * Additive only: one nullable column (on delete set null, so deleting a registration never
--    touches a purchase) and a partial index for the lookup. member_purchases keeps its RLS
--    (on, no policies) and its grants (service_role only); nothing new for anon/authenticated.
--
-- Rollback: supabase/rollbacks/20270112120000_member_purchases_webinar_registration.down.sql

set local lock_timeout = '5s';

alter table public.member_purchases
  add column webinar_registration_id uuid
    references public.webinar_registrations(id) on delete set null;

create index member_purchases_webinar_registration_idx
  on public.member_purchases(webinar_registration_id)
  where webinar_registration_id is not null;
