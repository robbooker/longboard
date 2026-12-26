-- Rollback for 20270209120000_chat_clean_theme.sql. Puts back the six-theme check.
-- Accounts that saved Clean go back to Light first, or the old check can't be added.
-- Roll the app back first, so nobody picks Clean in between.
update public.chat_activity_preferences set theme = 'light' where theme = 'clean';
alter table public.chat_activity_preferences
  drop constraint if exists chat_activity_preferences_theme_check;
alter table public.chat_activity_preferences
  add constraint chat_activity_preferences_theme_check
  check (theme in ('dark','light','blade-runner','terminal','paper-terminal','paper-mono'));
