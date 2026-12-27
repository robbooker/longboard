-- Deploy this migration first, then the application code.
begin;
set local lock_timeout='5s';
do $$
declare r record;
begin
 for r in select * from (values
  ('public.chat_room_message_pins_list(uuid,text)','b075f6f76724e4bad5b569d665ed31e0'),
  ('public.chat_thread_summaries(text,uuid[])','2516c86edbbf8a6cfb25c9f554cff0b7'),
  ('public.chat_room_events_after(text,bigint,integer)','5a864b6f8023352a1995873a6ce9bd38'),
  ('public.send_chat_room_message(uuid,text,text,uuid,uuid[],uuid)','4a832708274863249e107b93ff54e92d'),
  ('public.chat_agent_stamp_message()','20c36d2f05fd16db80a2377fccd077c1'),
  ('public.record_chat_room_mentions()','67b9d46ce6f7511e21119e6fd91dcd74'),
  ('public.record_chat_message_tags()','db67c67d2c8befcb8b93650a918d6652'),
  ('public.record_chat_agent_mentions()','9abf8b664c4b31090a9da41de50af4a2'),
  ('public.prepare_chat_buddy_status()','9417ebf21cd1bacd414c64b4b6fa56fc'),
  ('public.record_chat_room_replies()','293745226527aa3ae4876493f082ac76'),
  ('public.change_chat_message(uuid,uuid,text,text,text,text,boolean,integer)','1617cbf22626b9053f34884bd9501d91'),
  ('public.chat_room_unread(uuid,text[])','11d067e6f291030350ca4762a97ebf05'),
  ('public.chat_activity_inbox(uuid,text[])','b184bf74f4c5bcf8addeea09bdc07245'),
  ('public.chat_ai_message(public.chat_ai_messages)','cc5f23a16f50723caa5471c338d49980'),
  ('public.chat_ai_settings(uuid,boolean,boolean,boolean,jsonb)','b74ccf8cc3917f5d0166dbacb8c11b4c'),
  ('public.chat_ai_call(text,boolean,text,jsonb)','3652f6e41936e17137dba7b2b8cbefe5'),
  ('public.chat_ai_private(uuid,boolean,boolean,boolean,jsonb)','ca3b394057091a3c94c1fbd6c411a160'),
  ('public.chat_agent_message_identities(uuid[])','00979ae644b351fd05bdd634a4838636')
 ) v(fn,fingerprint) loop
  if md5(pg_get_functiondef(r.fn::regprocedure))<>r.fingerprint then raise exception 'unexpected definition for %',r.fn; end if;
 end loop;
end $$;

-- Same order as a member's send: messages first, then agents. Reads go on while this waits.
lock table public.longboard_chat_messages in share row exclusive mode;
alter table public.chat_ai_calls add column draft_created boolean not null default false;
alter table public.chat_agents add column reply_mode text not null default 'off' check(reply_mode in ('off','ask','post'));
alter table public.chat_ai_messages add column draft jsonb, add column draft_family uuid,
 drop constraint chat_ai_messages_check1,
 add constraint chat_ai_message_shape check(
  (author='owner' and client_id is not null and reply_to is null and draft is null) or
  (author='ai' and client_id is null and ((reply_to is not null and draft is null) or
   (reply_to is null and draft is not null and draft_family is not null))));
create index chat_ai_waiting on public.chat_ai_messages(agent_id) where draft->>'state'='waiting';

-- No text or account foreign key. Retain bylines and usage through moderation.
create table public.chat_ai_posts(
 client_id uuid primary key, agent_id uuid not null, root_id uuid not null, room text not null,
 name text not null, message_id uuid unique, post_seq bigint, posted_at timestamptz not null default clock_timestamp()
);
create index chat_ai_recent_posts on public.chat_ai_posts(agent_id,posted_at);
create index chat_ai_thread_posts on public.chat_ai_posts(agent_id,root_id,post_seq);
alter table public.chat_ai_posts enable row level security;
revoke all on public.chat_ai_posts from public,anon,authenticated,service_role;

create function public.chat_ai_public_reply(mid uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select from public.chat_ai_posts where message_id=mid)
$$;
revoke all on function public.chat_ai_public_reply(uuid) from public,anon,authenticated;
grant execute on function public.chat_ai_public_reply(uuid) to service_role;

