-- The design vote (/design-vote): a public, blind vote on new looks for the chat, with an optional
-- prize draw entry. Three tables, all written and read by the server only.
--
--  * chat_design_vote_picks: one row per pair a voter answered. A voter is a random id kept in a
--    signed cookie (lib/designVote/voter.ts), not an account. member_account_id is filled in only
--    when the voter happened to be signed in to the chat; it is used for one split of the totals
--    (members and everyone else) and is never shown. The pair is stored smaller id first
--    (entry_a < entry_b), so "the same pair" has one spelling and the unique rule stops a second
--    answer to it from the same voter. winner is one of the two, or null for a skip. Screen and
--    entry ids are the ids in content/designVote.ts; the server checks them against that file and
--    against the voter's bracket before it writes (lib/designVote/ballot.ts, checkPick).
--    The unique rule's index starts with voter_id, so it also serves "this voter's picks".
--  * chat_design_vote_entries: an optional prize draw entry. One per voter (primary key) and one
--    per email address (email_lower unique). completed_screens is how many screens the voter had
--    finished when they entered. The email is used for the draw only.
--  * chat_design_vote_draws: each draw of two winners, numbered from 1. Draw 1 is the draw; any
--    later number is a re-draw and must carry a reason. Rows cannot be changed or deleted, so a
--    draw cannot be quietly replaced. The winners' emails are copied in as they were at the draw.
--
-- Like the other server-written chat tables, RLS is on with no policies and anon/authenticated
-- have no grants: every read and write goes through the service role in the app's routes.
-- None of the tables is in the realtime publication.
--
-- No existing object is changed. Production when written (2026-12-26): none of these objects exist.
-- Rollback: supabase/rollbacks/20270209120000_chat_design_vote.down.sql

create table public.chat_design_vote_picks(
 id bigint generated always as identity primary key,
 voter_id uuid not null,
 member_account_id uuid references public.chat_accounts(id) on delete set null,
 screen_id text not null check (screen_id ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
 entry_a text not null check (entry_a ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
 entry_b text not null check (entry_b ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
 winner text check (winner is null or winner = entry_a or winner = entry_b),
 created_at timestamptz not null default now(),
 constraint chat_design_vote_picks_pair_order check (entry_a < entry_b),
 constraint chat_design_vote_picks_one_answer unique (voter_id, screen_id, entry_a, entry_b)
);
create index chat_design_vote_picks_member on public.chat_design_vote_picks(member_account_id) where member_account_id is not null;

create table public.chat_design_vote_entries(
 voter_id uuid primary key,
 email text not null check (char_length(email) between 3 and 254 and email = btrim(email)),
 email_lower text not null unique check (email_lower = lower(email)),
 completed_screens integer not null check (completed_screens >= 1),
 created_at timestamptz not null default now()
);

create table public.chat_design_vote_draws(
 draw_number integer primary key check (draw_number >= 1),
 drawn_by uuid not null references public.chat_accounts(id),
 eligible_count integer not null check (eligible_count >= 2),
 winner_one_voter uuid not null,
 winner_one_email text not null,
 winner_two_voter uuid not null,
 winner_two_email text not null,
 reason text check (reason is null or char_length(reason) between 3 and 300),
 created_at timestamptz not null default now(),
 constraint chat_design_vote_draws_two_winners check (winner_one_voter <> winner_two_voter),
 constraint chat_design_vote_draws_redraw_reason check (draw_number = 1 or reason is not null)
);

-- A recorded draw stays as it was recorded.
create function public.chat_design_vote_draws_keep() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 raise exception 'design_vote_draw_is_permanent';
end $$;
revoke all on function public.chat_design_vote_draws_keep() from public,anon,authenticated;
create trigger chat_design_vote_draws_keep before update or delete on public.chat_design_vote_draws
 for each row execute function public.chat_design_vote_draws_keep();

alter table public.chat_design_vote_picks enable row level security;
alter table public.chat_design_vote_entries enable row level security;
alter table public.chat_design_vote_draws enable row level security;
revoke all on table public.chat_design_vote_picks, public.chat_design_vote_entries, public.chat_design_vote_draws from public,anon,authenticated;
grant select,insert on table public.chat_design_vote_picks, public.chat_design_vote_entries, public.chat_design_vote_draws to service_role;
grant delete on table public.chat_design_vote_picks, public.chat_design_vote_entries to service_role;
