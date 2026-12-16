-- Rollback for 20270111120000_webinar_watch_stats.sql: drops the two functions, the email click
-- table and the five watch-statistics columns. Note: this forgets the page opens, visits, watch
-- time and email clicks collected so far; export them first if they must be kept.
drop function if exists public.webinar_record_page_open(uuid, timestamptz, integer);
drop function if exists public.webinar_add_watch_seconds(uuid, integer);
drop table if exists public.webinar_email_clicks;
alter table public.webinar_registrations
  drop column if exists page_opened_at,
  drop column if exists page_open_count,
  drop column if exists visit_count,
  drop column if exists last_visit_at,
  drop column if exists watch_seconds_total;
