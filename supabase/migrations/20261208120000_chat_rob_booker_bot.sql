-- #572 Rob Booker wording sweep: rename Longboard Bot's display name from "Longboard Bot"
-- to "Rob Booker Bot" (keeping bot_slug = 'longboard' and the Live Video display label for
-- live-video notices untouched) and update the seeded What's New welcome post.
--
--  * Replaces four functions after verifying their current definitions against their MD5s:
--    post_chat_longboard_announcement, enforce_chat_whats_new_note, enforce_chat_club_post,
--    and enforce_chat_options_source.
--  * The three room guards accept both 'Rob Booker Bot' and 'Longboard Bot' on INSERT so a
--    rolling deploy works cleanly while old and new app instances overlap, and allow this
--    migration (and its rollback) to rewrite author_label on bot_slug = 'longboard' rows via
--    the transaction-local chat.bot_label_migration setting without relaxing any other guard.
--  * One cheap UPDATE renames existing bot_slug = 'longboard' rows to 'Rob Booker Bot'.
--  * One targeted UPDATE updates the seeded What's New welcome row
--    (30200000-0000-4000-8000-000000000302) from "Longboard" to "Rob Booker Chat".
--
-- Rollback: supabase/rollbacks/20261208120000_chat_rob_booker_bot.down.sql.

do $$
declare
 actual text;
begin
 select md5(pg_get_functiondef(p.oid)) into actual
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.proname='post_chat_longboard_announcement';
 if actual is distinct from 'fe62fdd0c0fc1f3c60846648f4359101' then
  raise exception '20261208120000_chat_rob_booker_bot: post_chat_longboard_announcement is not the expected definition (got %, expected fe62fdd0c0fc1f3c60846648f4359101)', actual;
 end if;

 select md5(pg_get_functiondef(p.oid)) into actual
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.proname='enforce_chat_whats_new_note';
 if actual is distinct from 'e7875178710a14c9b7a4f400ef7c53e4' then
  raise exception '20261208120000_chat_rob_booker_bot: enforce_chat_whats_new_note is not the expected definition (got %, expected e7875178710a14c9b7a4f400ef7c53e4)', actual;
 end if;

 select md5(pg_get_functiondef(p.oid)) into actual
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.proname='enforce_chat_club_post';
 if actual is distinct from 'f7293c6a517f3cdcb7166f91fa9e2006' then
  raise exception '20261208120000_chat_rob_booker_bot: enforce_chat_club_post is not the expected definition (got %, expected f7293c6a517f3cdcb7166f91fa9e2006)', actual;
 end if;

 select md5(pg_get_functiondef(p.oid)) into actual
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.proname='enforce_chat_options_source';
 if actual is distinct from 'aba1dcc6c834c41f8231c483399ecf78' then
  raise exception '20261208120000_chat_rob_booker_bot: enforce_chat_options_source is not the expected definition (got %, expected aba1dcc6c834c41f8231c483399ecf78)', actual;
 end if;
end $$;

CREATE OR REPLACE FUNCTION public.post_chat_longboard_announcement(p_id uuid, p_room text, p_body text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare posted uuid; existing public.longboard_chat_messages;
begin
 if p_id is null or p_room is null or p_body is null or char_length(btrim(p_body)) not between 1 and 4000
 then raise exception 'invalid_announcement'; end if;
 -- A retry: the room's triggers (event numbers included) don't run again.
 select * into existing from public.longboard_chat_messages where id=p_id;
 if found then
  if existing.room_slug is distinct from p_room or existing.bot_slug is distinct from 'longboard' then raise exception 'announcement_id_taken'; end if;
  return jsonb_build_object('posted',false,'reason','duplicate','messageId',p_id);
 end if;
 insert into public.longboard_chat_messages(id,room_slug,author_label,body,bot_slug,client_id)
  values(p_id,p_room,'Rob Booker Bot',btrim(p_body),'longboard',p_id)
  on conflict(id) do nothing returning id into posted;
 if posted is not null then return jsonb_build_object('posted',true,'messageId',posted); end if;
 select * into existing from public.longboard_chat_messages where id=p_id;
 if existing.room_slug is distinct from p_room or existing.bot_slug is distinct from 'longboard' then raise exception 'announcement_id_taken'; end if;
 return jsonb_build_object('posted',false,'reason','duplicate','messageId',p_id);
end $function$;

CREATE OR REPLACE FUNCTION public.enforce_chat_whats_new_note()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
 if new.room_slug<>'whats-new' then raise exception 'whats_new_note_forbidden'; end if;
 if new.reply_to_id is not null then raise exception 'whats_new_no_replies'; end if;
 if tg_op='INSERT' and new.bot_slug is not null and not (new.bot_slug='longboard' and new.author_label in ('Rob Booker Bot','Longboard Bot')
  and new.member_id is null and new.guest_id is null and cardinality(new.attachment_ids)=0)
  and (new.bot_slug<>'whats-new' or new.author_label<>'Booker Chat Updates'
  or new.member_id is not null or new.guest_id is not null
  or exists(select 1 from unnest(new.attachment_ids) x where not exists(
   select 1 from public.chat_attachments a where a.id=x and a.whats_new_pr is not null and a.member_id is null))
  or not exists(select 1 from public.chat_whats_new_notes n where n.message_id=new.id))
 then raise exception 'whats_new_note_forbidden'; end if;
 if tg_op='UPDATE' and (new.room_slug<>old.room_slug or new.bot_slug is distinct from old.bot_slug
  or (old.bot_slug='whats-new' and new.author_label<>old.author_label))
 then raise exception 'whats_new_note_forbidden'; end if;
 return new;
end $function$;

CREATE OR REPLACE FUNCTION public.enforce_chat_club_post()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare parent public.longboard_chat_messages;
begin
 -- #524: the one bot post in the club whose words may change: Rob Booker Bot's live-video notice (a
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
 -- #572: one-time label rename between 'Longboard Bot' and 'Rob Booker Bot' under a transaction-local flag.
 if tg_op='UPDATE' and old.room_slug='club' and new.room_slug='club' and old.guest_id is null
  and old.bot_slug='longboard' and coalesce(current_setting('chat.bot_label_migration',true),'')='1'
  and new.id=old.id and new.guest_id is null and new.member_id is null and new.agent_id is null
  and new.bot_slug='longboard'
  and old.author_label in ('Longboard Bot','Rob Booker Bot')
  and new.author_label in ('Longboard Bot','Rob Booker Bot')
  and new.body=old.body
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
    or (new.bot_slug='longboard' and new.author_label in ('Rob Booker Bot','Longboard Bot')))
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

