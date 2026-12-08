-- CHAT-TIMING delivery path breakdown (#605). Each delivery_lag sample also records a second
-- row naming which path dispatched `chat-room-event` to the window:
--  * delivery_lag_ably: live Ably pub/sub channel event (useAblyRoomEvents channel.subscribe).
--  * delivery_lag_catchup: event-stream catch-up read (/api/chat/events, ChatEventStream apply).
--  * delivery_lag_postgres: Supabase Realtime postgres_changes room channel (ChatUpdates).
--  * delivery_lag_poll_create: local echo after creating a poll message (ChatPoll).
-- Same shape as every other row (metric, value, room, device, stream, back); `delivery_lag`
-- itself is unchanged. The table is small (about 30,000 rows, 4.5 MB on 12-07), so the check is
-- swapped in one statement and validated at once; the lock lasts milliseconds.
-- Rollback: supabase/rollbacks/20261218120000_chat_timings_delivery_path.down.sql

set lock_timeout = '5s';

alter table public.chat_timings
 drop constraint chat_timings_metric_check,
 add constraint chat_timings_metric_check check (metric in (
  'open_first_message','room_switch','send_visible','delivery_lag','tap_response','wrong_landing',
  'open_ably_connect','open_catchup',
  'delivery_lag_ably','delivery_lag_catchup','delivery_lag_postgres','delivery_lag_poll_create'
 ));
