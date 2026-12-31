-- The live chart: what a member draws is kept on their account, so it is on all their devices,
-- and a member can ask to be told when a stock reaches a price.
begin;
set local lock_timeout = '5s';
do $$
declare actual text := md5(pg_get_functiondef('public.chat_merge_account_columns()'::regprocedure));
begin
 if actual not in ('07235fc021ae7287ccfbca340109b7a9','cdcd94c435293ea4af76f28ae0936b79') then
  raise exception 'unexpected definition for public.chat_merge_account_columns: %', actual;
 end if;
end $$;

-- One row for each line, arrow, level, box or note (lib/liveChart/drawings.ts says what is in one),
-- so two devices that draw at the same time both keep their work.
create table if not exists public.chat_chart_drawings (
 account_id uuid not null references public.chat_accounts on delete cascade,
 id uuid not null,
 symbol text not null check (length(symbol) between 1 and 20),
 drawing jsonb not null check (jsonb_typeof(drawing) = 'object' and length(drawing::text) <= 8000),
 created_at timestamptz not null default now(),
 primary key (account_id, id)
);
create index if not exists chat_chart_drawings_symbol on public.chat_chart_drawings (account_id, symbol);

-- A price alert goes off once. `side`: where the price has to come from, 'up' when it has to rise to
-- the alert and 'down' when it has to fall to it; null until a first price says which.
create table if not exists public.chat_chart_alerts (
 id uuid primary key,
 account_id uuid not null references public.chat_accounts on delete cascade,
 symbol text not null check (length(symbol) between 1 and 20),
 price numeric not null check (price > 0),
 side text check (side in ('up','down')),
 -- When it was made or last moved: a price from before that does not count.
 armed_at timestamptz not null default now(),
 fired_at timestamptz,
 fired_price numeric,
 -- When the member closed the pop-up.
 seen_at timestamptz,
 created_at timestamptz not null default now()
);
create index if not exists chat_chart_alerts_waiting on public.chat_chart_alerts (symbol) where fired_at is null;
create index if not exists chat_chart_alerts_account on public.chat_chart_alerts (account_id) where seen_at is null;

alter table public.chat_chart_drawings enable row level security;
alter table public.chat_chart_alerts enable row level security;
revoke all on public.chat_chart_drawings, public.chat_chart_alerts from public, anon, authenticated;
grant all on public.chat_chart_drawings, public.chat_chart_alerts to service_role;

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
   when 'chat_ai_codes.account_id' then 'keep'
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
   when 'chat_big_news_seen.account_id' then 'move'
   -- What a member drew on the live chart, and their price alerts, are their own.
   when 'chat_chart_drawings.account_id' then 'move'
   when 'chat_chart_alerts.account_id' then 'move'
   else null end;
  if decided is null then raise exception 'merge_unclassified_account_column: %.%',r.t,r.col; end if;
  table_name:=r.t; column_name:=r.col; action:=decided; return next;
 end loop;
end $$;
commit;
