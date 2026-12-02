-- Rollback for 20261212120000_chat_page_webinar_calendar.sql (#584).
-- Turns the built-in webinar-calendar page back into an ordinary empty links page
-- (never deletes the row or anything a member added), drops the partial unique index,
-- and restores chat_pages_kind_check to the four prior kinds.
-- Run BEFORE rolling code back: older code would show an unknown page kind as a links page.

update public.chat_pages
   set kind = 'links',
       built_in = false
 where kind = 'webinar-calendar';

drop index if exists public.chat_pages_one_webinar_calendar;

alter table public.chat_pages drop constraint if exists chat_pages_kind_check;
alter table public.chat_pages
  add constraint chat_pages_kind_check
  check (kind in ('embed','links','my-links','video-picks'));
