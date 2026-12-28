-- Either deploy order works. Explicit selection starts after both releases.
begin;
set local lock_timeout='5s';
do $$
declare r record;
begin
 for r in select * from (values
  ('public.chat_ai_exchange(boolean,text,text,text,text,text,text,text)','16ddb0e2381b977ca53a83bf46bcc7fd'),
  ('public.chat_ai_call(text,boolean,text,jsonb)','d54b5212e70a2cc8102243ea2e12dbb0'),
  ('public.chat_ai_call_before_replies(text,boolean,text,jsonb)','7fd51775bd505e817f32e063c71887b7'),
  ('public.chat_ai_connection_settings(uuid,boolean,boolean,boolean,jsonb)','cf4b2426754f2ec73f083ceae05a68ef'),
  ('public.chat_ai_private(uuid,boolean,boolean,boolean,jsonb)','789f6a00bf8c433ddca10adf73631cb3'),
  ('public.chat_ai_private_before_replies(uuid,boolean,boolean,boolean,jsonb)','6fb982522bb1fdf73ebc65f9e37b061c'),
  ('public.chat_ai_publish(uuid,uuid,text,boolean,uuid,boolean)','5187179ab047141b5bc7332b966ccf6b'),
  ('public.chat_ai_remaining(uuid,uuid,uuid)','b7b89e45bd947e605dab4333e4ab92f0'),
  ('public.chat_ai_room_call(text,boolean,text,jsonb)','6d308b4d7fb9393fdc62fb1200666195'),
  ('public.chat_ai_settings(uuid,boolean,boolean,boolean,jsonb)','ae44551fcfc35e62b15f6848d95aaea5'),
  ('public.chat_ai_settings_before_replies(uuid,boolean,boolean,boolean,jsonb)','b73fc18165bfdb7ee2620ff03fc24f62'),
  ('public.chat_ai_wake_claim(uuid,boolean,uuid)','d0d1ec7f56c05c917ec302c74206c731')
 ) v(fn,fingerprint) loop
  if md5(pg_get_functiondef(r.fn::regprocedure))<>r.fingerprint then
   raise exception 'unexpected definition for %',r.fn;
  end if;
 end loop;
end $$;

alter table public.chat_agents add column personal_picture text
 check(personal_picture in ('robot','🌙','🌵','🌊','🦉','🚀'));
-- Store only the host of a successfully exchanged authorization. A refresh,
-- refused grant or abandoned Allow page must not change the remembered host.
alter table public.chat_agents add column last_bot_host text;
alter table public.chat_ai_codes add column new_bot boolean not null default false;
-- The old schema recorded the client, not the callback. Infer it only when
-- the last client's registered addresses all have one host.
update public.chat_agents a set last_bot_host=(
 select case when count(distinct h)=1 then min(h) end
 from (select lower(substring(uri from '^https?://(\[[^]]+\]|[^:/?#]+)')) h
       from public.chat_ai_clients c cross join lateral unnest(c.redirect_uris) uri
       where c.client_id=(select client_id from public.chat_ai_tokens t where t.agent_id=a.id
        order by (t.revoked_at is null) desc,t.expires_at desc limit 1)) hosts
) where a.kind='personal' and a.deleted_at is null;
do $$
declare src text:=pg_get_functiondef('public.chat_ai_exchange(boolean,text,text,text,text,text,text,text)'::regprocedure);
begin
 execute replace(src,'  delete from public.chat_ai_codes where agent_id=aid;',
  $new$  update public.chat_agents set last_bot_host=lower(substring(redirect_to from '^https?://(\[[^]]+\]|[^:/?#]+)'))
   where id=aid;
  delete from public.chat_ai_codes where agent_id=aid;$new$);
end $$;
-- Invoker updates of indexed names need the immutable index expression.
grant execute on function public.chat_ai_name_key(text) to service_role;
drop index public.chat_one_personal;
create unique index chat_personal_names on public.chat_agents(owner_id,public.chat_ai_name_key(name))
 where kind='personal' and deleted_at is null;
create index chat_personal_history on public.chat_agents(owner_id,id) where kind='personal';

create function public.chat_ai_capacity() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 perform 1 from public.chat_accounts where id=new.owner_id for update;
 if (select count(*) from public.chat_agents where owner_id=new.owner_id and id<>new.id
     and kind='personal' and deleted_at is null)>=2 then
  raise exception 'two bots already' using errcode='P4504';
 end if;
 return new;
