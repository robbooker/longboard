-- Rollback for 20270211120000_chat_text_size.sql. Removes the saved text sizes from accounts.
-- Each device keeps its own copy (storage and a cookie), so nobody's chat changes size; the choice
-- just stops following them to other devices. Safe before or after the app is rolled back: the
-- page treats a refused save or read as "nothing saved on the account".
alter table public.chat_activity_preferences
  drop constraint if exists chat_activity_preferences_text_size_check;
alter table public.chat_activity_preferences
  drop column if exists text_size;