-- Covers moderation, account cleanup and bulk deletes. AFTER, because a BEFORE trigger that deletes a reply
-- makes a statement fail that deletes the root and the reply together. Triggers fire in name order and the
-- foreign key's own are called RI_..., so the capital A runs before ON DELETE SET NULL loses the parent.
create function public.chat_ai_remove_replies() returns trigger language plpgsql security definer set search_path='' as $$
begin
 delete from public.longboard_chat_messages m where m.reply_to_id=old.id
  and m.agent_id is not null and public.chat_ai_public_reply(m.id);
 return null;
end $$;
revoke all on function public.chat_ai_remove_replies() from public,anon,authenticated,service_role;
create trigger "A_chat_ai_remove_replies" after delete on public.longboard_chat_messages
 for each row when (old.reply_to_id is null) execute function public.chat_ai_remove_replies();

-- Only service workers read this view. Preserve the usual developer-agent input.
create view public.chat_model_room_messages with (security_invoker=true) as
 select m.* from public.longboard_chat_messages m where m.agent_id is null or not public.chat_ai_public_reply(m.id);
revoke all on public.chat_model_room_messages from public,anon,authenticated;
grant select on public.chat_model_room_messages to service_role;

do $$
declare r record; source text;
begin
 for r in select * from (values
  ('public.chat_room_message_pins_list(uuid,text)',$old$'memberId',m.member_id,$old$,$new$'memberId',case when m.agent_id is null then m.member_id end,$new$),
  ('public.chat_room_message_pins_list(uuid,text)',$old$case when m.bot_slug is null then coalesce(member.display_name,m.author_label)$old$,$new$case when m.agent_id is null and m.bot_slug is null then coalesce(member.display_name,m.author_label)$new$),
  ('public.chat_room_message_pins_list(uuid,text)',$old$  ) item$old$,$new$  ) || case when m.agent_id is null then '{}'::jsonb else jsonb_build_object('agent',
   jsonb_build_object('id',m.agent_id,'name',m.author_label,'owner',coalesce(member.display_name,'')) ||
   case when public.chat_ai_public_reply(m.id) then '{"kind":"personal"}'::jsonb else '{}'::jsonb end) end item$new$),
  ('public.chat_thread_summaries(text,uuid[])',$old$    jsonb_build_object('member', r.member_id, 'guest', r.guest_id, 'bot', r.bot_slug, 'name', case when r.bot_slug is null then coalesce(n.display_name, r.author_label) else r.author_label end)$old$,$new$    case when r.agent_id is not null then jsonb_build_object('agent',r.agent_id,'name',r.author_label)
     else jsonb_build_object('member', r.member_id, 'guest', r.guest_id, 'bot', r.bot_slug, 'name', case when r.bot_slug is null then coalesce(n.display_name, r.author_label) else r.author_label end) end$new$),
  ('public.chat_room_events_after(text,bigint,integer)',$old$'member_id', m.member_id, 'author_label', m.author_label$old$,$new$'member_id', m.member_id, 'agent_id', m.agent_id, 'author_label', m.author_label$new$),
  ('public.send_chat_room_message(uuid,text,text,uuid,uuid[],uuid)',$old$where guest_id=member.id and created_at>=clock_timestamp()-interval '10 minutes'$old$,$new$where guest_id=member.id and created_at>=clock_timestamp()-interval '10 minutes'
    and (agent_id is null or nullif(current_setting('chat.personal_send',true),'') is not null
     or nullif(current_setting('chat.agent_id',true),'') is not null or not public.chat_ai_public_reply(id))$new$),
  ('public.chat_agent_stamp_message()',$old$begin
$old$,$new$begin
 -- A one-use permit exists only inside the locked personal publish transaction.
 if nullif(current_setting('chat.personal_send',true),'') is not null then
  update public.chat_ai_posts p set message_id=new.id,post_seq=new.unread_seq
   from public.chat_agents a,public.longboard_chat_members m
   where p.client_id=new.client_id and p.client_id::text=current_setting('chat.personal_send',true)
    and p.message_id is null and a.id=p.agent_id and a.kind='personal' and a.deleted_at is null
    and m.user_id=a.owner_id and m.id=new.member_id and new.guest_id=m.id
    and new.bot_slug is null and new.agent_id is null and p.root_id=new.reply_to_id and p.room=new.room_slug
    and exists(select from public.longboard_chat_messages r where r.id=p.root_id and r.member_id=m.id
     and r.reply_to_id is null and r.agent_id is null and r.bot_slug is null and not r.removed and r.deleted_at is null)
   returning p.agent_id,p.name into new.agent_id,new.author_label;
  if not found then raise exception 'agent_send_required'; end if;
  return new;
 end if;
$new$),
  ('public.record_chat_room_mentions()',$old$begin
$old$,$new$begin
 if new.agent_id is not null and public.chat_ai_public_reply(new.id) then return new; end if;
$new$),
  ('public.record_chat_message_tags()',$old$begin
$old$,$new$begin
 if new.agent_id is not null and public.chat_ai_public_reply(new.id) then return new; end if;
$new$),
  ('public.record_chat_agent_mentions()',$old$begin
$old$,$new$begin
 if new.agent_id is not null and public.chat_ai_public_reply(new.id) then return new; end if;
$new$),
  ('public.prepare_chat_buddy_status()',$old$begin
$old$,$new$begin
 if new.agent_id is not null and public.chat_ai_public_reply(new.id) then return new; end if;
$new$),
  ('public.record_chat_room_replies()',$old$begin
$old$,$new$begin
 if new.agent_id is not null and public.chat_ai_public_reply(new.id) then
  insert into public.chat_room_mentions(account_id,message_id,room_slug,category,thread_root_id)
   select user_id,new.id,new.room_slug,'reply',new.reply_to_id from public.longboard_chat_members where id=new.member_id;
  return new;
 end if;
$new$),
  ('public.change_chat_message(uuid,uuid,text,text,text,text,boolean,integer)',$old$ if p_action='edit' then
$old$,$new$ if p_action='edit' then
  if m.agent_id is not null and public.chat_ai_public_reply(m.id) then raise exception 'message_forbidden'; end if;
$new$),
  ('public.chat_room_unread(uuid,text[])',$old$and m.member_id is distinct from (select id from me)$old$,$new$and m.member_id is distinct from (select id from me)
  and (m.agent_id is null or not public.chat_ai_public_reply(m.id))$new$),
  ('public.chat_activity_inbox(uuid,text[])',$old$left(coalesce(sender.display_name,m.author_label),100) author_label,m.body,$old$,$new$left(case when m.agent_id is not null and public.chat_ai_public_reply(m.id) then m.author_label
    else coalesce(sender.display_name,m.author_label) end,100) author_label,
   case when m.agent_id is not null and public.chat_ai_public_reply(m.id) then m.author_label||' answered under your post' else m.body end as body,$new$),
  ('public.chat_ai_message(public.chat_ai_messages)',$old$'createdAt',m.created_at)$old$,$new$'createdAt',m.created_at)
  ||case when m.draft is null then '{}'::jsonb else jsonb_build_object('draft',m.draft) end$new$)
 ) v(fn,needle,replacement) loop
  source:=pg_get_functiondef(r.fn::regprocedure);
  if array_length(string_to_array(source,r.needle),1)<>2 then raise exception 'unexpected body for %',r.fn; end if;
  execute replace(source,r.needle,r.replacement);
 end loop;