end $$;
revoke all on function public.chat_ai_capacity() from public,anon,authenticated,service_role;
create trigger chat_ai_capacity before insert or update of kind,owner_id,deleted_at on public.chat_agents
 for each row when (new.kind='personal' and new.deleted_at is null) execute function public.chat_ai_capacity();

-- Private implementations take the resolved id. NULL means no row yet, never a wildcard.

drop function public.chat_ai_settings(uuid,boolean,boolean,boolean,jsonb);
drop function public.chat_ai_settings_before_replies(uuid,boolean,boolean,boolean,jsonb);
drop function public.chat_ai_connection_settings(uuid,boolean,boolean,boolean,jsonb);
drop function public.chat_ai_private(uuid,boolean,boolean,boolean,jsonb);
drop function public.chat_ai_private_before_replies(uuid,boolean,boolean,boolean,jsonb);
drop function public.chat_ai_wake_claim(uuid,boolean,uuid);
create function public.chat_ai_connection_settings(actor uuid, admins boolean, session_longboard boolean, session_eligible boolean, patch jsonb,selected uuid) returns jsonb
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
 select * into ag from public.chat_agents where owner_id=actor and id=selected and kind='personal' and deleted_at is null for update;
 if selected is not null and ag.id is null then return null; end if;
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
   values(actor,coalesce(patch->>'name','My Bot'),'personal',false,false) returning * into ag;
 end if;
 if patch ? 'picture' then
  if ag.id is null then return null; end if;
  update public.chat_agents set personal_picture=patch->>'picture' where id=ag.id returning * into ag;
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
 return jsonb_build_object('botId',ag.id,
  'originalBot',ag.id=(select id from public.chat_agents where owner_id=actor and kind='personal' order by created_at,id limit 1),
  'wasConnected',ag.last_bot_host is not null or exists(select from public.chat_ai_tokens t where t.agent_id=ag.id),
  'lastHost',ag.last_bot_host,'picture',ag.personal_picture,'name',ag.name,'owner',(select display_name from public.longboard_chat_members where user_id=actor and merged_into is null),
  'rooms',rooms,'disabledRooms',array(select r from unnest(rooms) r where r=any(ag.disabled_rooms)),
  'paused',ag.owner_paused_at is not null,'adminPaused',ag.admin_paused_at is not null,
  'connected',app_name is not null,'connectedApp',app_name,'lapsed',lapsed,
  'lastSeen',(select max(called_at) from public.chat_ai_calls where agent_id=ag.id));
