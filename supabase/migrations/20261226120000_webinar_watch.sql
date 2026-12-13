-- Watch page access token and viewing progress for webinar registrations.
--
--  * watch_token: 64 lowercase hex chars generated from two UUIDs (existing rows receive a
--    value from the column default). Unique index backs fast cookie lookups.
--  * first_watched_at / last_watched_at / max_position_seconds: monotonic watch progress
--    clamped to 0..43200 seconds (12 hours).
--  * offer_clicked_at: timestamp of the first offer button click.
--  * RLS stays enabled with no policies; service_role already holds select, insert, update.
--
-- Rollback: supabase/rollbacks/20261226120000_webinar_watch.down.sql

alter table public.webinar_registrations
  add column watch_token text not null
    default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
    check (watch_token ~ '^[0-9a-f]{64}$'),
  add column first_watched_at timestamptz,
  add column last_watched_at timestamptz,
  add column max_position_seconds integer not null
    default 0
    check (max_position_seconds between 0 and 43200),
  add column offer_clicked_at timestamptz;

create unique index webinar_registrations_watch_token_uidx
  on public.webinar_registrations (watch_token);
