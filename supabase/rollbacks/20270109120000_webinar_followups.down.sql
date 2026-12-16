-- Rollback for 20270109120000_webinar_followups.sql: drops the follow-up send log and the
-- unsubscribed_at column. Note: this forgets who unsubscribed; export
-- (select id, unsubscribed_at from webinar_registrations where unsubscribed_at is not null)
-- first if they must be kept.
drop table if exists public.webinar_followup_sends;
drop index if exists public.webinar_registrations_slug_unsubscribed_idx;
alter table public.webinar_registrations drop column if exists unsubscribed_at;
