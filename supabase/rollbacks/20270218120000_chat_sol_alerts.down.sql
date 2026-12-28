-- If sol_copies_have_replies is raised, roll back the failed transaction.
-- Preserve the replies first. With operator approval detach them (set reply_to_id
-- to null for replies to these two copy IDs), then retry the entire rollback.
-- Remove the three posts together. Refuse to delete member replies.
begin;
set local lock_timeout='5s';
do $$ begin
 if exists(select from public.longboard_chat_messages m join public.chat_sol_alerts a
   on m.reply_to_id in (a.shortscout_message_id,a.ic_message_id))
 then raise exception 'sol_copies_have_replies'; end if;
end $$;
drop trigger chat_sol_source_guard on public.longboard_chat_messages;
drop function public.enforce_chat_sol_source();
drop function public.ingest_chat_sol_alert(text,text,timestamptz,text,text,jsonb);
drop function public.log_chat_sol_inbox(text,text,text,text);
drop function public.save_chat_sol_authentication(text,text,jsonb);
delete from public.longboard_chat_messages m using public.chat_sol_alerts a
 where m.id in (a.shortscout_message_id,a.ic_message_id);
set constraints all immediate;
drop table public.chat_sol_alerts, public.chat_sol_inbox_log;
delete from public.chat_push_jobs j where j.kind='room' and exists(select 1 from public.chat_room_mentions n where n.id=j.source_id and n.room_slug='sol-alerts');
delete from public.chat_room_mentions where room_slug='sol-alerts';
delete from public.chat_message_actions where room_slug='sol-alerts';
delete from public.chat_stage_broadcast_copies where room_slug='sol-alerts';
delete from public.longboard_chat_messages where room_slug='sol-alerts';
delete from public.chat_room_reads where room_slug='sol-alerts';
delete from public.chat_favorites where room_slug='sol-alerts';
delete from public.chat_conversation_pins where room_slug='sol-alerts';
delete from public.chat_room_notification_levels where room_slug='sol-alerts';
delete from public.chat_login_requests where return_room='sol-alerts';
delete from public.chat_attachments where room_slug='sol-alerts';
delete from public.chat_room_message_pins where room_slug='sol-alerts';
delete from public.longboard_chat_admin_events where room_slug='sol-alerts';
delete from public.longboard_chat_room_event_tombstones where room_slug='sol-alerts';
delete from public.longboard_chat_room_reaction_events where room_slug='sol-alerts';
delete from public.longboard_chat_room_event_heads where room_slug='sol-alerts';
delete from public.longboard_chat_room_state where room_slug='sol-alerts';

-- Validate every original definition and every replacement before applying any patch.
do $$
declare
 r record; src text; target regclass; ddl text[]:='{}'; command text;
