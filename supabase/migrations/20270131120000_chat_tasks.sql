-- Tasks: a member's own weekly task list, shown in the chat's Tasks card (owner only for now;
-- lib/chatTasksAccess.ts decides who may open it).
--
--  * chat_tasks: one row per task. `week` is the Monday (US Central) of the week it belongs to,
--    `kind` is 'small' (a small thing) or 'project', `position` orders the open tasks of a
--    week and kind (higher first, so a new task lands on top). A finished task keeps its row with
--    done = true and done_at set.
--  * RLS on, no policies; service_role only. Every read and write goes through /api/chat/tasks/*
--    with the service role, scoped to the signed-in member's account (mirrors
--    chat_crossword_progress / reader_progress).
--  * chat_tasks_set_positions(): saves a new order for some of an account's open tasks in one
--    statement (all of them or none). Service role only.
--  * chat_merge_account_columns(): same function as 20270102120000_chat_crosswords.sql with
--    chat_tasks.account_id added ('move'), so a profile merge carries the list over. Guarded: the
--    migration stops before changing anything unless the live function is exactly the one it
--    expects to replace (or is already this one, on a second run).
--
-- Safe to run twice. Rollback: supabase/rollbacks/20270131120000_chat_tasks.down.sql
begin;

-- Fail before changing anything if chat_merge_account_columns() moved since
-- 20270102120000_chat_crosswords.sql: a drifted function is never overwritten blindly.
-- 59b0... is that migration's definition; 0842... is the one below (this migration, run again).
do $$
declare
 actual text;
begin
 select md5(pg_get_functiondef(p.oid))
 into actual
 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname = 'chat_merge_account_columns';
 if actual is distinct from '59b014a0c7c8f69326e69db9a2af7b21' and actual is distinct from '08425a261a1e5cedda5e6e114e06b1f0' then
  raise exception 'unexpected definition for public.chat_merge_account_columns: expected md5 59b014a0c7c8f69326e69db9a2af7b21, got %', coalesce(actual, '<missing>');
 end if;
end $$;

create table if not exists public.chat_tasks(
 id uuid primary key default gen_random_uuid(),
 account_id uuid not null references public.chat_accounts(id) on delete cascade,
 title text not null check(length(title) between 1 and 300 and title = btrim(title)),
 kind text not null default 'small' check(kind in ('small','project')),
 done boolean not null default false,
 done_at timestamptz,
 week date not null check(extract(isodow from week) = 1),
 position bigint not null default 0,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 check(done or done_at is null)
);
create index if not exists chat_tasks_account_week_idx on public.chat_tasks(account_id, week);

alter table public.chat_tasks enable row level security;
revoke all on public.chat_tasks from public,anon,authenticated,service_role;
grant select,insert,update,delete on public.chat_tasks to service_role;

-- A new order for some of one account's open tasks, in a single statement: every position is
-- saved or none is. Ids that are not that account's open tasks are left alone. Called only by the
-- service role after the route has checked the request (/api/chat/tasks/reorder).
create or replace function public.chat_tasks_set_positions(p_account uuid, p_ids uuid[], p_positions bigint[]) returns integer
language plpgsql security definer set search_path = '' as $$
declare
 changed integer;
begin
 if coalesce(cardinality(p_ids), 0) <> coalesce(cardinality(p_positions), 0) then
  raise exception 'chat_tasks_positions_mismatch';
 end if;
 update public.chat_tasks t
 set position = v.position, updated_at = now()
 from unnest(p_ids, p_positions) as v(id, position)
 where t.id = v.id and t.account_id = p_account and not t.done;
 get diagnostics changed = row_count;
 return changed;
end $$;
revoke all on function public.chat_tasks_set_positions(uuid, uuid[], bigint[]) from public, anon, authenticated;
grant execute on function public.chat_tasks_set_positions(uuid, uuid[], bigint[]) to service_role;

-- A profile merge must know what to do with every column that points at chat_accounts, or it
-- refuses to run (merge_unclassified_account_column).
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
   -- A member's own weekly task list moves with the person's account.
   when 'chat_tasks.account_id' then 'move'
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

commit;
