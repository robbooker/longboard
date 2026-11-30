-- #546 IC Short Sellers: live video moves into ic-chat (ic-webinar retired from menus).
-- Updates public.chat_stage_broadcast_copy_post so an ic-chat live notice copies silently into
-- ic-announcements ONLY (never short-selling-news, never ic-webinar, never any non-IC room),
-- and no other room's broadcast copies into any of the four IC rooms.
--
-- Rollback: supabase/rollbacks/20261205120000_chat_ic_chat_stage_copy.down.sql.

-- Fail before changing anything if chat_stage_broadcast_copy_post drifted since #567.
do $$
declare
 actual text;
begin
 select md5(pg_get_functiondef(p.oid)) into actual
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.proname='chat_stage_broadcast_copy_post';
 if actual is distinct from '95b92fca2cd4323fae86db2f249fa8c7' then
  raise exception '20261205120000_chat_ic_chat_stage_copy: chat_stage_broadcast_copy_post is not the expected definition (got %, expected 95b92fca2cd4323fae86db2f249fa8c7)', actual;
 end if;
end $$;

CREATE OR REPLACE FUNCTION public.chat_stage_broadcast_copy_post(p_id uuid, p_rooms text[], p_ids uuid[], p_body text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare b public.chat_stage_broadcasts; i integer; posted text[]:='{}';
begin
 if p_id is null or p_rooms is null or p_ids is null or cardinality(p_rooms) not between 1 and 40
  or cardinality(p_ids)<>cardinality(p_rooms) or p_body is null or char_length(btrim(p_body)) not between 1 and 4000
 then raise exception 'invalid_stage_notice'; end if;
 select * into b from public.chat_stage_broadcasts where notice_id=p_id for update;
 if not found or b.ended_at is not null then return jsonb_build_object('rooms',posted); end if;
 for i in 1..cardinality(p_rooms) loop
  continue when p_rooms[i] is null or p_ids[i] is null or p_rooms[i]=b.room_slug
   -- #541: not every member has the Rockwell rooms. A Rockwell broadcast is copied only into Rockwell's
   -- announcement room, and no other room's broadcast is ever copied into a Rockwell room.
   or (b.room_slug='rockwell' and p_rooms[i]<>'rockwell-announcements')
   or (b.room_slug<>'rockwell' and p_rooms[i] in ('rockwell','rockwell-announcements'))
   -- #550/#546: IC Short Sellers isolation. Live video moved into ic-chat (ic-webinar retired from
   -- stage): an ic-chat broadcast is copied ONLY into ic-announcements (never short-selling-news,
   -- never ic-webinar, never any non-IC room), ic-webinar copies nowhere, and no other room's
   -- broadcast is ever copied into any of the four IC rooms.
   or (b.room_slug='ic-chat' and p_rooms[i]<>'ic-announcements')
   or b.room_slug='ic-webinar'
   or (b.room_slug<>'ic-chat' and p_rooms[i] in ('ic-chat','ic-webinar','ic-announcements','short-selling-news'))
   -- #567: The Options Guy Alerts is a Telegram alerts feed; never copy live-video notices into it.
   or p_rooms[i]='options-alerts'
   or exists(select 1 from public.chat_stage_broadcast_copies c where c.notice_id=p_id and c.room_slug=p_rooms[i]);
  begin
   perform set_config('chat.stage_copy',p_ids[i]::text,true);
   if coalesce((public.post_chat_longboard_announcement(p_ids[i],p_rooms[i],p_body)->>'posted')::boolean,false) then
    insert into public.chat_stage_broadcast_copies(message_id,notice_id,room_slug) values(p_ids[i],p_id,p_rooms[i]);
    posted:=posted||p_rooms[i];
   end if;
  exception when others then null;
  end;
 end loop;
 perform set_config('chat.stage_copy','',true);
 return jsonb_build_object('rooms',posted);
end $function$
;
