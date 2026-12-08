-- #613 Trading Desk: audit log for TradeZero order placement and cancellation attempts.
--
--  * chat_tradezero_order_log: records one row per place / cancel / cancel-all attempt, including
--    local refusals and uncertain outcomes. Never stores tokens or sealed blobs.
--  * RLS is enabled with NO policies; anon and authenticated get nothing. Only the service role
--    reads and writes through server-side Trading Desk routes.
--
-- Additive: if this migration has not been applied yet, trading still works (log failures emit
-- one warning line and do not block orders).
-- Rollback: supabase/rollbacks/20261220120000_chat_tradezero_order_log.down.sql

create table public.chat_tradezero_order_log (
  id bigserial primary key,
  user_id uuid not null,
  env text not null check (env in ('paper', 'live')),
  account_id text,
  action text not null check (action in ('place', 'cancel', 'cancel_all')),
  client_order_id text,
  symbol text,
  side text,
  open_close text,
  order_type text,
  quantity int,
  limit_price numeric,
  stop_price numeric,
  time_in_force text,
  route text,
  result_status text,
  result_text text,
  http_status int,
  created_at timestamptz not null default now()
);

create index chat_tradezero_order_log_user_created_idx
  on public.chat_tradezero_order_log (user_id, created_at desc);

alter table public.chat_tradezero_order_log enable row level security;

revoke all on public.chat_tradezero_order_log from public, anon, authenticated, service_role;
grant select, insert on public.chat_tradezero_order_log to service_role;
grant usage, select on sequence public.chat_tradezero_order_log_id_seq to service_role;
