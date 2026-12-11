-- Rollback for 20261222120000_chat_request_updates.sql (#618).
-- Drops post_chat_request_update, deletes request-updates bot rows if any, and restores
-- longboard_chat_messages_actor_check to 20261203120000_chat_options_alerts.sql's definition.

drop function if exists public.post_chat_request_update(uuid, uuid, text);

delete from public.longboard_chat_messages where bot_slug = 'request-updates';
set constraints all immediate;

alter table public.longboard_chat_messages drop constraint longboard_chat_messages_actor_check;
alter table public.longboard_chat_messages add constraint longboard_chat_messages_actor_check
 CHECK ((((guest_id IS NOT NULL) AND (bot_slug IS NULL))
  OR ((guest_id IS NULL) AND (bot_slug = 'buddy'::text))
  OR ((room_slug = 'gainers'::text) AND (guest_id IS NULL) AND (member_id IS NULL) AND (bot_slug = 'gainers'::text))
  OR ((room_slug = 'whats-new'::text) AND (guest_id IS NULL) AND (member_id IS NULL) AND (bot_slug = 'whats-new'::text))
  OR ((room_slug = 'admins'::text) AND (guest_id IS NULL) AND (member_id IS NULL) AND (bot_slug = ANY (ARRAY['faq-suggestions'::text, 'chat-improvements'::text])))
  OR ((room_slug = 'club'::text) AND (guest_id IS NULL) AND (member_id IS NULL) AND (bot_slug = 'club'::text))
  OR ((room_slug = ANY (ARRAY['runner-watch'::text, 'main'::text, 'shortscout'::text])) AND (guest_id IS NULL) AND (member_id IS NULL) AND (bot_slug = 'runner-watch'::text))
  OR ((room_slug = 'admins'::text) AND (guest_id IS NULL) AND (member_id IS NULL) AND (bot_slug = 'runner-watch-notices'::text))
  OR ((guest_id IS NULL) AND (member_id IS NULL) AND (bot_slug = 'longboard'::text))
  OR ((room_slug = ANY (ARRAY['ai-insights'::text, 'shortscout'::text])) AND (guest_id IS NULL) AND (member_id IS NULL) AND (bot_slug = 'ai-insights'::text))
  OR ((room_slug = 'options-alerts'::text) AND (guest_id IS NULL) AND (member_id IS NULL) AND (bot_slug = 'options'::text))));
