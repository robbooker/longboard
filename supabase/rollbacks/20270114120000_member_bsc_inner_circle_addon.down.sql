-- Rollback for 20270114120000_member_bsc_inner_circle_addon.sql. Deletes the add-on purchase rows
-- (and, by cascade, the entitlements they granted) before dropping the column, then the product.
-- Main club purchases and their access are untouched. Export add-on rows first if they matter:
--   select * from member_purchases where parent_purchase_id is not null;
set local lock_timeout = '5s';
delete from public.member_purchases where parent_purchase_id is not null;
drop index if exists public.member_purchases_addon_key;
alter table public.member_purchases drop constraint if exists member_purchases_addon_no_session;
alter table public.member_purchases drop column if exists parent_purchase_id;
delete from public.member_product_stripe_ids where stripe_id = 'price_1UnuYfHlkIPey37seHhHzE46';
delete from public.member_products where key = 'bsc-inner-circle';
