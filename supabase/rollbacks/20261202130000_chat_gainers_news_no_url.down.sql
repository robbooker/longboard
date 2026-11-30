-- Rollback for 20261202130000_chat_gainers_news_no_url.sql (#561).
-- Removes linkless rows, restores the strict http(s) URL check on chat_gainers_news and
-- chat_gainers_alert_news, restores save_chat_gainers_news to its 20261108180000 definition,
-- and drops chat_gainers_same_news_release.

delete from public.chat_gainers_alert_news where url='';
alter table public.chat_gainers_alert_news alter column url drop default;
alter table public.chat_gainers_alert_news drop constraint chat_gainers_alert_news_url_check;
alter table public.chat_gainers_alert_news add constraint chat_gainers_alert_news_url_check
 check(char_length(url)<=2000 and url ~ '^https?://');

delete from public.chat_gainers_news where url='';
alter table public.chat_gainers_news alter column url drop default;
alter table public.chat_gainers_news drop constraint chat_gainers_news_url_check;
alter table public.chat_gainers_news add constraint chat_gainers_news_url_check
 check(char_length(url)<=2000 and url ~ '^https?://');

create or replace function public.save_chat_gainers_news(p_day date,p_ticker text,p_items jsonb)
returns integer language plpgsql security invoker set search_path='' as $$
declare saved integer;
begin
 insert into public.chat_gainers_news as n(ticker,item_key,published_at,source,title,url)
 select p_ticker,i->>'key',(i->>'published_at')::timestamptz,coalesce(i->>'source',''),i->>'title',i->>'url'
 from jsonb_array_elements(coalesce(p_items,'[]'::jsonb)) i
 on conflict(ticker,item_key) do update set published_at=excluded.published_at,source=excluded.source,
  title=excluded.title,url=excluded.url,updated_at=now();
 get diagnostics saved=row_count;
 delete from public.chat_gainers_news n where n.ticker=p_ticker and n.published_at<now()-interval '45 days';
 insert into public.chat_gainers_news_checks as c(day,ticker,items,checked_at) values(p_day,p_ticker,saved,now())
 on conflict(day,ticker) do update set items=excluded.items,checked_at=now();
 return saved;
end $$;
revoke all on function public.save_chat_gainers_news(date,text,jsonb) from public,anon,authenticated;
grant execute on function public.save_chat_gainers_news(date,text,jsonb) to service_role;

drop function if exists public.chat_gainers_same_news_release(text,timestamptz,text,timestamptz);
