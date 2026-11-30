-- Rollback for 20261207120000_chat_stage_attendees.sql (#570).

drop trigger if exists chat_stage_broadcasts_reconcile_attendees on public.chat_stage_broadcasts;
drop function if exists public.chat_stage_attendees_reconcile_close();
drop function if exists public.chat_stage_attendee_sync(uuid, text[], timestamptz);
drop function if exists public.chat_stage_attendee_leave(text, text, timestamptz);
drop function if exists public.chat_stage_attendee_join(text, text, text, timestamptz);
drop table if exists public.chat_stage_attendees;
