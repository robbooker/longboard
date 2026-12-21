-- Rollback for 20270125120000_chat_timings_ably_stages.sql (#652).
-- Locks the table first so no new stage row can arrive between the delete and the check,
-- deletes the realtime stage rows, then restores the #605 metric check in one statement.
-- Every other metric is untouched. Run it in one transaction.

set lock_timeout = '5s';

lock table public.chat_timings in share row exclusive mode;
delete from public.chat_timings where metric in ('open_ably_token_start','open_ably_token','open_ably_library');
alter table public.chat_timings
 drop constraint chat_timings_metric_check,
 add constraint chat_timings_metric_check check (metric in (
  'open_first_message','room_switch','send_visible','delivery_lag','tap_response','wrong_landing',
  'open_ably_connect','open_catchup',
  'delivery_lag_ably','delivery_lag_catchup','delivery_lag_postgres','delivery_lag_poll_create'
 ));
