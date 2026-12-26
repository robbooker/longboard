-- Weekly Monday session reminders for Booker Stock Club members (Liz, 12-16 and 12-19).
--
-- Two standing emails each week, from "Booker Stock Club": Weekly Reminder 01 (default Sunday
-- 6 PM Eastern) and Weekly Reminder 02 (default 15 minutes before the session, Monday 7:45 AM).
-- Nothing is sent until Liz approves that week's session on /admin/club-monday-reminders.
--
--  * club_monday_sessions: one row per week (week_of = that week's Monday, Eastern). The session's
--    date and time (Eastern), each email's send time, any copy Liz edited (copy, by email key;
--    empty = her standing templates), and the approval state:
--      status 'waiting'  : needs Liz's OK (new, or changed since she approved)
--      status 'approved' : approved_version = version is what she approved
--      status 'skipped'  : the week is cancelled; nothing more is sent
--    Every change bumps version and sets status back to 'waiting', so a change after approval
--    needs approval again before any remaining email goes. approval_requested_at: when the Friday
--    noon request went out (once per week).
--  * club_monday_reminder_sends: one row per (session, email, person), claimed before the send,
--    so an email never goes twice to the same member. status pending -> sent | failed. click_id
--    is the unguessable id in that email's button link; clicked_at is the first click.
--  * club_monday_reminder_audience(): active Booker Stock Club members (an active 'club-room'
--    entitlement whose purchase is not refunded or disputed), without the members who opted out
--    of promotional email (member_people.promo_opted_out_at).
--
-- New objects only; nothing existing changes. RLS on, no policies, service_role only, like the
-- other member tables.
--
-- Rollback: supabase/rollbacks/20270122120000_club_monday_reminders.down.sql

set local lock_timeout = '5s';

create table public.club_monday_sessions (
  id uuid primary key default gen_random_uuid(),
  week_of date not null unique,
  session_date date not null,
  session_time text not null default '08:00' check (session_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  day_before_at timestamptz not null,
  morning_of_at timestamptz not null,
  copy jsonb not null default '{}'::jsonb check (jsonb_typeof(copy) = 'object'),
  status text not null default 'waiting' check (status in ('waiting', 'approved', 'skipped')),
  version integer not null default 1 check (version >= 1),
  approved_version integer,
  approved_at timestamptz,
  approved_by text check (approved_by is null or char_length(approved_by) <= 320),
  skipped_at timestamptz,
  skipped_by text check (skipped_by is null or char_length(skipped_by) <= 320),
  changed_at timestamptz,
  changed_by text check (changed_by is null or char_length(changed_by) <= 320),
  approval_requested_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status <> 'approved' or approved_version = version)
);

create index club_monday_sessions_date_idx on public.club_monday_sessions (session_date);

create table public.club_monday_reminder_sends (
  session_id uuid not null references public.club_monday_sessions (id) on delete cascade,
  email_key text not null check (email_key in ('day_before', 'morning_of')),
  person_id uuid not null references public.member_people (id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'sent', 'failed')),
  error text check (error is null or char_length(error) <= 300),
  click_id uuid not null unique default gen_random_uuid(),
  claimed_at timestamptz not null default now(),
  sent_at timestamptz,
  clicked_at timestamptz,
  primary key (session_id, email_key, person_id)
);

alter table public.club_monday_sessions enable row level security;
alter table public.club_monday_reminder_sends enable row level security;
revoke all on public.club_monday_sessions, public.club_monday_reminder_sends from public, anon, authenticated;
grant select, insert, update, delete on public.club_monday_sessions, public.club_monday_reminder_sends to service_role;

create function public.club_monday_reminder_audience()
returns table (person_id uuid, email text, name text)
language sql stable security invoker set search_path = '' as $$
  select distinct p.id, p.email, p.name
  from public.member_entitlements e
  join public.member_people p on p.id = e.person_id
  left join public.member_purchases pu on pu.id = e.purchase_id
  where e.entitlement_key = 'club-room'
    and e.revoked_at is null
    and e.starts_at <= now()
    and (e.ends_at is null or e.ends_at > now())
    and (e.purchase_id is null or (pu.refunded = false and pu.status <> 'refunded' and pu.status not ilike '%disput%'))
    and p.promo_opted_out_at is null
$$;

revoke all on function public.club_monday_reminder_audience() from public, anon, authenticated;
grant execute on function public.club_monday_reminder_audience() to service_role;

-- This week (Liz confirmed on 12-19, before the Friday approval step existed): Rob is live
-- Monday, December 21, 2026 at 8 AM Eastern in the Booker Stock Club room; Reminder 01 Sunday
-- Dec 20 at 6 PM Eastern, Reminder 02 Monday Dec 21 at 7:45 AM Eastern, her standing copy. Recorded
-- as approved by Liz so the Sunday send goes once the sending switch is on. From next week on, the
-- Friday noon approval request applies. A row already there for the week is left as it is.
insert into public.club_monday_sessions
  (week_of, session_date, session_time, day_before_at, morning_of_at, status, version, approved_version, approved_at, approved_by, approval_requested_at)
values
  ('2026-12-21', '2026-12-21', '08:00', '2026-12-20 23:00:00+00', '2026-12-21 12:45:00+00', 'approved', 1, 1, '2026-12-19 00:00:00+00', 'Liz (confirmed 12-19)', '2026-12-19 00:00:00+00')
on conflict (week_of) do nothing;
