-- CHAT-TIMING realtime connection breakdown (#652). A page open also records the parts of
-- open_ably_connect, from the same start (page shown):
--  * open_ably_token_start: the realtime token request going out (absent when a stored token was used).
--  * open_ably_token: the token in hand (the server's answer, or a stored token picked up).
--  * open_ably_library: the Ably library loaded.
-- Same shape as every other row; nothing else changes. Metric names only: no chat data is touched.
-- The table is small, so the check is swapped in one statement and validated at once; the lock
-- lasts milliseconds. Until this is applied, /api/chat/timings strips these names and stores the
-- rest of each batch (as it did for #495 and #605).
-- Rollback: supabase/rollbacks/20270125120000_chat_timings_ably_stages.down.sql

set lock_timeout = '5s';

alter table public.chat_timings
 drop constraint chat_timings_metric_check,
 add constraint chat_timings_metric_check check (metric in (
  'open_first_message','room_switch','send_visible','delivery_lag','tap_response','wrong_landing',
  'open_ably_connect','open_catchup',
  'delivery_lag_ably','delivery_lag_catchup','delivery_lag_postgres','delivery_lag_poll_create',
  'open_ably_token_start','open_ably_token','open_ably_library'
 ));