begin
 for r in select * from (values
  ('change_chat_message','20d3b67a094a00b2e89e571581c28d51',1,1,$q$ -- Serialize with ingest before looking up the target. Copies can touch the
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
 perform public.lock_chat_message_ancestors(p_message,p_room);$q$,$q$ perform public.lock_chat_message_ancestors(p_message,p_room);$q$),
  ('change_chat_message','20d3b67a094a00b2e89e571581c28d51',2,1,$q$,'options-alerts','sol-alerts'$q$,$q$,'options-alerts'$q$),
  ('chat_account_has_room','ecb84abd9d53e38a7e4abb6cd3c80311',1,1,$q$when p_room='sol-alerts' and exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account) then false
  when exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account) then exists$q$,$q$when exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account) then exists$q$),
  ('chat_account_has_room','ecb84abd9d53e38a7e4abb6cd3c80311',2,2,$q$'ic-chat','sol-alerts',$q$,$q$'ic-chat',$q$),
  ('chat_account_room_recipient_eligible','3a267b8a47d0d0d3b8b0f8bc2804c6cc',1,1,$q$when p_room='sol-alerts' and exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account) then false
  when exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account) then exists$q$,$q$when exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account) then exists$q$),
  ('chat_account_room_recipient_eligible','3a267b8a47d0d0d3b8b0f8bc2804c6cc',2,2,$q$'ic-chat','sol-alerts',$q$,$q$'ic-chat',$q$),
  ('chat_activity_counts','13c9e435f98476994dd5f139e94fc68c',1,1,$q$,'options-alerts','sol-alerts'$q$,$q$,'options-alerts'$q$),
  ('chat_activity_inbox','a70c6cf5a290b2797f96bd675071064a',1,1,$q$,'options-alerts','sol-alerts'$q$,$q$,'options-alerts'$q$),
  ('chat_ai_room_call','cf6acfdccdcaa70f055bceefed78818e',1,1,$q$,'options-alerts','sol-alerts'$q$,$q$,'options-alerts'$q$),
  ('chat_personal_ai_account_rooms','80e046254157458cb071b5329bbb4825',1,1,$q$when u.room='sol-alerts' and exists(select 1 from bot) then false
  when exists(select 1 from bot) then exists$q$,$q$when exists(select 1 from bot) then exists$q$),
  ('chat_personal_ai_account_rooms','80e046254157458cb071b5329bbb4825',2,2,$q$'ic-chat','sol-alerts',$q$,$q$'ic-chat',$q$),
  ('chat_push_target','386528ccc7a92d864c0d2e5790aa81ed',1,1,$q$.room_slug in ('options-alerts','sol-alerts')$q$,$q$.room_slug='options-alerts'$q$),
  ('chat_stage_broadcast_copy_post','6315826b82d48950cfb276e2a30386d1',1,1,$q$p_rooms[i] in ('options-alerts','sol-alerts')$q$,$q$p_rooms[i]='options-alerts'$q$),
  ('enforce_chat_announcement_writer','ddb61d8773c776f16ab63f395d8a8e96',1,1,$q$.room_slug in ('options-alerts','sol-alerts')$q$,$q$.room_slug='options-alerts'$q$),
  ('enforce_chat_announcement_writer','ddb61d8773c776f16ab63f395d8a8e96',2,1,$q$,'options-alerts','sol-alerts'$q$,$q$,'options-alerts'$q$),
  ('longboard_chat_room_member_count','790f529ba31a1b59454157bf142f3c69',1,1,$q$,'options-alerts','sol-alerts'$q$,$q$,'options-alerts'$q$),
  ('longboard_chat_room_member_names','e5a2433cbb56c9533d457630f2472f8c',1,1,$q$,'options-alerts','sol-alerts'$q$,$q$,'options-alerts'$q$),
  ('longboard_chat_room_members','20057122b08a1483ed456c1942fa5b6d',1,1,$q$,'options-alerts','sol-alerts'$q$,$q$,'options-alerts'$q$),
  ('longboard_chat_room_members_ordered','a327491aa0f9d1516fa4be8b93dbde41',1,1,$q$,'options-alerts','sol-alerts'$q$,$q$,'options-alerts'$q$),
  ('notify_chat_announcement','df23d1fa12a317554fad0fd00737b152',1,1,$q$.room_slug in ('options-alerts','sol-alerts')$q$,$q$.room_slug='options-alerts'$q$),
  ('notify_chat_announcement','df23d1fa12a317554fad0fd00737b152',2,1,$q$,'options-alerts','sol-alerts'$q$,$q$,'options-alerts'$q$),
  ('queue_chat_push','b797686d2040837700abf426a9f1b6d5',1,1,$q$.room_slug in ('options-alerts','sol-alerts')$q$,$q$.room_slug='options-alerts'$q$),
  ('queue_chat_push','b797686d2040837700abf426a9f1b6d5',2,1,$q$,'options-alerts','sol-alerts'$q$,$q$,'options-alerts'$q$),
  ('record_chat_room_mentions','629a19d0374ba184e3abd809b9f8dc2c',1,1,$q$,'options-alerts','sol-alerts'$q$,$q$,'options-alerts'$q$),
  ('longboard_chat_messages_actor_check','0531e48f8e61f298bfb0ff5e6042801b',1,1,$q$room_slug = ANY (ARRAY['options-alerts'::text, 'sol-alerts'::text, 'shortscout'::text, 'ic-chat'::text])$q$,$q$room_slug = 'options-alerts'::text$q$),
  ('longboard_chat_room_slug_check','c31969aeb1df85036a0a84a48638f4e5',1,1,$q$'options-alerts'::text, 'sol-alerts'::text$q$,$q$'options-alerts'::text$q$),
  ('chat_room_reads_room_slug_check','c31969aeb1df85036a0a84a48638f4e5',1,1,$q$'options-alerts'::text, 'sol-alerts'::text$q$,$q$'options-alerts'::text$q$),
  ('chat_favorites_room_slug_check','c31969aeb1df85036a0a84a48638f4e5',1,1,$q$'options-alerts'::text, 'sol-alerts'::text$q$,$q$'options-alerts'::text$q$),
  ('chat_conversation_pins_room_slug_check','b02f55d1b8c888b71bc5dbdc91749b0a',1,1,$q$'options-alerts'::text, 'sol-alerts'::text$q$,$q$'options-alerts'::text$q$),
  ('chat_room_notification_levels_room_slug_check','9ef91815147e2a6e1d220baf35791b20',1,1,$q$'options-alerts'::text, 'sol-alerts'::text$q$,$q$'options-alerts'::text$q$),
  ('chat_login_requests_return_room_check','6c12fdfefa53f2ec77f20f8a04c1928a',1,1,$q$'options-alerts'::text, 'sol-alerts'::text$q$,$q$'options-alerts'::text$q$),
  ('chat_attachments_room_slug_check','01788a5c89786fa6d8c8056f45ac19c7',1,1,$q$'options-alerts'::text, 'sol-alerts'::text$q$,$q$'options-alerts'::text$q$),
  ('chat_room_mentions_room_slug_check','2c83f56a43675d98378b9575d240356c',1,1,$q$'options-alerts'::text, 'sol-alerts'::text$q$,$q$'options-alerts'::text$q$),
  ('members read chat messages','d7514b0eb9fc4a2554d7bc751b95bdec',1,1,$q$'options-alerts'::text, 'sol-alerts'::text$q$,$q$'options-alerts'::text$q$)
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
commit;
