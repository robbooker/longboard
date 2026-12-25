-- The order switch (app_settings) and its history: members read, only the server writes.
--
-- public.app_settings holds the one row behind the global order switch. Row security already lets
-- a signed-in member read it and gives no one a write policy, so a direct write from a member's
-- session changes nothing today. The table-level grants still list insert, update and delete for
-- signed-out and signed-in sessions, which means one added policy would open the switch to them.
-- This removes those grants on app_settings and on app_settings_history (which has no policy at
-- all), so writing is closed twice over. Reading is untouched.
--
-- The app changes the switch only from the server (service role) in
-- app/api/settings/kill-switch/route.ts, which now asks for an admin; the service role keeps every
-- privilege. No data is changed. Independent of the deploy: either order. Safe to run twice.
--
-- Rollback: supabase/rollbacks/20270204120100_app_settings_no_member_writes.down.sql
begin;
set local lock_timeout = '5s';

revoke insert, update, delete, truncate on table public.app_settings from anon, authenticated;
revoke insert, update, delete, truncate on table public.app_settings_history from anon, authenticated;

commit;
