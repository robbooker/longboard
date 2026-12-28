drop view if exists public.chat_tour_preferences;
alter table public.chat_activity_preferences
  drop column if exists tour_result,
  drop column if exists tour_seen_at;
