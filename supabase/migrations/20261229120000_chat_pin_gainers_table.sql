-- #628: allow members with Gainers access to pin the Gainers Table page in the sidebar.
--
-- What this changes:
--  1. Adds nullable page_slug text to public.chat_conversation_pins with check
--     (page_slug is null or page_slug in ('gainers-table')) and unique(account_id, page_slug).
--  2. Replaces the table's "exactly one target" check constraint (chat_conversation_pins_check)
--     with chat_conversation_pins_target_check covering room_slug, conversation_id and page_slug
--     (added NOT VALID, validated, then old constraint dropped). Leaves
--     chat_conversation_pins_room_slug_check untouched.
--  3. Replaces public.chat_pins(uuid, text, text, uuid) with a single 5-argument
--     public.chat_pins(p_user_id uuid, p_action text default 'get', p_room text default null,
--     p_conversation uuid default null, p_page text default null) so PostgREST rpc('chat_pins', ...)
--     calls using either the old 4-argument or new 5-argument named parameters remain unambiguous
--     (a second overload with a defaulted 5th parameter would cause PGRST203 / Postgres ambiguity).
--     Page pins require public.chat_account_has_room(p_user_id, 'gainers') on both write and read,
--     and share the 50-pin limit and insertion-order rules with room and DM pins.
--
-- Rollback: supabase/rollbacks/20261229120000_chat_pin_gainers_table.down.sql.

set local lock_timeout = '5s';

alter table public.chat_conversation_pins
 add column if not exists page_slug text;

do $$
begin
 if not exists (
  select 1 from pg_constraint
  where conrelid = 'public.chat_conversation_pins'::regclass
   and conname = 'chat_conversation_pins_page_slug_check'
 ) then
  alter table public.chat_conversation_pins
   add constraint chat_conversation_pins_page_slug_check
   check (page_slug is null or page_slug in ('gainers-table')) not valid;
 end if;
end $$;

alter table public.chat_conversation_pins
 validate constraint chat_conversation_pins_page_slug_check;

do $$
begin
 if not exists (
  select 1 from pg_constraint
  where conrelid = 'public.chat_conversation_pins'::regclass
   and conname = 'chat_conversation_pins_target_check'
 ) then
  alter table public.chat_conversation_pins
   add constraint chat_conversation_pins_target_check
   check ((room_slug is not null)::integer + (conversation_id is not null)::integer + (page_slug is not null)::integer = 1) not valid;
 end if;
end $$;

alter table public.chat_conversation_pins
 validate constraint chat_conversation_pins_target_check;

alter table public.chat_conversation_pins
 drop constraint if exists chat_conversation_pins_check;

do $$
declare
 unexpected text;
begin
 select string_agg(conname, ', ' order by conname) into unexpected
 from pg_constraint
 where conrelid = 'public.chat_conversation_pins'::regclass
  and contype = 'c'
  and conname not in (
   'chat_conversation_pins_target_check',
   'chat_conversation_pins_page_slug_check',
   'chat_conversation_pins_room_slug_check'
  );
 if unexpected is not null then
  raise exception '20261229120000_chat_pin_gainers_table: unexpected CHECK constraint(s) on public.chat_conversation_pins: %', unexpected;
 end if;
end $$;

do $$
begin
 if not exists (
  select 1 from pg_constraint
  where conrelid = 'public.chat_conversation_pins'::regclass
   and conname = 'chat_conversation_pins_account_id_page_slug_key'
 ) then
  alter table public.chat_conversation_pins
   add constraint chat_conversation_pins_account_id_page_slug_key
   unique (account_id, page_slug);
 end if;
end $$;

drop function if exists public.chat_pins(uuid, text, text, uuid);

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
