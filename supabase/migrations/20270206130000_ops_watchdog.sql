-- The watchdog: the app tells the owner when something breaks.
--
-- Until now nothing did: no alert when Gainers alerts stopped, when a nightly job failed, or when
-- a Stripe purchase matched no product. The watchdog cron (/api/cron/watchdog, every five minutes)
-- checks those and posts one plain message in the private Mgmt room as Booker Bot. It needs two
-- small tables, and one index so its look at recent Stripe events stays cheap.
--
--  * ops_watchdog_alerts: one row per signal: whether it is ok or bad now, since when, when the
--    last message about it was posted and how many. This is what stops the same alert repeating
--    every run: one message when a problem starts, one reminder per interval, one "back to normal".
--  * ops_cron_runs: one row per watched nightly job (shortscout-sync, chat-summary, ai-insights),
--    overwritten on each real run: when it last ran, whether that run was ok, when it was last ok.
--  * member_stripe_events(processed_at): the watchdog reads the events processed since its last
--    look. The table keeps every Stripe event, so without an index that read grows with it.
--
-- Both tables: RLS on with no policies, nothing granted to members or visitors, service role only.
-- No member data in either. Rollback: supabase/rollbacks/20270206130000_ops_watchdog.down.sql.
begin;
set local lock_timeout = '5s';

create table public.ops_watchdog_alerts(
 signal text primary key check (signal ~ '^[a-z0-9:_-]{1,80}$'),
 status text not null default 'ok' check (status in ('ok','bad')),
 since timestamptz,
 last_posted_at timestamptz,
 posts integer not null default 0 check (posts >= 0),
 detail jsonb not null default '{}'::jsonb,
 updated_at timestamptz not null default now()
);

create table public.ops_cron_runs(
 job text primary key check (job ~ '^[a-z0-9-]{1,80}$'),
 last_run_at timestamptz not null,
 last_status text not null check (last_status in ('ok','failed')),
 last_ok_at timestamptz
);

alter table public.ops_watchdog_alerts enable row level security;
alter table public.ops_cron_runs enable row level security;
revoke all on public.ops_watchdog_alerts, public.ops_cron_runs from public, anon, authenticated;
grant select, insert, update, delete on public.ops_watchdog_alerts, public.ops_cron_runs to service_role;

create index member_stripe_events_processed_idx on public.member_stripe_events(processed_at) where processed_at is not null;

commit;
