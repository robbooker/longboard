-- Rollback for 20261220120000_chat_tradezero_order_log.sql (#613): removes the TradeZero order
-- attempt audit log table.
drop table if exists public.chat_tradezero_order_log;
