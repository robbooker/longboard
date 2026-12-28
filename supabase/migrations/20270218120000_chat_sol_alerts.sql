begin;
set local lock_timeout='5s';
-- Validate every original definition and every replacement before applying any patch.
do $$
declare
 r record; src text; target regclass; ddl text[]:='{}'; command text;
begin
 for r in select * from (values
  ('change_chat_message','73a00c39da871b5541da939aab4ef777',1,1,$q$,'options-alerts'$q$,$q$,'options-alerts','sol-alerts'$q$),
  ('change_chat_message','73a00c39da871b5541da939aab4ef777',2,1,$q$ perform public.lock_chat_message_ancestors(p_message,p_room);$q$,$q$ -- Serialize with ingest before looking up the target. Copies can touch the
 -- same room event counters in a different order during a cascading delete.
 if p_action='delete' and p_admin and p_room in ('sol-alerts','shortscout','ic-chat') then
  perform pg_advisory_xact_lock(hashtext('chat_sol_alerts'));
 end if;
 if p_room in ('sol-alerts','shortscout','ic-chat') and exists(
   select from public.longboard_chat_messages where id=p_message and room_slug=p_room and bot_slug='options'
 ) then
  if p_action<>'delete' or p_admin is not true or not exists(
    select from public.profiles where id=p_actor and role='admin'
  ) then raise exception 'message_forbidden'; end if;
  declare alert record;
  begin
   update public.chat_sol_alerts set removed_at=now()
    where removed_at is null and (message_id=p_message or shortscout_message_id=p_message or ic_message_id=p_message)
    returning * into alert;
   if not found then raise exception 'message_not_found'; end if;
   -- As for ordinary admin moderation, hard delete and let the reply FK clear each parent link.
   with deleted as (
    delete from public.longboard_chat_messages
    where id in (alert.message_id,alert.shortscout_message_id,alert.ic_message_id)
    returning id,room_slug
   )
   insert into public.chat_message_actions(message_id,room_slug,actor_id,action)
    select id,room_slug,p_actor,'admin_delete' from deleted;
   return jsonb_build_object('deletedId',p_message,'message',null,'solRemoved',true,
    'rooms',array_remove(array['sol-alerts',case when alert.shortscout_message_id is not null then 'shortscout' end,
     case when alert.ic_message_id is not null then 'ic-chat' end],null));
  end;
 end if;
 perform public.lock_chat_message_ancestors(p_message,p_room);$q$),
  ('chat_account_has_room','974dade57f33c71901dd150f0046df84',1,2,$q$'ic-chat',$q$,$q$'ic-chat','sol-alerts',$q$),
  ('chat_account_has_room','974dade57f33c71901dd150f0046df84',2,1,$q$when exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account) then exists$q$,$q$when p_room='sol-alerts' and exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account) then false
  when exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account) then exists$q$),
  ('chat_account_room_recipient_eligible','9359ece754cd81fc2d838c6f3b724e35',1,2,$q$'ic-chat',$q$,$q$'ic-chat','sol-alerts',$q$),
  ('chat_account_room_recipient_eligible','9359ece754cd81fc2d838c6f3b724e35',2,1,$q$when exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account) then exists$q$,$q$when p_room='sol-alerts' and exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account) then false
  when exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account) then exists$q$),
  ('chat_activity_counts','3bc61551bfd1242743518512b2d8d095',1,1,$q$,'options-alerts'$q$,$q$,'options-alerts','sol-alerts'$q$),
  ('chat_activity_inbox','d49320b0e4813489a91a0fb783a7d073',1,1,$q$,'options-alerts'$q$,$q$,'options-alerts','sol-alerts'$q$),
  ('chat_ai_room_call','7ef8fb3c4fe361aeee01eb8af316348c',1,1,$q$,'options-alerts'$q$,$q$,'options-alerts','sol-alerts'$q$),
  ('chat_personal_ai_account_rooms','81e340150525dff9d26bb10cb87e0b07',1,2,$q$'ic-chat',$q$,$q$'ic-chat','sol-alerts',$q$),
  ('chat_personal_ai_account_rooms','81e340150525dff9d26bb10cb87e0b07',2,1,$q$when exists(select 1 from bot) then exists$q$,$q$when u.room='sol-alerts' and exists(select 1 from bot) then false
  when exists(select 1 from bot) then exists$q$),
  ('chat_push_target','d268fa6eba2181f2f4160c77eb0d8c78',1,1,$q$.room_slug='options-alerts'$q$,$q$.room_slug in ('options-alerts','sol-alerts')$q$),
  ('chat_stage_broadcast_copy_post','1f42ff0f14234a018ee04e58d6f2db28',1,1,$q$p_rooms[i]='options-alerts'$q$,$q$p_rooms[i] in ('options-alerts','sol-alerts')$q$),
  ('enforce_chat_announcement_writer','6199e0c253b1f982ed0ca96571dcc21e',1,1,$q$,'options-alerts'$q$,$q$,'options-alerts','sol-alerts'$q$),
  ('enforce_chat_announcement_writer','6199e0c253b1f982ed0ca96571dcc21e',2,1,$q$.room_slug='options-alerts'$q$,$q$.room_slug in ('options-alerts','sol-alerts')$q$),
  ('longboard_chat_room_member_count','a739dad6a8b7e3429dd07941d342808a',1,1,$q$,'options-alerts'$q$,$q$,'options-alerts','sol-alerts'$q$),
  ('longboard_chat_room_member_names','ef0e0458c9854ec7f19bcb71fa1056a9',1,1,$q$,'options-alerts'$q$,$q$,'options-alerts','sol-alerts'$q$),
  ('longboard_chat_room_members','5fb0c01c55ac8f2cdb28e90a1acf4a4f',1,1,$q$,'options-alerts'$q$,$q$,'options-alerts','sol-alerts'$q$),
  ('longboard_chat_room_members_ordered','fb4982006b6267c0e4da341e451212a2',1,1,$q$,'options-alerts'$q$,$q$,'options-alerts','sol-alerts'$q$),
  ('notify_chat_announcement','0f922952e22beea7bf5ae1c136250902',1,1,$q$,'options-alerts'$q$,$q$,'options-alerts','sol-alerts'$q$),
  ('notify_chat_announcement','0f922952e22beea7bf5ae1c136250902',2,1,$q$.room_slug='options-alerts'$q$,$q$.room_slug in ('options-alerts','sol-alerts')$q$),
  ('queue_chat_push','763630a3b201d1936d38a1677e9d885b',1,1,$q$,'options-alerts'$q$,$q$,'options-alerts','sol-alerts'$q$),
  ('queue_chat_push','763630a3b201d1936d38a1677e9d885b',2,1,$q$.room_slug='options-alerts'$q$,$q$.room_slug in ('options-alerts','sol-alerts')$q$),
  ('record_chat_room_mentions','6fd80fcbf7e67861e0076a98ede157ff',1,1,$q$,'options-alerts'$q$,$q$,'options-alerts','sol-alerts'$q$),
  ('longboard_chat_messages_actor_check','6e3553ae74b26b53701c728e4718a3de',1,1,$q$room_slug = 'options-alerts'::text$q$,$q$room_slug = ANY (ARRAY['options-alerts'::text, 'sol-alerts'::text, 'shortscout'::text, 'ic-chat'::text])$q$),
  ('longboard_chat_room_slug_check','1de1b5152ab55483a4b183c9f0345b00',1,1,$q$'options-alerts'::text$q$,$q$'options-alerts'::text, 'sol-alerts'::text$q$),
  ('chat_room_reads_room_slug_check','1de1b5152ab55483a4b183c9f0345b00',1,1,$q$'options-alerts'::text$q$,$q$'options-alerts'::text, 'sol-alerts'::text$q$),
  ('chat_favorites_room_slug_check','1de1b5152ab55483a4b183c9f0345b00',1,1,$q$'options-alerts'::text$q$,$q$'options-alerts'::text, 'sol-alerts'::text$q$),
  ('chat_conversation_pins_room_slug_check','a36ca074a3309b1860b7f1899afd2ca6',1,1,$q$'options-alerts'::text$q$,$q$'options-alerts'::text, 'sol-alerts'::text$q$),
  ('chat_room_notification_levels_room_slug_check','1657a6b877a460d932e6491fe165ff49',1,1,$q$'options-alerts'::text$q$,$q$'options-alerts'::text, 'sol-alerts'::text$q$),
  ('chat_login_requests_return_room_check','eef8c5db9e29b36d4b9ec9920e1ce14f',1,1,$q$'options-alerts'::text$q$,$q$'options-alerts'::text, 'sol-alerts'::text$q$),
  ('chat_attachments_room_slug_check','a8aa0cb3f32fe77709eb2cdf5b701de2',1,1,$q$'options-alerts'::text$q$,$q$'options-alerts'::text, 'sol-alerts'::text$q$),
  ('chat_room_mentions_room_slug_check','cd64a1fdfa3953ceaabc867e97a9180c',1,1,$q$'options-alerts'::text$q$,$q$'options-alerts'::text, 'sol-alerts'::text$q$),
  ('members read chat messages','cf3e2fa6d3da995ba8fae6d15b7822d6',1,1,$q$'options-alerts'::text$q$,$q$'options-alerts'::text, 'sol-alerts'::text$q$)
 ) v(item,fingerprint,step,hits,needle,replacement) order by item,step loop
  if r.step=1 then
   if r.item='members read chat messages' then
    select qual into src from pg_policies where schemaname='public'
     and tablename='longboard_chat_messages' and policyname=r.item;
   elsif right(r.item,6)='_check' then
    select conrelid::regclass,pg_get_constraintdef(oid) into target,src
     from pg_constraint where connamespace='public'::regnamespace and conname=r.item;
   else
    src:=pg_get_functiondef(to_regproc('public.'||r.item));
   end if;
   if md5(src) is distinct from r.fingerprint then
    raise exception 'SOL Alerts: unexpected definition for %',r.item;
   end if;
  end if;
  if (length(src)-length(replace(src,r.needle,'')))/length(r.needle)<>r.hits then
   raise exception 'SOL Alerts: expected % matches in % at step %',r.hits,r.item,r.step;
  end if;
  src:=replace(src,r.needle,r.replacement);
  if r.item='members read chat messages' then
   command:=format('alter policy %I on public.longboard_chat_messages using (%s)',r.item,src);
  elsif right(r.item,6)='_check' then
   command:=format('alter table %s drop constraint %I, add constraint %I %s',target,r.item,r.item,src);
  else
   command:=src;
  end if;
  if r.step=1 then ddl:=array_append(ddl,command);
  else ddl[cardinality(ddl)]:=command; end if;
 end loop;
 foreach command in array ddl loop execute command; end loop;
