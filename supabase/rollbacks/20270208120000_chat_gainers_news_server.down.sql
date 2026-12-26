-- Rollback for 20270208120000_chat_gainers_news_server.sql (Gainers press releases from the server job).
-- Unset GAINERS_NEWS_ON_SERVER first. Releases the server saved (item_key 'srv:...') stay in
-- chat_gainers_news and keep showing; to remove them too, run the commented line.
drop function if exists public.chat_gainers_news_drop_server_copies(text);
drop function if exists public.save_chat_gainers_news_server(text,jsonb);
delete from public.chat_gainers_lookup_work where kind='news';
alter table public.chat_gainers_lookup_work drop constraint if exists chat_gainers_lookup_work_kind_check;
alter table public.chat_gainers_lookup_work add constraint chat_gainers_lookup_work_kind_check
 check(kind in('facts','borrow'));
-- delete from public.chat_gainers_news where item_key like 'srv:%';
