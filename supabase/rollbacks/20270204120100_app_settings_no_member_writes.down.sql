-- Rollback for 20270204120100_app_settings_no_member_writes.sql: the table-level grants as before.
-- Row security still gives members no write policy on either table.
begin;
set local lock_timeout = '5s';

grant insert, update, delete, truncate on table public.app_settings to anon, authenticated;
grant insert, update, delete, truncate on table public.app_settings_history to anon, authenticated;

commit;
