-- Short locates: audit log, quote ownership, atomic DB-clock cooldown/quote reservation,
-- and single-accept reservation table for TradeZero short locate requests.
--
--  * chat_tradezero_locate_log: records one row per quote request and one row per accept attempt.
--    Never stores tokens or sealed blobs.
--  * Unique (user_id, quote_req_id) where action = 'quote' binds each generated quote id to one member.
--  * Unique (user_id, quote_req_id) where action = 'accept' and coalesce(result_status, '') <> 'not_sent'
--    enforces at most ONE sent/consumed accept attempt per base quote id across tabs and server
--    instances (also preventing accepting both halves of a two-row threshold pair), while allowing
--    a reservation released as 'not_sent' (provably before sending to TradeZero) to be retried.
--  * Function chat_tradezero_locate_reserve_quote atomically checks 1s user / 30s symbol cooldowns
--    using the database clock under a per-user transaction advisory lock and inserts the quote row.
--  * RLS is enabled with NO policies; anon and authenticated get nothing. Only the service role
--    reads, writes, and executes through server-side Trading Desk routes.
--
-- Rollback: supabase/rollbacks/20261224120000_chat_tradezero_locate_log.down.sql

create table public.chat_tradezero_locate_log (
  id bigserial primary key,
  user_id uuid not null,
  account_id text not null,
  generation text not null,
  action text not null check (action in ('quote', 'accept')),
  quote_req_id text not null,
  accept_req_id text,
  symbol text,
  quantity bigint,
  shown_price numeric,
  locate_type int,
  result_status text,
  result_text text,
  http_status int,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index chat_tradezero_locate_log_quote_uidx
  on public.chat_tradezero_locate_log (user_id, quote_req_id)
  where action = 'quote';

create unique index chat_tradezero_locate_log_accept_uidx
  on public.chat_tradezero_locate_log (user_id, quote_req_id)
  where action = 'accept' and coalesce(result_status, '') <> 'not_sent';

create index chat_tradezero_locate_log_cooldown_idx
  on public.chat_tradezero_locate_log (user_id, account_id, symbol, created_at desc)
  where action = 'quote';

create index chat_tradezero_locate_log_user_created_idx
  on public.chat_tradezero_locate_log (user_id, created_at desc);

alter table public.chat_tradezero_locate_log enable row level security;

revoke all on public.chat_tradezero_locate_log from public, anon, authenticated, service_role;
grant select, insert, update on public.chat_tradezero_locate_log to service_role;
grant usage, select on sequence public.chat_tradezero_locate_log_id_seq to service_role;

create or replace function public.chat_tradezero_locate_reserve_quote(
  p_user_id uuid,
  p_account_id text,
  p_generation text,
  p_symbol text,
  p_quantity bigint,
  p_quote_req_id text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := pg_catalog.now();
  v_last_user timestamptz;
  v_last_symbol timestamptz;
  v_elapsed_user numeric;
  v_elapsed_symbol numeric;
  v_wait_seconds int;
  v_id bigint;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 0));

  select created_at
    into v_last_symbol
    from public.chat_tradezero_locate_log
   where user_id = p_user_id
     and account_id = p_account_id
     and symbol = p_symbol
     and action = 'quote'
   order by created_at desc
   limit 1;

  if v_last_symbol is not null then
    v_elapsed_symbol := extract(epoch from (v_now - v_last_symbol));
    if v_elapsed_symbol < 30 then
      v_wait_seconds := greatest(1, ceil(30 - v_elapsed_symbol)::int);
      return pg_catalog.jsonb_build_object(
        'ok', false,
        'reason', 'symbol_cooldown',
        'wait_seconds', v_wait_seconds
      );
    end if;
  end if;

  select created_at
    into v_last_user
    from public.chat_tradezero_locate_log
   where user_id = p_user_id
     and action = 'quote'
   order by created_at desc
   limit 1;

  if v_last_user is not null then
    v_elapsed_user := extract(epoch from (v_now - v_last_user));
    if v_elapsed_user < 1 then
      v_wait_seconds := greatest(1, ceil(1 - v_elapsed_user)::int);
      return pg_catalog.jsonb_build_object(
        'ok', false,
        'reason', 'too_fast',
        'wait_seconds', v_wait_seconds
      );
    end if;
  end if;

  insert into public.chat_tradezero_locate_log (
    user_id,
    account_id,
    generation,
    action,
    quote_req_id,
    symbol,
    quantity,
    result_status,
    created_at,
    updated_at
  ) values (
    p_user_id,
    p_account_id,
    p_generation,
    'quote',
    p_quote_req_id,
    p_symbol,
    p_quantity,
    'sending',
    v_now,
    v_now
  )
  returning id into v_id;

  return pg_catalog.jsonb_build_object('ok', true, 'id', v_id);
end;
$$;

revoke all on function public.chat_tradezero_locate_reserve_quote(uuid, text, text, text, bigint, text) from public, anon, authenticated, service_role;
grant execute on function public.chat_tradezero_locate_reserve_quote(uuid, text, text, text, bigint, text) to service_role;
