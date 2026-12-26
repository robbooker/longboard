-- The Goal Grid (/chat/goal-grid): each member's one saved 9x9 goal grid, and the count that
-- limits how many AI tips a member may ask for.
--
--  * chat_goal_grids: one row per chat account. grid is the whole grid as JSON:
--    {"v":1,"goal":"...","areas":[{"name":"...","actions":[{"t":"...","d":false} x8]} x8]}.
--    /api/chat/goal-grid checks the exact shape before saving (lib/goalGrid/model.ts,
--    parseGoalGrid: one line of at most 80 characters a cell, no other fields, at most 24,000
--    bytes). The checks here are the backstop: the outline of that shape and a size cap.
--  * chat_goal_grid_tip_usage: one row per tips request (account and time, nothing about the
--    grid), read and written only by chat_goal_grid_tips_consume, which answers 'ok', 'hour',
--    'day' (this member's limits) or 'total' (the ceiling for all members together in a day) and
--    records the request when it is allowed. One call at a time, so the last place under any of
--    the three limits is never given out twice. Rows older than 25 hours are cleared as it goes.
--
-- Both tables: RLS on with no policies, nothing granted to members or visitors. Only the two
-- Goal Grid routes touch them, with the service role, for the signed-in account.
-- Additive: nothing existing changes. Until it is applied the page opens and says the grid cannot
-- be saved yet, and Tips answer "not available".
-- A profile merge must be told what to do with the two account columns here: that is the next
-- migration, 20270210120200_chat_goal_grids_merge.sql. Apply the two together.
-- Rollback: supabase/rollbacks/20270210120100_chat_goal_grids.down.sql (run the merge migration's rollback with it)
begin;
set local lock_timeout = '5s';

create table public.chat_goal_grids(
 account_id uuid primary key references public.chat_accounts(id) on delete cascade,
 -- coalesce: a missing field makes a test null, and a check that is null would pass.
 grid jsonb not null check(coalesce(
  jsonb_typeof(grid)='object'
  and grid->'v'='1'::jsonb
  and jsonb_typeof(grid->'goal')='string'
  and jsonb_typeof(grid->'areas')='array'
  and jsonb_array_length(grid->'areas')=8
  and octet_length(grid::text)<=32768
 ,false)),
 updated_at timestamptz not null default now()
);
alter table public.chat_goal_grids enable row level security;
revoke all on public.chat_goal_grids from public,anon,authenticated,service_role;
grant select,insert,update on public.chat_goal_grids to service_role;

create table public.chat_goal_grid_tip_usage(
 account_id uuid not null references public.chat_accounts(id) on delete cascade,
 used_at timestamptz not null default now()
);
create index chat_goal_grid_tip_usage_account_used_idx on public.chat_goal_grid_tip_usage(account_id,used_at desc);
create index chat_goal_grid_tip_usage_used_idx on public.chat_goal_grid_tip_usage(used_at);
alter table public.chat_goal_grid_tip_usage enable row level security;
revoke all on public.chat_goal_grid_tip_usage from public,anon,authenticated,service_role;

create function public.chat_goal_grid_tips_consume(p_account uuid,p_per_hour int,p_per_day int,p_total_per_day int)
returns text
language plpgsql
security definer
set search_path = ''
as $function$
declare
 v_now timestamptz := pg_catalog.clock_timestamp();
 v_hour int;
 v_day int;
 v_total int;
begin
 if p_account is null or p_per_hour is null or p_per_day is null or p_total_per_day is null or p_per_hour < 1 or p_per_day < 1 or p_total_per_day < 1 then
  raise exception 'invalid_chat_goal_grid_tips_consume_args';
 end if;
 -- One request at a time for everyone, so two at once cannot both take the last place under a
 -- member's limit or under the ceiling for all members. The work behind the lock is two small counts.
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('chat_goal_grid_tips', 0));
 delete from public.chat_goal_grid_tip_usage where used_at < v_now - interval '25 hours';
 select count(*) filter (where used_at > v_now - interval '1 hour')::int, count(*)::int
  into v_hour, v_day
  from public.chat_goal_grid_tip_usage
  where account_id = p_account and used_at > v_now - interval '24 hours';
 if v_hour >= p_per_hour then return 'hour'; end if;
 if v_day >= p_per_day then return 'day'; end if;
 select count(*)::int into v_total from public.chat_goal_grid_tip_usage where used_at > v_now - interval '24 hours';
 if v_total >= p_total_per_day then return 'total'; end if;
 insert into public.chat_goal_grid_tip_usage(account_id,used_at) values(p_account,v_now);
 return 'ok';
end $function$;
revoke all on function public.chat_goal_grid_tips_consume(uuid,integer,integer,integer) from public,anon,authenticated;
grant execute on function public.chat_goal_grid_tips_consume(uuid,integer,integer,integer) to service_role;

commit;
