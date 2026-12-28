begin;
set local lock_timeout = '5s';
drop function if exists public.read_chat_tour(uuid), public.save_chat_tour(uuid,text);
alter table public.chat_activity_preferences
  drop column if exists tour_result,
  drop column if exists tour_seen_at;
commit;