end $$;
alter function public.chat_ai_settings(uuid,boolean,boolean,boolean,jsonb) rename to chat_ai_settings_before_replies;
revoke all on function public.chat_ai_settings_before_replies(uuid,boolean,boolean,boolean,jsonb) from service_role;
alter function public.chat_ai_call(text,boolean,text,jsonb) rename to chat_ai_call_before_replies;
revoke all on function public.chat_ai_call_before_replies(text,boolean,text,jsonb) from service_role;
alter function public.chat_ai_private(uuid,boolean,boolean,boolean,jsonb) rename to chat_ai_private_before_replies;
revoke all on function public.chat_ai_private_before_replies(uuid,boolean,boolean,boolean,jsonb) from service_role;
alter function public.chat_agent_message_identities(uuid[]) rename to chat_agent_message_identities_before_replies;
revoke all on function public.chat_agent_message_identities_before_replies(uuid[]) from service_role;

create function public.chat_agent_message_identities(p_ids uuid[])
returns table(message_id uuid,agent_id uuid,name text,owner_name text,kind text)
language sql stable security definer set search_path='' as $$
 select m.id,m.agent_id,coalesce(p.name,a.name),coalesce(o.display_name,''),
  case when p.message_id is not null then 'personal' else 'developer' end
 from public.longboard_chat_messages m left join public.chat_agents a on a.id=m.agent_id
 left join public.chat_ai_posts p on p.message_id=m.id
 left join public.longboard_chat_members o on o.id=m.member_id
 where m.id=any(p_ids) and m.agent_id is not null and (p.message_id is not null or a.id is not null)
 and cardinality(p_ids)<=200
