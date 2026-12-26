-- Rollback for 20270128120000_chat_gainers_all_alerts.sql (#661): the 150,000-share rule again.
-- chat_gainers_table(day) as 20261119120000_chat_gainers_float.sql defined it, and
-- post_chat_gainers_alert_news(day, ticker) as 20261111130000_chat_gainers_alert_news.sql defined it.
create or replace function public.chat_gainers_table(p_day date)
returns table(ticker text,last_alert_at timestamptz,alerts integer,country text,country_checked_at timestamptz,
 cash_usd numeric,cash_months_left numeric,cash_flow_positive boolean,cash_checked_at timestamptz,
 inst_own_pct numeric,inst_own_checked_at timestamptz,not_found boolean,checked_at timestamptz,
 last_after_hours boolean,any_not_after_hours boolean,after_hours_high numeric,
 float_shares numeric,float_checked_at timestamptz)
language sql stable set search_path='' as $$
 with bounds as (
  select (p_day::timestamp at time zone 'America/New_York') s,((p_day+1)::timestamp at time zone 'America/New_York') f
 ), alerts as (
  select substring(m.body from '^🚨 ([A-Z. ]+?) \(\+') sym,
   coalesce(replace(substring(m.body from 'Volume: ([0-9,]{1,20})'),',','')::numeric,0) vol,m.created_at,
   m.body ~ 'After[- ]Hours' after_hours,m.id,
   replace(substring(m.body from 'Extended Price: \$([0-9][0-9,]{0,14}(?:\.[0-9]{1,8})?)'),',','')::numeric ext
  from public.longboard_chat_messages m,bounds b
  where m.room_slug='gainers' and m.reply_to_id is null and not m.removed
   and m.created_at>=b.s and m.created_at<b.f
 ), stocks as (
  select a.sym,max(a.created_at) last_at,count(*)::integer n,
   (array_agg(a.after_hours order by a.created_at desc,a.id desc))[1] last_ah,
   bool_or(not a.after_hours) any_not_ah,max(a.ext) filter (where a.after_hours) ah_high
  from alerts a
  where a.sym is not null group by a.sym having max(a.vol)>=150000
 )
 select s.sym,s.last_at,s.n,f.country,f.country_checked_at,f.cash_usd,f.cash_months_left,coalesce(f.cash_flow_positive,false),
  f.cash_checked_at,f.inst_own_pct,f.inst_own_checked_at,coalesce(f.not_found,false),f.checked_at,coalesce(s.last_ah,false),
  coalesce(s.any_not_ah,false),s.ah_high,f.float_shares,f.float_checked_at
 from stocks s left join public.chat_gainers_facts f on f.ticker=s.sym
 order by s.last_at desc,s.sym limit 500;
$$;
revoke all on function public.chat_gainers_table(date) from public,anon,authenticated;
grant execute on function public.chat_gainers_table(date) to service_role;

create or replace function public.post_chat_gainers_alert_news(p_day date,p_ticker text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare alert record; release public.chat_gainers_news; posted uuid;
begin
 if p_day is null or p_ticker is null or p_ticker !~ '^[A-Z][A-Z. ]{0,11}$' then raise exception 'invalid_alert_news'; end if;
 select a.alert_message_id into posted from public.chat_gainers_alert_news a where a.day=p_day and a.ticker=p_ticker;
 if found then return jsonb_build_object('posted',false,'reason','duplicate','alertMessageId',posted); end if;
 -- The alert parsing is chat_gainers_table's (20261110230000_chat_gainers_above_prev_close.sql).
 select m.id,m.created_at into alert
 from public.longboard_chat_messages m
 where m.room_slug='gainers' and m.reply_to_id is null and not m.removed
  and m.created_at>=(p_day::timestamp at time zone 'America/New_York')
  and m.created_at<((p_day+1)::timestamp at time zone 'America/New_York')
  and substring(m.body from '^🚨 ([A-Z. ]+?) \(\+')=p_ticker
  and coalesce(replace(substring(m.body from 'Volume: ([0-9,]{1,20})'),',','')::numeric,0)>=150000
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
