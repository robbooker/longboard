-- Rollback for 20270208120000_chat_gainers_news_server.sql (Gainers press releases from the server job).
-- Unset GAINERS_NEWS_ON_SERVER first. The server's rows (item_key 'srv:...' and 'srvn:...') are removed:
-- without the migration nothing keeps a 'srvn:' story from becoming a headline or drops a server copy.
drop function if exists public.chat_gainers_news_drop_server_copies(text);
drop function if exists public.save_chat_gainers_news_server(text,jsonb);
delete from public.chat_gainers_news where item_key like 'srv:%' or item_key like 'srvn:%';
delete from public.chat_gainers_lookup_work where kind='news';
alter table public.chat_gainers_lookup_work drop constraint if exists chat_gainers_lookup_work_kind_check;
alter table public.chat_gainers_lookup_work add constraint chat_gainers_lookup_work_kind_check
 check(kind in('facts','borrow'));
-- post_chat_gainers_alert_news(day, ticker) as 20270128120000_chat_gainers_all_alerts.sql defined it.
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
 select * into release from public.chat_gainers_news n where n.ticker=p_ticker order by n.published_at desc,n.item_key limit 1;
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
