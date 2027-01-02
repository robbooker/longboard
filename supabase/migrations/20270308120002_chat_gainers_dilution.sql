create table public.chat_gainers_dilution (
 ticker text primary key,
 view jsonb not null,
 as_of date,
 read_at timestamptz not null default now(),
 newest_filing_at timestamptz,
 reader text,
 status text not null default 'ok' check (status in ('ok','none','failed')),
 attempts int not null default 0,
 checked_at timestamptz not null default now()
);
alter table public.chat_gainers_dilution enable row level security;
revoke all on public.chat_gainers_dilution from public,anon,authenticated,service_role;
grant select,insert,update on public.chat_gainers_dilution to service_role;

-- One ticker can be read several times in a day. Reserve before calling the model,
-- including failed calls, without racing a second invocation or losing a count on upsert.
create table public.chat_gainers_dilution_daily(day date primary key, readings integer not null);
alter table public.chat_gainers_dilution_daily enable row level security;
revoke all on public.chat_gainers_dilution_daily from public,anon,authenticated,service_role;
grant select,insert,update on public.chat_gainers_dilution_daily to service_role;
create function public.reserve_gainers_dilution(p_max integer) returns boolean
language plpgsql set search_path='' as $$
begin
 if coalesce(p_max,0)<=0 then return false; end if;
 insert into public.chat_gainers_dilution_daily as d values ((now() at time zone 'UTC')::date,1)
 on conflict(day) do update set readings=d.readings+1 where d.readings<p_max;
 return found;
end $$;
revoke all on function public.reserve_gainers_dilution(integer) from public,anon,authenticated;
grant execute on function public.reserve_gainers_dilution(integer) to service_role;

-- Rotate cheap submissions checks, so unchanged recent alerts cannot monopolize every run.
create function public.gainers_dilution_queue(p_day date)
returns table(ticker text, attempts int, newest_filing_at timestamptz, read_at timestamptz, status text)
language plpgsql stable set search_path='' as $$
begin
 return query
 with alerts as (
   select g.ticker, max(g.last_alert_at) latest
   from generate_series(0,3) n cross join lateral public.chat_gainers_table(p_day-n) g
   group by g.ticker
 )
 select a.ticker,coalesce(d.attempts,0),d.newest_filing_at,d.read_at,d.status
 from alerts a join public.chat_gainers_facts f on f.ticker=a.ticker
 left join public.chat_gainers_dilution d on d.ticker=a.ticker
 where d.ticker is null or case when d.status='failed' then
   d.read_at <= now()-case d.attempts when 1 then interval '1 hour' when 2 then interval '6 hours' else interval '24 hours' end
 else d.checked_at <= now()-interval '1 hour' or d.read_at <= now()-interval '7 days' end
 -- Known work (new, retry, weekly) comes before speculative checks. Rotate
 -- the latter by hour so even on days with >36 stocks every ticker gets a turn.
 order by case when d.ticker is null or d.status='failed' or d.read_at <= now()-interval '7 days'
               then null else date_trunc('hour',d.checked_at) end nulls first,
          a.latest desc limit 3;
end $$;
revoke all on function public.gainers_dilution_queue(date) from public,anon,authenticated;
grant execute on function public.gainers_dilution_queue(date) to service_role;
