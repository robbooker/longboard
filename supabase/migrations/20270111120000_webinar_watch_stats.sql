-- Webinar follow-ups v2: watch statistics and per-email click counts (collected only; nothing
-- is decided from them yet).
--
--  * webinar_registrations, new columns (all filled by the watch page through the service role):
--      page_opened_at       first time the briefing page was opened with the person's own link
--                           (counted even if they never press play);
--      page_open_count      how many times the page was opened with it;
--      visit_count          separate visits: an opening counts as a new visit when there was no
--                           opening and no watch activity in the 30 minutes before it (return
--                           visits = visit_count - 1);
--      last_visit_at        the last time the page was opened;
--      watch_seconds_total  seconds of the main video really played, added up from the watch
--                           page's progress saves (at most 30 seconds per save, by wall clock, so
--                           skipping ahead or leaving the tab paused adds nothing).
--  * webinar_email_clicks: one row per (registration, email key) the first time the personal link
--    in that email opened the briefing page (unique clicks). "Watched after the click" is worked
--    out from last_watched_at >= clicked_at. email_key is the follow-up's key (the reminders'
--    keys share the same format), checked by format so new emails need no migration.
--  * webinar_record_page_open(...) and webinar_add_watch_seconds(...): one-statement updates so
--    two tabs cannot lose a count. Security invoker: they run with the caller's rights; only
--    service_role may call them.
--  * RLS stays on with NO policies; anon and authenticated get nothing. No delete grant.
--
-- Rollback: supabase/rollbacks/20270111120000_webinar_watch_stats.down.sql

set local lock_timeout = '5s';

alter table public.webinar_registrations
  add column page_opened_at timestamptz,
  add column page_open_count integer not null default 0
    constraint webinar_registrations_page_open_count_check check (page_open_count >= 0),
  add column visit_count integer not null default 0
    constraint webinar_registrations_visit_count_check check (visit_count >= 0),
  add column last_visit_at timestamptz,
  add column watch_seconds_total integer not null default 0
    constraint webinar_registrations_watch_seconds_total_check check (watch_seconds_total >= 0);

create table public.webinar_email_clicks (
  registration_id uuid not null references public.webinar_registrations(id) on delete cascade,
  email_key text not null check (email_key ~ '^[a-z0-9_]{1,60}$'),
  clicked_at timestamptz not null default now(),
  primary key (registration_id, email_key)
);

create index webinar_email_clicks_key_idx
  on public.webinar_email_clicks (email_key, clicked_at);

alter table public.webinar_email_clicks enable row level security;

revoke all on public.webinar_email_clicks from public, anon, authenticated, service_role;
grant select, insert on public.webinar_email_clicks to service_role;

-- One page opening: first-opened time, the count, and a new visit after a 30-minute gap in both
-- openings and watching.
create function public.webinar_record_page_open(p_registration_id uuid, p_now timestamptz, p_visit_gap_seconds integer)
returns void
language sql
security invoker
set search_path = ''
as $$
  update public.webinar_registrations
     set page_opened_at = coalesce(page_opened_at, p_now),
         page_open_count = page_open_count + 1,
         visit_count = visit_count + case
           when greatest(last_visit_at, last_watched_at) is null
             or greatest(last_visit_at, last_watched_at) <= p_now - make_interval(secs => greatest(p_visit_gap_seconds, 0))
           then 1 else 0 end,
         last_visit_at = p_now
   where id = p_registration_id;
$$;

-- Add played seconds from one progress save (0..60 per call; the app sends at most 30).
create function public.webinar_add_watch_seconds(p_registration_id uuid, p_seconds integer)
returns void
language sql
security invoker
set search_path = ''
as $$
  update public.webinar_registrations
     set watch_seconds_total = watch_seconds_total + least(greatest(p_seconds, 0), 60)
   where id = p_registration_id
     and p_seconds > 0;
$$;

revoke all on function public.webinar_record_page_open(uuid, timestamptz, integer) from public, anon, authenticated;
revoke all on function public.webinar_add_watch_seconds(uuid, integer) from public, anon, authenticated;
grant execute on function public.webinar_record_page_open(uuid, timestamptz, integer) to service_role;
grant execute on function public.webinar_add_watch_seconds(uuid, integer) to service_role;
