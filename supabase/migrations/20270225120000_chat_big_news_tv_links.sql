-- A Big News card may also open Rob Booker TV (/tv/..., the same pages tv.robbooker.com serves).
begin;
set local lock_timeout = '5s';
alter table if exists public.chat_big_news drop constraint if exists chat_big_news_href_check;
alter table if exists public.chat_big_news add constraint chat_big_news_href_check check (href like '/chat%' or href = '/tv' or href like '/tv/%');
commit;
