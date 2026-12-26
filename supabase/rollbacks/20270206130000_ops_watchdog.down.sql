-- Rollback for 20270206130000_ops_watchdog.sql: the watchdog's two tables and its index removed.
-- Take /api/cron/watchdog out of vercel.json first (with the tables gone it answers 503 and posts
-- nothing; the three nightly jobs carry on, only their run record is no longer kept).
begin;
set local lock_timeout = '5s';

drop index if exists public.member_stripe_events_processed_idx;
drop table if exists public.ops_cron_runs;
drop table if exists public.ops_watchdog_alerts;

commit;
