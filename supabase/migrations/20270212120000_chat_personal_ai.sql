begin;
set local lock_timeout='5s';
-- Do not overwrite a newer merge classification.
do $$ begin
 if md5(pg_get_functiondef('public.chat_merge_account_columns()'::regprocedure)) <> '47e9a3f4e6264489eb71e9276e96f8f5'
 then raise exception 'unexpected definition for public.chat_merge_account_columns'; end if;
end $$;
alter table public.chat_agents
 add column kind text not null default 'developer' check(kind in ('developer','personal')),
 add column disabled_rooms text[] not null default '{}',
 add column caught_up_seq bigint;
create unique index chat_one_personal on public.chat_agents(owner_id) where kind='personal' and deleted_at is null;
drop index public.chat_agents_name;
create unique index chat_agents_name on public.chat_agents(lower(name)) where deleted_at is null and kind='developer';

create table public.chat_ai_clients(
 client_id text primary key, kind text not null check(kind in ('cimd','dcr')),
 name text not null, redirect_uris text[] not null, address_hash text,
 created_at timestamptz not null default now(), last_used_at timestamptz
);
create index chat_ai_registration on public.chat_ai_clients(address_hash,created_at);
create table public.chat_ai_codes(
 hash text primary key, client_id text not null references public.chat_ai_clients on delete cascade,
 account_id uuid not null references public.chat_accounts on delete cascade,
 agent_id uuid not null references public.chat_agents on delete cascade,
 redirect_uri text not null, challenge text not null check(challenge ~ '^[A-Za-z0-9_-]{43}$'),
 resource text not null check(resource='https://chat.robbooker.com/api/ai/mcp'),
 expires_at timestamptz not null default now()+interval '60 seconds'
);
create table public.chat_ai_tokens(
 hash text primary key, agent_id uuid not null references public.chat_agents on delete cascade,
 client_id text not null references public.chat_ai_clients, kind text not null check(kind in ('access','refresh')),
 family uuid not null, expires_at timestamptz not null, revoked_at timestamptz
);
create index chat_ai_families on public.chat_ai_tokens(family);
create index chat_ai_agent_tokens on public.chat_ai_tokens(agent_id);
create table public.chat_ai_calls(
 agent_id uuid not null references public.chat_agents on delete cascade,
 tool text not null, called_at timestamptz not null default now(), messages integer not null
);
create index chat_ai_usage on public.chat_ai_calls(agent_id,called_at);
create index chat_ai_retention on public.chat_ai_calls(called_at);
alter table public.chat_ai_clients enable row level security;
alter table public.chat_ai_codes enable row level security;
alter table public.chat_ai_tokens enable row level security;
alter table public.chat_ai_calls enable row level security;
revoke all on public.chat_ai_clients,public.chat_ai_codes,public.chat_ai_tokens,public.chat_ai_calls from public,anon,authenticated;
grant select,insert,update,delete on public.chat_ai_clients,public.chat_ai_codes,public.chat_ai_tokens,public.chat_ai_calls to service_role;

-- Keep credentials with the original identity, like chat_api_tokens.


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
   else null end;
  if decided is null then raise exception 'merge_unclassified_account_column: %.%',r.t,r.col; end if;
  table_name:=r.t; column_name:=r.col; action:=decided; return next;
 end loop;
end $$;
create or replace function public.chat_agent_stamp_message() returns trigger
language plpgsql security invoker set search_path='' as $$
declare v text:=nullif(current_setting('chat.agent_id',true),''); ag public.chat_agents;
begin
 if v is null then
  if new.agent_id is not null then raise exception 'agent_send_required'; end if;
  return new;
 end if;
 select a.* into ag from public.chat_agents a join public.longboard_chat_members m on m.user_id=a.owner_id
  where a.id=v::uuid and a.kind='developer' and a.deleted_at is null and m.id=new.member_id and new.bot_slug is null;
 if not found then new.agent_id:=null; return new; end if;
 new.agent_id:=ag.id;
 new.author_label:=ag.name;
 return new;
end $$;

