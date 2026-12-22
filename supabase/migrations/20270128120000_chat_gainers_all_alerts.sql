-- #661 Gainers Table: every stock that alerts in the Gainers room today is on the table.
--
-- Until now a stock was listed only once one of its alerts reported at least 150,000 shares. The
-- owner's decision (Dec 22 2026): remove that rule from the Gainers Table.
--
--  * chat_gainers_table(day): the definition from 20261119120000_chat_gainers_float.sql with the
--    "having max(a.vol)>=150000" rule taken out. Same columns, same order, same limit of 500, same
--    settings and grants, so it is replaced in place. The other rule is untouched: a stock whose only
--    alerts were after hours while at or below yesterday's close is still left off by the app
--    (gainersRowLeftOff in lib/chatGainersFacts.ts).
--  * post_chat_gainers_alert_news(day, ticker): the definition from
--    20261111130000_chat_gainers_alert_news.sql, now posting the headline under the stock's first
--    alert of the day instead of its first alert with 150,000 shares. The news read is started by the
--    stock appearing on the table and happens once per stock per day; with every alert on the table
--    that read now follows the very first alert. Had this kept the 150,000 rule, a stock whose first
--    alert was small would get 'no_alert' on its one read and never show a headline that day.
--
-- Everything that follows the table (company facts, float, borrow, IB, news, levels, the Desk Strip,
-- the Studio mini table, Gainer Balloons, the News Feed) reads chat_gainers_table and so picks up the
-- new rows without any other change. The nightly gainers page and the Producer morning feed have
-- their own 150,000-share rules and are not touched.
--
-- Safe before or after the app change: only which stocks come back changes.
-- Rollback: supabase/rollbacks/20270128120000_chat_gainers_all_alerts.down.sql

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
  where a.sym is not null group by a.sym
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
