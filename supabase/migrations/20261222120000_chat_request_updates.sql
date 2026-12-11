-- #618: status replies under requests in the private Admins chat room, posted from the command
-- line as "Request Updates" (bot_slug 'request-updates') through public.post_chat_request_update.
--
--  * Confined to room 'admins' only (no room parameter, and enforced by
--    longboard_chat_messages_actor_check alongside 'faq-suggestions' and 'chat-improvements').
--  * Threads in Longboard are single-level (#301): the BEFORE INSERT trigger aa_flatten_chat_reply
--    moves a reply aimed at a reply under its top-level thread root and records the answered reply
--    in answered_id, guard_chat_reply_parent locks ancestors root-first, zz_chat_room_event_seq
--    stamps event_seq, and chat_room_reply_events notifies admins in the thread. Thread counts and
--    summaries (chat_thread_counts / chat_thread_summaries) aggregate directly from reply_to_id.
--  * Idempotent by message id (p_id): a retry for the same parent returns {"posted": false}
--    without firing insert triggers; an id taken by any other message raises request_update_id_taken.
--
-- Rollback: supabase/rollbacks/20261222120000_chat_request_updates.down.sql

alter table public.longboard_chat_messages drop constraint longboard_chat_messages_actor_check;
alter table public.longboard_chat_messages add constraint longboard_chat_messages_actor_check
 CHECK ((((guest_id IS NOT NULL) AND (bot_slug IS NULL))
  OR ((guest_id IS NULL) AND (bot_slug = 'buddy'::text))
  OR ((room_slug = 'gainers'::text) AND (guest_id IS NULL) AND (member_id IS NULL) AND (bot_slug = 'gainers'::text))
  OR ((room_slug = 'whats-new'::text) AND (guest_id IS NULL) AND (member_id IS NULL) AND (bot_slug = 'whats-new'::text))
  OR ((room_slug = 'admins'::text) AND (guest_id IS NULL) AND (member_id IS NULL) AND (bot_slug = ANY (ARRAY['faq-suggestions'::text, 'chat-improvements'::text, 'request-updates'::text])))
  OR ((room_slug = 'club'::text) AND (guest_id IS NULL) AND (member_id IS NULL) AND (bot_slug = 'club'::text))
  OR ((room_slug = ANY (ARRAY['runner-watch'::text, 'main'::text, 'shortscout'::text])) AND (guest_id IS NULL) AND (member_id IS NULL) AND (bot_slug = 'runner-watch'::text))
  OR ((room_slug = 'admins'::text) AND (guest_id IS NULL) AND (member_id IS NULL) AND (bot_slug = 'runner-watch-notices'::text))
  OR ((guest_id IS NULL) AND (member_id IS NULL) AND (bot_slug = 'longboard'::text))
  OR ((room_slug = ANY (ARRAY['ai-insights'::text, 'shortscout'::text])) AND (guest_id IS NULL) AND (member_id IS NULL) AND (bot_slug = 'ai-insights'::text))
  OR ((room_slug = 'options-alerts'::text) AND (guest_id IS NULL) AND (member_id IS NULL) AND (bot_slug = 'options'::text))));

create function public.post_chat_request_update(p_id uuid, p_reply_to uuid, p_body text)
 returns jsonb
 language plpgsql
 security definer
 set search_path = ''
as $$
declare
 clean text := btrim(coalesce(p_body, ''), E' \t\r\n');
 existing public.longboard_chat_messages;
 parent public.longboard_chat_messages;
 posted uuid;
begin
 if p_id is null or p_reply_to is null or p_body is null or char_length(clean) not between 1 and 1000 then
  raise exception 'invalid_request_update';
 end if;

 -- A retry: triggers (including event_seq) do not run again.
 -- #301: a reply to a reply is stored under the thread root with answered_id = p_reply_to.
 select * into existing from public.longboard_chat_messages where id = p_id;
 if found then
  if existing.room_slug is distinct from 'admins'
   or existing.bot_slug is distinct from 'request-updates'
   or coalesce(existing.answered_id, existing.reply_to_id) is distinct from p_reply_to
  then
   raise exception 'request_update_id_taken';
  end if;
  return jsonb_build_object('posted', false);
 end if;

 select * into parent
 from public.longboard_chat_messages
 where id = p_reply_to and room_slug = 'admins' and not removed and deleted_at is null;
 if not found then
  raise exception 'request_update_parent_not_found';
 end if;
 if parent.reply_to_id is not null and not exists (
  select 1 from public.longboard_chat_messages
  where id = parent.reply_to_id and room_slug = 'admins' and not removed
 ) then
  raise exception 'request_update_parent_not_found';
 end if;

 insert into public.longboard_chat_messages(id, room_slug, author_label, body, bot_slug, reply_to_id, client_id)
  values (p_id, 'admins', 'Request Updates', clean, 'request-updates', p_reply_to, p_id)
  on conflict (id) do nothing
  returning id into posted;
 if posted is not null then
  return jsonb_build_object('posted', true);
 end if;

 select * into existing from public.longboard_chat_messages where id = p_id;
 if existing.room_slug is distinct from 'admins'
  or existing.bot_slug is distinct from 'request-updates'
  or coalesce(existing.answered_id, existing.reply_to_id) is distinct from p_reply_to
 then
  raise exception 'request_update_id_taken';
 end if;
 return jsonb_build_object('posted', false);
end $$;

revoke all on function public.post_chat_request_update(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.post_chat_request_update(uuid, uuid, text) to service_role;
