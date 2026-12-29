-- Roll the app back first so no new choices arrive during the rollback.
update public.chat_activity_preferences set theme = 'dark' where theme = 'rowan';
update public.chat_activity_preferences set theme = 'light' where theme = 'alder';
alter table public.chat_activity_preferences
  drop constraint if exists chat_activity_preferences_theme_check;
alter table public.chat_activity_preferences
  add constraint chat_activity_preferences_theme_check
  check (theme in ('dark','light','blade-runner','terminal','paper-terminal','paper-mono','clean','juniper','linden'));
