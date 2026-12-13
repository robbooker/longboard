-- Rollback for 20261226120000_webinar_watch.sql: drops watch token and viewing progress columns.
drop index if exists public.webinar_registrations_watch_token_uidx;

alter table public.webinar_registrations
  drop column if exists offer_clicked_at,
  drop column if exists max_position_seconds,
  drop column if exists last_watched_at,
  drop column if exists first_watched_at,
  drop column if exists watch_token;
