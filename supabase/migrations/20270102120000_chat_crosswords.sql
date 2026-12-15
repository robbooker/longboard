-- Weekly Crossword app: puzzles, per-member saved progress, and atomic save function.
--
--  * chat_crosswords: one 8x8 (or NxN) puzzle per publish_on Sunday date. No foreign keys to accounts.
--  * chat_crossword_progress: each member's saved letters, revealed-cell bitstring, elapsed seconds,
--    checks, reveals, and server-decided solved_at per puzzle.
--  * chat_crossword_save(): atomic single-statement save (insert ... on conflict do update ...
--    where solved_at is null). Keeps counters monotonic, caps seconds jump per save, merges
--    revealed bits (0->1 unless explicit clear while unsolved), sets solved_at once on exact
--    match, and leaves solved rows untouched. Service role only.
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
 revealed text not null default '' check(revealed = '' or revealed ~ '^[01]+$'),
 seconds int not null default 0 check(seconds between 0 and 86400),
 checks int not null default 0 check(checks between 0 and 10000),
 reveals int not null default 0 check(reveals between 0 and 10000),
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

-- Atomic per-member crossword save. Called only by service_role after route validation.
-- Once solved_at is set, no column is modified and the stored solved row is returned as-is.
create or replace function public.chat_crossword_save(
  p_account uuid,
  p_puzzle uuid,
  p_letters text,
  p_seconds int,
  p_checks int,
  p_reveals int,
  p_revealed text default '',
  p_clear boolean default false
) returns public.chat_crossword_progress
language plpgsql security definer set search_path = '' as $$
declare
  v_solution text;
  v_len int;
  v_now timestamptz := now();
  v_sec int := least(greatest(coalesce(p_seconds, 0), 0), 86400);
  v_chk int := least(greatest(coalesce(p_checks, 0), 0), 10000);
  v_rev int := least(greatest(coalesce(p_reveals, 0), 0), 10000);
  v_clear boolean := coalesce(p_clear, false);
  v_in_revealed text;
  v_solved_at timestamptz;
  v_row public.chat_crossword_progress;
begin
  select array_to_string(grid, '')
    into v_solution
    from public.chat_crosswords
   where id = p_puzzle;

  if v_solution is null then
    raise exception 'crossword_not_found';
  end if;

  v_len := length(v_solution);
  if p_letters is null or length(p_letters) <> v_len then
    raise exception 'invalid_crossword_letters';
  end if;

  if v_clear or coalesce(p_revealed, '') = '' then
    v_in_revealed := repeat('0', v_len);
  elsif length(p_revealed) = v_len and p_revealed ~ '^[01]+$' then
    v_in_revealed := p_revealed;
  else
    raise exception 'invalid_crossword_revealed';
  end if;

  v_solved_at := case when not v_clear and p_letters = v_solution then v_now else null end;

  insert into public.chat_crossword_progress (
    account_id, puzzle_id, letters, revealed, seconds, checks, reveals, solved_at, updated_at
  )
  values (
    p_account, p_puzzle, p_letters, v_in_revealed, v_sec, v_chk, v_rev, v_solved_at, v_now
  )
  on conflict (account_id, puzzle_id) do update set
    letters = excluded.letters,
    revealed = case
      when v_clear then repeat('0', v_len)
      else (
        (case when length(public.chat_crossword_progress.revealed) = v_len
          then public.chat_crossword_progress.revealed
          else repeat('0', v_len)
        end)::varbit | v_in_revealed::varbit
      )::text
    end,
    seconds = least(
      86400,
      public.chat_crossword_progress.seconds + greatest(
        0,
        floor(extract(epoch from (v_now - public.chat_crossword_progress.updated_at)))::int
      ) + 120,
      greatest(public.chat_crossword_progress.seconds, excluded.seconds)
    ),
    checks = greatest(public.chat_crossword_progress.checks, excluded.checks),
    reveals = greatest(public.chat_crossword_progress.reveals, excluded.reveals),
    solved_at = case
      when not v_clear and excluded.letters = v_solution then v_now
      else null
    end,
    updated_at = v_now
  where public.chat_crossword_progress.solved_at is null
  returning * into v_row;

  if not found then
    select * into v_row
      from public.chat_crossword_progress
     where account_id = p_account and puzzle_id = p_puzzle;
  end if;

  return v_row;
end $$;

revoke all on function
  public.chat_crossword_save(uuid, uuid, text, int, int, int, text, boolean)
  from public, anon, authenticated;

grant execute on function
  public.chat_crossword_save(uuid, uuid, text, int, int, int, text, boolean)
  to service_role;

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
