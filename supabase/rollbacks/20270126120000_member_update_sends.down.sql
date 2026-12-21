-- Rollback for 20270126120000_member_update_sends.sql: removes the member update audience function
-- and the sends table (its record of who was sent what goes with it).
set local lock_timeout = '5s';
drop function if exists public.member_update_club_candidates();
drop table if exists public.member_update_sends;
