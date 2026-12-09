-- Rollback for 20261221120000_chat_tradezero_replace_claim.sql (#615): removes the durable
-- replace claim partial unique index on chat_tradezero_order_log.
drop index if exists public.chat_tradezero_order_log_replace_claim_uidx;
