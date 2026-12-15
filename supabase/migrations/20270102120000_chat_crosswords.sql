-- Weekly Crossword app: puzzles and per-member saved progress.
--
--  * chat_crosswords: one 8x8 (or NxN) puzzle per publish_on Sunday date. No foreign keys to accounts.
--  * chat_crossword_progress: each member's saved letters, elapsed seconds, checks, reveals, and
--    server-decided solved_at per puzzle.
--  * Both tables: RLS on, no policies; service_role only (mirrors reader_books / reader_progress).
--  * chat_merge_account_columns(): updated from 20261231120000_chat_toast_preferences.sql to
--    classify chat_crossword_progress.account_id as 'move'.
--
-- Rollback: supabase/rollbacks/20270102120000_chat_crosswords.down.sql

create table public.chat_crosswords(
 id uuid primary key default gen_random_uuid(),
 publish_on date not null unique,
 title text not null check(length(trim(title)) between 1 and 200),
 size int not null check(size between 3 and 25),
 grid text[] not null check(cardinality(grid) = size),
 across jsonb not null check(jsonb_typeof(across) = 'array'),
 down jsonb not null check(jsonb_typeof(down) = 'array'),
 created_at timestamptz not null default now()
);

create table public.chat_crossword_progress(
 account_id uuid not null references public.chat_accounts(id) on delete cascade,
 puzzle_id uuid not null references public.chat_crosswords(id) on delete cascade,
 letters text not null default '',
 seconds int not null default 0 check(seconds >= 0),
 checks int not null default 0 check(checks >= 0),
 reveals int not null default 0 check(reveals >= 0),
 solved_at timestamptz,
 updated_at timestamptz not null default now(),
 primary key(account_id, puzzle_id)
);
create index chat_crossword_progress_puzzle_idx on public.chat_crossword_progress(puzzle_id);

alter table public.chat_crosswords enable row level security;
alter table public.chat_crossword_progress enable row level security;
revoke all on public.chat_crosswords from public,anon,authenticated,service_role;
revoke all on public.chat_crossword_progress from public,anon,authenticated,service_role;
grant select,insert,update,delete on public.chat_crosswords to service_role;
grant select,insert,update,delete on public.chat_crossword_progress to service_role;

-- A profile merge must know what to do with every column that points at chat_accounts, or it
-- refuses to run (merge_unclassified_account_column). Same function as 20261231120000 with
-- chat_crossword_progress.account_id added ('move').
create or replace function public.chat_merge_account_columns() returns table(table_name regclass, column_name text, action text)
language plpgsql stable security invoker set search_path='' as $$
declare r record; decided text;
begin
 for r in
  select c.conrelid::regclass t, a.attname::text col
  from pg_constraint c join pg_attribute a on a.attrelid=c.conrelid and a.attnum=c.conkey[1]
  where c.contype='f' and cardinality(c.conkey)=1 and c.confrelid='public.chat_accounts'::regclass
  group by 1,2 order by 1::text,2
 loop
  decided:=case regexp_replace(r.t::text,'^public\.','')||'.'||r.col
   -- The person's own things: notifications, read positions, devices, pins, settings.
   when 'chat_room_mentions.account_id' then 'move'
   when 'chat_room_reads.account_id' then 'move'
   when 'chat_reaction_notifications.account_id' then 'move'
   when 'chat_favorites.account_id' then 'move'
   when 'chat_conversation_pins.account_id' then 'move'
   when 'chat_room_notification_levels.account_id' then 'move'
   when 'chat_push_subscriptions.account_id' then 'move'
   when 'chat_activity_preferences.account_id' then 'move'
   -- Pop-up alert choices are the person's own settings.
   when 'chat_toast_preferences.account_id' then 'move'
   when 'chat_card_layouts.account_id' then 'move'
   when 'chat_summary_requests.account_id' then 'move'
   when 'chat_summary_deliveries.account_id' then 'move'
   when 'chat_room_message_pins.pinned_by' then 'move'
   when 'chat_feature_notifications.account_id' then 'move'
   when 'chat_feature_notification_mutes.account_id' then 'move'
   when 'chat_feature_notification_preferences.account_id' then 'move'
   when 'reader_progress.account_id' then 'move'
   -- Crossword progress moves with the person's account.
   when 'chat_crossword_progress.account_id' then 'move'
   -- #450: the agents a member muted are theirs.
   when 'chat_agent_mutes.account_id' then 'move'
   -- #570: webinar attendance moves to the surviving account (combined per broadcast on collision).
   when 'chat_stage_attendees.account_id' then 'move'
   -- Moved by the merge itself (sign-ins, the profile row) or worked out again (bell counters).
   when 'chat_sessions.account_id' then 'special'
   when 'longboard_chat_members.user_id' then 'special'
   when 'chat_activity_counters.account_id' then 'special'
   -- Stay with the ShortScout account: its identity and link, access grants and audit history.
   when 'chat_provider_identities.account_id' then 'keep'
   when 'chat_shortscout_membership_links.lb_account_id' then 'keep'
   when 'chat_shortscout_membership_links.source_account_id' then 'keep'
   when 'chat_bot_accounts.account_id' then 'keep'
   when 'chat_api_tokens.account_id' then 'keep'
   when 'chat_api_access.account_id' then 'keep'
   -- #450: agents belong to a Longboard account (developer access), the one a merge keeps.
   when 'chat_agents.owner_id' then 'keep'
   when 'chat_agents.admin_paused_by' then 'keep'
   when 'chat_agent_settings.updated_by' then 'keep'
   when 'chat_feature_members.account_id' then 'keep'
   when 'chat_feature_requests.approved_by' then 'keep'
   when 'chat_feature_requests.archived_by' then 'keep'
   when 'chat_feature_requests.created_by' then 'keep'
   when 'chat_feature_messages.author_id' then 'keep'
   when 'chat_feature_releases.approved_by' then 'keep'
   when 'chat_message_actions.actor_id' then 'keep'
   when 'longboard_chat_search_budget.user_id' then 'keep'
   when 'member_people.chat_account_id' then 'keep'
   when 'reader_books.created_by' then 'keep'
   else null end;
  if decided is null then raise exception 'merge_unclassified_account_column: %.%',r.t,r.col; end if;
  table_name:=r.t; column_name:=r.col; action:=decided; return next;
 end loop;
end $$;
