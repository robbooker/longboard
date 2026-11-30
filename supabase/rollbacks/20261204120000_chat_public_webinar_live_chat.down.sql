-- Rollback of 20261204120000_chat_public_webinar_live_chat.sql (#568).
-- Deploy the app from before #568 first if rolling back in production.

drop trigger if exists chat_public_webinar_post_guard on public.longboard_chat_messages;
drop function if exists public.enforce_chat_public_webinar_post();
drop function if exists public.chat_public_webinar_live();
