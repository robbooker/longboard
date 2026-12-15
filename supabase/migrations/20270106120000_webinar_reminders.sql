-- Per-registrant webinar reminder delivery log and atomic claim table.
--
--  * webinar_reminder_sends: one row per (registration_id, reminder). The cron route
--    inserts before sending (on conflict do nothing) so overlapping runs can never send
--    the same reminder twice. Failed sends are updated to status = 'failed' with error
--    and are never retried automatically.
--  * RLS is enabled with NO policies; anon and authenticated get nothing. Only the
--    service role reads and writes through server-side API routes.
--
-- Rollback: supabase/rollbacks/20270106120000_webinar_reminders.down.sql

create table public.webinar_reminder_sends (
  registration_id uuid not null references public.webinar_registrations(id) on delete cascade,
  reminder text not null check (reminder in ('day_before', 'morning_of', 'hour_before')),
  sent_at timestamptz not null default now(),
  status text not null default 'sent' check (status in ('sent', 'failed')),
  error text check (error is null or char_length(error) <= 500),
  primary key (registration_id, reminder)
);

create index webinar_reminder_sends_reminder_status_idx
  on public.webinar_reminder_sends (reminder, status, sent_at desc);

alter table public.webinar_reminder_sends enable row level security;

revoke all on public.webinar_reminder_sends from public, anon, authenticated, service_role;
grant select, insert, update on public.webinar_reminder_sends to service_role;
