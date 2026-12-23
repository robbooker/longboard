-- Rollback for 20270129120000_chat_gainers_lookup_server.sql (#664 Gainers Table lookups on the server).
-- Turn GAINERS_LOOKUP_ON_SERVER off first: the desktop program then does the lookups again, as before.
-- Drops the job's lease, pauses and today's checked list (no member data).
drop function if exists public.chat_gainers_lookup_release(text);
drop function if exists public.chat_gainers_lookup_lease(text,integer);
drop table if exists public.chat_gainers_lookup_work;
drop table if exists public.chat_gainers_lookup_state;
