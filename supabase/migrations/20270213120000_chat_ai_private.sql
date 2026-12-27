begin;
set local lock_timeout='5s';
do $$ begin
 if md5(pg_get_functiondef('public.chat_ai_call(text,boolean,text,jsonb)'::regprocedure)) <> '230c15c0cd6fe23621da7f1ae9019eb9'
 or md5(pg_get_functiondef('public.chat_ai_settings(uuid,boolean,boolean,boolean,jsonb)'::regprocedure)) <> '82b02e9a2a4c09012c2c7951a9989378'
 then raise exception 'unexpected personal AI functions'; end if;
end $$;

-- Agent locks serialize appends, reads and wake reservations. Keep bounded rolling
-- usage here so clearing the conversation cannot buy another daily allowance.
create table public.chat_ai_threads(
 agent_id uuid primary key references public.chat_agents on delete cascade,
 ai_read_seq bigint not null default 0, answered_seq bigint not null default 0,
 last_seq bigint not null default 0, read_seq bigint not null default 0,
 owner_times timestamptz[] not null default '{}', ai_times timestamptz[] not null default '{}',
 last_attempt timestamptz, ticket uuid, claimed boolean not null default false,
 read_since_attempt boolean not null default false
);
create table public.chat_ai_messages(
 id uuid primary key default gen_random_uuid(),
 agent_id uuid not null references public.chat_agents on delete cascade,
 seq bigint not null, author text not null check(author in ('owner','ai')),
 body text not null check(length(body) between 1 and case author when 'owner' then 4000 else 12000 end),
 reply_to uuid, client_id uuid, created_at timestamptz not null default now(),
 unique(agent_id,seq), unique(agent_id,client_id), unique(agent_id,id),
 foreign key(agent_id,reply_to) references public.chat_ai_messages(agent_id,id),
 check((author='owner' and client_id is not null and reply_to is null)
    or (author='ai' and client_id is null and reply_to is not null))
);
create index chat_ai_replies on public.chat_ai_messages(agent_id,reply_to) where reply_to is not null;
create table public.chat_ai_wakes(
 agent_id uuid primary key references public.chat_agents on delete cascade,
 last_knock_seq bigint not null default 0,
 client_id text not null, secret_id uuid not null unique, host text not null, set_at timestamptz not null default now(),
 last_success timestamptz, last_failure text check(last_failure in ('timeout','refused','unreachable'))
);
alter table public.chat_ai_threads enable row level security;
alter table public.chat_ai_messages enable row level security;
alter table public.chat_ai_wakes enable row level security;
revoke all on public.chat_ai_threads,public.chat_ai_messages,public.chat_ai_wakes from public,anon,authenticated,service_role;

