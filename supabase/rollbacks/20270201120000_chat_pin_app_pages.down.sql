-- Rollback for 20270201120000_chat_pin_app_pages.sql.
-- Removes pinned apps (every page pin other than the Gainers Table), limits page_slug to
-- 'gainers-table' again and restores public.chat_pins as 20261229120000_chat_pin_gainers_table.sql
-- left it (5 arguments). Room, DM and Gainers Table pins are untouched. It says how many pinned apps
-- it removed (a notice). Safe to run twice.

set local lock_timeout = '5s';

do $$
declare removed integer;
begin
 delete from public.chat_conversation_pins where page_slug is not null and page_slug <> 'gainers-table';
 get diagnostics removed = row_count;
 raise notice '20270201120000_chat_pin_app_pages rollback: removed % pinned app(s)', removed;
end $$;

drop function if exists public.chat_pins(uuid, text, text, uuid, text, text[]);

alter table public.chat_conversation_pins
 drop constraint if exists chat_conversation_pins_page_slug_check;

alter table public.chat_conversation_pins
 add constraint chat_conversation_pins_page_slug_check
 check (page_slug is null or page_slug in ('gainers-table')) not valid;

alter table public.chat_conversation_pins
 validate constraint chat_conversation_pins_page_slug_check;

-- Only the authenticated server API supplies p_user_id. Every read revalidates access.
create or replace function public.chat_pins(
 p_user_id uuid,
 p_action text default 'get',
 p_room text default null,
 p_conversation uuid default null,
 p_page text default null
)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare result jsonb;
begin
 if not exists(select 1 from public.longboard_chat_members where user_id=p_user_id) then raise exception 'member_required'; end if;
 if p_action not in ('get','pin','unpin') or p_action is null then raise exception 'invalid_action'; end if;
 if p_action in ('pin','unpin') then
  if (p_room is not null)::integer+(p_conversation is not null)::integer+(p_page is not null)::integer<>1 then raise exception 'invalid_target'; end if;
  -- Serialize modifications per account so concurrent tabs cannot exceed the limit.
  perform 1 from public.chat_accounts where id=p_user_id for update;
  if p_action='pin' then
   if p_page is not null then
    if p_page<>'gainers-table' or not public.chat_account_has_room(p_user_id,'gainers') then raise exception 'pin_unavailable'; end if;
   else
    if public.chat_favorite_target(p_user_id,p_room,p_conversation) is null then raise exception 'pin_unavailable'; end if;
   end if;
   if not exists(select 1 from public.chat_conversation_pins where account_id=p_user_id and (room_slug=p_room or conversation_id=p_conversation or page_slug=p_page)) then
    if (select count(*) from public.chat_conversation_pins where account_id=p_user_id)>=50 then raise exception 'pin_limit'; end if;
    insert into public.chat_conversation_pins(account_id,room_slug,conversation_id,page_slug) values(p_user_id,p_room,p_conversation,p_page);
   end if;
  else
   delete from public.chat_conversation_pins where account_id=p_user_id and (room_slug=p_room or conversation_id=p_conversation or page_slug=p_page);
  end if;
 end if;
 select coalesce(jsonb_agg(target order by id),'[]'::jsonb) into result from (
  select id,
   case
    when page_slug='gainers-table' then
     case when public.chat_account_has_room(p_user_id,'gainers') then jsonb_build_object('kind','page','page',page_slug) end
    when page_slug is not null then null
    else public.chat_favorite_target(p_user_id,room_slug,conversation_id)
   end as target
  from public.chat_conversation_pins where account_id=p_user_id
 ) visible where target is not null;
 return result;
end $$;

revoke all on function public.chat_pins(uuid, text, text, uuid, text) from public, anon, authenticated;
grant execute on function public.chat_pins(uuid, text, text, uuid, text) to service_role;
