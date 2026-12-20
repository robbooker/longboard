-- Rollback for 20270118120000_member_purchase_welcome.sql: drops the per-purchase welcome status
-- (its index goes with the columns). Purchases, access and member_people.welcome_* are untouched.
-- Roll the app back first: the newer app reads these columns to send welcomes (without them it
-- sends none; purchases and access still work).
set local lock_timeout = '5s';
drop index if exists public.member_purchases_welcome_email_open_idx;
alter table public.member_purchases
  drop column if exists welcome_email_at,
  drop column if exists welcome_email_attempts,
  drop column if exists welcome_email_status;