CREATE OR REPLACE FUNCTION public.enforce_chat_options_source()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
 -- #572: one-time label rename between 'Longboard Bot' and 'Rob Booker Bot' under a transaction-local flag.
 if tg_op='UPDATE' and old.room_slug='options-alerts' and new.room_slug='options-alerts'
  and old.bot_slug='longboard' and new.bot_slug='longboard'
  and coalesce(current_setting('chat.bot_label_migration',true),'')='1'
  and new.id=old.id and new.guest_id is null and new.member_id is null and new.agent_id is null
  and old.author_label in ('Longboard Bot','Rob Booker Bot')
  and new.author_label in ('Longboard Bot','Rob Booker Bot')
  and new.body=old.body
  and new.reply_to_id is not distinct from old.reply_to_id and new.attachment_ids=old.attachment_ids
  and new.created_at=old.created_at and new.deleted_at is not distinct from old.deleted_at
 then return new; end if;
 -- Nothing moves into or out of options-alerts, and a bot post there never changes.
 if tg_op='UPDATE' and (old.room_slug='options-alerts' or new.room_slug='options-alerts')
  and (old.room_slug<>new.room_slug or old.bot_slug is not null or new.bot_slug is not null)
 then raise exception 'options_read_only'; end if;
 if new.room_slug='options-alerts' then
  -- Replies are always off in options-alerts (even for admins).
  if new.reply_to_id is not null then raise exception 'options_read_only'; end if;
  if new.bot_slug is not null then
   if tg_op<>'INSERT' or new.member_id is not null or new.guest_id is not null or cardinality(new.attachment_ids)>0
    or not (
     (new.bot_slug='options' and new.author_label='The Options Guy'
       and exists(select 1 from public.chat_options_sources s where s.message_id=new.id and s.body=new.body and s.posted_at=new.created_at))
     or (new.bot_slug='longboard' and new.author_label in ('Rob Booker Bot','Longboard Bot'))
    )
   then raise exception 'options_read_only'; end if;
  else
   -- Human posts: admin-only (enforced by enforce_chat_announcement_writer), never an agent.
   if new.agent_id is not null or coalesce(current_setting('chat.agent_id',true),'')<>'' then
    raise exception 'options_read_only';
   end if;
  end if;
 end if;
 -- A forged cross-room reply cannot target an options-alerts message.
 if new.reply_to_id is not null and exists(select 1 from public.longboard_chat_messages where id=new.reply_to_id and room_slug='options-alerts') then
  raise exception 'options_read_only';
 end if;
 return new;
end $function$;

do $$
begin
 perform set_config('chat.bot_label_migration','1',true);
 update public.longboard_chat_messages
  set author_label='Rob Booker Bot'
  where bot_slug='longboard' and author_label='Longboard Bot';
 perform set_config('chat.bot_label_migration','',true);
end $$;

update public.longboard_chat_messages
 set body=replace(body,'When a change to Longboard goes live,','When a change to Rob Booker Chat goes live,')
 where id='30200000-0000-4000-8000-000000000302'
  and room_slug='whats-new'
  and body like '%When a change to Longboard goes live,%';
