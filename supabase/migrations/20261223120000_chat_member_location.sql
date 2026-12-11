-- #619 Profile settings: member city and time zone.
--
-- Stored directly on public.longboard_chat_members (beside avatar_path from #410):
--  * longboard_chat_members already has RLS enabled with a single select policy for
--    `authenticated` (`user_id = (select auth.uid())`), no write grants for `authenticated`,
--    and zero privileges for `anon`. Only the member themselves can read their own row directly;
--    all writes go through service_role via chat_member_set_location.
--  * Other members can never read place_id, time_zone, or show_city from longboard_chat_members
--    or any view/function. Public cities are read only via chat_member_public_cities, which
--    projects (member_id, place_name) strictly where show_city = true and place_name is not null.
--  * profile_revision increments on every chat_member_set_location write so a stale cached row
--    from another server instance cannot overwrite a newer save on the client.
--  * No coordinates are stored.
--
-- Additive: nothing existing changes for members who set nothing.
-- Rollback: supabase/rollbacks/20261223120000_chat_member_location.down.sql

begin;
set local lock_timeout = '3s';

alter table public.longboard_chat_members
  add column if not exists place_id text
    constraint longboard_chat_members_place_id_check
    check (place_id is null or (char_length(place_id) <= 80 and place_id ~ '^[a-z]{2}:[a-z0-9 ]+$')),
  add column if not exists place_name text
    constraint longboard_chat_members_place_name_check
    check (place_name is null or char_length(btrim(place_name)) between 1 and 80),
  add column if not exists time_zone text
    constraint longboard_chat_members_time_zone_check
    check (time_zone is null or (char_length(time_zone) between 1 and 64 and time_zone ~ '^(UTC|[A-Za-z][A-Za-z0-9_+-]*/[A-Za-z0-9_+/-]+)$')),
  add column if not exists show_city boolean not null default false,
  add column if not exists profile_revision bigint not null default 0,
  add constraint longboard_chat_members_place_pair_check
    check ((place_id is null) = (place_name is null)),
  add constraint longboard_chat_members_show_city_check
    check (not show_city or place_id is not null);

-- Update or clear the signed-in member's own location and time zone. Called only by service_role.
create or replace function public.chat_member_set_location(
  p_account uuid,
  p_place_id text,
  p_place_name text,
  p_time_zone text,
  p_show_city boolean
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_member public.longboard_chat_members;
  v_place_id text := nullif(btrim(coalesce(p_place_id, '')), '');
  v_place_name text := nullif(btrim(coalesce(p_place_name, '')), '');
  v_time_zone text := nullif(btrim(coalesce(p_time_zone, '')), '');
  v_show_city boolean := coalesce(p_show_city, false);
begin
  select * into v_member
    from public.longboard_chat_members
   where user_id = p_account
     and merged_into is null
   for update;
  if not found then
    raise exception 'member_required';
  end if;

  if v_place_id is null then
    v_place_name := null;
    v_show_city := false;
  elsif v_place_name is null then
    raise exception 'invalid_place';
  end if;

  update public.longboard_chat_members
     set place_id = v_place_id,
         place_name = v_place_name,
         time_zone = v_time_zone,
         show_city = v_show_city,
         profile_revision = profile_revision + 1
   where id = v_member.id
   returning * into v_member;

  return jsonb_build_object(
    'id', v_member.id,
    'display_name', v_member.display_name,
    'accepts_requests', v_member.accepts_requests,
    'name_revision', v_member.name_revision,
    'avatar_path', v_member.avatar_path,
    'place_id', v_member.place_id,
    'place_name', v_member.place_name,
    'time_zone', v_member.time_zone,
    'show_city', v_member.show_city,
    'profile_revision', v_member.profile_revision
  );
end $$;

-- Public city lookup for other members' profile cards. Returns ONLY (member_id, place_name)
-- and ONLY when show_city is true. Never exposes place_id, time_zone, or hidden cities.
create or replace function public.chat_member_public_cities(p_member_ids uuid[])
returns table(member_id uuid, place_name text)
language sql stable security definer set search_path = '' as $$
  select m.id as member_id, m.place_name
    from public.longboard_chat_members m
   where m.id = any(p_member_ids)
     and m.merged_into is null
     and m.show_city = true
     and m.place_name is not null;
$$;

revoke all on function
  public.chat_member_set_location(uuid, text, text, text, boolean),
  public.chat_member_public_cities(uuid[])
  from public, anon, authenticated;

grant execute on function
  public.chat_member_set_location(uuid, text, text, text, boolean),
  public.chat_member_public_cities(uuid[])
  to service_role;

commit;
