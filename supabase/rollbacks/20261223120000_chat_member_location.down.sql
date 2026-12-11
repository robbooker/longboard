-- Rollback for 20261223120000_chat_member_location.sql (#619 member city and time zone).
begin;
set local lock_timeout = '3s';

drop function if exists public.chat_member_public_cities(uuid[]);
drop function if exists public.chat_member_set_location(uuid, text, text, text, boolean);
alter table public.longboard_chat_members
  drop constraint if exists longboard_chat_members_show_city_check,
  drop constraint if exists longboard_chat_members_place_pair_check,
  drop column if exists profile_revision,
  drop column if exists show_city,
  drop column if exists time_zone,
  drop column if exists place_name,
  drop column if exists place_id;

commit;
