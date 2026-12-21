-- Rollback for 20270127120000_chat_paper_mono_theme.sql. Puts back the five-theme check.
-- Accounts that saved Paper Mono go back to Light first, or the old check can't be added.
-- Roll the app back first, so nobody picks Paper Mono in between.
update public.chat_activity_preferences set theme = 'light' where theme = 'paper-mono';
alter table public.chat_activity_preferences
  drop constraint if exists chat_activity_preferences_theme_check;
alter table public.chat_activity_preferences
  add constraint chat_activity_preferences_theme_check
  check (theme in ('dark','light','blade-runner','terminal','paper-terminal'));
