-- Rollback for 20261219120000_chat_tradezero_connections.sql (#612): removes per-user TradeZero
-- OAuth connections. The Trading Desk then falls back to the home-computer snapshot or sample data.
drop table if exists public.chat_tradezero_connections;
