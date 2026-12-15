-- Per-account and global daily sliding-window rate-limit log for the chat Helper.
-- Service-role only: RLS enabled with no policies; anon and authenticated get nothing.
-- Rollback: supabase/rollbacks/20270101120000_chat_helper_usage.down.sql

create table if not exists public.chat_helper_usage (
  account_id uuid not null,
  used_at timestamptz not null default now()
);

create index if not exists chat_helper_usage_account_used_idx
  on public.chat_helper_usage (account_id, used_at desc);

create index if not exists chat_helper_usage_used_at_idx
  on public.chat_helper_usage (used_at);

alter table public.chat_helper_usage enable row level security;

revoke all on public.chat_helper_usage from public, anon, authenticated;
grant all on public.chat_helper_usage to service_role;

create or replace function public.chat_helper_consume(
  p_account uuid,
  p_per_minute int,
  p_per_day int,
  p_total_per_day int
)
returns text
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_now timestamptz := now();
  v_minute_count int;
  v_day_count int;
  v_total_count int;
begin
  if p_account is null
    or p_per_minute is null
    or p_per_day is null
    or p_total_per_day is null
    or p_per_minute < 1
    or p_per_day < 1
    or p_total_per_day < 0
  then
    raise exception 'invalid_chat_helper_consume_args';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('chat_helper:' || p_account::text, 0)
  );

  if pg_catalog.random() < 0.02 then
    delete from public.chat_helper_usage
    where used_at < v_now - interval '25 hours';
  else
    delete from public.chat_helper_usage
    where account_id = p_account
      and used_at < v_now - interval '25 hours';
  end if;

  select
    count(*) filter (where used_at > v_now - interval '1 minute')::int,
    count(*) filter (where used_at > v_now - interval '24 hours')::int
  into v_minute_count, v_day_count
  from public.chat_helper_usage
  where account_id = p_account
    and used_at > v_now - interval '24 hours';

  if v_minute_count >= p_per_minute then
    return 'minute';
  end if;

  if v_day_count >= p_per_day then
    return 'day';
  end if;

  if p_total_per_day > 0 then
    select count(*)::int
    into v_total_count
    from public.chat_helper_usage
    where used_at > v_now - interval '24 hours';

    if v_total_count >= p_total_per_day then
      return 'total';
    end if;
  end if;

  insert into public.chat_helper_usage (account_id, used_at)
  values (p_account, v_now);

  return 'ok';
end $function$;

revoke all on function public.chat_helper_consume(uuid, integer, integer, integer)
  from public, anon, authenticated;
grant execute on function public.chat_helper_consume(uuid, integer, integer, integer)
  to service_role;
