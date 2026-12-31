-- Takes the Inner Circle room away again. It refuses while members have written there.
begin;
set local lock_timeout='5s';
do $$ begin
 if exists(select from public.longboard_chat_messages where room_slug='bsc-inner-circle')
 then raise exception 'inner_circle_room_has_messages'; end if;
end $$;
delete from public.chat_push_jobs j where j.kind='room' and exists(select 1 from public.chat_room_mentions n where n.id=j.source_id and n.room_slug='bsc-inner-circle');
delete from public.chat_login_requests where return_room='bsc-inner-circle';
delete from public.chat_room_mentions where room_slug='bsc-inner-circle';
delete from public.chat_message_actions where room_slug='bsc-inner-circle';
delete from public.chat_stage_broadcast_copies where room_slug='bsc-inner-circle';
delete from public.chat_room_reads where room_slug='bsc-inner-circle';
delete from public.chat_favorites where room_slug='bsc-inner-circle';
delete from public.chat_conversation_pins where room_slug='bsc-inner-circle';
delete from public.chat_room_notification_levels where room_slug='bsc-inner-circle';
delete from public.chat_attachments where room_slug='bsc-inner-circle';
delete from public.chat_room_message_pins where room_slug='bsc-inner-circle';
delete from public.chat_room_summary_cache where room_slug='bsc-inner-circle';
delete from public.chat_summary_deliveries where room_slug='bsc-inner-circle';
delete from public.chat_webinar_series where room_slug='bsc-inner-circle';
delete from public.chat_webinar_dates where room_slug='bsc-inner-circle';
delete from public.longboard_chat_summaries where room_slug='bsc-inner-circle';
delete from public.longboard_chat_admin_events where room_slug='bsc-inner-circle';
delete from public.longboard_chat_room_event_tombstones where room_slug='bsc-inner-circle';
delete from public.longboard_chat_room_reaction_events where room_slug='bsc-inner-circle';
delete from public.longboard_chat_room_event_heads where room_slug='bsc-inner-circle';
delete from public.longboard_chat_room_state where room_slug='bsc-inner-circle';

-- Check every definition and every replacement before changing anything.
do $$
declare
 r record; src text; target regclass; ddl text[]:='{}'; command text;
