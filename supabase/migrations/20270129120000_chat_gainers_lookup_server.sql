-- #664 Gainers Table: the lookups move from Rob's computer to a server job (/api/cron/gainers-lookup,
-- every minute, 4 AM to 8 PM New York time on weekdays): company facts from the DilutionTracker API,
-- the TradeZero borrow cost and Interactive Brokers' short stock file. Each run is a fresh process, so
-- what the desktop program kept in memory and in borrow-day.json is kept here.
--
--  * chat_gainers_lookup_state: one row.
--     - lease_holder / lease_until: only one run works at a time. A run takes the lease or exits; the
--       lease runs out by itself if a run dies. last_run_at is when a run last took it: the chat's
--       GET /api/chat/gainers/facts hands the work back to the desktop program when that is stale.
--     - dt_paused_until: the DilutionTracker API is not asked before this (30 minutes after a refused
--       key, 3 after a busy answer).
--     - ib_md5 / ib_file_time / ib_checked_at: the last Interactive Brokers file read and when IB was
--       last asked (every 5 minutes). ib_ok_at: when IB last answered (a file read, or its MD5 seen
--       unchanged); without one for 15 minutes the chat hands the IB rows back to the desktop program.
--     - borrow_server_day: the New York day on which the job does the TradeZero checks (set by a run in
--       the first 5 minutes after 4 AM; never mid-day). borrow_desktop_day: the day on which the
--       TradeZero checks were handed back to the desktop program; the job asks TradeZero nothing more
--       that day. Together they make sure the two never both ask TradeZero about a ticker.
--  * chat_gainers_lookup_work: one row per New York day, kind and ticker.
--     - kind 'facts': tries (a failed try waits 5, 10, 20 minutes; after 4 the ticker is left until
--       tomorrow), next_try_at, last_tried_at, and done once an answer is saved.
--     - kind 'borrow' (#480): written BEFORE the ticker's TradeZero check goes out (result null), then
--       its result; posted says whether the Gainers Table saved it. A row is never asked of TradeZero
--       twice: the primary key refuses a second claim.
--    Rows older than a week are removed when a run takes the lease.
--  * chat_gainers_lookup_lease(holder, seconds) / chat_gainers_lookup_release(holder): the lease.
--  * No keys or secrets are stored. RLS on, no policies, service role only: members never read these.
--
-- Safe to run twice. Additive: nothing existing changes. The app with #664 works without it while GAINERS_LOOKUP_ON_SERVER
-- is off (the job does nothing and reads none of this). Apply it before turning that on; until it is
-- applied the job logs that it can't take the lease and the desktop program keeps doing the lookups.
-- Rollback: supabase/rollbacks/20270129120000_chat_gainers_lookup_server.down.sql

create table if not exists public.chat_gainers_lookup_state(
 id boolean primary key default true check(id),
 lease_holder text check(lease_holder is null or char_length(lease_holder) between 1 and 80),
 lease_until timestamptz,
 last_run_at timestamptz,
 dt_paused_until timestamptz,
 ib_md5 text check(ib_md5 is null or ib_md5 ~ '^[0-9a-f]{32}$'),
 ib_file_time timestamptz,
 ib_checked_at timestamptz,
 ib_ok_at timestamptz,
 borrow_server_day date,
 borrow_desktop_day date,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
-- A table made by this file's first version (before these three columns) gets them here.
alter table public.chat_gainers_lookup_state add column if not exists ib_ok_at timestamptz;
alter table public.chat_gainers_lookup_state add column if not exists borrow_server_day date;
alter table public.chat_gainers_lookup_state add column if not exists borrow_desktop_day date;
insert into public.chat_gainers_lookup_state(id) values(true) on conflict(id) do nothing;
alter table public.chat_gainers_lookup_state enable row level security;
revoke all on public.chat_gainers_lookup_state from public,anon,authenticated,service_role;
grant select,update on public.chat_gainers_lookup_state to service_role;

create table if not exists public.chat_gainers_lookup_work(
 day date not null,
 kind text not null check(kind in('facts','borrow')),
 ticker text not null check(ticker ~ '^[A-Z][A-Z. ]{0,11}$'),
 tries integer not null default 0 check(tries between 0 and 100),
 next_try_at timestamptz,
 last_tried_at timestamptz,
 done boolean not null default false,
 result jsonb check(result is null or (jsonb_typeof(result)='object' and char_length(result::text)<=2000)),
 posted boolean not null default false,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 primary key(day,kind,ticker)
);
alter table public.chat_gainers_lookup_work enable row level security;
revoke all on public.chat_gainers_lookup_work from public,anon,authenticated,service_role;
grant select,insert,update,delete on public.chat_gainers_lookup_work to service_role;

-- Takes the lease for p_seconds when nobody holds it (or the holder's time ran out). True: taken.
create or replace function public.chat_gainers_lookup_lease(p_holder text,p_seconds integer)
returns boolean language plpgsql security invoker set search_path='' as $$
declare taken boolean;
begin
 update public.chat_gainers_lookup_state
 set lease_holder=p_holder,lease_until=now()+make_interval(secs=>least(greatest(coalesce(p_seconds,60),1),900)),
  last_run_at=now(),updated_at=now()
 where id and (lease_until is null or lease_until<now());
 taken:=found;
 if taken then
  delete from public.chat_gainers_lookup_work where day<(now() at time zone 'America/New_York')::date-7;
 end if;
 return taken;
end $$;
revoke all on function public.chat_gainers_lookup_lease(text,integer) from public,anon,authenticated;
grant execute on function public.chat_gainers_lookup_lease(text,integer) to service_role;

-- Gives the lease back, only if p_holder still holds it.
create or replace function public.chat_gainers_lookup_release(p_holder text)
returns void language sql security invoker set search_path='' as $$
 update public.chat_gainers_lookup_state set lease_holder=null,lease_until=null,updated_at=now()
 where id and lease_holder=p_holder;
$$;
revoke all on function public.chat_gainers_lookup_release(text) from public,anon,authenticated;
grant execute on function public.chat_gainers_lookup_release(text) to service_role;
