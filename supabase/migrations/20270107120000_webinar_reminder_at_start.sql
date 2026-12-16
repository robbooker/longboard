-- Webinar reminders: allow the fourth reminder, 'at_start' (sent at the start time).
--
-- Widens the reminder check on public.webinar_reminder_sends (an inline column check in
-- 20270106120000_webinar_reminders.sql, so Postgres named it webinar_reminder_sends_reminder_check)
-- from ('day_before', 'morning_of', 'hour_before') to include 'at_start'.
-- Idempotent: drops the named constraint if it is there and adds the wider one, so running it
-- again changes nothing. Existing rows all pass the wider check.
--
-- Rollback: supabase/rollbacks/20270107120000_webinar_reminder_at_start.down.sql

set local lock_timeout = '5s';

alter table public.webinar_reminder_sends
  drop constraint if exists webinar_reminder_sends_reminder_check;

alter table public.webinar_reminder_sends
  add constraint webinar_reminder_sends_reminder_check
  check (reminder in ('day_before', 'morning_of', 'hour_before', 'at_start'));
