-- BSC Inner Circle: the $99 one-time add-on ("Add to your order") on the $1 Booker Stock Club
-- Payment Link. A buyer who ticks it gets one Checkout Session with two line items.
--
--  * member_products 'bsc-inner-circle' (BSC Inner Circle, no end date) with one entitlement,
--    'bsc-inner-circle'. It opens nothing yet: rooms and apps read their own keys, and none reads
--    this one until Rob decides what the Inner Circle unlocks.
--  * member_product_stripe_ids: the live add-on price -> bsc-inner-circle.
--  * member_purchases.parent_purchase_id: an add-on gets its own purchase row (its own amount,
--    the same payment intent, its own entitlements), pointing at the checkout's main purchase.
--    The add-on row never carries the checkout session id (that stays unique to the main row,
--    so every lookup by session still finds exactly one row); (parent_purchase_id, product_key)
--    is unique, so a resent webhook can't record an add-on twice.
--  * Additive only. member_purchases keeps its RLS (on, no policies) and its grants (service_role
--    only); nothing new for anon/authenticated.
--
-- Rollback: supabase/rollbacks/20270114120000_member_bsc_inner_circle_addon.down.sql

set local lock_timeout = '5s';

alter table public.member_purchases
  add column parent_purchase_id uuid references public.member_purchases(id) on delete cascade,
  add constraint member_purchases_addon_no_session check (parent_purchase_id is null or stripe_checkout_session_id is null);

create unique index member_purchases_addon_key
  on public.member_purchases(parent_purchase_id, product_key)
  where parent_purchase_id is not null;

insert into public.member_products(key, name, access_days, active)
  values ('bsc-inner-circle', 'BSC Inner Circle', null, true)
  on conflict (key) do nothing;
insert into public.member_product_entitlements(product_key, entitlement_key)
  values ('bsc-inner-circle', 'bsc-inner-circle')
  on conflict do nothing;
insert into public.member_product_stripe_ids(stripe_id, product_key, note)
  values ('price_1UnuYfHlkIPey37seHhHzE46', 'bsc-inner-circle', 'Live price, $99 one-time add-on on the $1 club Payment Link (Dec 18)')
  on conflict (stripe_id) do nothing;