end $$;

insert into public.longboard_chat_room_state(id,room_slug) values(27,'sol-alerts');

create table public.chat_sol_alerts (
 ticker text not null check(ticker ~ '^[A-Z]{1,6}([.][A-Z]{1,2})?$'),
 kind text not null check(kind in ('OPEN','NEW')),
 signal_at timestamptz not null,
 received_at timestamptz not null default now(),
 email_id text not null,
 svix_id text not null,
 authentication jsonb,
 removed_at timestamptz,
 posted boolean not null,
 skipped_reason text check(skipped_reason in ('late','future','flood','paused')),
 message_id uuid unique references public.longboard_chat_messages(id) on delete set null deferrable initially deferred,
 shortscout_message_id uuid unique references public.longboard_chat_messages(id) on delete set null deferrable initially deferred,
 ic_message_id uuid unique references public.longboard_chat_messages(id) on delete set null deferrable initially deferred,
 primary key(ticker,kind,signal_at),
 check(posted = (skipped_reason is null))
);
create index chat_sol_recent on public.chat_sol_alerts(received_at) where posted;

create table public.chat_sol_inbox_log (
 arrival bigint generated always as identity,
 email_id text primary key,
 received_at timestamptz not null default clock_timestamp(),
 from_address text not null,
 reason text not null check(reason in ('not_an_alert','dmarc')),
 subject text not null check(length(subject)<=300)
);
alter table public.chat_sol_alerts enable row level security;
alter table public.chat_sol_inbox_log enable row level security;
revoke all on public.chat_sol_alerts, public.chat_sol_inbox_log from public,anon,authenticated,service_role;
grant select on public.chat_sol_alerts, public.chat_sol_inbox_log to service_role;

