-- Rollback for 20270101120000_chat_helper_usage.sql.
drop function if exists public.chat_helper_consume(uuid, integer, integer, integer);
drop table if exists public.chat_helper_usage;
