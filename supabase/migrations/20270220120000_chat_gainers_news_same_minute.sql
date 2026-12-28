-- Gainers Table press releases: one row when the server and the desktop word the same release differently.
-- On the first evening with GAINERS_NEWS_ON_SERVER=1 the two sources gave some releases different
-- headlines ("Announces Board and Management Changes" and the wire's full headline), so comparing
-- headlines (chat_gainers_same_news_release) saw two releases and members saw the same news twice.
--
--  * save_chat_gainers_news_server: a server press release ('srv:') is also not added when the desktop
--    already saved a release for the ticker within 60 seconds of it, whatever the headline says.
--  * chat_gainers_news_drop_server_copies: the server's press release also goes when the desktop brings
--    one within 60 seconds of it.
--
-- The desktop's rows are never touched, and news stories ('srvn:') are compared by headline as before.
-- Everything else in the two functions is as 20270208120000_chat_gainers_news_server.sql defined it.
-- The last statement applies the new rule once to the server rows already there.
-- Safe to run twice. Rollback: supabase/rollbacks/20270220120000_chat_gainers_news_same_minute.down.sql

create or replace function public.save_chat_gainers_news_server(p_ticker text,p_items jsonb)
returns integer language plpgsql security invoker set search_path='' as $$
declare saved integer;
begin
 if p_ticker is null or p_ticker !~ '^[A-Z][A-Z. ]{0,11}$' then raise exception 'invalid_news_ticker'; end if;
 if exists (
  select 1 from jsonb_array_elements(coalesce(p_items,'[]'::jsonb)) i
  where coalesce(i->>'key','') !~ '^srvn?:[0-9a-f]{16,64}$' or coalesce(i->>'url','') !~ '^https?://'
 ) then raise exception 'invalid_news_item'; end if;
 if jsonb_array_length(coalesce(p_items,'[]'::jsonb))=0 then return 0; end if;

 -- A press release replaces the server's own story with the same headline.
 delete from public.chat_gainers_news n
 where n.ticker=p_ticker and n.item_key like 'srvn:%'
  and exists (
   select 1 from jsonb_array_elements(p_items) i
   where i->>'key' like 'srv:%'
    and public.chat_gainers_same_news_release(n.title,n.published_at,i->>'title',(i->>'published_at')::timestamptz)
  );

 -- Each release once: not when the table already holds it under another key. Rows the desktop saved
 -- are never changed here.
 insert into public.chat_gainers_news as n(ticker,item_key,published_at,source,title,url)
 select p_ticker,i->>'key',(i->>'published_at')::timestamptz,coalesce(i->>'source',''),i->>'title',i->>'url'
 from jsonb_array_elements(p_items) i
 where not exists (
  select 1 from public.chat_gainers_news e
  where e.ticker=p_ticker and e.item_key<>i->>'key'
   and (
    public.chat_gainers_same_news_release(e.title,e.published_at,i->>'title',(i->>'published_at')::timestamptz)
    -- The change: a release the desktop saved at the same minute, whatever its headline says.
    or (i->>'key' like 'srv:%' and e.item_key not like 'srv:%' and e.item_key not like 'srvn:%'
     and abs(extract(epoch from e.published_at-(i->>'published_at')::timestamptz))<=60)
   )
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
 return saved;
end $$;
revoke all on function public.save_chat_gainers_news_server(text,jsonb) from public,anon,authenticated;
grant execute on function public.save_chat_gainers_news_server(text,jsonb) to service_role;

create or replace function public.chat_gainers_news_drop_server_copies(p_ticker text)
returns integer language plpgsql security invoker set search_path='' as $$
declare dropped integer;
begin
 delete from public.chat_gainers_news s
 where s.ticker=p_ticker and (s.item_key like 'srv:%' or s.item_key like 'srvn:%')
  and exists (
   select 1 from public.chat_gainers_news d
   where d.ticker=p_ticker and d.item_key not like 'srv:%' and d.item_key not like 'srvn:%'
    and (
     (d.url<>'' and public.chat_gainers_same_news_release(d.title,d.published_at,s.title,s.published_at))
     -- The change: the same minute, whatever the headline says, with or without a link.
     or (s.item_key like 'srv:%' and abs(extract(epoch from d.published_at-s.published_at))<=60)
    )
  );
 get diagnostics dropped=row_count;
 return dropped;
end $$;
revoke all on function public.chat_gainers_news_drop_server_copies(text) from public,anon,authenticated;
grant execute on function public.chat_gainers_news_drop_server_copies(text) to service_role;

do $$
begin
 perform public.chat_gainers_news_drop_server_copies(t.ticker)
 from (select distinct ticker from public.chat_gainers_news where item_key like 'srv:%') t;
end $$;
