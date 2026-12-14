-- Rollback for 20261229120000_chat_pin_gainers_table.sql.
-- Restores the 4-argument public.chat_pins function, removes any page pins, restores
-- chat_conversation_pins_check and drops page_slug. Leaves chat_conversation_pins_room_slug_check untouched.

set local lock_timeout = '5s';

drop function if exists public.chat_pins(uuid, text, text, uuid, text);

create or replace function public.chat_pins(p_user_id uuid,p_action text default 'get',p_room text default null,p_conversation uuid default null)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare result jsonb;
begin
 if not exists(select 1 from public.longboard_chat_members where user_id=p_user_id) then raise exception 'member_required'; end if;
 if p_action not in ('get','pin','unpin') or p_action is null then raise exception 'invalid_action'; end if;
 if p_action in ('pin','unpin') then
  if (p_room is not null)::integer+(p_conversation is not null)::integer<>1 then raise exception 'invalid_target'; end if;
  -- Serialize modifications per account so concurrent tabs cannot exceed the limit.
  perform 1 from public.chat_accounts where id=p_user_id for update;
  if p_action='pin' then
   if public.chat_favorite_target(p_user_id,p_room,p_conversation) is null then raise exception 'pin_unavailable'; end if;
   if not exists(select 1 from public.chat_conversation_pins where account_id=p_user_id and (room_slug=p_room or conversation_id=p_conversation)) then
    if (select count(*) from public.chat_conversation_pins where account_id=p_user_id)>=50 then raise exception 'pin_limit'; end if;
    insert into public.chat_conversation_pins(account_id,room_slug,conversation_id) values(p_user_id,p_room,p_conversation);
   end if;
  else
   delete from public.chat_conversation_pins where account_id=p_user_id and (room_slug=p_room or conversation_id=p_conversation);
  end if;
 end if;
 select coalesce(jsonb_agg(target order by id),'[]'::jsonb) into result from (
  select id,public.chat_favorite_target(p_user_id,room_slug,conversation_id) as target
  from public.chat_conversation_pins where account_id=p_user_id
 ) visible where target is not null;
 return result;
end $$;

revoke all on function public.chat_pins(uuid, text, text, uuid) from public, anon, authenticated;
grant execute on function public.chat_pins(uuid, text, text, uuid) to service_role;

delete from public.chat_conversation_pins where page_slug is not null;

do $$
begin
 if not exists (
  select 1 from pg_constraint
  where conrelid = 'public.chat_conversation_pins'::regclass
   and conname = 'chat_conversation_pins_check'
 ) then
  alter table public.chat_conversation_pins
   add constraint chat_conversation_pins_check
   check ((room_slug is not null)::integer + (conversation_id is not null)::integer = 1) not valid;
 end if;
end $$;

alter table public.chat_conversation_pins
 validate constraint chat_conversation_pins_check;

alter table public.chat_conversation_pins
 drop constraint if exists chat_conversation_pins_target_check,
 drop constraint if exists chat_conversation_pins_page_slug_check,
 drop constraint if exists chat_conversation_pins_account_id_page_slug_key,
 drop column if exists page_slug;
