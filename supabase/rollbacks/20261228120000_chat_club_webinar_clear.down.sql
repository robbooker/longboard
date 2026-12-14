-- Rollback for 20261228120000_chat_club_webinar_clear.sql.
-- Drops public.clear_due_chat_club_webinar_chats() and public.clear_chat_club_webinar_chat(uuid),
-- removes the reopen trigger and chat_stage_broadcasts.chat_cleared_at column, maps any
-- 'webinar_clear' audit rows to 'admin_delete' so audit history is preserved, and restores
-- chat_message_actions_action_check using NOT VALID + VALIDATE CONSTRAINT.

set lock_timeout = '5s';

drop function if exists public.clear_due_chat_club_webinar_chats();
drop function if exists public.clear_chat_club_webinar_chat(uuid);
drop trigger if exists chat_stage_broadcasts_reset_club_cleared on public.chat_stage_broadcasts;
drop function if exists public.reset_chat_club_webinar_cleared();
alter table public.chat_stage_broadcasts drop column if exists chat_cleared_at;

-- Preserve audit history instead of deleting rows before restoring the old constraint.
update public.chat_message_actions
set action = 'admin_delete'
where action = 'webinar_clear';

alter table public.chat_message_actions
 drop constraint chat_message_actions_action_check,
 add constraint chat_message_actions_action_check
  check (action in ('edit', 'delete', 'admin_delete')) not valid;
alter table public.chat_message_actions
 validate constraint chat_message_actions_action_check;
