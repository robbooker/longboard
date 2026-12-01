-- #581: Admin-managed webinar schedule for calendar subscriptions (/calendar/<room>.ics).
--
-- What it adds:
--  * public.chat_webinar_series: recurring weekly webinar series in a stage-enabled room.
--  * public.chat_webinar_dates: one-off ('extra') webinars and single-date cancellations
--    ('cancelled') for a recurring series.
--
-- Both tables: RLS enabled, no policies, service_role only (no grants to public, anon, or
-- authenticated). Created EMPTY; operators enter the real schedule via /admin/webinar-schedule.
--
-- Rollback: supabase/rollbacks/20261211120000_chat_webinar_schedule.down.sql

create table public.chat_webinar_series (
  id uuid primary key default gen_random_uuid(),
  room_slug text not null check (
    room_slug in (
      'main',
      'shortscout',
      'social',
      'developers',
      'lb-review',
      'runner-watch',
      'admins',
      'ai-insights',
      'club',
      'public-webinar',
      'rockwell',
      'ic-chat'
    )
  ),
  title text not null check (char_length(btrim(title)) between 3 and 120),
  weekdays smallint[] not null check (
    cardinality(weekdays) between 1 and 7
    and array_position(weekdays, null) is null
    and weekdays <@ array[1, 2, 3, 4, 5, 6, 7]::smallint[]
  ),
  start_time time not null,
  duration_minutes integer not null check (duration_minutes between 5 and 480),
  timezone text not null default 'America/Chicago' check (char_length(btrim(timezone)) between 1 and 80),
  starts_on date not null,
  ends_on date null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid null references auth.users(id) on delete set null,
  constraint chat_webinar_series_date_range_chk check (ends_on is null or ends_on >= starts_on)
);

create index chat_webinar_series_room_active_idx
  on public.chat_webinar_series (room_slug, active);

alter table public.chat_webinar_series enable row level security;
revoke all on table public.chat_webinar_series from public, anon, authenticated;
grant select, insert, update, delete on table public.chat_webinar_series to service_role;

create table public.chat_webinar_dates (
  id uuid primary key default gen_random_uuid(),
  series_id uuid null references public.chat_webinar_series(id) on delete cascade,
  room_slug text not null check (
    room_slug in (
      'main',
      'shortscout',
      'social',
      'developers',
      'lb-review',
      'runner-watch',
      'admins',
      'ai-insights',
      'club',
      'public-webinar',
      'rockwell',
      'ic-chat'
    )
  ),
  kind text not null check (kind in ('extra', 'cancelled')),
  on_date date not null,
  start_time time null,
  duration_minutes integer null check (duration_minutes is null or duration_minutes between 5 and 480),
  title text null check (title is null or char_length(btrim(title)) between 3 and 120),
  note text null check (note is null or char_length(note) <= 200),
  created_at timestamptz not null default now(),
  updated_by uuid null references auth.users(id) on delete set null,
  constraint chat_webinar_dates_kind_fields_chk check (
    (
      kind = 'extra'
      and series_id is null
      and start_time is not null
      and duration_minutes is not null
      and title is not null
    )
    or
    (
      kind = 'cancelled'
      and series_id is not null
    )
  )
);

create unique index chat_webinar_dates_cancelled_unique_idx
  on public.chat_webinar_dates (series_id, on_date)
  where kind = 'cancelled';

create index chat_webinar_dates_room_date_idx
  on public.chat_webinar_dates (room_slug, on_date);

create index chat_webinar_dates_series_idx
  on public.chat_webinar_dates (series_id)
  where series_id is not null;

alter table public.chat_webinar_dates enable row level security;
revoke all on table public.chat_webinar_dates from public, anon, authenticated;
grant select, insert, update, delete on table public.chat_webinar_dates to service_role;