-- change_chat_message may mark the ledger entry removed, never alter its identity.
grant update(removed_at) on public.chat_sol_alerts to service_role;

create function public.save_chat_sol_authentication(p_email_id text,p_svix_id text,p_authentication jsonb)
returns void language sql security definer set search_path='' as $$
 update public.chat_sol_alerts set authentication=p_authentication
 where email_id=p_email_id and svix_id=p_svix_id and authentication is null;
$$;

create function public.log_chat_sol_inbox(p_email_id text,p_from text,p_subject text,p_reason text default 'not_an_alert')
returns void language plpgsql security definer set search_path='' as $$
begin
 perform pg_advisory_xact_lock(hashtext('chat_sol_inbox_log'));
 insert into public.chat_sol_inbox_log(email_id,from_address,subject,reason)
 values(p_email_id,p_from,left(p_subject,300),p_reason) on conflict do nothing;
 delete from public.chat_sol_inbox_log where email_id in
  (select email_id from public.chat_sol_inbox_log order by arrival desc offset 100);
end $$;

-- Only ledger-backed posts, no replies in the feed. Leave ordinary replies to the copies alone.
create function public.enforce_chat_sol_source() returns trigger language plpgsql set search_path='' as $$
begin
 if tg_op='UPDATE' and (old.room_slug='sol-alerts' or
    (old.bot_slug='options' and old.room_slug in ('shortscout','ic-chat')))
 then raise exception 'sol_read_only'; end if;
 if new.room_slug='sol-alerts' or (new.bot_slug='options' and new.room_slug in ('shortscout','ic-chat')) then
  if tg_op<>'INSERT' or new.bot_slug is distinct from 'options' or new.author_label<>'SOL Alerts'
    or new.member_id is not null or new.guest_id is not null or new.agent_id is not null
    or new.reply_to_id is not null or cardinality(new.attachment_ids)>0
    or not exists(select from public.chat_sol_alerts a where a.posted and new.id=case new.room_slug
       when 'sol-alerts' then a.message_id when 'shortscout' then a.shortscout_message_id else a.ic_message_id end)
  then raise exception 'sol_read_only'; end if;
 end if;
 if new.reply_to_id is not null and exists(select from public.longboard_chat_messages
   where id=new.reply_to_id and room_slug='sol-alerts') then raise exception 'sol_read_only'; end if;
 return new;
