-- Rollback for 20261224120000_chat_tradezero_locate_log.sql: removes the TradeZero locate
-- quote-reservation function and audit/reservation log table.
drop function if exists public.chat_tradezero_locate_reserve_quote(uuid, text, text, text, bigint, text);
drop table if exists public.chat_tradezero_locate_log;
