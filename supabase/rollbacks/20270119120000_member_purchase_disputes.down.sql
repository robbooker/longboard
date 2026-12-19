-- Rollback for 20270119120000_member_purchase_disputes.sql: drops the dispute fields (the index
-- goes with the columns). Roll the app back first: the newer app writes these on dispute events.
-- Access already switched off for a disputed purchase stays off (entitlement rows are untouched);
-- restore it by hand on the Members admin page if needed.
set local lock_timeout = '5s';
drop index if exists public.member_purchases_dispute_idx;
alter table public.member_purchases
  drop column if exists dispute_closed_at,
  drop column if exists dispute_evidence_due_by,
  drop column if exists disputed_at,
  drop column if exists dispute_amount,
  drop column if exists dispute_reason,
  drop column if exists dispute_status,
  drop column if exists dispute_id;