create or replace function public.chat_agent_effective(p_agent uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
 with r as (
  select array(select x from unnest(c.read_rooms) x where x=any(coalesce(a.read_rooms,c.read_rooms)) order by x) eff_read,
   c.post_rooms ceiling_post,coalesce(a.post_rooms,c.post_rooms) own_post,
   c.may_dm and a.may_dm eff_dm,c.may_react and a.may_react eff_react,c.may_thread and a.may_thread eff_thread,
   least(c.max_per_minute,coalesce(a.max_per_minute,c.max_per_minute)) eff_minute,
   least(c.max_per_day,coalesce(a.max_per_day,c.max_per_day)) eff_day,c.max_agent_turns eff_turns
  from public.chat_agents a cross join public.chat_agent_settings c
  where a.id=p_agent and a.kind='developer' and a.deleted_at is null and c.id)
 select jsonb_build_object(
  'readRooms',to_jsonb(r.eff_read),
  'postRooms',to_jsonb(array(select x from unnest(r.ceiling_post) x where x=any(r.own_post) and x=any(r.eff_read) order by x)),
  'dm',r.eff_dm,'react',r.eff_react,'thread',r.eff_thread,
  'perMinute',r.eff_minute,'perDay',r.eff_day,'maxTurns',r.eff_turns)
 from r;
$$;

create or replace function public.chat_agent_json(ag public.chat_agents) returns jsonb
language sql stable security invoker set search_path='' as $$
 select jsonb_build_object('id',ag.id,'name',ag.name,
  'readRooms',to_jsonb(ag.read_rooms),'postRooms',to_jsonb(ag.post_rooms),
  'dm',ag.may_dm,'react',ag.may_react,'thread',ag.may_thread,
  'perMinute',ag.max_per_minute,'perDay',ag.max_per_day,
  'paused',ag.owner_paused_at is not null,'adminPaused',ag.admin_paused_at is not null,
  'createdAt',ag.created_at,'effective',public.chat_agent_effective(ag.id)) where ag.kind='developer';
$$;

create or replace function public.chat_agent_list(actor uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
 select jsonb_build_object('access',public.chat_agent_owner_ok(actor),'limit',3,
  'admin',public.chat_agent_is_admin(actor),'ceiling',public.chat_agent_ceiling(),
  'agents',coalesce((select jsonb_agg(public.chat_agent_json(a)||jsonb_build_object('tokens',coalesce((
     select jsonb_agg(jsonb_build_object('id',t.id,'label',t.label,'hint',t.hint,'createdAt',t.created_at,'lastUsedAt',t.last_used_at) order by t.created_at desc)
     from public.chat_agent_tokens t where t.agent_id=a.id and t.revoked_at is null),'[]'::jsonb)) order by a.created_at)
   from public.chat_agents a where a.owner_id=actor and a.kind='developer' and a.deleted_at is null),'[]'::jsonb));
$$;

create or replace function public.chat_agent_name_free(p_name text,p_except uuid) returns boolean
language sql stable security invoker set search_path='' as $$
 select not exists(select 1 from public.chat_agents a where lower(a.name)=lower(p_name) and a.kind='developer' and a.deleted_at is null and a.id is distinct from p_except)
  and not exists(select 1 from public.longboard_chat_members m where lower(m.display_name)=lower(p_name));
$$;

create or replace function public.chat_agent_create(actor uuid,p_name text) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare made public.chat_agents; clean text:=btrim(coalesce(p_name,''));
begin
 if char_length(clean) not between 2 and 28 then return jsonb_build_object('status','invalid_name'); end if;
 if not public.chat_agent_owner_ok(actor) then return jsonb_build_object('status','no_access'); end if;
 perform 1 from public.chat_accounts where id=actor for update;
 if (select count(*) from public.chat_agents where kind='developer' and owner_id=actor and deleted_at is null)>=3 then
  return jsonb_build_object('status','limit');
 end if;
 if not public.chat_agent_name_free(clean,null) then return jsonb_build_object('status','name_taken'); end if;
 begin
  insert into public.chat_agents(owner_id,name) values(actor,clean) returning * into made;
 exception when unique_violation then return jsonb_build_object('status','name_taken');
 end;
 return jsonb_build_object('status','created','agent',public.chat_agent_json(made)||jsonb_build_object('tokens','[]'::jsonb));
end $$;

create or replace function public.chat_agent_update(actor uuid,p_agent uuid,p_patch jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare ag public.chat_agents; c public.chat_agent_settings; clean text; rooms text[]; n integer;
begin
 if p_patch is null or jsonb_typeof(p_patch)<>'object' then return jsonb_build_object('status','invalid'); end if;
 if not public.chat_agent_owner_ok(actor) then return jsonb_build_object('status','no_access'); end if;
 select * into ag from public.chat_agents where kind='developer' and id=p_agent and owner_id=actor and deleted_at is null for update;
 if not found then return jsonb_build_object('status','not_found'); end if;
 select * into c from public.chat_agent_settings where id;
 if p_patch ? 'name' then
  clean:=btrim(coalesce(p_patch->>'name',''));
  if char_length(clean) not between 2 and 28 then return jsonb_build_object('status','invalid_name'); end if;
  if not public.chat_agent_name_free(clean,ag.id) then return jsonb_build_object('status','name_taken'); end if;
  ag.name:=clean;
 end if;
 foreach clean in array array['readRooms','postRooms'] loop
  if p_patch ? clean then
   if jsonb_typeof(p_patch->clean)='null' then rooms:=null;
   elsif jsonb_typeof(p_patch->clean)<>'array' then return jsonb_build_object('status','invalid');
   else
    select coalesce(array_agg(distinct x order by x),'{}') into rooms from jsonb_array_elements_text(p_patch->clean) x;
    if not rooms <@ (case clean when 'readRooms' then c.read_rooms else c.post_rooms end) then
     return jsonb_build_object('status','outside_ceiling','field',clean);
    end if;
   end if;
   if clean='readRooms' then ag.read_rooms:=rooms; else ag.post_rooms:=rooms; end if;
  end if;
 end loop;
 foreach clean in array array['dm','react','thread','paused'] loop
  if p_patch ? clean then
   if jsonb_typeof(p_patch->clean)<>'boolean' then return jsonb_build_object('status','invalid'); end if;
   if clean<>'paused' and (p_patch->>clean)::boolean and not (case clean when 'dm' then c.may_dm when 'react' then c.may_react else c.may_thread end) then
    return jsonb_build_object('status','outside_ceiling','field',clean);
   end if;
   case clean
    when 'dm' then ag.may_dm:=(p_patch->>clean)::boolean;
    when 'react' then ag.may_react:=(p_patch->>clean)::boolean;
    when 'thread' then ag.may_thread:=(p_patch->>clean)::boolean;
    else ag.owner_paused_at:=case when (p_patch->>clean)::boolean then coalesce(ag.owner_paused_at,now()) end;
   end case;
  end if;
 end loop;
 foreach clean in array array['perMinute','perDay'] loop
  if p_patch ? clean then
   if jsonb_typeof(p_patch->clean)='null' then n:=null;
   elsif jsonb_typeof(p_patch->clean)<>'number' or (p_patch->>clean)!~'^[0-9]{1,5}$' then return jsonb_build_object('status','invalid');
   else
    n:=(p_patch->>clean)::integer;
    if n<1 then return jsonb_build_object('status','invalid'); end if;
    if n>(case clean when 'perMinute' then c.max_per_minute else c.max_per_day end) then
     return jsonb_build_object('status','outside_ceiling','field',clean);
    end if;
   end if;
   if clean='perMinute' then ag.max_per_minute:=n; else ag.max_per_day:=n; end if;
  end if;
 end loop;
 begin
  update public.chat_agents set name=ag.name,read_rooms=ag.read_rooms,post_rooms=ag.post_rooms,may_dm=ag.may_dm,
   may_react=ag.may_react,may_thread=ag.may_thread,max_per_minute=ag.max_per_minute,max_per_day=ag.max_per_day,
   owner_paused_at=ag.owner_paused_at,updated_at=now()
  where id=ag.id returning * into ag;
 exception when unique_violation then return jsonb_build_object('status','name_taken');
 end;
 return jsonb_build_object('status','updated','agent',public.chat_agent_json(ag));
end $$;

create or replace function public.chat_agent_delete(actor uuid,p_agent uuid) returns boolean
language plpgsql security invoker set search_path='' as $$
declare changed integer;
begin
 update public.chat_agents set deleted_at=now(),updated_at=now() where kind='developer' and id=p_agent and owner_id=actor and deleted_at is null;
 get diagnostics changed=row_count;
 if changed=1 then update public.chat_agent_tokens set revoked_at=now() where agent_id=p_agent and revoked_at is null; end if;
 return changed=1;
end $$;

create or replace function public.chat_agent_token_create(actor uuid,p_agent uuid,p_label text,p_hash text,p_hint text) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare made public.chat_agent_tokens;
begin
 if p_label is null or char_length(btrim(p_label)) not between 1 and 60 then raise exception 'invalid_label'; end if;
 if not public.chat_agent_owner_ok(actor) then return jsonb_build_object('status','no_access'); end if;
 perform 1 from public.chat_agents where kind='developer' and id=p_agent and owner_id=actor and deleted_at is null for update;
 if not found then return jsonb_build_object('status','not_found'); end if;
 if (select count(*) from public.chat_agent_tokens where agent_id=p_agent and revoked_at is null)>=3 then
  return jsonb_build_object('status','limit');
 end if;
 insert into public.chat_agent_tokens(agent_id,label,token_hash,hint) values(p_agent,btrim(p_label),p_hash,p_hint) returning * into made;
 return jsonb_build_object('status','created','token',jsonb_build_object('id',made.id,'label',made.label,'hint',made.hint,'createdAt',made.created_at,'lastUsedAt',null));
end $$;

create or replace function public.chat_agent_token_revoke(actor uuid,p_token uuid) returns boolean
language plpgsql security invoker set search_path='' as $$
declare changed integer;
begin
 update public.chat_agent_tokens t set revoked_at=now() from public.chat_agents a
  where t.id=p_token and t.revoked_at is null and a.id=t.agent_id and a.kind='developer' and a.owner_id=actor;
 get diagnostics changed=row_count;return changed=1;
end $$;

create or replace function public.chat_agent_admin_list(actor uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
 select case when not public.chat_agent_is_admin(actor) then jsonb_build_object('status','forbidden') else
  jsonb_build_object('status','ok','ceiling',public.chat_agent_ceiling(),
   'agents',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'name',a.name,'owner',coalesce(m.display_name,''),
     'paused',a.owner_paused_at is not null,'adminPaused',a.admin_paused_at is not null,'createdAt',a.created_at,
     'lastPostAt',(select max(x.created_at) from public.longboard_chat_messages x where x.agent_id=a.id)) order by a.created_at)
    from public.chat_agents a left join public.longboard_chat_members m on m.user_id=a.owner_id where a.kind='developer' and a.deleted_at is null),'[]'::jsonb)) end;
