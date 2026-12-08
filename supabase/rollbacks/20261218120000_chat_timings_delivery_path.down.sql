-- Rollback for 20261218120000_chat_timings_delivery_path.sql (#605).
-- Locks the table first so no new per-path row can arrive between the delete and the check,
-- deletes the per-path delivery rows, then restores the pre-#605 metric check in one statement.
-- `delivery_lag` and all earlier metrics are untouched. Run it in one transaction.

set lock_timeout = '5s';

lock table public.chat_timings in share row exclusive mode;
delete from public.chat_timings where metric in (
 'delivery_lag_ably','delivery_lag_catchup','delivery_lag_postgres','delivery_lag_poll_create'
);
alter table public.chat_timings
 drop constraint chat_timings_metric_check,
 add constraint chat_timings_metric_check check (metric in (
  'open_first_message','room_switch','send_visible','delivery_lag','tap_response','wrong_landing',
  'open_ably_connect','open_catchup'
 ));
