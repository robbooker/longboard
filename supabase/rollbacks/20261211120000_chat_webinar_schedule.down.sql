-- Rollback for 20261211120000_chat_webinar_schedule.sql (#581).
drop table if exists public.chat_webinar_dates;
drop table if exists public.chat_webinar_series;
