-- Short locates: let a member decline (cancel) a TradeZero locate offer.
--
--  * Allows action = 'cancel' rows in chat_tradezero_locate_log (one row per decline).
--  * Adds ONE unique index shared by accept and cancel rows:
--      (user_id, quote_req_id) where action in ('accept', 'cancel')
--                                and coalesce(result_status, '') <> 'not_sent'
--    so each quote has a single "decision" slot. The server inserts its accept or cancel row BEFORE
--    calling TradeZero, so the database itself guarantees that a decline is never sent once an
--    accept attempt is reserved for the quote, and an accept is never sent once a decline row
--    exists. A row released as 'not_sent' (provably never reached TradeZero) frees the slot.
--    A repeat decline of the same quote reuses the first decline row.
--  * The existing accept-only index (chat_tradezero_locate_log_accept_uidx) is kept unchanged.
--  * Safe on a table with rows: every existing row is 'quote' or 'accept', so the wider check passes,
--    and existing accept rows are already unique on the same key, so the new index builds.
--  * No change to RLS, grants, or the quote cooldown function (which counts action = 'quote' only).
--
-- Rollback: supabase/rollbacks/20270103120000_chat_tradezero_locate_cancel.down.sql

alter table public.chat_tradezero_locate_log
  drop constraint if exists chat_tradezero_locate_log_action_check,
  add constraint chat_tradezero_locate_log_action_check check (action in ('quote', 'accept', 'cancel'));

create unique index if not exists chat_tradezero_locate_log_decision_uidx
  on public.chat_tradezero_locate_log (user_id, quote_req_id)
  where action in ('accept', 'cancel') and coalesce(result_status, '') <> 'not_sent';
