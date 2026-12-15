-- Rollback for 20270105120000_chat_toast_superstar.sql.
alter table public.chat_toast_preferences
  drop column if exists superstar;
