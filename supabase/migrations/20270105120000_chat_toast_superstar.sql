-- Pop-up alert preference for Superstar Shorts (200%+ Stock Club alerts); default on for accounts with access.
-- Rollback: supabase/rollbacks/20270105120000_chat_toast_superstar.down.sql
alter table public.chat_toast_preferences
  add column if not exists superstar boolean not null default true;
