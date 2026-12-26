-- Gainers Table press releases from the server job (/api/cron/gainers-lookup, lib/gainersLookupServerNews.ts),
-- so the news no longer depends on Rob's computer alone. Switched on with GAINERS_NEWS_ON_SERVER (off by
-- default; "shadow" only logs). The desktop program's DilutionTracker read (#387) carries on unchanged:
--
--  * The server NEVER writes chat_gainers_news_checks. That table is what stops the desktop's
--    once-a-day read, so a server answer (empty or not) can never stand in for it.
--  * A server release is one chat_gainers_news row whose item_key starts 'srv:'. DilutionTracker's rows
--    never do ('dt:<id>', or the release's link).
--  * save_chat_gainers_news_server(ticker, items): saves the server's releases, each once.
--     - A release the table already holds under another key (chat_gainers_same_news_release: the
--       desktop read it first) is not added. If that copy has no link (DilutionTracker's redesigned
--       News tab gives none), it takes the server's link and wire name instead.
--     - Forgets the ticker's releases older than 45 days, as save_chat_gainers_news does.
--     - Returns how many rows were added or changed (0 for an empty read: nothing at all is written).
--  * chat_gainers_news_drop_server_copies(ticker): after the desktop saved its read, removes the
--    server's copy of any release the desktop saved with a link of its own, so a headline never shows
--    twice. (A linkless desktop copy never gets in beside a server row: save_chat_gainers_news already
--    skips a linkless item the table holds under another key.)
--  * chat_gainers_lookup_work takes kind 'news': the job's own note of which tickers it asked today
--    and when to ask again. Members never read it.
--
-- Additive and safe to run twice. Nothing existing changes for members: save_chat_gainers_news is not
-- touched. The app works without this while GAINERS_NEWS_ON_SERVER is unset; apply it before setting
-- that (until then the job says it can't write its list and asks nothing).
-- Rollback: supabase/rollbacks/20270208120000_chat_gainers_news_server.down.sql

alter table public.chat_gainers_lookup_work drop constraint if exists chat_gainers_lookup_work_kind_check;
alter table public.chat_gainers_lookup_work add constraint chat_gainers_lookup_work_kind_check
 check(kind in('facts','borrow','news'));

create or replace function public.save_chat_gainers_news_server(p_ticker text,p_items jsonb)
returns integer language plpgsql security invoker set search_path='' as $$
declare saved integer; linked integer;
begin
 if p_ticker is null or p_ticker !~ '^[A-Z][A-Z. ]{0,11}$' then raise exception 'invalid_news_ticker'; end if;
 if exists (
  select 1 from jsonb_array_elements(coalesce(p_items,'[]'::jsonb)) i
  where coalesce(i->>'key','') !~ '^srv:[0-9a-f]{16,64}$' or coalesce(i->>'url','') !~ '^https?://'
 ) then raise exception 'invalid_news_item'; end if;
 if jsonb_array_length(coalesce(p_items,'[]'::jsonb))=0 then return 0; end if;

 -- The desktop read this release first but DilutionTracker gave no link: it takes the server's.
 update public.chat_gainers_news n
 set url=s.url,source=case when n.source<>'' then n.source else s.source end,updated_at=now()
 from (
  select distinct on (e.item_key) e.item_key,i->>'url' url,coalesce(i->>'source','') source
  from public.chat_gainers_news e
  join jsonb_array_elements(p_items) i
   on public.chat_gainers_same_news_release(e.title,e.published_at,i->>'title',(i->>'published_at')::timestamptz)
  where e.ticker=p_ticker and e.url='' and e.item_key not like 'srv:%'
  order by e.item_key,(i->>'published_at')::timestamptz desc,i->>'key'
 ) s
 where n.ticker=p_ticker and n.item_key=s.item_key;
 get diagnostics linked=row_count;

 -- Each release once: not when the table already holds it under another key.
 insert into public.chat_gainers_news as n(ticker,item_key,published_at,source,title,url)
 select p_ticker,i->>'key',(i->>'published_at')::timestamptz,coalesce(i->>'source',''),i->>'title',i->>'url'
 from jsonb_array_elements(p_items) i
 where not exists (
  select 1 from public.chat_gainers_news e
  where e.ticker=p_ticker and e.item_key<>i->>'key'
   and public.chat_gainers_same_news_release(e.title,e.published_at,i->>'title',(i->>'published_at')::timestamptz)
 )
 on conflict(ticker,item_key) do update set
  published_at=excluded.published_at,
  source=case when excluded.source<>'' then excluded.source else n.source end,
  title=excluded.title,
  url=excluded.url,
  updated_at=now()
 where (n.published_at,n.source,n.title,n.url) is distinct from
  (excluded.published_at,case when excluded.source<>'' then excluded.source else n.source end,excluded.title,excluded.url);
 get diagnostics saved=row_count;
 delete from public.chat_gainers_news n where n.ticker=p_ticker and n.published_at<now()-interval '45 days';
 return saved+linked;
end $$;
revoke all on function public.save_chat_gainers_news_server(text,jsonb) from public,anon,authenticated;
grant execute on function public.save_chat_gainers_news_server(text,jsonb) to service_role;

create or replace function public.chat_gainers_news_drop_server_copies(p_ticker text)
returns integer language plpgsql security invoker set search_path='' as $$
declare dropped integer;
begin
 delete from public.chat_gainers_news s
 where s.ticker=p_ticker and s.item_key like 'srv:%'
  and exists (
   select 1 from public.chat_gainers_news d
   where d.ticker=p_ticker and d.item_key not like 'srv:%' and d.url<>''
    and public.chat_gainers_same_news_release(d.title,d.published_at,s.title,s.published_at)
  );
 get diagnostics dropped=row_count;
 return dropped;
end $$;
revoke all on function public.chat_gainers_news_drop_server_copies(text) from public,anon,authenticated;
grant execute on function public.chat_gainers_news_drop_server_copies(text) to service_role;
