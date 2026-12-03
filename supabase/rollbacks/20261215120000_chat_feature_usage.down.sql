-- Rollback for 20261215120000_chat_feature_usage.sql (NEON-595).
-- Drops only the new chat_feature_usage_daily table, its helper/reporting functions, and the
-- four supporting date-range indexes created by this migration.
-- All dropped objects are new in this migration, so dropping them deletes no pre-existing data.

set lock_timeout = '5s';

drop function if exists public.chat_usage_day_members(date);
drop function if exists public.chat_usage_top_features(date, integer);
drop function if exists public.chat_usage_webinar_totals(timestamptz, timestamptz);
drop function if exists public.chat_usage_room_totals(timestamptz, timestamptz);
drop function if exists public.chat_usage_summary(date, date, timestamptz, timestamptz);
drop function if exists public.chat_usage_feature_totals(date, date);
drop function if exists public.record_chat_feature_usage(uuid, text[], date);
drop table if exists public.chat_feature_usage_daily;

drop index if exists public.longboard_chat_direct_messages_created_at_idx;
drop index if exists public.chat_stage_broadcasts_started_at_idx;
drop index if exists public.longboard_chat_reactions_updated_at_idx;
drop index if exists public.chat_message_reaction_choices_updated_at_idx;
