-- The design vote (/design-vote): a public, blind vote on new looks for the Booker App, with an
-- optional prize draw entry and one optional question. Five tables, all written and read by the
-- server only.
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
--    Three things are measured about a pick, each null when not known: decision_ms (how long the
--    choice took, as the page timed it, 0 to 600000), winner_side (whether the design picked was
--    shown on the left or the right; null for a skip) and device (phone, tablet or desktop, from
--    the page's width; no browser name is stored).
--  * chat_design_vote_comments: a voter's answer to "What made you choose the ones you did?".
--    Plain text, 1 to 500 characters, one per voter.
--  * chat_design_vote_offer_clicks: one row per voter who pressed "Watch the video" on the
--    finished page, so the admin page can show a count. Nothing else is kept about the click.
--  * chat_design_vote_entries: an optional prize draw entry. One per voter (primary key).
--    The same email address may be entered by more than one voter (so the page never has to say
--    whether an address is already known); the draw and the admin count treat entries with the
--    same email_lower as one, the earliest. Emails are plain ASCII only, so email_lower is the same
--    whether the app or the database lower-cases it. completed_screens is how many screens the
--    voter had finished when they entered. The email is used for the draw only.
--  * chat_design_vote_draws: each draw of two winners, numbered from 1. Draw 1 is the draw; any
--    later number is a re-draw and must carry a reason. Rows cannot be changed, deleted or
--    truncated (triggers), and the service role is granted only select and insert, so a draw
--    cannot be quietly replaced. The winners' emails are copied in as they were at the draw.
--
-- Like the other server-written chat tables, RLS is on with no policies and anon/authenticated
-- have no grants: every read and write goes through the service role in the app's routes. The
-- service role itself gets only what the code uses: select and insert on each table.
-- None of the tables is in the realtime publication.
--
-- No existing object is changed. Production when written (2026-12-26): none of these objects exist.
-- Rollback: supabase/rollbacks/20270209120100_chat_design_vote.down.sql

create table public.chat_design_vote_picks(
 id bigint generated always as identity primary key,
 voter_id uuid not null,
 member_account_id uuid references public.chat_accounts(id) on delete set null,
 screen_id text not null check (screen_id ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
 entry_a text not null check (entry_a ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
 entry_b text not null check (entry_b ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
 winner text check (winner is null or winner = entry_a or winner = entry_b),
 decision_ms integer check (decision_ms is null or decision_ms between 0 and 600000),
 winner_side text check (winner_side is null or (winner_side in ('left','right') and winner is not null)),
 device text check (device is null or device in ('phone','tablet','desktop')),
 created_at timestamptz not null default now(),
 constraint chat_design_vote_picks_pair_order check (entry_a < entry_b),
 constraint chat_design_vote_picks_one_answer unique (voter_id, screen_id, entry_a, entry_b)
);
create index chat_design_vote_picks_member on public.chat_design_vote_picks(member_account_id) where member_account_id is not null;

create table public.chat_design_vote_entries(
 voter_id uuid primary key,
 email text not null check (char_length(email) between 3 and 254 and email ~ '^[!-~]+$'),
 email_lower text not null check (email_lower = lower(email)),
 completed_screens integer not null check (completed_screens >= 1),
 created_at timestamptz not null default now()
);
create index chat_design_vote_entries_email on public.chat_design_vote_entries(email_lower);

create table public.chat_design_vote_comments(
 voter_id uuid primary key,
 body text not null check (char_length(body) between 1 and 500 and body = btrim(body)),
 created_at timestamptz not null default now()
);
create index chat_design_vote_comments_newest on public.chat_design_vote_comments(created_at desc);

create table public.chat_design_vote_offer_clicks(
 voter_id uuid primary key,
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
create trigger chat_design_vote_draws_keep_all before truncate on public.chat_design_vote_draws
 for each statement execute function public.chat_design_vote_draws_keep();

alter table public.chat_design_vote_picks enable row level security;
alter table public.chat_design_vote_entries enable row level security;
alter table public.chat_design_vote_draws enable row level security;
alter table public.chat_design_vote_comments enable row level security;
alter table public.chat_design_vote_offer_clicks enable row level security;
revoke all on table public.chat_design_vote_picks, public.chat_design_vote_entries, public.chat_design_vote_draws, public.chat_design_vote_comments, public.chat_design_vote_offer_clicks from public,anon,authenticated,service_role;
grant select,insert on table public.chat_design_vote_picks, public.chat_design_vote_entries, public.chat_design_vote_draws, public.chat_design_vote_comments, public.chat_design_vote_offer_clicks to service_role;