$$;

-- Public names use the chat normalization plus a compact comparison for
-- spacing, punctuation and common Greek/Cyrillic lookalikes.
create function public.chat_ai_name_key(label text) returns text
language sql immutable strict set search_path='' as $$
 select regexp_replace(lower(translate(normalize(label,NFKC),
  'АВЕКМНОРСТХУаеорсухіјѕΑΒΕΖΗΙΚΜΝΟΡΤΥΧορα','ABEKMHOPCTXYaeopcyxijsABEZHIKMNOPTYXopa')),
  '[^[:alnum:]]','','g')
$$;
create function public.chat_ai_name_available(aid uuid,label text) returns boolean
language sql stable set search_path='' as $$
 select k<>'' and k not in ('buddy','helper','longboard','longboardadmin','longboardbot','robbooker',
  'robbookerchat','robbookeradmin','robbookerbot','bookerchatupdates','livevideo','requestupdates',
  'aiinsights','gainers','runnerwatch','bookerstockclub','theoptionsguy','admin','staff','moderator','bookerapp')
  and not exists(select from public.longboard_chat_members where public.chat_ai_name_key(display_name)=k)
  and not exists(select from public.chat_agents where id<>aid and deleted_at is null
   and (kind='developer' or reply_mode<>'off') and public.chat_ai_name_key(name)=k)
 from (select public.chat_ai_name_key(label) k) x
$$;

create function public.chat_ai_public_name_guard() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.kind='personal' and new.reply_mode<>'off' then
  perform pg_advisory_xact_lock(hashtextextended('chat_ai_name:'||public.chat_ai_name_key(new.name),0));
  if not public.chat_ai_name_available(new.id,new.name) then raise exception 'ai_name_taken' using errcode='P4501'; end if;
 end if;
 return new;
end $$;
create trigger chat_ai_public_name before update of name,reply_mode on public.chat_agents
 for each row when (new.kind='personal' and (new.name<>old.name or new.reply_mode<>old.reply_mode))
 execute function public.chat_ai_public_name_guard();

-- Explicit writable rooms. Browser-only live chat, announcements and feeds
-- are never writable by a personal AI, including one connected by staff.
create function public.chat_ai_writable(ag public.chat_agents) returns text[]
language sql stable set search_path='' as $$
 select array(select r.room_slug from public.longboard_chat_room_state r
  where r.is_open and r.room_slug in ('main','social','shortscout','developers','lb-review','runner-watch',
   'webinars','rockwell','ic-chat','ic-webinar')
  and r.room_slug=any(public.chat_ai_rooms(ag.owner_id,ag.disabled_rooms))
  and public.chat_account_has_room(ag.owner_id,r.room_slug))
$$;

create function public.chat_ai_expire(ag public.chat_agents) returns void
language plpgsql set search_path='' as $$
declare rooms text[]:='{}';
begin
 if not exists(select from public.chat_ai_messages where agent_id=ag.id and draft->>'state'='waiting') then return; end if;
 if ag.reply_mode<>'off' and public.chat_ai_state(ag.owner_id,false,ag.id,null)='works' then
  rooms:=public.chat_ai_writable(ag);
 end if;
 update public.chat_ai_messages d set draft=jsonb_set(d.draft,'{state}','"expired"')
 where d.agent_id=ag.id and d.draft->>'state'='waiting' and (
  d.created_at<=clock_timestamp()-interval '24 hours' or not (d.draft->>'room'=any(rooms))
  or not exists(select from public.chat_ai_tokens k where k.agent_id=ag.id and k.family=d.draft_family
    and k.revoked_at is null and k.expires_at>clock_timestamp())
  or not exists(select from public.longboard_chat_messages m join public.longboard_chat_members me on me.id=m.member_id
   where m.id=(d.draft->>'root')::uuid and m.room_slug=d.draft->>'room' and me.user_id=ag.owner_id
    and m.reply_to_id is null and m.agent_id is null and m.bot_slug is null and not m.removed
    and m.deleted_at is null and m.created_at>=clock_timestamp()-interval '7 days'));
end $$;
create function public.chat_ai_expire_on_change() returns trigger language plpgsql security definer set search_path='' as $$
begin
 perform public.chat_ai_expire(new);
 return null;
