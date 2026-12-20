-- Rollback for 20270116120000_member_promo_opt_out.sql: drops the members' promotional opt-out.
-- People, purchases and access are untouched.
set local lock_timeout = '5s';
alter table public.member_people
  drop column if exists promo_opted_out_at;
