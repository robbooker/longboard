-- After-webinar follow-up emails: per-person send log (claim table) and unsubscribes.
--
--  * webinar_followup_sends: one row per (registration_id, email_key). The cron route inserts
--    before sending (on conflict do nothing), so overlapping runs can never send the same
--    follow-up twice. Failed sends are updated to status = 'failed' with a short error and are
--    never retried automatically. email_key is the key in lib/webinar/followups.ts (lower case
--    letters, digits and _), checked by format so new emails need no migration.
--  * webinar_registrations.unsubscribed_at: set once when someone uses the unsubscribe link in a
--    follow-up; follow-ups skip anyone with it set. Nothing is ever deleted for an unsubscribe.
--  * RLS is enabled with NO policies; anon and authenticated get nothing. Only the service
--    role reads and writes, through server-side routes. No delete grant on the send log.
--
-- Rollback: supabase/rollbacks/20270109120000_webinar_followups.down.sql

set local lock_timeout = '5s';

create table public.webinar_followup_sends (
  registration_id uuid not null references public.webinar_registrations(id) on delete cascade,
  email_key text not null check (email_key ~ '^[a-z0-9_]{1,60}$'),
  sent_at timestamptz not null default now(),
  status text not null default 'sent' check (status in ('sent', 'failed')),
  error text check (error is null or char_length(error) <= 500),
  primary key (registration_id, email_key)
);

create index webinar_followup_sends_key_status_idx
  on public.webinar_followup_sends (email_key, status, sent_at desc);

alter table public.webinar_followup_sends enable row level security;

revoke all on public.webinar_followup_sends from public, anon, authenticated, service_role;
grant select, insert, update on public.webinar_followup_sends to service_role;

alter table public.webinar_registrations
  add column unsubscribed_at timestamptz;

create index webinar_registrations_slug_unsubscribed_idx
  on public.webinar_registrations (webinar_slug, unsubscribed_at)
  where unsubscribed_at is not null;
