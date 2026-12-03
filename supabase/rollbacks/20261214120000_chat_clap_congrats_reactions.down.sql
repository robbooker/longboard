-- Rollback for 20261214120000_chat_clap_congrats_reactions.sql (#590): restores only public.set_chat_message_reaction to its 4-key definition so no new 'clap'/'congrats' reactions can be written.
-- Leaves the three widened CHECK constraints and all existing 'clap'/'congrats' rows intact so nothing is deleted; older app versions ignore unknown keys on read.

set lock_timeout = '5s';

do $$
declare
 actual text;
begin
 select md5(pg_get_functiondef(p.oid)) into actual
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.proname='set_chat_message_reaction';
 if actual is distinct from '387aa5c1cfb20daec3341f94585ac606' then
  raise exception '20261214120000_chat_clap_congrats_reactions.down: set_chat_message_reaction is not the expected definition (got %, expected 387aa5c1cfb20daec3341f94585ac606)', actual;
 end if;
end $$;

CREATE OR REPLACE FUNCTION public.set_chat_message_reaction(p_actor uuid, p_room text, p_conversation uuid, p_message uuid, p_emoji text, p_active boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare actor uuid;
begin
 if p_emoji is null or p_emoji not in ('like','heart','laugh','rob') or p_active is null then raise exception 'invalid_reaction'; end if;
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
