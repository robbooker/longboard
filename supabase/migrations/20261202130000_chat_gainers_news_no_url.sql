-- #561 Gainers news: allow press releases without a link (DilutionTracker's redesigned News tab
-- lists PR cards with time and headline, no dilution.news link), and prevent saving a duplicate
-- when the same release arrives from both the old layout (with its DT id and link) and the new
-- layout (with a derived id and empty link, sometimes omitting the company-name prefix).
--
--  * chat_gainers_news.url and chat_gainers_alert_news.url allow '' (empty string) in addition to
--    http(s) URLs. Invalid non-empty URLs (javascript:, data:, >2000 chars) are still refused.
--  * chat_gainers_same_news_release(a_title, a_at, b_title, b_at): true when two headlines for the
--    same stock have equal normalized text within 6 hours, OR are within 60 seconds and one
--    normalized headline ends with the other (shorter >= 20 chars).
--  * save_chat_gainers_news(day, ticker, items):
--    1. If an incoming item carries a real link (old layout), removes any linkless duplicate for
--       the same ticker matching chat_gainers_same_news_release so the linked copy replaces it.
--    2. If an incoming item has no link (url = ''), skips it when chat_gainers_news already holds
--       a matching row for the same ticker under another item_key (e.g. an earlier old-layout save
--       with dt:<id>), so a release is never saved twice.
--    3. On conflict (ticker, item_key), preserves a non-empty url/source if an incoming update has
--       an empty one.
--
-- Additive: existing rows with http(s) links are untouched, and the running app continues working
-- against this schema.
-- Rollback: supabase/rollbacks/20261202130000_chat_gainers_news_no_url.down.sql

do $$
begin
 if (select md5(pg_get_functiondef(p.oid)) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='save_chat_gainers_news') is distinct from 'fcd1ae46356c4dac9e0bac74101051f6'
  then raise exception 'save_chat_gainers_news is not the expected definition: read it and add the linkless-release handling by hand'; end if;
end $$;

alter table public.chat_gainers_news drop constraint chat_gainers_news_url_check;
alter table public.chat_gainers_news add constraint chat_gainers_news_url_check
 check(url='' or (char_length(url)<=2000 and url ~ '^https?://'));
alter table public.chat_gainers_news alter column url set default '';

alter table public.chat_gainers_alert_news drop constraint chat_gainers_alert_news_url_check;
alter table public.chat_gainers_alert_news add constraint chat_gainers_alert_news_url_check
 check(url='' or (char_length(url)<=2000 and url ~ '^https?://'));
alter table public.chat_gainers_alert_news alter column url set default '';

create or replace function public.chat_gainers_same_news_release(a_title text,a_at timestamptz,b_title text,b_at timestamptz)
returns boolean language sql immutable set search_path='' as $$
 with norm as (
  select
   trim(regexp_replace(lower(replace(coalesce(a_title,''),'&amp;','&')),'[^a-z0-9]+',' ','g')) a,
   trim(regexp_replace(lower(replace(coalesce(b_title,''),'&amp;','&')),'[^a-z0-9]+',' ','g')) b,
   abs(extract(epoch from (a_at-b_at))) gap
 )
 select a<>'' and b<>'' and (
  (a=b and gap<=21600)
  or (
   gap<=60
   and least(char_length(a),char_length(b))>=20
   and (
    (char_length(a)<=char_length(b) and right(b,char_length(a))=a)
    or (char_length(b)<char_length(a) and right(a,char_length(b))=b)
   )
  )
 )
 from norm;
$$;
revoke all on function public.chat_gainers_same_news_release(text,timestamptz,text,timestamptz) from public,anon,authenticated;
grant execute on function public.chat_gainers_same_news_release(text,timestamptz,text,timestamptz) to service_role;

create or replace function public.save_chat_gainers_news(p_day date,p_ticker text,p_items jsonb)
returns integer language plpgsql security invoker set search_path='' as $$
declare saved integer;
begin
 -- #561: an incoming item with a real link upgrades any linkless duplicate for the same release.
 delete from public.chat_gainers_news n
 where n.ticker=p_ticker and n.url=''
  and exists (
   select 1 from jsonb_array_elements(coalesce(p_items,'[]'::jsonb)) i
   where coalesce(i->>'url','')<>''
    and n.item_key<>i->>'key'
    and public.chat_gainers_same_news_release(n.title,n.published_at,i->>'title',(i->>'published_at')::timestamptz)
  );

 -- #561: skip a linkless item when the same release already exists under another key (e.g. old layout dt:<id>).
 insert into public.chat_gainers_news as n(ticker,item_key,published_at,source,title,url)
 select p_ticker,i->>'key',(i->>'published_at')::timestamptz,coalesce(i->>'source',''),i->>'title',coalesce(i->>'url','')
 from jsonb_array_elements(coalesce(p_items,'[]'::jsonb)) i
 where not (
  coalesce(i->>'url','')=''
  and exists (
   select 1 from public.chat_gainers_news e
   where e.ticker=p_ticker and e.item_key<>i->>'key'
    and public.chat_gainers_same_news_release(e.title,e.published_at,i->>'title',(i->>'published_at')::timestamptz)
  )
 )
 on conflict(ticker,item_key) do update set
  published_at=excluded.published_at,
  source=case when excluded.source<>'' then excluded.source else n.source end,
  title=excluded.title,
  url=case when excluded.url<>'' then excluded.url else n.url end,
  updated_at=now();

 get diagnostics saved=row_count;
 delete from public.chat_gainers_news n where n.ticker=p_ticker and n.published_at<now()-interval '45 days';
 insert into public.chat_gainers_news_checks as c(day,ticker,items,checked_at) values(p_day,p_ticker,saved,now())
 on conflict(day,ticker) do update set items=excluded.items,checked_at=now();
 return saved;
end $$;
revoke all on function public.save_chat_gainers_news(date,text,jsonb) from public,anon,authenticated;
grant execute on function public.save_chat_gainers_news(date,text,jsonb) to service_role;
