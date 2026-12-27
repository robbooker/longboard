begin;
set local lock_timeout = '5s';
do $$
declare actual text := md5(pg_get_functiondef('public.chat_merge_account_columns()'::regprocedure));
begin
 if actual not in ('929d9acb109951a2ad133cda22961823','07235fc021ae7287ccfbca340109b7a9') then
  raise exception 'unexpected definition for public.chat_merge_account_columns: %', actual;
 end if;
end $$;

create table if not exists public.chat_big_news (
 id uuid primary key default gen_random_uuid(),
 title text not null check (length(title) between 1 and 60),
 line text not null check (length(line) between 1 and 140),
 button text not null check (length(button) between 1 and 24),
 href text not null check (href like '/chat%'),
 media text,
 audience text not null check (audience in ('everyone','bot','admins')),
 last_day date not null,
 created_at timestamptz not null default now(),
 shown_at timestamptz
);
create unique index if not exists chat_big_news_one on public.chat_big_news ((true)) where shown_at is not null;
create table if not exists public.chat_big_news_seen (
 news_id uuid references public.chat_big_news on delete cascade,
 account_id uuid references public.chat_accounts on delete cascade,
 opened_at timestamptz,
 closed_at timestamptz,
 primary key(news_id,account_id),
 check (num_nonnulls(opened_at,closed_at)=1)
);
alter table public.chat_big_news enable row level security;
alter table public.chat_big_news_seen enable row level security;
create or replace view public.chat_big_news_totals with (security_invoker=true) as
 select n.*, count(s.opened_at) as opened, count(s.closed_at) as closed
 from public.chat_big_news n left join public.chat_big_news_seen s on s.news_id=n.id group by n.id;
revoke all on public.chat_big_news,public.chat_big_news_seen,public.chat_big_news_totals from public,anon,authenticated;
grant all on public.chat_big_news,public.chat_big_news_seen to service_role;
grant select on public.chat_big_news_totals to service_role;

-- Serialize publishes, including two editors showing different drafts at once.
create or replace function public.chat_big_news_write(target uuid, operation text, fields jsonb)
returns uuid language plpgsql security invoker set search_path='' as $$
declare item public.chat_big_news;
begin
 lock table public.chat_big_news in share row exclusive mode;
 if operation='stop' then
  update public.chat_big_news set shown_at=null where id=target returning id into item.id;
 elsif operation in ('save','show') then
  item:=jsonb_populate_record(null::public.chat_big_news,fields);
  if operation='show' then
   update public.chat_big_news set shown_at=null where shown_at is not null;
  end if;
  if target is null then
   insert into public.chat_big_news(title,line,button,href,media,audience,last_day,shown_at)
   values(item.title,item.line,item.button,item.href,item.media,item.audience,item.last_day,
          case when operation='show' then now() end) returning id into item.id;
  else
   update public.chat_big_news set title=item.title,line=item.line,button=item.button,href=item.href,
    media=item.media,audience=item.audience,last_day=item.last_day,
    shown_at=case when operation='show' then now() else shown_at end
    where id=target returning id into item.id;
  end if;
 else raise exception 'invalid operation';
 end if;
 if item.id is null then raise exception 'missing item'; end if;
 return item.id;
end $$;
revoke all on function public.chat_big_news_write(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.chat_big_news_write(uuid,text,jsonb) to service_role;

-- Keep acknowledgments through a profile merge. On collision the kept account already saw it.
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
   else null end;
  if decided is null then raise exception 'merge_unclassified_account_column: %.%',r.t,r.col; end if;
  table_name:=r.t; column_name:=r.col; action:=decided; return next;
 end loop;
end $$;
commit;
