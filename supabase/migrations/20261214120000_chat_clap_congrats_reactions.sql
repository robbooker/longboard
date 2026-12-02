-- #590: Allow two additional fixed reaction keys ('clap' 👏, 'congrats' 🎉) across
-- room messages, replies, direct messages, reaction notifications, and shared Pages links.
--
-- Widens only the allowed emoji set (nothing deleted, no access/RLS/grant/lock changes):
--   * public.chat_message_reaction_choices (chat_message_reaction_choices_emoji_check)
--   * public.chat_reaction_notifications (chat_reaction_notifications_emoji_check)
--   * public.chat_page_link_reactions (chat_page_link_reactions_emoji_check)
--   * public.set_chat_message_reaction(uuid, text, uuid, uuid, text, boolean)
--
-- Re-runnable after rollback: guards accept either the original 4-key or the widened 6-key
-- definitions (each already-widened object is a no-op; any unexpected drift aborts before
-- changing anything).
-- Safe to apply before code ships: existing rows and 4-key clients keep working unchanged.
-- Rollback: supabase/rollbacks/20261214120000_chat_clap_congrats_reactions.down.sql.

set lock_timeout = '5s';

do $$
declare
 fn_md5 text;
 c_choices text;
 c_notifs text;
 c_links text;
 fn_4 constant text := '2c7119a9994b009a46efea35d928e074';
 fn_6 constant text := '387aa5c1cfb20daec3341f94585ac606';
 check_4 constant text := md5($c$CHECK ((emoji = ANY (ARRAY['like'::text, 'heart'::text, 'laugh'::text, 'rob'::text])))$c$);
 check_6 constant text := md5($c$CHECK ((emoji = ANY (ARRAY['like'::text, 'heart'::text, 'laugh'::text, 'clap'::text, 'congrats'::text, 'rob'::text])))$c$);
begin
 -- Verify every object before making any change.
 select md5(pg_get_functiondef(p.oid)) into fn_md5
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.proname='set_chat_message_reaction';
 if fn_md5 is null or fn_md5 not in (fn_4, fn_6) then
  raise exception '20261214120000_chat_clap_congrats_reactions: set_chat_message_reaction is not the expected definition (got %, expected % or %)', fn_md5, fn_4, fn_6;
 end if;

 select md5(pg_get_constraintdef(oid)) into c_choices
 from pg_constraint
 where conrelid='public.chat_message_reaction_choices'::regclass
  and conname='chat_message_reaction_choices_emoji_check';
 if c_choices is null or c_choices not in (check_4, check_6) then
  raise exception '20261214120000_chat_clap_congrats_reactions: chat_message_reaction_choices_emoji_check is not the expected definition (got %, expected % or %)', c_choices, check_4, check_6;
 end if;

 select md5(pg_get_constraintdef(oid)) into c_notifs
 from pg_constraint
 where conrelid='public.chat_reaction_notifications'::regclass
  and conname='chat_reaction_notifications_emoji_check';
 if c_notifs is null or c_notifs not in (check_4, check_6) then
  raise exception '20261214120000_chat_clap_congrats_reactions: chat_reaction_notifications_emoji_check is not the expected definition (got %, expected % or %)', c_notifs, check_4, check_6;
 end if;

 select md5(pg_get_constraintdef(oid)) into c_links
 from pg_constraint
 where conrelid='public.chat_page_link_reactions'::regclass
  and conname='chat_page_link_reactions_emoji_check';
 if c_links is null or c_links not in (check_4, check_6) then
  raise exception '20261214120000_chat_clap_congrats_reactions: chat_page_link_reactions_emoji_check is not the expected definition (got %, expected % or %)', c_links, check_4, check_6;
 end if;

 if c_choices = check_4 then
  alter table public.chat_message_reaction_choices drop constraint chat_message_reaction_choices_emoji_check;
  alter table public.chat_message_reaction_choices add constraint chat_message_reaction_choices_emoji_check
   check (emoji in ('like','heart','laugh','clap','congrats','rob')) not valid;
  alter table public.chat_message_reaction_choices validate constraint chat_message_reaction_choices_emoji_check;
 end if;

 if c_notifs = check_4 then
  alter table public.chat_reaction_notifications drop constraint chat_reaction_notifications_emoji_check;
  alter table public.chat_reaction_notifications add constraint chat_reaction_notifications_emoji_check
   check (emoji in ('like','heart','laugh','clap','congrats','rob')) not valid;
  alter table public.chat_reaction_notifications validate constraint chat_reaction_notifications_emoji_check;
 end if;

 if c_links = check_4 then
  alter table public.chat_page_link_reactions drop constraint chat_page_link_reactions_emoji_check;
  alter table public.chat_page_link_reactions add constraint chat_page_link_reactions_emoji_check
   check (emoji in ('like','heart','laugh','clap','congrats','rob')) not valid;
  alter table public.chat_page_link_reactions validate constraint chat_page_link_reactions_emoji_check;
 end if;

 if fn_md5 = fn_4 then
  CREATE OR REPLACE FUNCTION public.set_chat_message_reaction(p_actor uuid, p_room text, p_conversation uuid, p_message uuid, p_emoji text, p_active boolean)
   RETURNS jsonb
   LANGUAGE plpgsql
   SET search_path TO ''
  AS $function$
declare actor uuid;
begin
 if p_emoji is null or p_emoji not in ('like','heart','laugh','clap','congrats','rob') or p_active is null then raise exception 'invalid_reaction'; end if;
 actor:=public.check_chat_reaction_target(p_actor,p_room,p_conversation,p_message,true);
 if p_room is not null and p_emoji='like' then
  insert into public.longboard_chat_reactions(message_id,guest_id,active,updated_at) values(p_message,actor,p_active,clock_timestamp())
  on conflict(message_id,guest_id) do update set active=excluded.active,updated_at=excluded.updated_at;
 elsif p_room is not null then
  insert into public.chat_message_reaction_choices(room_message_id,member_id,emoji,active) values(p_message,actor,p_emoji,p_active)
  on conflict(room_message_id,member_id,emoji) do update set active=excluded.active,updated_at=clock_timestamp();
 else
  insert into public.chat_message_reaction_choices(dm_message_id,member_id,emoji,active) values(p_message,actor,p_emoji,p_active)
  on conflict(dm_message_id,member_id,emoji) do update set active=excluded.active,updated_at=clock_timestamp();
 end if;
 return public.read_chat_message_reactions(p_actor,p_room,p_conversation,array[p_message]);
end $function$;
 end if;
end $$;
