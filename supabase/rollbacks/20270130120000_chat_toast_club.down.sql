-- Rollback for 20270130120000_chat_toast_club.sql.
alter table public.chat_toast_preferences
  drop column if exists club;
