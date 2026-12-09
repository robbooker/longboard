-- #615 Trading Desk: durable claim index on the old order being replaced so two requests
-- (concurrent or sequential) can never both replace the same old order.
--
--  * Partial unique index on (user_id, account_id, client_order_id) where action = 'cancel'
--    and result_status in ('replacing', 'replaced').
--  * While a replace is in flight the row is 'replacing'; once the old order is confirmed
--    cancelled or filled/finished it becomes 'replaced' (claimed forever).
--  * If the replace is refused before cancel, cancel is definitely refused, or the cancel
--    outcome is unknown/unconfirmed, the row becomes 'replace_abandoned', releasing the claim
--    so the user can retry.
--
-- Rollback: supabase/rollbacks/20261221120000_chat_tradezero_replace_claim.down.sql

create unique index chat_tradezero_order_log_replace_claim_uidx
  on public.chat_tradezero_order_log (user_id, account_id, client_order_id)
  where action = 'cancel' and result_status in ('replacing', 'replaced');