-- Private helpers have no API grants. Verify both Vault name and id.
create function public.chat_ai_wake_save(aid uuid, host_name text, value jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare sid uuid; cid text; label text:='chat-ai-wake:'||aid;
begin
 -- Settings already holds the agent lock. Part A permits one connected client.
 select distinct client_id into strict cid from public.chat_ai_tokens
  where agent_id=aid and revoked_at is null and expires_at>clock_timestamp();
 select secret_id into sid from public.chat_ai_wakes where agent_id=aid;
 if sid is null then
  sid:=vault.create_secret(value::text,label);
  insert into public.chat_ai_wakes(agent_id,client_id,secret_id,host) values(aid,cid,sid,host_name);
 else
  if not exists(select from vault.secrets where id=sid and name=label) then raise exception 'wake unavailable'; end if;
  perform vault.update_secret(sid,value::text);
  update public.chat_ai_wakes set client_id=cid,last_knock_seq=0,host=host_name,set_at=now(),last_success=null,last_failure=null where agent_id=aid;
 end if;
 update public.chat_ai_threads set ticket=null where agent_id=aid;
end $$;

-- Only a one-use reservation made by the signed-in owner can fetch this secret.
create function public.chat_ai_wake_claim(actor uuid, admins boolean, attempt uuid) returns jsonb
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

create function public.chat_ai_forget_wake() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if tg_table_name='chat_ai_wakes' then
  delete from vault.secrets where id=old.secret_id and name='chat-ai-wake:'||old.agent_id;
 elsif tg_table_name='chat_ai_tokens' then
  delete from public.chat_ai_wakes where agent_id=new.agent_id and client_id<>new.client_id;
 elsif tg_table_name='chat_agents' then
  delete from public.chat_ai_wakes where agent_id=old.id;
 elsif tg_table_name='chat_profile_merges' then
  delete from public.chat_ai_wakes w using public.chat_agents a where a.id=w.agent_id and a.owner_id=new.source_account_id;
 else
  delete from public.chat_ai_wakes w using public.chat_agents a,public.chat_accounts c
   where a.id=w.agent_id and a.owner_id=c.id and c.longboard_user_id=new.id;
 end if;
 return null;
end $$;
create trigger chat_ai_secret_delete after delete on public.chat_ai_wakes for each row execute function public.chat_ai_forget_wake();
-- Only a successful exchange inserts an access token. Refresh and reconnect
-- keep the same client. The wake delete trigger also erases its Vault secret.
create trigger chat_ai_client_change after insert on public.chat_ai_tokens for each row
 when (new.kind='access') execute function public.chat_ai_forget_wake();
create trigger chat_ai_retire after update of deleted_at,owner_id on public.chat_agents for each row
 when (old.kind='personal' and (new.deleted_at is not null or old.owner_id<>new.owner_id)) execute function public.chat_ai_forget_wake();
create trigger chat_ai_merge after insert on public.chat_profile_merges for each row execute function public.chat_ai_forget_wake();
create trigger chat_ai_user_delete after update of deleted_at on auth.users for each row
 when (new.deleted_at is not null) execute function public.chat_ai_forget_wake();

-- Recheck under the same agent lock as token rotation and wake changes.
create function public.chat_ai_prune_wakes() returns void
language plpgsql security definer set search_path='' as $$
declare aid uuid;
begin
 for aid in select a.id from public.chat_agents a join public.chat_ai_wakes w on w.agent_id=a.id
  where not exists(select from public.chat_ai_tokens k where k.agent_id=a.id and k.revoked_at is null
   and k.expires_at>now()) for update of a skip locked
 loop
  delete from public.chat_ai_wakes where agent_id=aid and not exists(
   select from public.chat_ai_tokens where agent_id=aid and revoked_at is null and expires_at>now());
 end loop;
end $$;
revoke all on function public.chat_ai_prune_wakes() from public,anon,authenticated;
grant execute on function public.chat_ai_prune_wakes() to service_role;
do $$ begin
 if exists(select from pg_extension where extname='pg_cron') then
  perform cron.schedule('chat-ai-prune-wakes','20 3 * * *','select public.chat_ai_prune_wakes()');
 end if;
end $$;

create function public.chat_ai_summary(aid uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
 select jsonb_build_object(
 'unread',(select count(*) from public.chat_ai_messages m join public.chat_ai_threads t using(agent_id)
   where m.agent_id=aid and m.author='ai' and m.seq>t.read_seq),
 'wake',(select jsonb_build_object('host',host,'setAt',set_at,'ok',case when last_failure is not null then false
    when last_success is not null then true end) from public.chat_ai_wakes where agent_id=aid))
$$;
create function public.chat_ai_message(m public.chat_ai_messages) returns jsonb
language sql immutable security invoker set search_path='' as $$
 select jsonb_build_object('id',m.id,'seq',m.seq,'author',m.author,'text',m.body,'replyTo',m.reply_to,'createdAt',m.created_at)
$$;

alter function public.chat_ai_settings(uuid,boolean,boolean,boolean,jsonb) rename to chat_ai_connection_settings;
create function public.chat_ai_settings(actor uuid,admins boolean,session_longboard boolean,session_eligible boolean,patch jsonb)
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

create function public.chat_ai_private(actor uuid,admins boolean,session_longboard boolean,session_eligible boolean,action jsonb)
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
  return '{"error":"Send a new message to your AI."}';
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

-- Keep the minute count shared. Only the two daily aggregates change in
-- the fingerprinted Part A implementation. The rollback reverses this edit.
alter function public.chat_ai_call(text,boolean,text,jsonb) rename to chat_ai_room_call;
do $$
declare original text:=pg_get_functiondef('public.chat_ai_room_call(text,boolean,text,jsonb)'::regprocedure);
begin
 if strpos(original,$src$count(*),coalesce(sum(messages),0)$src$)=0 then raise exception 'unexpected room quota definition'; end if;
 execute replace(original,$src$count(*),coalesce(sum(messages),0)$src$,$src$count(*) filter(where tool not in ('my_messages','send_to_owner')),
        coalesce(sum(messages) filter(where tool not in ('my_messages','send_to_owner')),0)$src$);
end $$;
create function public.chat_ai_call(bearer_hash text,admins boolean,tool_name text,args jsonb) returns jsonb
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

revoke all on function public.chat_ai_wake_save(uuid,text,jsonb),public.chat_ai_forget_wake(),
 public.chat_ai_summary(uuid),public.chat_ai_message(public.chat_ai_messages),
 public.chat_ai_connection_settings(uuid,boolean,boolean,boolean,jsonb),public.chat_ai_room_call(text,boolean,text,jsonb)
 from public,anon,authenticated,service_role;
revoke all on function public.chat_ai_private(uuid,boolean,boolean,boolean,jsonb),public.chat_ai_settings(uuid,boolean,boolean,boolean,jsonb),
 public.chat_ai_call(text,boolean,text,jsonb),public.chat_ai_wake_claim(uuid,boolean,uuid) from public,anon,authenticated;
grant execute on function public.chat_ai_private(uuid,boolean,boolean,boolean,jsonb),public.chat_ai_settings(uuid,boolean,boolean,boolean,jsonb),
 public.chat_ai_call(text,boolean,text,jsonb),public.chat_ai_wake_claim(uuid,boolean,uuid) to service_role;
commit;
