-- Rollback for 20270204120200_profiles_owner_guard.sql: removes the owner guard and its trigger.
-- The role guard (profiles_prevent_role_escalation) is left as it is.
begin;
set local lock_timeout = '5s';

drop trigger if exists profiles_protect_owner on public.profiles;
drop function if exists public.protect_owner_profile();

commit;
