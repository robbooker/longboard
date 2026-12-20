-- Booker Stock Club member access reminders (Liz, 12-16): a buyer who has not opened the club since
-- their purchase gets reminder 01 at 24 hours after the purchase and reminder 02 at 48 hours, at most two.
--
--  * member_access_reminders: one row per (person_id, reminder_key). The cron route inserts the
--    row before sending (on conflict do nothing), so overlapping runs can never send the same
--    reminder to the same member twice, and a member can never get more than the two keys.
--    A failed send is updated to status = 'failed' with a short error and is never retried
--    automatically (like the webinar follow-ups).
--  * token_hash: the sha256 of the one-tap sign-in link that email carried (the same hash
--    member_welcome_tokens stores; never the link itself), so "signed in from this reminder" is
--    a join on member_welcome_tokens.consumed_at.
--  * RLS is enabled with NO policies; anon and authenticated get nothing. Only the service role
--    reads and writes, through the cron route. No delete grant.
--  * member_club_last_visits(people, since): who opened the Booker Stock Club room since a time
--    (below); a buyer who opened it after their purchase gets no reminder.
--
-- Rollback: supabase/rollbacks/20270121120000_member_access_reminders.down.sql

set local lock_timeout = '5s';

create table public.member_access_reminders (
  person_id uuid not null references public.member_people(id) on delete cascade,
  reminder_key text not null check (reminder_key in ('access_1', 'access_2')),
  purchase_id uuid references public.member_purchases(id) on delete set null,
  sent_at timestamptz not null default now(),
  status text not null default 'sent' check (status in ('sent', 'failed')),
  error text check (error is null or char_length(error) <= 300),
  token_hash text check (token_hash is null or token_hash ~ '^[0-9a-f]{64}$'),
  primary key (person_id, reminder_key)
);

create index member_access_reminders_key_sent_idx
  on public.member_access_reminders (reminder_key, sent_at desc);

alter table public.member_access_reminders enable row level security;

revoke all on public.member_access_reminders from public, anon, authenticated, service_role;
grant select, insert, update on public.member_access_reminders to service_role;

-- "Opened the club": each person's latest Booker Stock Club room open on record since p_since,
-- from the chat's own usage log (chat_feature_usage_daily, feature 'room:club', written when a
-- member with club access opens the room). A person's accounts are matched the way
-- member_account_entitlements matches them: their linked chat account (chat_account_id), or the
-- chat account of the Rob Booker (Longboard) profile with their email. People with no open since
-- p_since are left out. Read-only, security invoker, service_role only.
-- The body reads chat_feature_usage_daily; don't check it at create time (test fixtures that skip
-- that table still load this file).
set check_function_bodies = off;
create function public.member_club_last_visits(p_people uuid[], p_since timestamptz)
returns table (person_id uuid, last_club_at timestamptz)
language sql stable security invoker set search_path = '' as $$
  select p.id, max(u.last_at)
  from public.member_people p
  join lateral (
    select p.chat_account_id as account_id where p.chat_account_id is not null
    union
    select a.id from public.chat_accounts a join public.profiles pr on pr.id = a.longboard_user_id
     where lower(btrim(pr.email)) = p.email
  ) acc on true
  join public.chat_feature_usage_daily u
    on u.account_id = acc.account_id and u.feature = 'room:club'
   and u.day >= ((p_since at time zone 'America/Chicago')::date) and u.last_at >= p_since
  where p.id = any(coalesce(p_people, '{}'::uuid[]))
  group by p.id;
$$;

revoke all on function public.member_club_last_visits(uuid[], timestamptz) from public, anon, authenticated, service_role;
reset check_function_bodies;
grant execute on function public.member_club_last_visits(uuid[], timestamptz) to service_role;
