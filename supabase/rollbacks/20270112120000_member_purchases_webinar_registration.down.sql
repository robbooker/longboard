-- Rollback for 20270112120000_member_purchases_webinar_registration.sql: drops the link from a
-- purchase to the webinar registration it came from. Purchases and access are untouched; buyers
-- who paid with another email are then matched by email only again (as before).
set local lock_timeout = '5s';
drop index if exists public.member_purchases_webinar_registration_idx;
alter table public.member_purchases drop column if exists webinar_registration_id;
