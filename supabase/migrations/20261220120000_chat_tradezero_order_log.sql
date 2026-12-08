-- #613 Trading Desk: audit log and idempotency reservation table for TradeZero order placement
-- and cancellation attempts.
--
--  * chat_tradezero_order_log: records one row per place / cancel / cancel-all attempt, including
--    local refusals and unresolved outcomes. Never stores tokens or sealed blobs.
--  * Partial unique index on (user_id, client_order_id) where action = 'place' ensures one
--    clientOrderId can be reserved and sent to TradeZero at most once.
--  * RLS is enabled with NO policies; anon and authenticated get nothing. Only the service role
--    reads and writes through server-side Trading Desk routes.
--
-- Order placement fails closed if this table is unavailable; cancel / cancel-all still proceed
-- and emit a single warning line.
-- Rollback: supabase/rollbacks/20261220120000_chat_tradezero_order_log.down.sql

create table public.chat_tradezero_order_log (
  id bigserial primary key,
  user_id uuid not null,
  env text not null check (env in ('paper', 'live')),
  account_id text,
  action text not null check (action in ('place', 'cancel', 'cancel_all', 'clear')),
  client_order_id text,
  tz_client_order_id text,
  request_hash text,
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

create unique index chat_tradezero_order_log_place_idempotency_uidx
  on public.chat_tradezero_order_log (user_id, client_order_id)
  where action = 'place';

-- At most ONE unconfirmed placement per user, enforced by the database itself: two concurrent
-- requests (even on different server instances, with different order ids) cannot both reserve.
create unique index chat_tradezero_order_log_one_unconfirmed_uidx
  on public.chat_tradezero_order_log (user_id)
  where action = 'place' and result_status in ('sending', 'uncertain', 'unresolved');

alter table public.chat_tradezero_order_log enable row level security;

revoke all on public.chat_tradezero_order_log from public, anon, authenticated, service_role;
grant select, insert, update on public.chat_tradezero_order_log to service_role;
grant usage, select on sequence public.chat_tradezero_order_log_id_seq to service_role;
