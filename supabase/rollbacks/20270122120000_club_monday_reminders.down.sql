-- Rollback for 20270122120000_club_monday_reminders.sql: drops the Monday session reminders'
-- sessions, send records and audience function. Members, purchases and access are untouched.
set local lock_timeout = '5s';
drop function if exists public.club_monday_reminder_audience();
drop table if exists public.club_monday_reminder_sends;
drop table if exists public.club_monday_sessions;
