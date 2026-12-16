-- Rollback for 20270107120000_webinar_reminder_at_start.sql: deletes any 'at_start' send rows
-- and narrows the reminder check back to the first three reminders.

set local lock_timeout = '5s';

delete from public.webinar_reminder_sends where reminder = 'at_start';

alter table public.webinar_reminder_sends
  drop constraint if exists webinar_reminder_sends_reminder_check;

alter table public.webinar_reminder_sends
  add constraint webinar_reminder_sends_reminder_check
  check (reminder in ('day_before', 'morning_of', 'hour_before'));
