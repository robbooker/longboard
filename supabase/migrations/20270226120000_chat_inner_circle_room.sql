-- The BSC Inner Circle room ('bsc-inner-circle', room_state id 28): the members-only Q&A
-- and the monthly masterclasses are held here.
--
-- Who can open it (read, post, reply, react, watch live video, be tagged): an account holding an
-- active 'bsc-inner-circle' entitlement (the Inner Circle add-on), and admins. Nobody else: not the
-- club alone, not Longboard, not SS Mastermind, and not IC Short Sellers, which is another membership.
-- lib/chatAccess.ts has the same rule (innerCircleRoomAccess).
--
-- What kind of room: an ordinary conversation and live-video room, set up like 'ic-webinar' (search,
-- summaries, phone push for tags and replies, a webinar schedule, members' own bots). Its live-video
-- notices are copied nowhere, and no other room's notice is copied into it.
-- The RLS policy "members read chat messages" is NOT changed: no browser reads this room's rows
-- directly (the app reads them with the service role after the access check, as for Rockwell).
--
-- Additive: each function and check constraint only learns the extra slug.
begin;
set local lock_timeout='5s';
-- Check every definition and every replacement before changing anything.
do $$
declare
 r record; src text; target regclass; ddl text[]:='{}'; command text;
begin
 for r in select * from (values
  ('chat_account_has_room','ecb84abd9d53e38a7e4abb6cd3c80311',1,1,$q$'sol-alerts','ic-webinar',$q$,$q$'sol-alerts','ic-webinar','bsc-inner-circle',$q$),
  ('chat_account_has_room','ecb84abd9d53e38a7e4abb6cd3c80311',2,1,$q$ -- #549: Public Webinar$q$,$q$ -- BSC Inner Circle: an active 'bsc-inner-circle' entitlement (admins were answered above).
 when p_room='bsc-inner-circle' then public.member_account_has_entitlement(p_account,'bsc-inner-circle')
 -- #549: Public Webinar$q$),
  ('chat_account_room_recipient_eligible','3a267b8a47d0d0d3b8b0f8bc2804c6cc',1,1,$q$'sol-alerts','ic-webinar',$q$,$q$'sol-alerts','ic-webinar','bsc-inner-circle',$q$),
  ('chat_account_room_recipient_eligible','3a267b8a47d0d0d3b8b0f8bc2804c6cc',2,1,$q$ -- #549: Public Webinar$q$,$q$ -- BSC Inner Circle: an active 'bsc-inner-circle' entitlement (admins were answered above).
 when p_room='bsc-inner-circle' then public.member_account_has_entitlement(p_account,'bsc-inner-circle')
 -- #549: Public Webinar$q$),
  ('chat_ai_writable','db51f8da14125b540993afeb68273966',1,1,$q$'ic-webinar'$q$,$q$'ic-webinar','bsc-inner-circle'$q$),
  ('chat_attachments_room_slug_check','01788a5c89786fa6d8c8056f45ac19c7',1,1,$q$'ic-webinar'::text$q$,$q$'ic-webinar'::text, 'bsc-inner-circle'::text$q$),
  ('chat_conversation_pins_room_slug_check','b02f55d1b8c888b71bc5dbdc91749b0a',1,1,$q$'ic-webinar'::text$q$,$q$'ic-webinar'::text, 'bsc-inner-circle'::text$q$),
  ('chat_favorites_room_slug_check','c31969aeb1df85036a0a84a48638f4e5',1,1,$q$'ic-webinar'::text$q$,$q$'ic-webinar'::text, 'bsc-inner-circle'::text$q$),
  ('chat_login_requests_return_room_check','6c12fdfefa53f2ec77f20f8a04c1928a',1,1,$q$'ic-webinar'::text$q$,$q$'ic-webinar'::text, 'bsc-inner-circle'::text$q$),
  ('chat_personal_ai_account_rooms','80e046254157458cb071b5329bbb4825',1,1,$q$'sol-alerts','ic-webinar',$q$,$q$'sol-alerts','ic-webinar','bsc-inner-circle',$q$),
  ('chat_personal_ai_account_rooms','80e046254157458cb071b5329bbb4825',2,1,$q$  -- #549: Public Webinar$q$,$q$  -- BSC Inner Circle: an active 'bsc-inner-circle' entitlement (admins were answered above).
  when u.room='bsc-inner-circle' then public.member_account_has_entitlement(p_account,'bsc-inner-circle')
  -- #549: Public Webinar$q$),
  ('chat_room_mentions_room_slug_check','2c83f56a43675d98378b9575d240356c',1,1,$q$'ic-webinar'::text$q$,$q$'ic-webinar'::text, 'bsc-inner-circle'::text$q$),
  ('chat_room_notification_levels_room_slug_check','9ef91815147e2a6e1d220baf35791b20',1,1,$q$'ic-webinar'::text$q$,$q$'ic-webinar'::text, 'bsc-inner-circle'::text$q$),
  ('chat_room_reads_room_slug_check','c31969aeb1df85036a0a84a48638f4e5',1,1,$q$'ic-webinar'::text$q$,$q$'ic-webinar'::text, 'bsc-inner-circle'::text$q$),
  ('chat_room_summary_cache_room_slug_check','cc7147bbe8c925298e1afffcab911aa2',1,1,$q$'ic-webinar'::text$q$,$q$'ic-webinar'::text, 'bsc-inner-circle'::text$q$),
  ('chat_stage_broadcast_copy_post','6315826b82d48950cfb276e2a30386d1',1,1,$q$b.room_slug='ic-webinar'$q$,$q$b.room_slug in ('ic-webinar','bsc-inner-circle')$q$),
  ('chat_stage_broadcast_copy_post','6315826b82d48950cfb276e2a30386d1',2,1,$q$p_rooms[i] in ('options-alerts','sol-alerts')$q$,$q$p_rooms[i] in ('options-alerts','sol-alerts','bsc-inner-circle')$q$),
  ('chat_summary_deliveries_room_slug_check','cc7147bbe8c925298e1afffcab911aa2',1,1,$q$'ic-webinar'::text$q$,$q$'ic-webinar'::text, 'bsc-inner-circle'::text$q$),
  ('chat_webinar_dates_room_slug_check','e52ff8166103dbde22d7a4e30b6d0009',1,1,$q$'ic-webinar'::text$q$,$q$'ic-webinar'::text, 'bsc-inner-circle'::text$q$),
  ('chat_webinar_series_room_slug_check','e52ff8166103dbde22d7a4e30b6d0009',1,1,$q$'ic-webinar'::text$q$,$q$'ic-webinar'::text, 'bsc-inner-circle'::text$q$),
  ('claim_longboard_chat_embeddings','bb1245bddc85540d4a5a81de666808f1',1,1,$q$'ic-webinar'$q$,$q$'ic-webinar','bsc-inner-circle'$q$),
  ('longboard_chat_room_member_count','790f529ba31a1b59454157bf142f3c69',1,1,$q$'ic-webinar'$q$,$q$'ic-webinar','bsc-inner-circle'$q$),
  ('longboard_chat_room_member_names','e5a2433cbb56c9533d457630f2472f8c',1,1,$q$'ic-webinar'$q$,$q$'ic-webinar','bsc-inner-circle'$q$),
  ('longboard_chat_room_members','20057122b08a1483ed456c1942fa5b6d',1,1,$q$'ic-webinar'$q$,$q$'ic-webinar','bsc-inner-circle'$q$),
  ('longboard_chat_room_members_ordered','a327491aa0f9d1516fa4be8b93dbde41',1,1,$q$'ic-webinar'$q$,$q$'ic-webinar','bsc-inner-circle'$q$),
  ('longboard_chat_room_slug_check','c31969aeb1df85036a0a84a48638f4e5',1,1,$q$'ic-webinar'::text$q$,$q$'ic-webinar'::text, 'bsc-inner-circle'::text$q$),
  ('queue_chat_push','b797686d2040837700abf426a9f1b6d5',1,1,$q$'ic-webinar'$q$,$q$'ic-webinar','bsc-inner-circle'$q$),
  ('queue_longboard_chat_embedding','49ff9b8137f633b4912b0eff50208bf0',1,1,$q$'ic-webinar'$q$,$q$'ic-webinar','bsc-inner-circle'$q$),
  ('search_longboard_chat','8140782b75947e5ff18dad2e847fdd17',1,1,$q$'ic-webinar'$q$,$q$'ic-webinar','bsc-inner-circle'$q$),
  ('search_longboard_chat_semantic','9dd7d57f9bb9130d83af81ac517af200',1,2,$q$'ic-webinar'$q$,$q$'ic-webinar','bsc-inner-circle'$q$)
 ) v(item,fingerprint,step,hits,needle,replacement) order by item,step loop
  if r.step=1 then
   if right(r.item,6)='_check' then
    select conrelid::regclass,pg_get_constraintdef(oid) into target,src
     from pg_constraint where connamespace='public'::regnamespace and conname=r.item;
   else
    src:=pg_get_functiondef(to_regproc('public.'||r.item));
   end if;
   -- The search extension's schema is left out of the fingerprint: some databases show it, some do not.
   if md5(replace(src,'extensions.vector','vector')) is distinct from r.fingerprint then
    raise exception 'Inner Circle room: unexpected definition for %',r.item;
   end if;
  end if;
  if (length(src)-length(replace(src,r.needle,'')))/length(r.needle)<>r.hits then
   raise exception 'Inner Circle room: expected % matches in % at step %',r.hits,r.item,r.step;
  end if;
  src:=replace(src,r.needle,r.replacement);
  if right(r.item,6)='_check' then
   command:=format('alter table %s drop constraint %I, add constraint %I %s',target,r.item,r.item,src);
  else
   command:=src;
  end if;
  if r.step=1 then ddl:=array_append(ddl,command);
  else ddl[cardinality(ddl)]:=command; end if;
 end loop;
 foreach command in array ddl loop execute command; end loop;
end $$;

insert into public.longboard_chat_room_state(id,room_slug) values(28,'bsc-inner-circle');
commit;
