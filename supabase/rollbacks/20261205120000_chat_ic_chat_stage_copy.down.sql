-- Rollback for 20261205120000_chat_ic_chat_stage_copy.sql.
-- Restores public.chat_stage_broadcast_copy_post to its exact 20261203120000 (#567) definition.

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
   -- #550: IC Short Sellers isolation. An ic-webinar broadcast is copied ONLY into ic-chat and
   -- ic-announcements (never short-selling-news, never any non-IC room), and no non-IC broadcast
   -- is ever copied into any of the four IC rooms.
   or (b.room_slug='ic-webinar' and p_rooms[i] not in ('ic-chat','ic-announcements'))
   or (b.room_slug<>'ic-webinar' and p_rooms[i] in ('ic-chat','ic-webinar','ic-announcements','short-selling-news'))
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
