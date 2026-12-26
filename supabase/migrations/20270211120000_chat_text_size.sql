-- The chat's "Text size" setting, kept on the member's account beside their theme so it follows
-- them to other devices. One of five steps: s (Small), m (Default), l (Large), xl (Larger),
-- xxl (Largest). Null: never chosen, and the chat shows Default (the size it has always had).
-- Until this runs the choice still works on each device (storage and a cookie); saving it to the
-- account is refused and the page carries on.
alter table public.chat_activity_preferences
  add column if not exists text_size text;
alter table public.chat_activity_preferences
  drop constraint if exists chat_activity_preferences_text_size_check;
alter table public.chat_activity_preferences
  add constraint chat_activity_preferences_text_size_check
  check (text_size is null or text_size in ('s','m','l','xl','xxl'));