$$;

create or replace function public.chat_agent_request_context(p_token_hash text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare t public.chat_agent_tokens; ag public.chat_agents; profile public.profiles;
begin
 select k.* into t from public.chat_agent_tokens k where k.token_hash=p_token_hash and k.revoked_at is null;
 if not found then return jsonb_build_object('mode','unauthenticated'); end if;
 select * into ag from public.chat_agents where kind='developer' and id=t.agent_id and deleted_at is null;
 if not found or not public.chat_agent_owner_ok(ag.owner_id) then return jsonb_build_object('mode','unauthenticated'); end if;
 if not exists(select 1 from auth.users u where u.id=ag.owner_id and u.deleted_at is null and (u.banned_until is null or u.banned_until<=now()))
 then return jsonb_build_object('mode','unauthenticated'); end if;
 select * into profile from public.profiles where id=ag.owner_id;
 if not found then return jsonb_build_object('mode','unauthenticated'); end if;
 if ag.admin_paused_at is not null or ag.owner_paused_at is not null then
  return jsonb_build_object('mode','agent_paused','agent',jsonb_build_object('id',ag.id,'name',ag.name,
   'pausedBy',case when ag.admin_paused_at is not null then 'admin' else 'owner' end));
 end if;
 update public.chat_agent_tokens set last_used_at=now() where id=t.id and (last_used_at is null or last_used_at<now()-interval '1 minute');
 return jsonb_build_object('mode','ok',
  'user',jsonb_build_object('id',profile.id,'email',profile.email,'role','user'),
  'boardroom',exists(select 1 from public.user_tags where user_id=profile.id and tag in ('boardroom-cohort-1','boardroom-cohort-2')),
  'shortscout',public.begin_chat_shortscout_renewal(profile.id,null),
  'member',to_jsonb(public.member_account_entitlements(profile.id)),
  'agent',public.chat_agent_effective(ag.id)||jsonb_build_object('id',ag.id,'name',ag.name,'ownerId',ag.owner_id));
end $$;

create or replace function public.send_chat_agent_message(p_agent uuid,p_room text,p_body text,p_reply uuid,p_files uuid[],p_client uuid) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
 ag public.chat_agents; eff jsonb; owner_member public.longboard_chat_members;
 minute_count integer; day_count integer; top uuid; recent integer; agent_posts integer; others boolean;
 named_agent boolean; result jsonb;
begin
 if p_client is null then raise exception 'client_id_required'; end if;
 select * into ag from public.chat_agents where kind='developer' and id=p_agent and deleted_at is null;
 if not found then return jsonb_build_object('status','agent_unavailable'); end if;
 if ag.owner_paused_at is not null or ag.admin_paused_at is not null then return jsonb_build_object('status','agent_paused'); end if;
 eff:=public.chat_agent_effective(p_agent);
 if not coalesce((eff->'postRooms') ? p_room,false) then return jsonb_build_object('status','room_not_allowed'); end if;
 if p_reply is not null and not (eff->>'thread')::boolean then return jsonb_build_object('status','threads_not_allowed'); end if;
 if coalesce(cardinality(p_files),0)>0 then return jsonb_build_object('status','files_not_allowed'); end if;
 select * into owner_member from public.longboard_chat_members where user_id=ag.owner_id;
 if not found then return jsonb_build_object('status','member_required'); end if;
 -- A retry of a send already made goes straight to the normal duplicate rule.
 if not exists(select 1 from public.longboard_chat_messages where member_id=owner_member.id and client_id=p_client) then
  perform pg_advisory_xact_lock(hashtextextended('chat_agent_send:'||p_agent::text,0));
  select count(*) filter (where created_at>=clock_timestamp()-interval '1 minute'),count(*)
   into minute_count,day_count from public.longboard_chat_messages
   where agent_id=p_agent and created_at>=clock_timestamp()-interval '1 day';
  if minute_count>=(eff->>'perMinute')::integer then return jsonb_build_object('status','agent_rate_limited','reason','minute','limit',(eff->>'perMinute')::integer); end if;
  if day_count>=(eff->>'perDay')::integer then return jsonb_build_object('status','agent_rate_limited','reason','day','limit',(eff->>'perDay')::integer); end if;
  -- Back-and-forth limit (see the header).
  if p_reply is not null then
   select coalesce(m.reply_to_id,m.id) into top from public.longboard_chat_messages m where m.id=p_reply and m.room_slug=p_room;
  end if;
  named_agent:=(p_reply is not null and exists(select 1 from public.longboard_chat_messages m
     where m.id=p_reply and m.agent_id is not null and m.agent_id<>p_agent))
   or exists(select 1 from public.chat_agents o where o.kind='developer' and o.deleted_at is null and o.id<>p_agent
     and strpos(lower(p_body),'@'||lower(o.name))>0);
  select count(*),count(*) filter (where r.agent_id is not null),coalesce(bool_or(r.agent_id is not null and r.agent_id<>p_agent),false)
   into recent,agent_posts,others
   from (select m.agent_id from public.longboard_chat_messages m
    where m.room_slug=p_room and not m.removed and m.bot_slug is null
     and (case when top is null then m.reply_to_id is null else (m.id=top or m.reply_to_id=top) end)
    order by m.created_at desc limit (eff->>'maxTurns')::integer) r;
  if recent=(eff->>'maxTurns')::integer and agent_posts=recent and (named_agent or others) then
   return jsonb_build_object('status','agent_turn_limit','limit',recent);
  end if;
 end if;
 perform set_config('chat.agent_id',p_agent::text,true);
 result:=public.send_chat_room_message(ag.owner_id,p_room,p_body,p_reply,p_files,p_client);
 perform set_config('chat.agent_id','',true);
 if result->>'status' in ('sent','duplicate') then
  if (result->'message'->>'agent_id') is distinct from p_agent::text then return jsonb_build_object('status','send_conflict'); end if;
  result:=jsonb_set(result,'{message}',(result->'message')||jsonb_build_object('author_label',ag.name,'memberships','[]'::jsonb,
   'agent',jsonb_build_object('id',ag.id,'name',ag.name,'owner',owner_member.display_name)));
 end if;
 return result;
end $$;

create or replace function public.chat_agent_mention_scan(p_body text) returns uuid[]
language plpgsql stable security invoker set search_path='' as $$
declare at_pos integer; scan_from integer:=1; relative_pos integer; best record; hits uuid[]:='{}';
begin
 if p_body is null or strpos(p_body,'@')=0 then return hits; end if;
 loop
  relative_pos:=strpos(substr(p_body,scan_from),'@'); exit when relative_pos=0;
  at_pos:=scan_from+relative_pos-1; scan_from:=at_pos+1;
  if at_pos>1 and substr(p_body,at_pos-1,1) ~ '[[:alnum:]_@]' then continue; end if;
  best:=null;
  select a.id,length(a.name) len into best from public.chat_agents a
   where a.kind='developer' and a.deleted_at is null
    and lower(substr(p_body,at_pos+1,length(a.name)))=lower(a.name)
    and substr(p_body,at_pos+1+length(a.name),1) !~ '[[:alnum:]_]'
   order by length(a.name) desc,a.id limit 1;
  if best.id is null then continue; end if;
  -- A longer member name at the same "@" is that member's tag.
  if exists(select 1 from public.longboard_chat_members m
    where length(m.display_name)>best.len
     and lower(substr(p_body,at_pos+1,length(m.display_name)))=lower(m.display_name)
     and substr(p_body,at_pos+1+length(m.display_name),1) !~ '[[:alnum:]_]') then continue; end if;
  if not best.id=any(hits) then hits:=hits||best.id; end if;
 end loop;
 return hits;
end $$;

-- Share the existing rule. Suppress only the admin override for personal reads.
create function public.chat_personal_ai_account_rooms(p_account uuid, p_rooms text[], p_plain boolean)
 RETURNS text[]
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
 SET plan_cache_mode TO 'force_generic_plan'
AS $function$
begin
 -- The rooms of p_rooms that chat_account_has_room(p_account, room) allows, in order. The same rule
 -- as chat_account_has_room; each fact is read once, and only if a room needs it.
 return (
 with tier as materialized (select public.chat_shortscout_identity(p_account)->>'membership_level' value),
 bot as materialized (select b.allowed_rooms from public.chat_bot_accounts b where b.account_id=p_account),
 admin as materialized (select exists(select 1 from public.chat_accounts a join public.profiles p on p.id=a.longboard_user_id where a.id=p_account and not p_plain and p.role='admin') yes),
 cohort as materialized (select exists(
  select 1 from public.chat_accounts a join public.profiles p on p.id=a.longboard_user_id join public.user_tags t on t.user_id=p.id
  where a.id=p_account and t.tag in ('boardroom-cohort-1','boardroom-cohort-2')) yes),
 profile as materialized (select exists(select 1 from public.profiles where id=p_account) yes),
 -- #580: the SS Mastermind rule (public.chat_account_has_ss_mastermind), read once.
 ss_mastermind as materialized (select public.chat_account_has_ss_mastermind(p_account) yes),
 -- #541: the Rockwell rule (public.chat_account_has_rockwell), read once and only if a Rockwell or Options room is asked for.
 rockwell as materialized (select public.chat_account_has_rockwell(p_account) yes),
 -- #550: the IC Short Sellers rule (public.chat_account_has_ic), read once.
 ic as materialized (select public.chat_account_has_ic(p_account) yes),
 -- #549: the Public Webinar rule (public.chat_account_has_public_webinar), read once.
 public_webinar as materialized (select public.chat_account_has_public_webinar(p_account) yes)
 select coalesce(array(select u.room from unnest(p_rooms) with ordinality u(room,ord) where case
  when u.room not in ('main','social','shortscout','lb-announcements','lb-recordings','ss-announcements','ss-recordings','gainers','whats-new','developers','lb-review','club','runner-watch','admins','ai-insights','webinars','club-recordings','rockwell','rockwell-announcements','public-webinar','ic-chat','ic-webinar','ic-announcements','short-selling-news','options-alerts','mgmt') or u.room is null then false
  -- #332: only admins, and never a bot, whatever its list says. Checked before every other rule.
  when u.room='admins' then not exists(select 1 from bot) and (select yes from admin)
  -- #330: a bot account has only its listed rooms. Checked before the admin rule, so nothing overrides it.
  when exists(select 1 from bot) then exists(select 1 from bot where u.room=any(bot.allowed_rooms))
  -- Mgmt chat: the private mgmt-team room. Only an active 'mgmt-team' entitlement; checked before
  -- the admin rule, so being an admin is not enough (a bot was answered by the rule above).
  when u.room='mgmt' then public.member_account_has_entitlement(p_account,'mgmt-team')
  when (select yes from admin) then true
  when u.room in ('main','lb-announcements','lb-recordings') then (select yes from cohort)
  when u.room in ('social','gainers','whats-new','developers','lb-review','club','runner-watch','webinars','club-recordings') then (select yes from profile)
   or exists(select 1 from tier where value in ('monthly','annual','lifetime','mastermind'))
   or (select yes from ss_mastermind)
   -- #384: Booker Stock Club members; #597: IC Short Sellers ('ic') also get Gainers. Read only when the rules above said no.
   or (u.room='gainers' and (public.member_account_has_entitlement(p_account,'gainers') or public.member_account_has_entitlement(p_account,'ic')))
   -- #386: the club-room entitlement, or the Gainers rule (also the 'gainers' entitlement).
   -- #537: Webinars and the club's recordings room have exactly the club's rule.
   or (u.room in ('club','webinars','club-recordings') and (public.member_account_has_entitlement(p_account,'club-room') or public.member_account_has_entitlement(p_account,'gainers')))
  -- #541: the two Rockwell rooms; #567: The Options Guy Alerts reuses the exact Rockwell rule.
  when u.room in ('rockwell','rockwell-announcements','options-alerts') then (select yes from rockwell)
  -- #550: the three IC Short Sellers rooms kept to IC + SS Mastermind.
  when u.room in ('ic-chat','ic-announcements','short-selling-news') then (select yes from ic)
  -- IC Short Sellers Webinar: IC + SS Mastermind + every Longboard member (including Boardroom).
  when u.room='ic-webinar' then (select yes from ic) or (select yes from profile)
  -- #549: Public Webinar.
  when u.room='public-webinar' then (select yes from public_webinar)
  when u.room in ('shortscout','ss-announcements','ss-recordings','ai-insights') then exists(select 1 from tier where value='mastermind') or (select yes from ss_mastermind)
  else false end
  order by u.ord),'{}'::text[])
 );
end
$function$
;


create or replace function public.chat_account_rooms(p_account uuid,p_rooms text[]) returns text[]
language sql stable security invoker set search_path='' as $$
 select public.chat_personal_ai_account_rooms(p_account,p_rooms,false);
$$;

create function public.chat_account_can_bring_ai(p_account uuid) returns boolean
language sql stable security invoker set search_path='' as $$
 select not exists(select from public.chat_bot_accounts where account_id=p_account)
 and (exists(select from public.profiles where id=p_account)
  or coalesce(public.chat_shortscout_identity(p_account)->>'membership_level','') in ('monthly','annual','lifetime','mastermind')
  or public.chat_account_has_ss_mastermind(p_account)
  or public.member_account_has_entitlement(p_account,'ic')
  or public.member_account_has_entitlement(p_account,'bsc-inner-circle'));
$$;

-- Like chat_agent_request_context, check auth.users without exposing the login.
-- An optional credential identifies an existing connection. New consent needs works.
create function public.chat_ai_state(actor uuid, admins boolean, aid uuid, credential text) returns text
language plpgsql stable security definer set search_path='' as $$
declare ag public.chat_agents;
begin
 if aid is not null then
  select * into ag from public.chat_agents where id=aid and owner_id=actor and kind='personal' and deleted_at is null;
  if not found then return 'ended'; end if;
 end if;
 if credential is not null and not exists(select from public.chat_ai_tokens
   where hash=credential and agent_id=aid and revoked_at is null and expires_at>clock_timestamp())
 then return 'ended'; end if;
 if (admins and not public.chat_agent_is_admin(actor))
  or exists(select from public.chat_bot_accounts where account_id=actor)
  or not exists(select from public.longboard_chat_members where user_id=actor and merged_into is null)
  or not exists(select from public.chat_accounts a where a.id=actor and (a.longboard_user_id is null or exists(
   select from auth.users u where u.id=a.longboard_user_id and u.deleted_at is null and (u.banned_until is null or u.banned_until<=now()))))
 then return 'ended'; end if;
 if public.chat_account_can_bring_ai(actor) is not true
 then return 'lapsed'; end if;
 if ag.admin_paused_at is not null then return 'admin_paused'; end if;
 if ag.owner_paused_at is not null then return 'owner_paused'; end if;
 return 'works';
end $$;

create function public.chat_ai_allowed(actor uuid, admins boolean) returns boolean
language sql stable security invoker set search_path='' as $$
 select public.chat_ai_state(actor,admins,null,null)='works';
$$;

create function public.chat_ai_rooms(actor uuid,disabled text[]) returns text[]
language sql stable security invoker set search_path='' as $$
 select public.chat_personal_ai_account_rooms(actor,array(select room_slug from public.longboard_chat_room_state
  where room_slug not in ('admins','mgmt') and not room_slug=any(disabled) order by room_slug),true);
$$;

create function public.chat_ai_settings(actor uuid, admins boolean, session_longboard boolean, session_eligible boolean, patch jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare ag public.chat_agents; rooms text[]; consent jsonb:=patch->'consent';
 state text; app_name text; lapsed boolean; reduced boolean; stopping boolean:=patch in ('{"paused":true}'::jsonb,'{"disconnect":true}'::jsonb);
begin
 perform 1 from public.chat_accounts where id=actor for update;
 -- Never promote a limited sign-in to the account's full room set.
 reduced:=session_longboard is not true and exists(select from public.profiles where id=actor);
 if reduced and not stopping and patch<>'{"status":true}'::jsonb then
  return jsonb_build_object('reason','full_sign_in');
 end if;
 if not exists(select from public.longboard_chat_members where user_id=actor and merged_into is null)
 then return jsonb_build_object('reason','open_chat'); end if;
 select * into ag from public.chat_agents where owner_id=actor and kind='personal' and deleted_at is null for update;
 state:=public.chat_ai_state(actor,admins,ag.id,null);
 if state='ended' or (consent is not null and state<>'works') then return null; end if;
 -- A self-registered app picks its own name. Show where it connects from next to it.
 select coalesce(nullif(c.name,''),c.client_id)||case when c.kind='dcr' then ' ('||(
   select string_agg(distinct substring(uri from '^https?://([^/?]+)'),', ') from unnest(c.redirect_uris) uri)||')' else '' end into app_name
  from public.chat_ai_tokens t join public.chat_ai_clients c using(client_id)
  where t.agent_id=ag.id and t.revoked_at is null and t.expires_at>clock_timestamp() limit 1;
 lapsed:=state='lapsed' or (session_eligible is not true and not reduced);
 if lapsed and not stopping and (app_name is null or patch<>'{"status":true}'::jsonb) then return null; end if;
 rooms:=case when reduced or lapsed then '{}'::text[] else public.chat_ai_rooms(actor,'{}') end;
 if ag.id is null and (patch ? 'name' or consent is not null) then
  insert into public.chat_agents(owner_id,name,kind,may_react,may_thread)
   values(actor,coalesce(patch->>'name','My AI'),'personal',false,false) returning * into ag;
 end if;
 if patch ? 'disabledRooms' and exists(select from jsonb_array_elements_text(patch->'disabledRooms') r where not r=any(rooms))
 then return null; end if;
 if patch ?| array['paused','disabledRooms','name'] then
  if ag.id is null then return null; end if;
  update public.chat_agents set name=coalesce(patch->>'name',name),
   disabled_rooms=case when patch ? 'disabledRooms' then array(
    select unnest(disabled_rooms) except select unnest(rooms)
    union select jsonb_array_elements_text(patch->'disabledRooms')) else disabled_rooms end,
   owner_paused_at=case when not patch ? 'paused' then owner_paused_at when (patch->>'paused')::boolean then now() end,
   updated_at=now() where id=ag.id returning * into ag;
 end if;
 if patch ? 'disconnect' then
  app_name:=null;
  delete from public.chat_ai_codes where agent_id=ag.id;
  update public.chat_ai_tokens set revoked_at=now() where agent_id=ag.id and revoked_at is null;
 end if;
 if consent is not null then
  insert into public.chat_ai_codes(hash,client_id,account_id,agent_id,redirect_uri,challenge,resource)
   select consent->>'hash',client_id,actor,ag.id,consent->>'redirect_uri',consent->>'code_challenge',consent->>'resource'
   from public.chat_ai_clients where client_id=consent->>'client_id' and exists(
    select from unnest(redirect_uris) uri where uri=consent->>'redirect_uri'
     or (uri ~ '^http://(localhost|127\.0\.0\.1|\[::1\])(:[0-9]{1,5})?([/?]|$)'
      and consent->>'redirect_uri' ~ '^http://(localhost|127\.0\.0\.1|\[::1\])(:[0-9]{1,5})?([/?]|$)'
      and regexp_replace(uri,'^(http://[^/?:]+|http://\[::1\]):[0-9]+','\1')
       =regexp_replace(consent->>'redirect_uri','^(http://[^/?:]+|http://\[::1\]):[0-9]+','\1')));
  if not found then return null; end if;
 end if;
 return jsonb_build_object('name',ag.name,'owner',(select display_name from public.longboard_chat_members where user_id=actor and merged_into is null),
  'rooms',rooms,'disabledRooms',array(select r from unnest(rooms) r where r=any(ag.disabled_rooms)),
  'paused',ag.owner_paused_at is not null,'adminPaused',ag.admin_paused_at is not null,
  'connected',app_name is not null,'connectedApp',app_name,'lapsed',lapsed,
  'lastSeen',(select max(called_at) from public.chat_ai_calls where agent_id=ag.id));
end $$;

create function public.chat_ai_prune() returns void language plpgsql security invoker set search_path='' as $$
begin
 delete from public.chat_ai_calls where called_at<now()-interval '30 days';
 delete from public.chat_ai_codes where expires_at<=now();
 delete from public.chat_ai_clients where last_used_at is null and created_at<now()-interval '7 days'
  and not exists(select from public.chat_ai_codes c where c.client_id=chat_ai_clients.client_id);
 -- Retain rotated hashes while their family is live.
 delete from public.chat_ai_tokens t where t.expires_at<=now() and not exists(
  select from public.chat_ai_tokens k where k.family=t.family and k.expires_at>now() and k.revoked_at is null);
end $$;

create function public.chat_ai_register(cid text, label text, uris text[], addr text) returns boolean
language plpgsql security invoker set search_path='' as $$
begin
 perform pg_advisory_xact_lock(hashtextextended('ai-register:'||addr,0));
 if not exists(select from public.chat_ai_clients where client_id=cid)
  and (select count(*) from public.chat_ai_clients where address_hash=addr and created_at>now()-interval '1 hour')>=200 then return false; end if;
 insert into public.chat_ai_clients(client_id,kind,name,redirect_uris,address_hash)
 values(cid,case when cid like 'https://%' then 'cimd' else 'dcr' end,label,uris,addr)
 on conflict(client_id) do update set name=excluded.name,redirect_uris=excluded.redirect_uris where chat_ai_clients.kind='cimd';
 return found;
end $$;

-- Lock the agent before consuming any grant. Disconnect, rotation and reads serialize here.
create function public.chat_ai_exchange(admins boolean,cid text,resource_uri text,grant_hash text,
 redirect_to text,proof text,access_hash text,refresh_hash text) returns boolean
language plpgsql security invoker set search_path='' as $$
declare state text; aid uuid; ag public.chat_agents; t public.chat_ai_tokens; c public.chat_ai_codes; fam uuid:=gen_random_uuid();
begin
 if redirect_to is null then
  if resource_uri is distinct from 'https://chat.robbooker.com/api/ai/mcp' then return false; end if;
  select agent_id into aid from public.chat_ai_tokens where hash=grant_hash and client_id=cid and kind='refresh';
 else
  select agent_id into aid from public.chat_ai_codes where hash=grant_hash and client_id=cid;
 end if;
 select * into ag from public.chat_agents where id=aid and kind='personal' and deleted_at is null for update;
 if not found then return false; end if;
 if redirect_to is null then
  select * into t from public.chat_ai_tokens where hash=grant_hash and agent_id=aid and client_id=cid and kind='refresh';
  if not found then return false; end if;
  fam:=t.family;
  if t.revoked_at is not null then
   update public.chat_ai_tokens set revoked_at=now() where family=fam and revoked_at is null;
   return false;
  end if;

 else
  -- Consume first. Returning false commits the deletion even on a failed proof.
  delete from public.chat_ai_codes where hash=grant_hash and client_id=cid returning * into c;
  if not found or c.agent_id<>ag.id or c.account_id<>ag.owner_id or c.expires_at<=clock_timestamp()
   or c.challenge is distinct from proof or c.redirect_uri is distinct from redirect_to
   or c.resource is distinct from resource_uri then return false; end if;
 end if;
 state:=public.chat_ai_state(ag.owner_id,admins,aid,case when redirect_to is null then grant_hash end);
 if state='ended' then return false; end if;
 if redirect_to is null then
  update public.chat_ai_tokens set revoked_at=now() where hash=grant_hash;
 else
  if state<>'works' then return false; end if;
  update public.chat_ai_tokens set revoked_at=now() where agent_id=aid and revoked_at is null;
  delete from public.chat_ai_codes where agent_id=aid;
 end if;
 update public.chat_ai_clients set last_used_at=now() where client_id=cid;
 insert into public.chat_ai_tokens(hash,agent_id,client_id,kind,family,expires_at) values
 (access_hash,aid,cid,'access',fam,now()+interval '1 hour'),(refresh_hash,aid,cid,'refresh',fam,now()+interval '60 days');
 return true;
end $$;

create function public.chat_ai_call(bearer_hash text,admins boolean,tool_name text,args jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
 state text; ag public.chat_agents; rooms text[]; me record;
 minute_calls int; day_calls int; total int; cap int:=least(coalesce((args->>'limit')::int,100),200);
 catching boolean:=tool_name='catch_up'; research boolean:=tool_name='research_ticker';
 after_seq bigint:=0; through_seq bigint:=9223372036854775807; advance boolean;
 cur jsonb:=args->'cursor'; start_at timestamptz; stop_at timestamptz:=now()-interval '2 seconds';
 item record; post jsonb; posts jsonb:='[]'; result jsonb:='{}'; more boolean:=false;
 base constant text:='https://chat.robbooker.com/chat?room=';
 ticker text:=upper(btrim(args->>'ticker')); used_chars int:=0;
 word_ticker boolean:=length(ticker)=1 or ticker in
  ('ALL','AN','ANY','ARE','AT','BE','BIG','CAN','CAR','DAY','FOR','FUN','GO','GOOD','HAS','HE','IT','LOVE',
   'LOW','MAN','NEW','NEXT','NOW','ON','ONE','OPEN','OR','OUT','PLAY','REAL','RUN','SEE','SO','TELL','TRUE','TWO','UP','VERY','WELL','YOU');
begin
 select a.* into ag from public.chat_agents a join public.chat_ai_tokens t on t.agent_id=a.id
 where t.hash=bearer_hash and t.kind='access' and a.kind='personal' and a.deleted_at is null
 for update of a;
 if not found then return null; end if;
 state:=public.chat_ai_state(ag.owner_id,admins,ag.id,bearer_hash);
 if state='ended' then return null; end if;
 if tool_name is null then return '{}'::jsonb; end if;
 if state<>'works' then
  return jsonb_build_object('error',case state
   when 'owner_paused' then 'You paused this AI in the Booker App. Resume it there.'
   when 'admin_paused' then 'This AI is paused. Please ask in the app.'
   else 'Your access is not active right now. Please open the Booker App.' end);
 end if;
 if tool_name not in ('whoami','catch_up','read_room','read_thread','research_ticker','search_rooms','my_mentions') then return null; end if;
 select count(*) filter(where called_at>=now()-interval '1 minute'),count(*),coalesce(sum(messages),0)
 into minute_calls,day_calls,total from public.chat_ai_calls where agent_id=ag.id and called_at>=now()-interval '1 day';
 if minute_calls>=60 then return '{"error":"Please wait a minute before asking again."}'; end if;
 if day_calls>=2000 or total>=10000 then return '{"error":"You reached the daily limit. Please try again later."}'; end if;
 cap:=least(case when research then 120 else cap end,10000-total);
 rooms:=public.chat_ai_rooms(ag.owner_id,ag.disabled_rooms);
 select id,display_name into me from public.longboard_chat_members
  where user_id=ag.owner_id and merged_into is null for share;
 if not found then return null; end if;
 if tool_name='whoami' then
  result:=jsonb_build_object('name',ag.name,'owner',me.display_name,'rooms',rooms,'can','Read rooms, catch up, search and research stocks. Read only.');
 else
  if args ? 'rooms' then rooms:=array(select r from unnest(rooms) r where args->'rooms' ? r); end if;
  if tool_name='read_room' then rooms:=array(select r from unnest(rooms) r where r=args->>'room'); end if;
  if catching then
   -- While a linked ShortScout copy is late its rooms are missing, so the marker waits for the renewal.
   advance:=not args ?| array['since','rooms'] and (cur is null or cur->'advance'='true'::jsonb)
    and not exists(select from public.chat_shortscout_authorization a
     where a.subject=(public.chat_shortscout_binding(ag.owner_id)->>'subject')::uuid
      and a.decision='allow' and a.valid_until<=now() and a.valid_until>now()-interval '7 days');
   if cur is not null then
    rooms:=array(select r from unnest(rooms) r where cur->'rooms' ? r);
    start_at:=(cur->>'since')::timestamptz;
    after_seq:=(cur->>'afterSeq')::bigint;
    stop_at:=least(stop_at,(cur->>'until')::timestamptz);
   elsif args ? 'since' or ag.caught_up_seq is null then
    start_at:=coalesce((args->>'since')::timestamptz,now()-interval '1 day');
   else
    after_seq:=ag.caught_up_seq;
   end if;
   -- Track all rooms even when none are enabled. One backward index probe per room. Freeze the range across pages.
   select least(coalesce(max(last_post.unread_seq),0),(cur->>'throughSeq')::bigint) into through_seq
   from public.longboard_chat_room_state r cross join lateral (
    select m.unread_seq from public.longboard_chat_messages m
     where m.room_slug=r.room_slug and m.created_at<=stop_at order by m.unread_seq desc limit 1
   ) last_post;
   -- An older alert can arrive behind a post still inside the settling window.
   -- Stop before the gap so the next ordinary pass sees both exactly once.
   if advance then
    select least(through_seq,min(m.unread_seq)-1) into through_seq
     from public.longboard_chat_messages m
      where m.created_at>stop_at and m.unread_seq>after_seq and m.unread_seq<=through_seq;
   end if;
  elsif tool_name='search_rooms' then stop_at:=now(); start_at:=now()-make_interval(days=>coalesce((args->>'days')::int,30));
  else start_at:=(args->>'since')::timestamptz; stop_at:=now(); end if;

  -- Only room rows. Even thread targets and reply references go through this projection.
  for item in
   with visible as not materialized (
    select m.id,m.room_slug room,m.created_at,m.unread_seq,m.reply_to_id,coalesce(m.answered_id,m.reply_to_id) parent,
     m.member_id,m.agent_id,m.bot_slug, m.search_document,
     case when m.agent_id is not null then m.author_label else coalesce(mem.display_name,
      case when m.bot_slug is not null then m.author_label else 'Member' end) end author,
     m.bot_slug not in ('ai-insights','whats-new','longboard','buddy','options') or bot.account_id is not null as feed,
     case when m.bot_slug='gainers' then substring(m.body from '^🚨 ([A-Z][A-Z. ]{0,11}) \(\+')
      when m.bot_slug='club' then substring(m.body from '^(?:Today''s pick|#1 stock of the day): ([A-Z][A-Z.]{0,11})\M')
      when m.bot_slug='runner-watch' then substring(m.body from 'More about ([A-Z][A-Z.]{0,11}) here')
      when bot.account_id is not null then substring(m.body from '\$([A-Z][A-Z.]{0,11})\M') end symbol,
     m.body
    from public.longboard_chat_messages m
    left join public.longboard_chat_members mem on mem.id=m.member_id
    left join public.chat_bot_accounts bot on bot.account_id=mem.user_id
    where m.room_slug=any(rooms) and not m.removed and m.deleted_at is null
     and not exists(select from public.chat_agent_mutes u where u.account_id=ag.owner_id and u.agent_id=m.agent_id)
     and not exists(select from public.longboard_chat_blocks b where
      (b.blocker_id=me.id and b.blocked_id=m.member_id) or (b.blocked_id=me.id and b.blocker_id=m.member_id))
   ), hits as not materialized (
    select v.*,p.id reply,
     case when catching then (case when v.room ~ '-(announcements|recordings)$' or v.room in ('whats-new','short-selling-news','options-alerts') then '0' else '1' end)||v.room else '' end bucket,
     case when research then case when v.bot_slug='gainers' then 'gainers' when v.bot_slug='ai-insights' then 'insights' else 'members' end end source
    from visible v left join visible p on p.id=v.parent and p.room=v.room
    where v.unread_seq>after_seq and v.unread_seq<=through_seq
     and (start_at is null or v.created_at>start_at) and v.created_at<=stop_at
     and case tool_name
      when 'read_thread' then exists(select from visible root where root.id=(args->>'message')::uuid
       and root.room=v.room and coalesce(root.reply_to_id,root.id)=coalesce(v.reply_to_id,v.id))
      when 'read_room' then not args ? 'before' or v.created_at<(args->>'before')::timestamptz
      when 'my_mentions' then p.member_id=me.id or exists(select from public.chat_room_mentions n
       where n.account_id=ag.owner_id and n.message_id=v.id and n.category in ('mention','reply'))
      when 'catch_up' then true
      else (not research or (v.bot_slug is null and v.agent_id is null and v.feed is not true)
        or v.bot_slug='gainers' or (v.bot_slug='ai-insights' and v.room='ai-insights'))
       and case when v.feed then v.symbol=coalesce(ticker,upper(args->>'words'))
        when word_ticker then v.body ~ ('\m'||ticker||'\M') or v.body ~* ('\$'||ticker||'\M')
        when ticker is not null then v.body ~* ('\m'||replace(ticker,'.','\.')||'\M')
        else v.search_document @@ websearch_to_tsquery('simple',args->>'words') end
     end
   ), ranked as (
    select h.*,row_number() over(partition by source order by created_at desc,id desc) rn
    from hits h where research
   ), page as (
    select h.*,null::bigint rn from hits h where not research and
     (cur is null or (bucket,created_at,id)>(cur->>'bucket',(cur->>'time')::timestamptz,(cur->>'id')::uuid))
    union all select * from ranked where rn<=40
   )
   select * from page
   order by bucket,case when catching or tool_name='read_thread' then created_at end asc,
    created_at desc,id limit cap+1
  loop
   post:=jsonb_strip_nulls(jsonb_build_object('id',item.id,'room',item.room,'author',item.author,'time',item.created_at,
    'text',case when not coalesce(item.feed,false) then item.body
     when item.symbol is null then 'Market alert'
     when item.bot_slug='gainers' then item.symbol||' was on the Gainers list'
     when item.bot_slug='club' then item.symbol||' was the club''s stock of the day'
     when item.bot_slug='runner-watch' then item.symbol||' was in Runner Watch'
     else item.symbol||' market alert' end,
    'source',item.source,'link',base||item.room||'#chat-message-'||item.id,
    'replyTo',base||item.room||'#chat-message-'||item.reply));
   used_chars:=used_chars+length(post::text)+2;
   if jsonb_array_length(posts)>=cap or used_chars>58000 then more:=true; exit; end if;
   posts:=posts||post;
   if catching then result:=jsonb_build_object('cursor',jsonb_strip_nulls(jsonb_build_object(
    'rooms',rooms,'advance',advance,'afterSeq',after_seq::text,'throughSeq',through_seq::text,
    'since',start_at,'until',stop_at,
    'bucket',item.bucket,'time',item.created_at,'id',item.id))); end if;
  end loop;
  if catching and not more then
   result:='{}';
   if advance then update public.chat_agents set caught_up_seq=greatest(caught_up_seq,through_seq) where id=ag.id; end if;
  end if;
  result:=result||jsonb_build_object('messages',posts,'more',more);
  if research then result:=result||jsonb_build_object('note','Get prices and filings from your own sources.'); end if;
 end if;
 insert into public.chat_ai_calls(agent_id,tool,messages) values(ag.id,tool_name,jsonb_array_length(posts));
 return result;
end $$;

do $$
begin
 if exists(select from pg_extension where extname='pg_cron') then
  perform cron.schedule('chat-ai-prune','15 4 * * *','select public.chat_ai_prune()');
 end if;
end $$;

revoke all on function public.chat_personal_ai_account_rooms(uuid,text[],boolean), public.chat_account_can_bring_ai(uuid), public.chat_ai_allowed(uuid,boolean), public.chat_ai_state(uuid,boolean,uuid,text),
 public.chat_ai_rooms(uuid,text[]), public.chat_ai_settings(uuid,boolean,boolean,boolean,jsonb), public.chat_ai_prune(),
 public.chat_ai_register(text,text,text[],text), public.chat_ai_exchange(boolean,text,text,text,text,text,text,text),
 public.chat_ai_call(text,boolean,text,jsonb) from public,anon,authenticated;
grant execute on function public.chat_personal_ai_account_rooms(uuid,text[],boolean), public.chat_account_can_bring_ai(uuid), public.chat_ai_allowed(uuid,boolean), public.chat_ai_state(uuid,boolean,uuid,text),
 public.chat_ai_rooms(uuid,text[]), public.chat_ai_settings(uuid,boolean,boolean,boolean,jsonb), public.chat_ai_prune(),
 public.chat_ai_register(text,text,text[],text), public.chat_ai_exchange(boolean,text,text,text,text,text,text,text),
 public.chat_ai_call(text,boolean,text,jsonb) to service_role;
commit;
