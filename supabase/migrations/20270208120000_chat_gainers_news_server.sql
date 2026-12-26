-- Gainers Table press releases from the server job (/api/cron/gainers-lookup, lib/gainersLookupServerNews.ts),
-- so the news no longer depends on Rob's computer alone. Switched on with GAINERS_NEWS_ON_SERVER (off by
-- default; "shadow" only logs). The desktop program's DilutionTracker read (#387) carries on unchanged:
--
--  * The server NEVER writes chat_gainers_news_checks. That table is what stops the desktop's
--    once-a-day read, so a server answer (empty or not) can never stand in for it.
--  * The server NEVER changes a row the desktop saved. Its own rows are chat_gainers_news rows whose
--    item_key starts 'srv:' (a press release) or 'srvn:' (a news story about the stock, kept only
--    when no press release is recent). DilutionTracker's keys never start that way ('dt:<id>', or the
--    release's link).
--  * save_chat_gainers_news_server(ticker, items): saves the server's items, each once.
--     - An item the table already holds under another key (chat_gainers_same_news_release: the desktop
--       read it first, with or without a link) is not added. So a release is one row, whoever came first.
--     - A press release replaces the server's own story with the same headline.
--     - Forgets the ticker's releases older than 45 days, as save_chat_gainers_news does.
--     - Returns how many rows were added or changed (0 for an empty read: nothing at all is written).
--  * chat_gainers_news_drop_server_copies(ticker): after the desktop saved its read, removes the
--    server's copy of any release the desktop saved with a link of its own, so a release stays one row.
--    (A linkless desktop copy never gets in beside a server row: save_chat_gainers_news already skips
--    a linkless item the table holds under another key.)
--  * post_chat_gainers_alert_news(day, ticker): the definition from 20270128120000_chat_gainers_all_alerts.sql
--    with one change: a 'srvn:' story is never the headline under an alert. Only a press release is
--    (the desktop's or the server's). Nothing else about it changes.
--  * chat_gainers_lookup_work takes kind 'news': the job's own note of which tickers it asked today
--    and when to ask again. Members never read it.
--
-- Safe to run twice. Until GAINERS_NEWS_ON_SERVER is set there are no 'srv:' or 'srvn:' rows, so nothing
-- changes for members: save_chat_gainers_news is not touched and the headline function picks the same
-- row as before. Apply it before setting the switch (until then the job says it can't write its list
-- and asks nothing).
-- Rollback: supabase/rollbacks/20270208120000_chat_gainers_news_server.down.sql

alter table public.chat_gainers_lookup_work drop constraint if exists chat_gainers_lookup_work_kind_check;
alter table public.chat_gainers_lookup_work add constraint chat_gainers_lookup_work_kind_check
 check(kind in('facts','borrow','news'));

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
   where d.ticker=p_ticker and d.item_key not like 'srv:%' and d.item_key not like 'srvn:%' and d.url<>''
    and public.chat_gainers_same_news_release(d.title,d.published_at,s.title,s.published_at)
  );
 get diagnostics dropped=row_count;
 return dropped;
end $$;
revoke all on function public.chat_gainers_news_drop_server_copies(text) from public,anon,authenticated;
grant execute on function public.chat_gainers_news_drop_server_copies(text) to service_role;

-- The definition from 20270128120000_chat_gainers_all_alerts.sql; the one change is marked.
create or replace function public.post_chat_gainers_alert_news(p_day date,p_ticker text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare alert record; release public.chat_gainers_news; posted uuid;
begin
 if p_day is null or p_ticker is null or p_ticker !~ '^[A-Z][A-Z. ]{0,11}$' then raise exception 'invalid_alert_news'; end if;
 select a.alert_message_id into posted from public.chat_gainers_alert_news a where a.day=p_day and a.ticker=p_ticker;
 if found then return jsonb_build_object('posted',false,'reason','duplicate','alertMessageId',posted); end if;
 -- The stock's first alert of the day, read the way chat_gainers_table reads alerts.
 select m.id,m.created_at into alert
 from public.longboard_chat_messages m
 where m.room_slug='gainers' and m.reply_to_id is null and not m.removed
  and m.created_at>=(p_day::timestamp at time zone 'America/New_York')
  and m.created_at<((p_day+1)::timestamp at time zone 'America/New_York')
  and substring(m.body from '^🚨 ([A-Z. ]+?) \(\+')=p_ticker
 order by m.created_at,m.id limit 1;
 if not found then return jsonb_build_object('posted',false,'reason','no_alert'); end if;
 if alert.created_at<now()-interval '30 minutes' then return jsonb_build_object('posted',false,'reason','too_late'); end if;
 -- The change: a server news story ('srvn:') is never the headline; only a press release is.
 select * into release from public.chat_gainers_news n where n.ticker=p_ticker and n.item_key not like 'srvn:%' order by n.published_at desc,n.item_key limit 1;
 if not found then return jsonb_build_object('posted',false,'reason','no_news'); end if;
 if release.published_at<now()-interval '3 days' then return jsonb_build_object('posted',false,'reason','stale'); end if;
 insert into public.chat_gainers_alert_news(day,ticker,alert_message_id,item_key,published_at,source,title,url)
  values(p_day,p_ticker,alert.id,release.item_key,release.published_at,release.source,release.title,release.url)
  on conflict do nothing returning alert_message_id into posted;
 if posted is null then return jsonb_build_object('posted',false,'reason','duplicate'); end if;
 return jsonb_build_object('posted',true,'alertMessageId',posted);
end $$;
revoke all on function public.post_chat_gainers_alert_news(date,text) from public,anon,authenticated;
grant execute on function public.post_chat_gainers_alert_news(date,text) to service_role;