end $$;
create trigger chat_sol_source_guard before insert or update on public.longboard_chat_messages
 for each row execute function public.enforce_chat_sol_source();

create function public.ingest_chat_sol_alert(p_ticker text,p_kind text,p_signal_at timestamptz,
 p_email_id text,p_svix_id text,p_authentication jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare reason text; a public.chat_sol_alerts; msg text; open_rooms text[];
begin
 perform pg_advisory_xact_lock(hashtext('chat_sol_alerts'));
 -- Keep the pause decisions stable through the message inserts and their open-room guards.
 open_rooms := array(
  select room_slug from public.longboard_chat_room_state
  where room_slug in ('sol-alerts','shortscout','ic-chat') and is_open
  order by id for share
 );
 reason := case
  when not ('sol-alerts'=any(open_rooms)) then 'paused'
  when p_signal_at < now()-interval '10 minutes' then 'late'
  when p_signal_at > now()+interval '2 minutes' then 'future'
  when (select count(*) from public.chat_sol_alerts where posted and received_at>=now()-interval '10 minutes')>=30 then 'flood'
 end;
 insert into public.chat_sol_alerts(ticker,kind,signal_at,email_id,svix_id,authentication,posted,skipped_reason,
  message_id,shortscout_message_id,ic_message_id)
 values(p_ticker,p_kind,p_signal_at,p_email_id,p_svix_id,p_authentication,reason is null,reason,
  case when reason is null then gen_random_uuid() end,
  case when reason is null and 'shortscout'=any(open_rooms) then gen_random_uuid() end,
  case when reason is null and 'ic-chat'=any(open_rooms) then gen_random_uuid() end)
 on conflict do nothing returning * into a;
 if not found then return jsonb_build_object('duplicate',true); end if;
 if reason is not null then return jsonb_build_object('duplicate',false,'posted',false,'skipped_reason',reason); end if;
 msg := 'SOL Alert: '||p_ticker||', '||p_kind||' signal at '||
  to_char(p_signal_at at time zone 'America/New_York','FMHH12:MI:SS AM')||' ET';
 -- Only the announcement room rings. Top-level, memberless copies have no tags or reply target.
 insert into public.longboard_chat_messages(id,room_slug,author_label,body,bot_slug)
 select post.id,post.room,'SOL Alerts',msg,'options'
 from (values (a.message_id,'sol-alerts'),(a.shortscout_message_id,'shortscout'),(a.ic_message_id,'ic-chat'))
  as post(id,room)
 where post.id is not null;
 return jsonb_build_object('duplicate',false,'posted',true,'messageId',a.message_id,'rooms',open_rooms);
end $$;

revoke all on function public.log_chat_sol_inbox(text,text,text,text),
 public.save_chat_sol_authentication(text,text,jsonb), public.enforce_chat_sol_source(),
 public.ingest_chat_sol_alert(text,text,timestamptz,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.log_chat_sol_inbox(text,text,text,text),
 public.save_chat_sol_authentication(text,text,jsonb), public.enforce_chat_sol_source(),
 public.ingest_chat_sol_alert(text,text,timestamptz,text,text,jsonb) to service_role;
commit;
