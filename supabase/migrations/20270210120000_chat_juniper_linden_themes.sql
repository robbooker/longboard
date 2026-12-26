-- Juniper and Linden, the eighth and ninth chat themes (both light: one warm and rounded, one cool
-- and precise). The account's saved theme (#407) may now be 'juniper' or 'linden' too. Until this
-- runs, saving either choice to the account is refused (the page still shows it and keeps it on the
-- device); afterwards they save like the rest.
alter table public.chat_activity_preferences
  drop constraint if exists chat_activity_preferences_theme_check;
alter table public.chat_activity_preferences
  add constraint chat_activity_preferences_theme_check
  check (theme in ('dark','light','blade-runner','terminal','paper-terminal','paper-mono','clean','juniper','linden'));