begin
 for r in select * from (values
  ('chat_account_has_room','e7bea41d067ac97e45825d6ba8062cf9',1,1,$q$ -- BSC Inner Circle: an active 'bsc-inner-circle' entitlement (admins were answered above).
 when p_room='bsc-inner-circle' then public.member_account_has_entitlement(p_account,'bsc-inner-circle')
 -- #549: Public Webinar$q$,$q$ -- #549: Public Webinar$q$),
  ('chat_account_has_room','e7bea41d067ac97e45825d6ba8062cf9',2,1,$q$'sol-alerts','ic-webinar','bsc-inner-circle',$q$,$q$'sol-alerts','ic-webinar',$q$),
  ('chat_account_room_recipient_eligible','b2d56e25b4cce5c30676321e663afdf4',1,1,$q$ -- BSC Inner Circle: an active 'bsc-inner-circle' entitlement (admins were answered above).
 when p_room='bsc-inner-circle' then public.member_account_has_entitlement(p_account,'bsc-inner-circle')
 -- #549: Public Webinar$q$,$q$ -- #549: Public Webinar$q$),
  ('chat_account_room_recipient_eligible','b2d56e25b4cce5c30676321e663afdf4',2,1,$q$'sol-alerts','ic-webinar','bsc-inner-circle',$q$,$q$'sol-alerts','ic-webinar',$q$),
  ('chat_ai_writable','cd2594309c2aa5140e540ec4c1d3d71d',1,1,$q$'ic-webinar','bsc-inner-circle'$q$,$q$'ic-webinar'$q$),
  ('chat_attachments_room_slug_check','eb96a7530533ed3164190416a05629d6',1,1,$q$'ic-webinar'::text, 'bsc-inner-circle'::text$q$,$q$'ic-webinar'::text$q$),
  ('chat_conversation_pins_room_slug_check','f3217c4d70a018b68ad8d6d4759b7937',1,1,$q$'ic-webinar'::text, 'bsc-inner-circle'::text$q$,$q$'ic-webinar'::text$q$),
  ('chat_favorites_room_slug_check','fee135b992982a8133572d65084e3210',1,1,$q$'ic-webinar'::text, 'bsc-inner-circle'::text$q$,$q$'ic-webinar'::text$q$),
  ('chat_login_requests_return_room_check','24228643b66d127b819f10eff5ead5c7',1,1,$q$'ic-webinar'::text, 'bsc-inner-circle'::text$q$,$q$'ic-webinar'::text$q$),
  ('chat_personal_ai_account_rooms','900b786af6e18880d103d15fa44d7b8a',1,1,$q$  -- BSC Inner Circle: an active 'bsc-inner-circle' entitlement (admins were answered above).
  when u.room='bsc-inner-circle' then public.member_account_has_entitlement(p_account,'bsc-inner-circle')
  -- #549: Public Webinar$q$,$q$  -- #549: Public Webinar$q$),
  ('chat_personal_ai_account_rooms','900b786af6e18880d103d15fa44d7b8a',2,1,$q$'sol-alerts','ic-webinar','bsc-inner-circle',$q$,$q$'sol-alerts','ic-webinar',$q$),
  ('chat_room_mentions_room_slug_check','5b346dbfde5d21f886083f72914a712f',1,1,$q$'ic-webinar'::text, 'bsc-inner-circle'::text$q$,$q$'ic-webinar'::text$q$),
  ('chat_room_notification_levels_room_slug_check','7a8d153c5c138e333f6f93a79bbd2d98',1,1,$q$'ic-webinar'::text, 'bsc-inner-circle'::text$q$,$q$'ic-webinar'::text$q$),
  ('chat_room_reads_room_slug_check','fee135b992982a8133572d65084e3210',1,1,$q$'ic-webinar'::text, 'bsc-inner-circle'::text$q$,$q$'ic-webinar'::text$q$),
  ('chat_room_summary_cache_room_slug_check','059c0136cc48226b8f2f7b1907ee6cd6',1,1,$q$'ic-webinar'::text, 'bsc-inner-circle'::text$q$,$q$'ic-webinar'::text$q$),
  ('chat_stage_broadcast_copy_post','b52caf91628421dce77735128f0b75bf',1,1,$q$p_rooms[i] in ('options-alerts','sol-alerts','bsc-inner-circle')$q$,$q$p_rooms[i] in ('options-alerts','sol-alerts')$q$),
  ('chat_stage_broadcast_copy_post','b52caf91628421dce77735128f0b75bf',2,1,$q$b.room_slug in ('ic-webinar','bsc-inner-circle')$q$,$q$b.room_slug='ic-webinar'$q$),
  ('chat_summary_deliveries_room_slug_check','059c0136cc48226b8f2f7b1907ee6cd6',1,1,$q$'ic-webinar'::text, 'bsc-inner-circle'::text$q$,$q$'ic-webinar'::text$q$),
  ('chat_webinar_dates_room_slug_check','b422f64ee71e456dc352ed20347fe23a',1,1,$q$'ic-webinar'::text, 'bsc-inner-circle'::text$q$,$q$'ic-webinar'::text$q$),
  ('chat_webinar_series_room_slug_check','b422f64ee71e456dc352ed20347fe23a',1,1,$q$'ic-webinar'::text, 'bsc-inner-circle'::text$q$,$q$'ic-webinar'::text$q$),
  ('claim_longboard_chat_embeddings','7776be4cef7073ff4bead77face22854',1,1,$q$'ic-webinar','bsc-inner-circle'$q$,$q$'ic-webinar'$q$),
  ('longboard_chat_room_member_count','ba8f4ff91577c7c4314951be13aa7a4c',1,1,$q$'ic-webinar','bsc-inner-circle'$q$,$q$'ic-webinar'$q$),
  ('longboard_chat_room_member_names','9cea538357d12947c2682b27c6453ac9',1,1,$q$'ic-webinar','bsc-inner-circle'$q$,$q$'ic-webinar'$q$),
  ('longboard_chat_room_members','2d6443d044cdef552fe99b1eaf5e0863',1,1,$q$'ic-webinar','bsc-inner-circle'$q$,$q$'ic-webinar'$q$),
  ('longboard_chat_room_members_ordered','d206df5373ab038112ffaaca3d70ae7f',1,1,$q$'ic-webinar','bsc-inner-circle'$q$,$q$'ic-webinar'$q$),
  ('longboard_chat_room_slug_check','fee135b992982a8133572d65084e3210',1,1,$q$'ic-webinar'::text, 'bsc-inner-circle'::text$q$,$q$'ic-webinar'::text$q$),
  ('queue_chat_push','f5cfe7fc6f0e9a11e7a9a6297ea4eb07',1,1,$q$'ic-webinar','bsc-inner-circle'$q$,$q$'ic-webinar'$q$),
  ('queue_longboard_chat_embedding','4c9771ff2a3fd0cb3203f965eabef53e',1,1,$q$'ic-webinar','bsc-inner-circle'$q$,$q$'ic-webinar'$q$),
  ('search_longboard_chat','9db180092f48c0c78b0850249c72d9bf',1,1,$q$'ic-webinar','bsc-inner-circle'$q$,$q$'ic-webinar'$q$),
  ('search_longboard_chat_semantic','e6f38bf3d579bd82e2e6934096f35aec',1,2,$q$'ic-webinar','bsc-inner-circle'$q$,$q$'ic-webinar'$q$)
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
commit;
