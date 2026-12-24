-- Go Live alert: who is hosting. chat_stage_broadcasts gains host_user_id, the account that pressed
-- Go live in the Studio for this broadcast. The app sets it once, from the host's verified sign-in
-- (never from a request body), and the Go Live alert shows that account's chat display name
-- ("<Host> is live in <Room>"). NULL means unknown: a broadcast sent from StreamYard, every
-- broadcast before this, and a row written by the older app. The alert then says "<Room> is live
-- now" as before.
--
-- Additive only: one nullable column with no default, so no row is rewritten and nothing is
-- backfilled. No function, policy or grant changes: the table keeps RLS on with no policies and
-- service_role's select, insert and update. No foreign key on purpose: the column is a label for a
-- name lookup, and an account that is later merged or removed simply reads as unknown.
-- Safe in either order: applied before the deploy nothing reads the column; if the deploy lands
-- first the app reads the list without it and leaves the host unset.
-- Safe to run twice.
--
-- Rollback: supabase/rollbacks/20270201120000_chat_stage_broadcast_host.down.sql
begin;
set local lock_timeout = '5s';
alter table public.chat_stage_broadcasts
  add column if not exists host_user_id uuid;
commit;
