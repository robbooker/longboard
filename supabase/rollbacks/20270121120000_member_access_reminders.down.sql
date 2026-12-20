-- Rollback for 20270121120000_member_access_reminders.sql: drops the access reminder send log and
-- the club-visit lookup. Note: this forgets who was already reminded; with MEMBER_ACCESS_REMINDERS
-- still "on" they could be reminded again. Switch it off first.
drop function if exists public.member_club_last_visits(uuid[], timestamptz);
drop table if exists public.member_access_reminders;
