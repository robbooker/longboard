-- Booker Stock Club member access reminders (Liz, 12-16): a buyer who has never signed in gets
-- reminder 01 at 24 hours after the purchase and reminder 02 at 48 hours, at most two.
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
