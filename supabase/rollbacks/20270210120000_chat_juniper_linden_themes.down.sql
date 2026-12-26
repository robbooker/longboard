-- Rollback for 20270210120000_chat_juniper_linden_themes.sql. Puts back the seven-theme check.
-- Accounts that saved Juniper or Linden go back to Light first, or the old check can't be added.
-- Roll the app back first, so nobody picks either in between.
update public.chat_activity_preferences set theme = 'light' where theme in ('juniper', 'linden');
alter table public.chat_activity_preferences
  drop constraint if exists chat_activity_preferences_theme_check;
alter table public.chat_activity_preferences
  add constraint chat_activity_preferences_theme_check
  check (theme in ('dark','light','blade-runner','terminal','paper-terminal','paper-mono','clean'));
