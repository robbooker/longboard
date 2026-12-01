-- Rollback for 20261209120000_chat_member_managers.sql (#574).

drop function if exists public.chat_member_manager_shortscout(uuid);
drop table if exists public.chat_member_manager_log;
drop table if exists public.chat_member_managers;
