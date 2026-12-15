-- Rollback for 20270103120000_chat_tradezero_locate_cancel.sql.
-- Drops the shared accept/cancel decision index and restores the ('quote', 'accept') action check.
-- Decline rows already written are an audit record and are KEPT: the check is restored NOT VALID,
-- so it applies to new rows only. The older code ignores rows whose action it does not know.
drop index if exists public.chat_tradezero_locate_log_decision_uidx;

alter table public.chat_tradezero_locate_log
  drop constraint if exists chat_tradezero_locate_log_action_check,
  add constraint chat_tradezero_locate_log_action_check check (action in ('quote', 'accept')) not valid;
