-- Rollback for 20270201120000_chat_stage_broadcast_host.sql.
begin;
set local lock_timeout = '5s';
alter table public.chat_stage_broadcasts
  drop column if exists host_user_id;
commit;
