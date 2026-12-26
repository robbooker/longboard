-- The Goal Grid and the profile merge (#444).
--
-- 20270210120100_chat_goal_grids.sql added two columns that point at chat_accounts:
-- chat_goal_grids.account_id and chat_goal_grid_tip_usage.account_id. A profile merge must know
-- what to do with every such column, or it refuses to run (merge_unclassified_account_column).
-- Apply this straight after that migration: between the two, no linked profile can be merged.
--
--  * chat_merge_account_columns(): same function as 20270209120200_chat_design_vote_merge.sql
--    with those two columns added.
--    - chat_goal_grids.account_id is 'move', like a member's tasks, crossword progress and card
--      layout: the merge points the ShortScout account's grid at the Longboard account it keeps.
--      The table holds one grid per account, so when the kept account already has a grid the move
--      cannot happen: the merge then keeps the Longboard grid and removes the other, writing it to
--      the merge log first, so undoing the merge puts it back. Two grids are never blended: a
--      grid is one plan, and half of each would be neither.
--    - chat_goal_grid_tip_usage.account_id is 'keep': the merge never touches it. The rows are
--      a log of the last day's tips requests, cleared as it goes. Nothing in it is worth carrying
--      over, and left alone it cannot hold a merge up. (The cost: for up to a day after a merge,
--      the tips already asked for from the ShortScout account do not count against the kept one.)
--    Guarded: the migration stops before changing anything unless the live function is exactly
--    the one it expects to replace (or is already this one, on a second run).
--
-- No table is changed. Safe to run twice.
-- Rollback: supabase/rollbacks/20270210120200_chat_goal_grids_merge.down.sql
begin;

-- Fail before changing anything if chat_merge_account_columns() moved since
-- 20270209120200_chat_design_vote_merge.sql: a drifted function is never overwritten blindly.
-- 2556... is that migration's definition; 47e9... is the one below (this migration, run again).
do $$
declare
 actual text;
begin
 select md5(pg_get_functiondef(p.oid))
 into actual
 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname = 'chat_merge_account_columns';
 if actual is distinct from '255686cee99fb0c4ab17c3ab8cd0f5ed' and actual is distinct from '47e9a3f4e6264489eb71e9276e96f8f5' then
  raise exception 'unexpected definition for public.chat_merge_account_columns: expected md5 255686cee99fb0c4ab17c3ab8cd0f5ed, got %', coalesce(actual, '<missing>');
 end if;
end $$;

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
   -- The design vote: a pick notes the account that was signed in when it was made (used only to
   -- split the totals into members and everyone else), and a draw notes the admin who ran it.
   -- Both are a record of what happened, and stay with the account they name.
   when 'chat_design_vote_picks.member_account_id' then 'keep'
   when 'chat_design_vote_draws.drawn_by' then 'keep'
   -- The Goal Grid. A member's grid is their own work: it goes to the account the merge keeps.
   -- When that account already has a grid, that one stays and the other is set aside in the merge's log.
   when 'chat_goal_grids.account_id' then 'move'
   -- The tips counter is a one-day log behind the limits, nothing to carry: it is left where it is.
   when 'chat_goal_grid_tip_usage.account_id' then 'keep'
   else null end;
  if decided is null then raise exception 'merge_unclassified_account_column: %.%',r.t,r.col; end if;
  table_name:=r.t; column_name:=r.col; action:=decided; return next;
 end loop;
end $$;

commit;
