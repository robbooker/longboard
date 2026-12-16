-- Rollback for 20270108120000_webinar_kit_tags.sql: drops the webinar_kit_tags table, its
-- claim function and its trigger function. Tags already applied in Kit stay in Kit.
drop function if exists public.webinar_kit_tag_claim(uuid, text, uuid, timestamptz);
drop table if exists public.webinar_kit_tags;
drop function if exists public.webinar_kit_tags_guard();
