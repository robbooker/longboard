-- #612 Trading Desk: per-user TradeZero OAuth connections (one per chat user for now).
--
--  * chat_tradezero_connections: holds only the relay's AES-256-GCM sealed token blob (`sealed`),
--    never raw access/refresh tokens or TradeZero's client secret. Without the relay's
--    RELAY_SEAL_KEY, a row is opaque ciphertext.
--  * RLS is enabled with NO policies; anon and authenticated get nothing. Only the service role
--    reads and writes through server-side Trading Desk routes.
--
-- Additive: until this is applied and relay env settings are configured, the desk behaves
-- identically to today (home-computer snapshot or sample data).
-- Rollback: supabase/rollbacks/20261219120000_chat_tradezero_connections.down.sql

create table public.chat_tradezero_connections (
  user_id uuid primary key,
  env text not null check (env in ('paper', 'live')),
  sealed text not null check (octet_length(sealed) > 0 and octet_length(sealed) <= 32768),
  access_expires_at timestamptz,
  account_id text check (account_id is null or account_id ~ '^[A-Za-z0-9-]{1,40}$'),
  status text not null default 'connected' check (status in ('connected', 'reconnect')),
  generation uuid not null default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.chat_tradezero_connections enable row level security;

revoke all on public.chat_tradezero_connections from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.chat_tradezero_connections to service_role;
