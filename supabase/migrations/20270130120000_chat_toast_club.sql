-- Pop-up alert preference for Booker Stock Club alerts (every new stock pick in the Stock Club room);
-- default off (CLUB_ALERT_TOAST_DEFAULT in lib/chatToasts.ts). Offered only to accounts that can open the room.
-- Rollback: supabase/rollbacks/20270130120000_chat_toast_club.down.sql
alter table public.chat_toast_preferences
  add column if not exists club boolean not null default false;
