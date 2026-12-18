-- Rollback for 20270115120000_member_inner_circle_upgrade.sql: drops the upgrade source, the
-- checkout email and the upgrade email status. Purchases and access are untouched.
set local lock_timeout = '5s';
alter table public.member_purchases
  drop column if exists upgrade_email_at,
  drop column if exists upgrade_email_status,
  drop column if exists checkout_email,
  drop column if exists source;
