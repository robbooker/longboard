-- Pin apps to the sidebar: a member can pin any app from the Apps section (Tasks, Reader, Trading
-- Desk and the rest), not only the Gainers Table.
--
-- What this changes:
--  1. Replaces the check chat_conversation_pins_page_slug_check on public.chat_conversation_pins:
--     page_slug was limited to 'gainers-table'; it may now be any slug of the right shape (lower-case
--     letters and digits joined by single hyphens, 40 characters at most). Which slugs are real apps
--     is decided by the server from the one apps registry (lib/chatApps.ts), so a new app needs no
--     migration. Existing rows ('gainers-table') pass the new check; no data is changed.
--  2. Replaces public.chat_pins (same 5 arguments, same grants). The Gainers Table keeps its rule
--     here on write and read (public.chat_account_has_room(p_user_id, 'gainers')). Any other page
--     slug of the right shape is saved and returned as it is: the server refuses to save a pin for
--     an app the member cannot open, and on every read leaves out a pinned app the member cannot
--     open right now (app/api/chat/pins/route.ts, by the Apps section's own rule). A pin never
--     grants access. The function is callable by service_role only, as before.
--  3. public.chat_pins gains a sixth argument, p_hidden_pages text[] default '{}': the pinned apps
--     the server is hiding from this member right now. Those rows do not count toward the 50-pin
--     limit, so a pin the member cannot see (and so cannot remove) never uses up one of their 50.
--     The 5-argument function is dropped and the 6-argument one created in its place, so there is
--     still exactly one public.chat_pins and calls with the older named arguments keep working.
--
-- Safe with the code before this change: that code only saves and shows 'gainers-table'.
-- Safe to run twice. Rollback: supabase/rollbacks/20270201120000_chat_pin_app_pages.down.sql.

set local lock_timeout = '5s';

alter table public.chat_conversation_pins
 drop constraint if exists chat_conversation_pins_page_slug_check;

alter table public.chat_conversation_pins
 add constraint chat_conversation_pins_page_slug_check
 check (page_slug is null or (page_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(page_slug) <= 40)) not valid;

alter table public.chat_conversation_pins
 validate constraint chat_conversation_pins_page_slug_check;

drop function if exists public.chat_pins(uuid, text, text, uuid, text);

-- Only the authenticated server API supplies p_user_id. Every read revalidates access: rooms, DMs and
-- the Gainers Table here; a pinned app in the server (app/api/chat/pins/route.ts), before and after this call.
create or replace function public.chat_pins(
 p_user_id uuid,
 p_action text default 'get',
 p_room text default null,
 p_conversation uuid default null,
 p_page text default null,
 p_hidden_pages text[] default '{}'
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
    if p_page !~ '^[a-z0-9]+(-[a-z0-9]+)*$' or length(p_page)>40 then raise exception 'pin_unavailable'; end if;
    if p_page='gainers-table' and not public.chat_account_has_room(p_user_id,'gainers') then raise exception 'pin_unavailable'; end if;
   else
    if public.chat_favorite_target(p_user_id,p_room,p_conversation) is null then raise exception 'pin_unavailable'; end if;
   end if;
   if not exists(select 1 from public.chat_conversation_pins where account_id=p_user_id and (room_slug=p_room or conversation_id=p_conversation or page_slug=p_page)) then
    -- A pinned app the server is hiding from this member does not use up one of their 50.
    if (select count(*) from public.chat_conversation_pins where account_id=p_user_id and (page_slug is null or not (page_slug = any(coalesce(p_hidden_pages,'{}'::text[])))))>=50 then raise exception 'pin_limit'; end if;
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
    when page_slug is not null then jsonb_build_object('kind','page','page',page_slug)
    else public.chat_favorite_target(p_user_id,room_slug,conversation_id)
   end as target
  from public.chat_conversation_pins where account_id=p_user_id
 ) visible where target is not null;
 return result;
end $$;

revoke all on function public.chat_pins(uuid, text, text, uuid, text, text[]) from public, anon, authenticated;
grant execute on function public.chat_pins(uuid, text, text, uuid, text, text[]) to service_role;
