-- Rollback for 20270113120000_tv_subscribers.sql: drops Rob Booker TV's email subscribers, the
-- confirm-email log, the per-episode send records and the functions. Note: this forgets every
-- subscriber and who was sent which episode; export the tables first if they must be kept.
drop function if exists public.tv_finish_episode_send(uuid, text, boolean, text);
drop function if exists public.tv_claim_episode_send(uuid, text);
drop function if exists public.tv_unsubscribe(text);
drop function if exists public.tv_subscribe_confirm(text, int);
drop function if exists public.tv_subscribe_release(uuid, bigint, timestamptz, timestamptz, text, text);
drop function if exists public.tv_subscribe_request(text, text, uuid, text, text, int, int, int);
-- The first draft's functions (before the per-address and hourly limits), in case it was applied.
drop function if exists public.tv_subscribe_release(uuid, timestamptz, timestamptz);
drop function if exists public.tv_subscribe_request(text, text, uuid, text, text, int);
drop table if exists public.tv_subscriber_sends;
drop table if exists public.tv_confirm_sends;
drop table if exists public.tv_subscribers;