end $$;
create trigger chat_ai_reply_access after update of owner_paused_at,admin_paused_at,disabled_rooms,deleted_at,reply_mode
 on public.chat_agents for each row when (new.kind='personal') execute function public.chat_ai_expire_on_change();

create function public.chat_ai_settings(actor uuid,admins boolean,session_longboard boolean,session_eligible boolean,patch jsonb)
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

create function public.chat_ai_remaining(aid uuid,root uuid,member uuid) returns int
language sql stable set search_path='' as $$
 select greatest(0,3-count(*)::int) from public.chat_ai_posts p where p.agent_id=aid and p.root_id=root
  and p.post_seq>coalesce((select max(unread_seq) from public.longboard_chat_messages
   where reply_to_id=root and member_id=member and agent_id is null and bot_slug is null and not removed and deleted_at is null),0)
$$;
create function public.chat_ai_post_link(room text,mid uuid) returns text language sql immutable set search_path='' as $$
 select 'https://chat.robbooker.com/chat?room='||room||'#chat-message-'||mid
$$;

-- All paths, including draft approval, enter here with the agent locked.
create function public.chat_ai_publish(aid uuid, target uuid, words text, approving boolean, family_id uuid, admins boolean)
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
 if not public.chat_ai_name_available(aid,ag.name) then return '{"error":"That name is taken. Choose another name for your AI."}'; end if;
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

create function public.chat_ai_call(bearer_hash text,admins boolean,tool_name text,args jsonb)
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
 if ag.reply_mode='off' then return '{"error":"Turn on replies in Your AI settings in the Booker App."}'; end if;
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

create function public.chat_ai_private(actor uuid,admins boolean,session_longboard boolean,session_eligible boolean,action jsonb)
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

create function public.chat_ai_admin(actor uuid,action jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
 if public.chat_agent_is_admin(actor) is not true then return null; end if;
 if action ? 'paused' then
  perform 1 from public.chat_agents where id=(action->>'agent')::uuid and kind='personal' and deleted_at is null for update;
  if not found then return null; end if;
  return public.chat_agent_admin_pause(actor,(action->>'agent')::uuid,(action->>'paused')::boolean);
 end if;
 if action<>'{"list":true}'::jsonb then return null; end if;
 return jsonb_build_object('agents',coalesce((select jsonb_agg(jsonb_build_object(
  'id',a.id,'owner',m.display_name,'name',a.name,'replies',a.reply_mode,
  'paused',a.owner_paused_at is not null or a.admin_paused_at is not null,'adminPaused',a.admin_paused_at is not null,
  'connectedApp',(select coalesce(nullif(c.name,''),c.client_id) from public.chat_ai_tokens k
   join public.chat_ai_clients c using(client_id) where k.agent_id=a.id and k.revoked_at is null and k.expires_at>now() limit 1),
  'replies7d',(select count(*) from public.chat_ai_posts p where p.agent_id=a.id and p.posted_at>=now()-interval '7 days'),
  'lastSeen',(select max(called_at) from public.chat_ai_calls where agent_id=a.id)) order by m.display_name,a.id)
  from public.chat_agents a join public.longboard_chat_members m on m.user_id=a.owner_id and m.merged_into is null
  where a.kind='personal' and a.deleted_at is null),'[]'::jsonb));
end $$;

revoke all on function public.chat_ai_name_key(text),public.chat_ai_name_available(uuid,text),public.chat_ai_public_name_guard(),
 public.chat_ai_writable(public.chat_agents),public.chat_ai_expire(public.chat_agents),public.chat_ai_expire_on_change(),
 public.chat_ai_remaining(uuid,uuid,uuid),public.chat_ai_post_link(text,uuid),
 public.chat_ai_publish(uuid,uuid,text,boolean,uuid,boolean) from public,anon,authenticated,service_role;
revoke all on function public.chat_agent_message_identities(uuid[]),public.chat_ai_admin(uuid,jsonb),
 public.chat_ai_settings(uuid,boolean,boolean,boolean,jsonb),public.chat_ai_private(uuid,boolean,boolean,boolean,jsonb),
 public.chat_ai_call(text,boolean,text,jsonb) from public,anon,authenticated;
grant execute on function public.chat_agent_message_identities(uuid[]),public.chat_ai_admin(uuid,jsonb),
 public.chat_ai_settings(uuid,boolean,boolean,boolean,jsonb),public.chat_ai_private(uuid,boolean,boolean,boolean,jsonb),
 public.chat_ai_call(text,boolean,text,jsonb) to service_role;
commit;