end $$;
create function public.chat_ai_settings_before_replies(actor uuid,admins boolean,session_longboard boolean,session_eligible boolean,patch jsonb, selected uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb; aid uuid; disabled text[];
begin
 if patch ? 'rooms' then
  -- Match Part A's account then agent lock order. It preserves disabled
  -- preferences outside the current room set when applying the list.
  perform 1 from public.chat_accounts where id=actor for update;
  select disabled_rooms into disabled from public.chat_agents
   where owner_id=actor and id=selected and kind='personal' and deleted_at is null for update;
  patch:=jsonb_build_object('disabledRooms',array(
   select slug from unnest(public.chat_ai_rooms(actor,'{}')) slug
    where coalesce((patch->'rooms'->>slug)::boolean,not (slug=any(disabled))) is false
  ));
 end if;
 result:=public.chat_ai_connection_settings(actor,admins,session_longboard,session_eligible,
   case when patch ?| array['wake','wakeRemove'] then '{"status":true}'::jsonb else patch end,selected);
 if result ? 'reason' or patch ? 'consent' then return result; end if;
 aid:=coalesce((result->>'botId')::uuid,selected);
 -- A lapsed owner without live tokens has no status, but may still remove a wake.
 if patch ? 'wakeRemove' then
  if public.chat_ai_state(actor,admins,aid,null)='ended' then return null; end if;
  delete from public.chat_ai_wakes where agent_id=aid;
  result:=coalesce(result,'{}'::jsonb)||'{"wake":null}'::jsonb;
 elsif result is null then return null;
 elsif patch ? 'disconnect' then
  delete from public.chat_ai_wakes where agent_id=aid;
 elsif patch ? 'wake' then
  if session_longboard is not true and exists(select from public.profiles where id=actor)
   then return '{"reason":"full_sign_in"}'; end if;
  if session_eligible is not true or result->>'lapsed'='true' then return null; end if;
  if aid is null or result->>'connected'<>'true' then return '{"reason":"connect_first"}'; end if;
  if result->>'paused'='true' or result->>'adminPaused'='true' then return '{"reason":"paused"}'; end if;
  perform public.chat_ai_wake_save(aid,patch->>'host',patch->'wake');
 end if;
 if session_longboard is not true and exists(select from public.profiles where id=actor) then return result; end if;
 return result||public.chat_ai_summary(aid);
end $$;
create function public.chat_ai_one_settings(actor uuid,admins boolean,session_longboard boolean,session_eligible boolean,patch jsonb, selected uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb; ag public.chat_agents; wanted text:=patch->>'replies';
begin
 result:=public.chat_ai_settings_before_replies(actor,admins,session_longboard,session_eligible,
  case when wanted is not null then '{}'::jsonb else patch end,selected);
 if result is null or result ? 'reason' or patch ? 'consent' then return result; end if;
 select * into ag from public.chat_agents where owner_id=actor and id=coalesce((result->>'botId')::uuid,selected) and kind='personal' and deleted_at is null for update;
 if wanted is not null then
  if ag.id is null then return '{"reason":"connect_first"}'; end if;
  if wanted not in ('off','ask','post') then return null; end if;
  update public.chat_agents set reply_mode=case when reply_mode='off' and wanted='post' then 'ask' else wanted end,
   updated_at=now() where id=ag.id returning * into ag;
 end if;
 if ag.id is not null then perform public.chat_ai_expire(ag); end if;
 return result||jsonb_build_object('replies',coalesce(ag.reply_mode,'off'));
exception when sqlstate 'P4501' or unique_violation then return '{"reason":"name_taken"}';
end $$;

-- The owner advisory lock is always first. Settings alone also locks the
-- account before counting slots. Neither a tool nor a draft approval takes
-- an account row lock before a post: Buddy takes post then account for share.
create function public.chat_ai_connected(aid uuid) returns boolean
language sql stable security invoker set search_path='' as $$
 select exists(select from public.chat_ai_tokens t where t.agent_id=aid
  and t.revoked_at is null and t.expires_at>clock_timestamp())
$$;
revoke all on function public.chat_ai_connected(uuid) from public,anon,authenticated,service_role;

-- Old callers may operate on the sole connected bot or a lone setup record.
create function public.chat_ai_resolve(actor uuid,bot uuid) returns uuid
language plpgsql security invoker set search_path='' as $$
declare ids uuid[]; connected uuid[];
begin
 perform pg_advisory_xact_lock(hashtextextended('chat_ai_owner:'||actor::text,0));
 select array_agg(id),array_agg(id) filter(where public.chat_ai_connected(id)) into ids,connected
  from public.chat_agents where owner_id=actor and kind='personal' and deleted_at is null
   and (bot is null or id=bot);
 if cardinality(ids)=1 then return ids[1]; end if;
 if cardinality(connected)=1 then return connected[1]; end if;
 return null;
end $$;

create function public.chat_ai_settings(actor uuid,admins boolean,session_longboard boolean,session_eligible boolean,
 patch jsonb,bot text default null) returns jsonb language plpgsql security definer set search_path='' as $$
declare ids uuid[]; chosen uuid; item uuid; result jsonb; detail jsonb; bots jsonb:='[]'; spare uuid;
 offline jsonb:='[]'; consent jsonb:=patch->'consent'; held boolean;
begin
 perform pg_advisory_xact_lock(hashtextextended('chat_ai_owner:'||actor::text,0));
 perform 1 from public.chat_accounts where id=actor for update;
 if not found then return null; end if;
 -- Freeze exchange/disconnect before looking at token and reservation state.
 perform 1 from public.chat_agents where owner_id=actor and kind='personal' and deleted_at is null
  order by id for update;
 select array_agg(id order by public.chat_ai_connected(id) desc,created_at,id),
   bool_or(admin_paused_at is not null) into ids,held
  from public.chat_agents where owner_id=actor and kind='personal' and deleted_at is null;
 if cardinality(ids)=2 then
  select a.id into spare from public.chat_agents a where a.id=any(ids)
   and not public.chat_ai_connected(a.id) and a.admin_paused_at is null
   and not exists(select from public.chat_ai_codes k where k.agent_id=a.id and k.expires_at>clock_timestamp())
   order by a.created_at desc,a.id limit 1;
 end if;
 if bot='new' then
  if consent is null then return null; end if;
  if held then return '{"reason":"admin_paused"}'; end if;
  -- Two submissions of the same unspent authorization share one reservation.
  -- Issue separate single-use codes. Exchanging either invalidates the other.
  select k.agent_id into chosen from public.chat_ai_codes k
   where k.account_id=actor and k.agent_id=any(ids) and k.new_bot
    and k.client_id=consent->>'client_id' and k.challenge=consent->>'code_challenge'
    and k.expires_at>clock_timestamp() limit 1;
  if chosen is null then
   -- A stale browser form may only retire the exact record named in its warning.
   if cardinality(ids)=2 then
    if spare is null then return '{"reason":"full"}'; end if;
    if consent ? 'replace' and consent->>'replace' is distinct from spare::text then
     return '{"reason":"changed"}';
    end if;
    update public.chat_agents set deleted_at=now() where id=spare;
   end if;
   if cardinality(ids)>0 then
    patch:=patch||jsonb_build_object('picture',case when exists(select from public.chat_agents where id=any(ids)
     and deleted_at is null and personal_picture='🌙') then '🌵' else '🌙' end);
   end if;
   patch:=patch||jsonb_build_object('name',case when exists(select from public.chat_agents
    where id=any(ids) and deleted_at is null and public.chat_ai_name_key(name)='mybot') then 'My Bot 2' else 'My Bot' end);
  end if;
 elsif bot is not null then
  chosen:=bot::uuid;
  if not coalesce(chosen=any(ids),false) then return null; end if;
 elsif patch in ('{}'::jsonb,'{"status":true}'::jsonb) then
  chosen:=ids[1];
 else
  chosen:=public.chat_ai_resolve(actor,null);
  if chosen is null and cardinality(ids)>1 then return null; end if;
 end if;
 result:=public.chat_ai_one_settings(actor,admins,session_longboard,session_eligible,patch,chosen);
 if bot='new' then
  if result is null or result ? 'reason' then raise exception using errcode='P4505'; end if;
  update public.chat_ai_codes set new_bot=true where hash=consent->>'hash' and account_id=actor;
 end if;
 if result is null or result ? 'reason' or consent is not null then return result; end if;
 foreach item in array coalesce(ids,array[]::uuid[]) loop
  detail:=case when item=chosen then result else
   public.chat_ai_one_settings(actor,admins,session_longboard,session_eligible,'{"status":true}',item) end;
  if detail->>'connected'='true' then
   bots:=bots||jsonb_build_array(detail);
  elsif detail is not null then
   -- Only the consent view needs the saved room choices and host.
   offline:=offline||jsonb_build_array(case when patch='{}'::jsonb then detail else
    jsonb_build_object('botId',item,'name',detail->'name','picture',detail->'picture') end);
  end if;
 end loop;
 return result||jsonb_build_object('bots',bots,'disconnected',offline,'adminHold',coalesce(held,false),
  'replacementId',spare);
exception when sqlstate 'P4505' or invalid_text_representation then return null;
end $$;

create function public.chat_ai_private_before_replies(actor uuid,admins boolean,session_longboard boolean,session_eligible boolean,action jsonb, selected uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare aid uuid; state text; t public.chat_ai_threads; w public.chat_ai_wakes; msg public.chat_ai_messages;
 pending timestamptz; pending_seq bigint; delay_ms int; result jsonb:='{}'; attempt uuid; times timestamptz[]; active boolean;
begin
 if session_longboard is not true and exists(select from public.profiles where id=actor) then return null; end if;
 select id into aid from public.chat_agents where owner_id=actor and id=selected and kind='personal' and deleted_at is null for update;
 if aid is null then return null; end if;
 state:=public.chat_ai_state(actor,admins,aid,null);
 if state='ended' then return null; end if;
 active:=state='works' and session_eligible is true and exists(select from public.chat_ai_tokens
  where agent_id=aid and revoked_at is null and expires_at>clock_timestamp());
 insert into public.chat_ai_threads(agent_id) values(aid) on conflict do nothing;
 select * into t from public.chat_ai_threads where agent_id=aid;
 if action ? 'finish' then
  if t.ticket=(action->>'finish')::uuid and t.claimed then
   update public.chat_ai_wakes set last_failure=action->>'failure',
    last_success=case when action->>'failure' is null then now() else last_success end where agent_id=aid;
   update public.chat_ai_threads set ticket=null where agent_id=aid;
  end if;
  return '{}';
 end if;
 if action ? 'clear' then
  delete from public.chat_ai_messages where agent_id=aid;
  update public.chat_ai_threads set read_seq=last_seq,ai_read_seq=0,answered_seq=0,ticket=null,read_since_attempt=true where agent_id=aid;
  return public.chat_ai_summary(aid);
 end if;
 if action ? 'read' then
  update public.chat_ai_threads set read_seq=greatest(read_seq,least(last_seq,(action->>'read')::bigint)) where agent_id=aid;
  return public.chat_ai_summary(aid);
 end if;
 select * into w from public.chat_ai_wakes where agent_id=aid;
 -- Both spacing and unread coalescing belong to this bot's delivery.
 delay_ms:=greatest(0,ceil(extract(epoch from t.last_attempt+interval '5 seconds'-clock_timestamp())*1000));
 if action ?| array['list','retry'] then
  select m.created_at,m.seq into pending,pending_seq from public.chat_ai_messages m
   where m.agent_id=aid and m.author='owner' and m.seq>t.answered_seq order by m.seq desc limit 1;
 end if;
 if action ? 'list' then
  if active and pending>now()-interval '24 hours' and pending_seq>w.last_knock_seq then
   -- One retry must also respect the coalescing window after an accepted knock.
   if not t.read_since_attempt and w.last_failure is null then
    delay_ms:=greatest(delay_ms,ceil(extract(epoch from w.last_success+interval '20 seconds'-clock_timestamp())*1000));
   end if;
   result:=jsonb_build_object('knockIn',delay_ms);
  end if;
  return result||public.chat_ai_summary(aid)||jsonb_build_object('open',active,'waiting',pending is not null,
   'timedOut',pending is not null and greatest(pending,w.last_success)<=now()-interval '10 minutes',
   'messages',coalesce((select jsonb_agg(public.chat_ai_message(p) order by p.seq) from
    (select * from public.chat_ai_messages where agent_id=aid and seq>coalesce((action#>>'{list,after}')::bigint,0)
     order by seq limit 50) p),'[]'::jsonb));
 end if;
 if not active then return null; end if;
 if action ? 'send' then
  select * into msg from public.chat_ai_messages where agent_id=aid and client_id=(action#>>'{send,clientId}')::uuid;
  if found then
   if msg.seq<=t.answered_seq or msg.created_at<=now()-interval '24 hours' then
    return jsonb_build_object('message',public.chat_ai_message(msg),'delivery','duplicate');
   end if;
   if msg.seq<=t.ai_read_seq and w.last_success>now()-interval '10 minutes' then
    return jsonb_build_object('message',public.chat_ai_message(msg),'delivery','accepted');
   end if;
  else
   times:=array(select x from unnest(t.owner_times) x where x>now()-interval '24 hours');
   if cardinality(times)>=100 then return '{"error":"You reached the daily message limit."}'; end if;
   insert into public.chat_ai_messages(agent_id,seq,author,body,client_id)
    values(aid,t.last_seq+1,'owner',action#>>'{send,text}',(action#>>'{send,clientId}')::uuid) returning * into msg;
   update public.chat_ai_threads set last_seq=msg.seq,owner_times=array_append(times,now()) where agent_id=aid;
  end if;
  result:=jsonb_build_object('message',public.chat_ai_message(msg));
 elsif action ? 'retry' and pending is null then
  return '{"delivery":"none"}';
 elsif pending<=now()-interval '24 hours' or not action ? 'retry' then
  return '{"error":"Send a new message to your bot."}';
 end if;
 if w.agent_id is null then return result||'{"delivery":"waiting"}'::jsonb; end if;
 if w.last_success>now()-interval '20 seconds' and not t.read_since_attempt and w.last_failure is null then
  return result||'{"delivery":"accepted"}'::jsonb;
 end if;
 if delay_ms>0 then
  return result||jsonb_build_object('delivery','waiting','knockIn',delay_ms);
 end if;
 attempt:=gen_random_uuid();
 update public.chat_ai_threads set ticket=attempt,last_attempt=clock_timestamp(),claimed=false,read_since_attempt=false where agent_id=aid;
 return result||jsonb_build_object('attempt',attempt);
end $$;
create function public.chat_ai_private(actor uuid,admins boolean,session_longboard boolean,session_eligible boolean,action jsonb, bot uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare selected uuid:=public.chat_ai_resolve(actor,bot); ag public.chat_agents; d public.chat_ai_messages; result jsonb; status text;
begin
 if selected is null then return null; end if;
 if action ?| array['draft','list'] then
  if session_longboard is not true and exists(select from public.profiles where id=actor) then return null; end if;
  select * into ag from public.chat_agents where owner_id=actor and id=selected and kind='personal' and deleted_at is null for update;
  if not found then return null; end if;
  status:=public.chat_ai_state(actor,admins,ag.id,null);
  perform public.chat_ai_expire(ag);
  if status='ended' then return null; end if;
  if action ? 'draft' then
   select * into d from public.chat_ai_messages where agent_id=ag.id and id=(action#>>'{draft,id}')::uuid
    and draft is not null for update;
   if not found then return null; end if;
   if d.draft->>'state'<>'waiting' then return d.draft; end if;
   if action#>>'{draft,action}'='discard' then
    result:=d.draft||'{"state":"discarded"}'::jsonb;
   elsif action#>>'{draft,action}'='post' and session_eligible is true and status='works' then
    result:=public.chat_ai_publish(ag.id,(d.draft->>'root')::uuid,d.body,true,d.draft_family,admins);
    if result ? 'error' then return result; end if;
   else return null;
   end if;
   update public.chat_ai_messages set draft=result where id=d.id;
   return result;
  end if;
 end if;
 return public.chat_ai_private_before_replies(actor,admins,session_longboard,session_eligible,action,selected);
end $$;
create function public.chat_ai_wake_claim(actor uuid, admins boolean, attempt uuid,bot uuid default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare aid uuid:=public.chat_ai_resolve(actor,bot); covered bigint;
begin
 select id into aid from public.chat_agents where owner_id=actor and id=aid and kind='personal' and deleted_at is null for update;
 if aid is null or public.chat_ai_state(actor,admins,aid,null)<>'works'
  or not exists(select from public.chat_ai_tokens where agent_id=aid and revoked_at is null and expires_at>clock_timestamp())
 then return null; end if;
 update public.chat_ai_threads set claimed=true where agent_id=aid and ticket=attempt and not claimed
  and last_attempt>clock_timestamp()-interval '5 seconds' returning last_seq into covered;
 if not found then return null; end if;
 -- A reservation alone does not mean the server got as far as knocking.
 update public.chat_ai_wakes set last_knock_seq=covered where agent_id=aid;
 return (select s.decrypted_secret::jsonb from public.chat_ai_wakes w join vault.decrypted_secrets s
  on s.id=w.secret_id and s.name='chat-ai-wake:'||aid where w.agent_id=aid);
end $$;
revoke all on function public.chat_ai_connection_settings(uuid,boolean,boolean,boolean,jsonb,uuid) from public,anon,authenticated,service_role;
revoke all on function public.chat_ai_settings_before_replies(uuid,boolean,boolean,boolean,jsonb,uuid) from public,anon,authenticated,service_role;
revoke all on function public.chat_ai_one_settings(uuid,boolean,boolean,boolean,jsonb,uuid) from public,anon,authenticated,service_role;
revoke all on function public.chat_ai_private_before_replies(uuid,boolean,boolean,boolean,jsonb,uuid) from public,anon,authenticated,service_role;
revoke all on function public.chat_ai_resolve(uuid,uuid) from public,anon,authenticated,service_role;
revoke all on function public.chat_ai_settings(uuid,boolean,boolean,boolean,jsonb,text) from public,anon,authenticated,service_role;
grant execute on function public.chat_ai_settings(uuid,boolean,boolean,boolean,jsonb,text) to service_role;
revoke all on function public.chat_ai_private(uuid,boolean,boolean,boolean,jsonb,uuid) from public,anon,authenticated,service_role;
grant execute on function public.chat_ai_private(uuid,boolean,boolean,boolean,jsonb,uuid) to service_role;
revoke all on function public.chat_ai_wake_claim(uuid,boolean,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.chat_ai_wake_claim(uuid,boolean,uuid,uuid) to service_role;

-- One thread budget across both bots. A second voice needs an explicit @Name
-- in a surviving human post by the owner. Compare literal names, never a supplied regex.
create or replace function public.chat_ai_remaining(aid uuid,root uuid,member uuid) returns int
language sql stable set search_path='' as $$
 with mine as (
  select m.body,m.unread_seq from public.longboard_chat_messages m
  where (m.id=root or m.reply_to_id=root) and m.member_id=member and m.agent_id is null
   and m.bot_slug is null and not m.removed and m.deleted_at is null
 ), live as (
  select id,lower(name) label from public.chat_agents
   where owner_id=(select owner_id from public.chat_agents where id=aid)
    and kind='personal' and deleted_at is null and public.chat_ai_connected(id)
 ), posts as (
  select * from public.chat_ai_posts where root_id=root
 )
 select case when exists(select from posts join live on live.id=agent_id where agent_id<>aid)
  and not exists(select from posts where agent_id=aid)
  and not exists(
   select from mine
   cross join lateral unnest(string_to_array(lower(mine.body),'@')) with ordinality parts(part,n)
   where n>1 and aid=(select id from live where starts_with(part,label)
    and substring(part from length(label)+1 for 1) !~ '[[:alnum:]_]'
    order by length(label) desc,id limit 1)
  ) then 0 else greatest(0,3-(select count(*)::int from posts where post_seq>
   coalesce((select max(unread_seq) from mine),0))) end
$$;

-- The fingerprint checks above pin the surrounding functions. Preserve their
-- separate private and room budgets, and include retired bots in daily usage.
do $$
declare fn text; src text;
begin
 foreach fn in array array['chat_ai_call','chat_ai_call_before_replies','chat_ai_room_call'] loop
  src:=pg_get_functiondef(('public.'||fn||'(text,boolean,text,jsonb)')::regprocedure);
  if fn='chat_ai_call' then
   src:=replace(src,$old$begin
 if tool_name is null$old$,$new$begin
 -- Owner budget, agent, draft/member, send rate, root/room. Buddy locks
 -- the post before the account, so never lock the account on this path.
 perform pg_advisory_xact_lock(hashtextextended('chat_ai_owner:'||a.owner_id::text,0))
  from public.chat_agents a join public.chat_ai_tokens t on t.agent_id=a.id
  where t.hash=bearer_hash and t.kind='access';
 if tool_name is null$new$);
  elsif fn='chat_ai_room_call' then
   src:=replace(src,'where m.room_slug=any(rooms) and not m.removed',
    $new$where m.room_slug=any(rooms) and not m.removed
     and not exists(select from public.chat_agents sibling where sibling.id=m.agent_id
      and sibling.kind='personal' and sibling.owner_id=ag.owner_id and sibling.id<>ag.id)$new$);
  end if;
  execute replace(src,'from public.chat_ai_calls where agent_id=ag.id and called_at',
   $new$from public.chat_ai_calls where agent_id in
    (select id from public.chat_agents where owner_id=ag.owner_id and kind='personal') and called_at$new$);
 end loop;
 src:=pg_get_functiondef('public.chat_ai_publish(uuid,uuid,text,boolean,uuid,boolean)'::regprocedure);
 src:=replace(src,'where agent_id=aid and posted_at', $new$where agent_id in
  (select id from public.chat_agents where owner_id=ag.owner_id and kind='personal') and posted_at$new$);
 src:=replace(src,'where agent_id=aid and draft_created', $new$where agent_id in
  (select id from public.chat_agents where owner_id=ag.owner_id and kind='personal') and draft_created$new$);
 src:=replace(src,$old$if public.chat_ai_remaining(aid,root.id,me)=0 then$old$,
  $new$if public.chat_ai_remaining(aid,root.id,me)=0 then
  if exists(select from public.chat_ai_posts where root_id=root.id and agent_id<>aid
    and public.chat_ai_connected(agent_id))
    and not exists(select from public.chat_ai_posts where root_id=root.id and agent_id=aid) then
   return '{"error":"Another bot answered. Wait for your owner to ask you by name."}';
  end if;$new$);
 execute replace(src,'where m.id=target and m.deleted_at is null',
  $new$where m.id=target and m.deleted_at is null
   and (m.member_id=me or not exists(select from public.chat_agents other
    where other.owner_id=ag.owner_id and other.kind='personal' and other.id<>aid and other.deleted_at is null
     and public.chat_ai_connected(other.id)))$new$);
end $$;
notify pgrst, 'reload schema';
commit;
