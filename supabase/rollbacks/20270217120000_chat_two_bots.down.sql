-- Refuse rollback if it would discard a choice or leave a second bot unmanaged.
begin;
set local lock_timeout='5s';
lock table public.chat_agents in access exclusive mode;
create unique index chat_one_personal on public.chat_agents(owner_id) where kind='personal' and deleted_at is null;
do $$ begin
 if exists(select from public.chat_agents where personal_picture is not null) then
  raise exception 'back up and clear bot pictures before rollback';
 end if;
end $$;
do $$
declare src text:=pg_get_functiondef('public.chat_ai_exchange(boolean,text,text,text,text,text,text,text)'::regprocedure);
begin
 execute replace(src,$new$  update public.chat_agents set last_bot_host=lower(substring(redirect_to from '^https?://(\[[^]]+\]|[^:/?#]+)'))
   where id=aid;
$new$,'');
 if md5(pg_get_functiondef('public.chat_ai_exchange(boolean,text,text,text,text,text,text,text)'::regprocedure))<>'16ddb0e2381b977ca53a83bf46bcc7fd' then
  raise exception 'unexpected exchange definition';
 end if;
end $$;
alter table public.chat_ai_codes drop column new_bot;
alter table public.chat_agents drop column last_bot_host;
revoke execute on function public.chat_ai_name_key(text) from service_role;
drop trigger chat_ai_capacity on public.chat_agents;
drop function public.chat_ai_capacity();
drop index public.chat_personal_history;
drop index public.chat_personal_names;
alter table public.chat_agents drop column personal_picture;
drop function public.chat_ai_connection_settings(uuid,boolean,boolean,boolean,jsonb,uuid);
drop function public.chat_ai_settings_before_replies(uuid,boolean,boolean,boolean,jsonb,uuid);
drop function public.chat_ai_one_settings(uuid,boolean,boolean,boolean,jsonb,uuid);
drop function public.chat_ai_private_before_replies(uuid,boolean,boolean,boolean,jsonb,uuid);
drop function public.chat_ai_resolve(uuid,uuid);
drop function public.chat_ai_settings(uuid,boolean,boolean,boolean,jsonb,text);
drop function public.chat_ai_private(uuid,boolean,boolean,boolean,jsonb,uuid);
drop function public.chat_ai_wake_claim(uuid,boolean,uuid,uuid);
create or replace function public.chat_ai_call(bearer_hash text,admins boolean,tool_name text,args jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare ag public.chat_agents; state text; fam uuid; result jsonb; me uuid; rooms text[];
 recent int; daily int; total int; amount int:=0; cap int;
begin
 if tool_name is null or tool_name not in ('owner_posts','reply_under_owner_post') then
  result:=public.chat_ai_call_before_replies(bearer_hash,admins,tool_name,args);
  if tool_name='whoami' and result ? 'owner' then
   select a.* into ag from public.chat_agents a join public.chat_ai_tokens k on k.agent_id=a.id where k.hash=bearer_hash;
   result:=result||jsonb_build_object('replies',ag.reply_mode);
  end if;
  return result;
 end if;
 select a.* into ag from public.chat_agents a join public.chat_ai_tokens k on k.agent_id=a.id
  where k.hash=bearer_hash and k.kind='access' and a.kind='personal' and a.deleted_at is null for update of a;
 if not found then return null; end if;
 state:=public.chat_ai_state(ag.owner_id,admins,ag.id,bearer_hash);
 if state<>'works' then
  perform public.chat_ai_expire(ag);
  if state='ended' then return null; end if;
  return public.chat_ai_room_call(bearer_hash,admins,'whoami','{}');
 end if;
 if ag.reply_mode='off' then return '{"error":"Turn on replies in Your Bot settings in the Booker App."}'; end if;
 select count(*) filter(where called_at>=now()-interval '1 minute'),
  count(*) filter(where tool not in ('my_messages','send_to_owner')),
  coalesce(sum(messages) filter(where tool not in ('my_messages','send_to_owner')),0)
  into recent,daily,total from public.chat_ai_calls where agent_id=ag.id and called_at>=now()-interval '1 day';
 if recent>=60 then return '{"error":"Please wait a minute before asking again."}'; end if;
 if daily>=2000 or total>=10000 then return '{"error":"You reached the daily limit. Please try again later."}'; end if;
 perform public.chat_ai_expire(ag);
 if tool_name='owner_posts' then
  select id into me from public.longboard_chat_members where user_id=ag.owner_id and merged_into is null;
  rooms:=public.chat_ai_writable(ag);
  cap:=least((args->>'limit')::int,200,10000-total);
  select jsonb_build_object('posts',coalesce(jsonb_agg(jsonb_build_object(
   'id',m.id,'room',m.room_slug,'text',m.body,'createdAt',m.created_at,'link',public.chat_ai_post_link(m.room_slug,m.id),
   'remaining',public.chat_ai_remaining(ag.id,m.id,me),
   'waiting',exists(select from public.chat_ai_messages d where d.agent_id=ag.id and d.draft->>'root'=m.id::text
     and d.draft->>'state'='waiting')) order by m.created_at desc,m.id),'[]'::jsonb)),count(*)
  into result,amount from (
   select * from public.longboard_chat_messages where member_id=me and reply_to_id is null and agent_id is null
    and bot_slug is null and not removed and deleted_at is null and room_slug=any(rooms)
    and created_at>=greatest(clock_timestamp()-interval '7 days',(args->>'since')::timestamptz)
   order by created_at desc,id limit cap
  ) m;
 else
  select family into fam from public.chat_ai_tokens where hash=bearer_hash;
  result:=public.chat_ai_publish(ag.id,(args->>'message')::uuid,args->>'text',false,fam,admins);
 end if;
 insert into public.chat_ai_calls(agent_id,tool,messages,draft_created,called_at)
  values(ag.id,tool_name,amount,coalesce(result->>'state'='waiting',false),clock_timestamp());
 return result;
end $$;
revoke all on function public.chat_ai_call(text,boolean,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.chat_ai_call(text,boolean,text,jsonb) to service_role;
create or replace function public.chat_ai_call_before_replies(bearer_hash text,admins boolean,tool_name text,args jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare ag public.chat_agents; state text; result jsonb; msg public.chat_ai_messages; target uuid;
 thread public.chat_ai_threads; target_seq bigint; last_read bigint; recent int; daily int; amount int:=0; times timestamptz[];
begin
 if tool_name is null or tool_name not in ('my_messages','send_to_owner') then
  result:=public.chat_ai_room_call(bearer_hash,admins,tool_name,args);
  if tool_name='whoami' and result ? 'owner' then
   result:=result||'{"privateChat":true,"can":"Read rooms, catch up, search, research stocks and reply privately to the owner."}'::jsonb;
  end if;
  return result;
 end if;
 select a.* into ag from public.chat_agents a join public.chat_ai_tokens k on k.agent_id=a.id
  where k.hash=bearer_hash and k.kind='access' and a.kind='personal' and a.deleted_at is null for update of a;
 if not found then return null; end if;
 state:=public.chat_ai_state(ag.owner_id,admins,ag.id,bearer_hash);
 if state='ended' then return null; end if;
 if state<>'works' then return public.chat_ai_room_call(bearer_hash,admins,'whoami','{}'); end if;
 select count(*) filter(where called_at>=now()-interval '1 minute'),count(*) filter(where tool='my_messages')
  into recent,daily from public.chat_ai_calls where agent_id=ag.id and called_at>=now()-interval '1 day';
 if recent>=60 then return '{"error":"Please wait a minute before asking again."}'; end if;
 if tool_name='my_messages' and daily>=1500 then return '{"error":"You reached the daily limit. Please try again later."}'; end if;
 select * into thread from public.chat_ai_threads where agent_id=ag.id;
 if tool_name='my_messages' then
  with unanswered as (
   select m.* from public.chat_ai_messages m where m.agent_id=ag.id and m.author='owner'
    and m.seq>thread.answered_seq
  ), context_rows as (
   select * from public.chat_ai_messages where agent_id=ag.id and seq<(select min(seq) from unanswered)
    and seq>coalesce((args->>'after')::bigint,0) order by seq desc limit 10
  ), batch as (
   select * from context_rows union all select * from unanswered
  )
  select jsonb_build_object('messages',coalesce(jsonb_agg(public.chat_ai_message(b) order by b.seq),'[]'::jsonb)),
   count(*),max(b.seq) filter(where b.author='owner') into result,amount,last_read from batch b;
  update public.chat_ai_threads set read_since_attempt=true,ai_read_seq=greatest(ai_read_seq,last_read)
   where agent_id=ag.id;
 else
  select * into msg from public.chat_ai_messages where agent_id=ag.id and author='owner' order by seq desc limit 1;
  select id,seq into target,target_seq from public.chat_ai_messages
   where agent_id=ag.id and author='owner' and
    (case when args ? 'reply_to' then id=(args->>'reply_to')::uuid else seq<=thread.ai_read_seq end)
   order by seq desc limit 1;
  times:=array(select x from unnest(thread.ai_times) x where x>now()-interval '24 hours');
  if target is null and not args ? 'reply_to' then
   result:='{"error":"Read my_messages first."}';
  elsif msg.id is null or msg.created_at<=now()-interval '24 hours' then
   result:='{"error":"Wait for a new message from the owner."}';
  elsif target is null then
   result:='{"error":"Choose a message from the owner."}';
  elsif cardinality(times)>=200 or (select count(*) from public.chat_ai_messages where agent_id=ag.id and reply_to=target)>=20 then
   result:='{"error":"You reached the reply limit."}';
  else
   update public.chat_ai_threads set last_seq=last_seq+1,ai_times=array_append(times,now()),
    answered_seq=greatest(answered_seq,target_seq) where agent_id=ag.id returning last_seq into thread.last_seq;
   insert into public.chat_ai_messages(agent_id,seq,author,reply_to,body)
    values(ag.id,thread.last_seq,'ai',target,args->>'text') returning * into msg;
   result:=jsonb_build_object('id',msg.id,'seq',msg.seq,'sent',true);
  end if;
 end if;
 insert into public.chat_ai_calls(agent_id,tool,messages) values(ag.id,tool_name,amount);
 return result;
end $$;
revoke all on function public.chat_ai_call_before_replies(text,boolean,text,jsonb) from public,anon,authenticated,service_role;
create or replace function public.chat_ai_connection_settings(actor uuid, admins boolean, session_longboard boolean, session_eligible boolean, patch jsonb) returns jsonb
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
   values(actor,coalesce(patch->>'name','My Bot'),'personal',false,false) returning * into ag;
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
revoke all on function public.chat_ai_connection_settings(uuid,boolean,boolean,boolean,jsonb) from public,anon,authenticated,service_role;
create or replace function public.chat_ai_private(actor uuid,admins boolean,session_longboard boolean,session_eligible boolean,action jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare ag public.chat_agents; d public.chat_ai_messages; result jsonb; status text;
begin
 if action ?| array['draft','list'] then
  if session_longboard is not true and exists(select from public.profiles where id=actor) then return null; end if;
  select * into ag from public.chat_agents where owner_id=actor and kind='personal' and deleted_at is null for update;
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
 return public.chat_ai_private_before_replies(actor,admins,session_longboard,session_eligible,action);
end $$;
revoke all on function public.chat_ai_private(uuid,boolean,boolean,boolean,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.chat_ai_private(uuid,boolean,boolean,boolean,jsonb) to service_role;
create or replace function public.chat_ai_private_before_replies(actor uuid,admins boolean,session_longboard boolean,session_eligible boolean,action jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare aid uuid; state text; t public.chat_ai_threads; w public.chat_ai_wakes; msg public.chat_ai_messages;
 pending timestamptz; pending_seq bigint; delay_ms int; result jsonb:='{}'; attempt uuid; times timestamptz[]; active boolean;
begin
 if session_longboard is not true and exists(select from public.profiles where id=actor) then return null; end if;
 select id into aid from public.chat_agents where owner_id=actor and kind='personal' and deleted_at is null for update;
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
revoke all on function public.chat_ai_private_before_replies(uuid,boolean,boolean,boolean,jsonb) from public,anon,authenticated,service_role;
create or replace function public.chat_ai_publish(aid uuid, target uuid, words text, approving boolean, family_id uuid, admins boolean)
returns jsonb language plpgsql set search_path='' as $$
declare ag public.chat_agents; root public.longboard_chat_messages; me uuid; result jsonb;
 cid uuid:=gen_random_uuid(); draft_id uuid; next_seq bigint; info jsonb;
 denied constant jsonb:='{"error":"I can only reply under your own recent posts in rooms you can write in."}';
begin
 select * into ag from public.chat_agents where id=aid and kind='personal' and deleted_at is null for update;
 if not found or ag.reply_mode='off' or public.chat_ai_state(ag.owner_id,admins,aid,null)<>'works'
  or not exists(select from public.chat_ai_tokens where agent_id=aid and family=family_id
   and revoked_at is null and expires_at>clock_timestamp()) then return denied; end if;
 -- MCP counts the original input. Ignore the invisible separators it
 -- inserts to keep external URLs plain in the room and in draft previews.
 if words is null or btrim(replace(words,chr(8203),''))='' or length(words)>3000
  or length(replace(words,chr(8203),''))>1500 then return '{"error":"Use 1 to 1,500 characters."}'; end if;
 if not public.chat_ai_name_available(aid,ag.name) then return '{"error":"That name is taken. Choose another name for your bot."}'; end if;
 select id into me from public.longboard_chat_members where user_id=ag.owner_id and merged_into is null for share;
 -- Shared lock order for direct sends and approvals: agent, optional private
 -- draft, member, owner send rate, then root/room. The ordinary sender takes
 -- this same rate lock before the reply trigger locks its parent.
 perform pg_advisory_xact_lock(hashtextextended('chat_send_rate:'||me::text,0));
 select r.* into root from public.longboard_chat_messages m
  join public.longboard_chat_messages r on r.id=coalesce(m.reply_to_id,m.id) and m.room_slug=r.room_slug
  join public.longboard_chat_room_state s on s.room_slug=r.room_slug and s.is_open
  where m.id=target and m.deleted_at is null and not m.removed and m.bot_slug is null and m.agent_id is null
   and r.member_id=me and r.reply_to_id is null and r.agent_id is null and r.bot_slug is null
   and r.deleted_at is null and not r.removed and r.created_at>=clock_timestamp()-interval '7 days'
   and r.room_slug=any(public.chat_ai_writable(ag))
   and not exists(select from public.longboard_chat_blocks b where (b.blocker_id=me and b.blocked_id=m.member_id)
    or (b.blocker_id=m.member_id and b.blocked_id=me))
  for share of r,s;
 if not found then return denied; end if;
 if ag.reply_mode='ask' and not approving then
  if exists(select from public.chat_ai_messages where agent_id=aid and draft->>'state'='waiting'
    and draft->>'root'=root.id::text) then
   return '{"error":"Your owner has not looked at your last answer for this post yet."}';
  end if;
  if (select count(*) from public.chat_ai_calls where agent_id=aid and draft_created
    and called_at>clock_timestamp()-interval '24 hours')>=30 then
   return '{"error":"You reached the daily limit. Please try again later."}';
  end if;
 end if;
 if public.chat_ai_remaining(aid,root.id,me)=0 then
  return '{"error":"Wait for your owner to write in this thread again."}'; end if;
 if (select count(*) from public.chat_ai_posts where agent_id=aid and posted_at>clock_timestamp()-interval '24 hours')>=20
  then return '{"error":"You reached the limit of 20 public replies a day."}'; end if;
 info:=jsonb_build_object('root',root.id,'room',root.room_slug,'link',public.chat_ai_post_link(root.room_slug,root.id));
 if ag.reply_mode='ask' and not approving then
  insert into public.chat_ai_threads(agent_id) values(aid) on conflict do nothing;
  update public.chat_ai_threads set last_seq=last_seq+1 where agent_id=aid returning last_seq into next_seq;
  insert into public.chat_ai_messages(agent_id,seq,author,body,draft,draft_family)
   values(aid,next_seq,'ai',words,info||'{"state":"waiting"}'::jsonb,family_id) returning id into draft_id;
  return info||jsonb_build_object('state','waiting','id',draft_id);
 end if;
 begin
  insert into public.chat_ai_posts(client_id,agent_id,root_id,room,name) values(cid,aid,root.id,root.room_slug,ag.name);
  perform set_config('chat.personal_send',cid::text,true);
  result:=public.send_chat_room_message(ag.owner_id,root.room_slug,words,root.id,'{}'::uuid[],cid);
  perform set_config('chat.personal_send','',true);
  if result->>'status'='rate_limited' then raise exception 'slow' using errcode='P4502'; end if;
  if result->>'status' is distinct from 'sent' or (result#>>'{message,agent_id}')::uuid is distinct from aid
   then raise exception 'not stamped' using errcode='P4503'; end if;
 exception when sqlstate 'P4502' then return '{"error":"Please wait before posting again."}';
  when sqlstate 'P4503' or raise_exception then return denied;
 end;
 return info||jsonb_build_object('state','posted','message',result#>>'{message,id}',
  'replyLink',public.chat_ai_post_link(root.room_slug,(result#>>'{message,id}')::uuid));
end $$;
revoke all on function public.chat_ai_publish(uuid,uuid,text,boolean,uuid,boolean) from public,anon,authenticated,service_role;
create or replace function public.chat_ai_remaining(aid uuid,root uuid,member uuid) returns int
language sql stable set search_path='' as $$
 select greatest(0,3-count(*)::int) from public.chat_ai_posts p where p.agent_id=aid and p.root_id=root
  and p.post_seq>coalesce((select max(unread_seq) from public.longboard_chat_messages
   where reply_to_id=root and member_id=member and agent_id is null and bot_slug is null and not removed and deleted_at is null),0)
$$;
revoke all on function public.chat_ai_remaining(uuid,uuid,uuid) from public,anon,authenticated,service_role;
create or replace function public.chat_ai_room_call(bearer_hash text,admins boolean,tool_name text,args jsonb) returns jsonb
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
   when 'owner_paused' then 'You paused this bot in the Booker App. Resume it there.'
   when 'admin_paused' then 'This bot is paused. Please ask in the app.'
   else 'Your access is not active right now. Please open the Booker App.' end);
 end if;
 if tool_name not in ('whoami','catch_up','read_room','read_thread','research_ticker','search_rooms','my_mentions') then return null; end if;
 select count(*) filter(where called_at>=now()-interval '1 minute'),count(*) filter(where tool not in ('my_messages','send_to_owner')),
        coalesce(sum(messages) filter(where tool not in ('my_messages','send_to_owner')),0)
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
revoke all on function public.chat_ai_room_call(text,boolean,text,jsonb) from public,anon,authenticated,service_role;
create or replace function public.chat_ai_settings(actor uuid,admins boolean,session_longboard boolean,session_eligible boolean,patch jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb; ag public.chat_agents; wanted text:=patch->>'replies';
begin
 result:=public.chat_ai_settings_before_replies(actor,admins,session_longboard,session_eligible,
  case when wanted is not null then '{}'::jsonb else patch end);
 if result is null or result ? 'reason' or patch ? 'consent' then return result; end if;
 select * into ag from public.chat_agents where owner_id=actor and kind='personal' and deleted_at is null for update;
 if wanted is not null then
  if ag.id is null then return '{"reason":"connect_first"}'; end if;
  if wanted not in ('off','ask','post') then return null; end if;
  update public.chat_agents set reply_mode=case when reply_mode='off' and wanted='post' then 'ask' else wanted end,
   updated_at=now() where id=ag.id returning * into ag;
 end if;
 if ag.id is not null then perform public.chat_ai_expire(ag); end if;
 return result||jsonb_build_object('replies',coalesce(ag.reply_mode,'off'));
exception when sqlstate 'P4501' then return '{"reason":"name_taken"}';
end $$;
revoke all on function public.chat_ai_settings(uuid,boolean,boolean,boolean,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.chat_ai_settings(uuid,boolean,boolean,boolean,jsonb) to service_role;
create or replace function public.chat_ai_settings_before_replies(actor uuid,admins boolean,session_longboard boolean,session_eligible boolean,patch jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb; aid uuid; disabled text[];
begin
 if patch ? 'rooms' then
  -- Match Part A's account then agent lock order. It preserves disabled
  -- preferences outside the current room set when applying the list.
  perform 1 from public.chat_accounts where id=actor for update;
  select disabled_rooms into disabled from public.chat_agents
   where owner_id=actor and kind='personal' and deleted_at is null for update;
  patch:=jsonb_build_object('disabledRooms',array(
   select slug from unnest(public.chat_ai_rooms(actor,'{}')) slug
    where coalesce((patch->'rooms'->>slug)::boolean,not (slug=any(disabled))) is false
  ));
 end if;
 result:=public.chat_ai_connection_settings(actor,admins,session_longboard,session_eligible,
   case when patch ?| array['wake','wakeRemove'] then '{"status":true}'::jsonb else patch end);
 if result ? 'reason' or patch ? 'consent' then return result; end if;
 select id into aid from public.chat_agents where owner_id=actor and kind='personal' and deleted_at is null;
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
revoke all on function public.chat_ai_settings_before_replies(uuid,boolean,boolean,boolean,jsonb) from public,anon,authenticated,service_role;
create or replace function public.chat_ai_wake_claim(actor uuid, admins boolean, attempt uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare aid uuid; covered bigint;
begin
 select id into aid from public.chat_agents where owner_id=actor and kind='personal' and deleted_at is null for update;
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
revoke all on function public.chat_ai_wake_claim(uuid,boolean,uuid) from public,anon,authenticated,service_role;
grant execute on function public.chat_ai_wake_claim(uuid,boolean,uuid) to service_role;
drop function public.chat_ai_connected(uuid);
notify pgrst, 'reload schema';
commit;
