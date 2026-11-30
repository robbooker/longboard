-- #562 Booker Stock Club: members can chat while a webinar is live in the room.
--
-- Rob 11-30: club members should be able to chat with each other during the webinar; they do not
-- get a standalone chat room once it is done. So the club stays read-only for members (#386, #457)
-- except while a broadcast is live there.
--
-- 1. public.chat_club_live() (new): true while the club has an open broadcast (a row of
--    chat_stage_broadcasts with ended_at null) that was seen live in the last 15 minutes. The app
--    refreshes last_live_at about once a minute while anyone has the room open, and closes the row
--    about 20 seconds after the stream stops. The 15 minutes only matter when the end was never
--    seen (nobody had the room open): the chat then closes by itself instead of staying open until
--    the next broadcast. Service role only; the app asks the same question before a member's post,
--    so the app's rule and this guard cannot disagree.
-- 2. enforce_chat_club_post: the definition from 20261127130000_chat_webinars_room.sql with ONE
--    addition to "a new post, or new words on one, needs its author to be an admin now": or its
--    author is a signed-in member posting as themselves, with no files, while chat_club_live().
--    Everything else is as it was: no bot, agent or agent-stamped post; nothing moves into or out
--    of the club; the stock-pick cards and every other bot post never change; no reply under a
--    bot's post. A member can still delete their own post after the webinar (deleting was never
--    refused here); editing one needs the webinar to be live again.
--
-- Additive: the running app keeps working once this is applied (it still refuses members before
-- the database is asked). Apply it before the app from #562 ships. No table is changed; the only
-- locks are the brief ones of CREATE FUNCTION / CREATE OR REPLACE FUNCTION. Apply as one transaction.
-- Rollback: supabase/rollbacks/20261202120000_chat_club_live_chat.down.sql

do $$
begin
 if (select md5(pg_get_functiondef(p.oid)) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='enforce_chat_club_post') is distinct from 'e420f2036bab92b94877f0fdfe932154'
  then raise exception 'enforce_chat_club_post is not the expected definition: read it and add the live-webinar exception by hand'; end if;
end $$;

create function public.chat_club_live() returns boolean
language sql stable security invoker set search_path='' as $$
 select exists(select 1 from public.chat_stage_broadcasts
  where room_slug='club' and ended_at is null and last_live_at>now()-interval '15 minutes');
$$;
revoke all on function public.chat_club_live() from public,anon,authenticated;
grant execute on function public.chat_club_live() to service_role;

CREATE OR REPLACE FUNCTION public.enforce_chat_club_post()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare parent public.longboard_chat_messages;
begin
 -- #524: the one bot post in the club whose words may change: Longboard Bot's live-video notice (a
 -- row of chat_stage_broadcasts for the club; #537: or the club's copy of a Webinars notice), rewritten by public.chat_stage_notice_rewrite, which
 -- names it in a setting for its own transaction. Its words change; who posted it, where, when,
 -- under what name, as a reply to what, with what files, and whether it is deleted may not.
 if tg_op='UPDATE' and old.room_slug='club' and new.room_slug='club' and old.guest_id is null
  and old.bot_slug='longboard' and coalesce(current_setting('chat.stage_notice',true),'')=old.id::text
  and (exists(select 1 from public.chat_stage_broadcasts b where b.notice_id=old.id and b.room_slug='club')
   -- #537: or the club's copy of the Webinars room's notice (a row of chat_stage_broadcast_copies).
   or exists(select 1 from public.chat_stage_broadcast_copies c where c.message_id=old.id and c.room_slug='club'))
  and new.id=old.id and new.guest_id is null and new.member_id is null and new.agent_id is null
  and new.bot_slug='longboard' and new.author_label=old.author_label
  and new.reply_to_id is not distinct from old.reply_to_id and new.attachment_ids=old.attachment_ids
  and new.created_at=old.created_at and new.deleted_at is not distinct from old.deleted_at
 then return new; end if;
 -- Nothing moves into or out of the club, and a bot's post there never changes.
 if tg_op='UPDATE' and (old.room_slug='club' or new.room_slug='club')
  and (old.room_slug<>new.room_slug or old.guest_id is null) then raise exception 'club_read_only'; end if;
 if new.room_slug='club' then
  if new.guest_id is not null then
   -- #457: a person's post: a chat admin's own (never an agent's), with text, photos, links.
   -- #562: or a member's own while a webinar is live in the club (below).
   if new.bot_slug is not null or new.agent_id is not null
    or coalesce(current_setting('chat.agent_id',true),'')<>''
   then raise exception 'club_read_only'; end if;
   -- A new post, or new words or files on one, needs its author to be an admin now.
   if (tg_op='INSERT' or (new.deleted_at is null
     and (new.body is distinct from old.body or new.attachment_ids is distinct from old.attachment_ids)))
    and not (new.member_id is not null and new.member_id=new.guest_id and exists(
     select 1 from public.longboard_chat_members m join public.profiles p on p.id=m.user_id
     where m.id=new.member_id and p.role='admin'))
    -- #562: or, while a webinar is live in the club, any signed-in member's own post: words only.
    and not (new.member_id is not null and new.member_id=new.guest_id
     and cardinality(new.attachment_ids)=0 and public.chat_club_live())
   then raise exception 'club_read_only'; end if;
  elsif tg_op<>'INSERT' or new.member_id is not null
   or new.reply_to_id is not null or cardinality(new.attachment_ids)>0
   or not ((new.bot_slug='club' and new.author_label='Booker Stock Club'
     and exists(select 1 from public.chat_club_picks p where p.message_id=new.id))
    or (new.bot_slug='longboard' and new.author_label='Longboard Bot'))
  then raise exception 'club_read_only'; end if;
 end if;
 -- A reply under a club post: only an admin's club post (checked above) under a person's post, never
 -- under the bot's, and never from another room.
 if new.reply_to_id is not null and (tg_op='INSERT' or new.reply_to_id is distinct from old.reply_to_id) then
  select * into parent from public.longboard_chat_messages where id=new.reply_to_id;
  if found and parent.room_slug='club' and (new.room_slug<>'club' or new.guest_id is null
    or parent.guest_id is null or parent.bot_slug is not null)
  then raise exception 'club_read_only'; end if;
 end if;
 return new;
end $function$;
