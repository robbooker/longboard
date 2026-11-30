-- #568 Public Webinar: chat opens while a webinar is live in the room, and closes when it ends.
--
-- Owner (2026-11-30): "The public webinar chat should close at the end of a webinar (so it does not
-- become a free chat room)." Modelled on #562 (Booker Stock Club, 20261202120000_chat_club_live_chat.sql),
-- kept in its own helper and trigger function so the club's guard is untouched.
--
-- 1. public.chat_public_webinar_live() (new): true while 'public-webinar' has an open broadcast
--    (chat_stage_broadcasts row with ended_at null) seen live in the last 15 minutes. Same shape
--    and grants as public.chat_club_live() (service_role only).
-- 2. public.enforce_chat_public_webinar_post() + trigger chat_public_webinar_post_guard (new) on
--    public.longboard_chat_messages:
--     * refuses a person's new post, reply, or edit (new words/files/reply target or un-delete) in
--       'public-webinar' with 'public_webinar_closed' unless public.chat_public_webinar_live() is
--       true or the author is a chat admin (profiles.role = 'admin', never a bot account).
--     * system bot posts (Longboard Bot's live notice and its rewrite, Buddy) have no member/guest
--       author and are untouched.
--     * deleting one's own post (deleted_at set) is always allowed.
--     * agents and bot accounts never post in 'public-webinar', live or closed.
--     * nothing moves into or out of 'public-webinar', and no cross-room reply targets it.
--     * unlike the club (#562), real members keep files and polls while live (the #549 guest
--       restrictions continue to live in the app layer, neither widened nor narrowed).
--
-- Purely additive (no existing function, constraint or policy is replaced). Applies on top of
-- 20261203120000_chat_options_alerts.sql.
-- Rollback: supabase/rollbacks/20261204120000_chat_public_webinar_live_chat.down.sql

do $$
begin
 if to_regclass('public.chat_stage_broadcasts') is null then
  raise exception '20261204120000_chat_public_webinar_live_chat: public.chat_stage_broadcasts is missing';
 end if;
 if not exists(select 1 from public.longboard_chat_room_state where room_slug='public-webinar') then
  raise exception '20261204120000_chat_public_webinar_live_chat: public-webinar room_state row is missing';
 end if;
 if to_regproc('public.chat_public_webinar_live()') is not null then
  raise exception '20261204120000_chat_public_webinar_live_chat: public.chat_public_webinar_live() already exists';
 end if;
 if to_regproc('public.enforce_chat_public_webinar_post()') is not null then
  raise exception '20261204120000_chat_public_webinar_live_chat: public.enforce_chat_public_webinar_post() already exists';
 end if;
end $$;

create function public.chat_public_webinar_live() returns boolean
language sql stable security invoker set search_path='' as $$
 select exists(select 1 from public.chat_stage_broadcasts
  where room_slug='public-webinar' and ended_at is null and last_live_at>now()-interval '15 minutes');
$$;
revoke all on function public.chat_public_webinar_live() from public,anon,authenticated;
grant execute on function public.chat_public_webinar_live() to service_role;

create function public.enforce_chat_public_webinar_post()
 returns trigger
 language plpgsql
 set search_path to ''
as $function$
declare
 author_member uuid;
 parent public.longboard_chat_messages;
begin
 -- Nothing moves into or out of Public Webinar.
 if tg_op='UPDATE' and (old.room_slug='public-webinar' or new.room_slug='public-webinar')
  and old.room_slug<>new.room_slug
 then
  raise exception 'public_webinar_closed';
 end if;

 if new.room_slug='public-webinar' then
  -- System bot posts (Longboard Bot's live notice and its rewrite, Buddy) have no human author
  -- and are untouched; a row may never flip between a system bot post and a person's post.
  if tg_op='UPDATE'
   and ((old.guest_id is null and old.member_id is null) <> (new.guest_id is null and new.member_id is null))
  then
   raise exception 'public_webinar_closed';
  end if;
  if new.guest_id is null and new.member_id is null and new.bot_slug is not null then
   return new;
  end if;

  -- Never a bot-stamped post from a person, and never an agent.
  if new.bot_slug is not null or new.agent_id is not null
   or coalesce(current_setting('chat.agent_id',true),'')<>''
  then
   raise exception 'public_webinar_closed';
  end if;

  -- A new post, reply, or edit (new words, files, reply target, or un-delete) needs either a
  -- chat admin or a live Public Webinar broadcast. Deleting one's own post (deleted_at set) is
  -- always allowed.
  if tg_op='INSERT' or (
   new.deleted_at is null
   and (
    new.body is distinct from old.body
    or new.attachment_ids is distinct from old.attachment_ids
    or new.reply_to_id is distinct from old.reply_to_id
    or old.deleted_at is not null
   )
  ) then
   author_member := coalesce(new.member_id, new.guest_id);
   if author_member is null
    or (new.member_id is not null and new.guest_id is not null and new.member_id<>new.guest_id)
   then
    raise exception 'public_webinar_closed';
   end if;
   -- Bot accounts (chat_bot_accounts) never post in Public Webinar.
   if exists(
    select 1 from public.longboard_chat_members m
    join public.chat_bot_accounts b on b.account_id=m.user_id
    where m.id=author_member
   ) then
    raise exception 'public_webinar_closed';
   end if;
   if not exists(
    select 1 from public.longboard_chat_members m
    join public.profiles p on p.id=m.user_id
    where m.id=author_member and p.role='admin'
   ) and not public.chat_public_webinar_live() then
    raise exception 'public_webinar_closed';
   end if;
  end if;
 end if;

 -- A reply under a Public Webinar post must stay in Public Webinar (and is checked above).
 if new.reply_to_id is not null and (tg_op='INSERT' or new.reply_to_id is distinct from old.reply_to_id) then
  select * into parent from public.longboard_chat_messages where id=new.reply_to_id;
  if found and parent.room_slug='public-webinar' and new.room_slug<>'public-webinar' then
   raise exception 'public_webinar_closed';
  end if;
 end if;

 return new;
end $function$;

revoke all on function public.enforce_chat_public_webinar_post() from public,anon,authenticated;
grant execute on function public.enforce_chat_public_webinar_post() to service_role;

create trigger chat_public_webinar_post_guard
 before insert or update on public.longboard_chat_messages
 for each row execute function public.enforce_chat_public_webinar_post();
