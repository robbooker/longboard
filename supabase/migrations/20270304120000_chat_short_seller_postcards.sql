create table public.chat_short_seller_postcards(
 message_id uuid primary key references public.longboard_chat_messages(id) on delete cascade deferrable initially deferred,
 day date not null,
 kind text not null check(kind in ('score','top','average','fade','most-alerts','small-floats','float-traded','country','cash','below-yesterday','close')),
 body text not null check(char_length(btrim(body)) between 1 and 2000 and strpos(body,'@')=0),
 data jsonb not null check(jsonb_typeof(data)='object' and pg_column_size(data)<65536 and data->>'kind' is not distinct from kind),
 created_at timestamptz not null default now()
);
create index chat_short_seller_postcards_day on public.chat_short_seller_postcards(day,created_at);
alter table public.chat_short_seller_postcards enable row level security;
revoke all on public.chat_short_seller_postcards from public,anon,authenticated,service_role;
grant select,insert on public.chat_short_seller_postcards to service_role;

-- Add one actor to the installed check. Leave every other bot and room unchanged.
do $$
declare guard text;
begin
 select pg_get_constraintdef(oid) into strict guard from pg_constraint
 where conrelid='public.longboard_chat_messages'::regclass and conname='longboard_chat_messages_actor_check';
 if right(guard,2)<>'))' then raise exception 'unexpected actor check'; end if;
 alter table public.longboard_chat_messages drop constraint longboard_chat_messages_actor_check;
 execute 'alter table public.longboard_chat_messages add constraint longboard_chat_messages_actor_check '||
 left(guard,-2)||$q$ OR ((room_slug = 'shortscout'::text) AND (guest_id IS NULL) AND (member_id IS NULL) AND (bot_slug = 'ss-postcard'::text))))$q$;
end $$;

create function public.guard_short_seller_postcard() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 if (tg_op='UPDATE' and old.bot_slug='ss-postcard') or
    (new.bot_slug='ss-postcard' and (tg_op<>'INSERT' or new.room_slug is distinct from 'shortscout'
     or new.author_label is distinct from 'Booker Bot' or new.reply_to_id is not null
     or new.member_id is not null or new.guest_id is not null or new.agent_id is not null
     or cardinality(new.attachment_ids)>0 or not exists(
       select from public.chat_short_seller_postcards where message_id=new.id and body=new.body)))
 then raise exception 'invalid_short_seller_postcard'; end if;
 return new;
end $$;
revoke all on function public.guard_short_seller_postcard() from public,anon,authenticated;
grant execute on function public.guard_short_seller_postcard() to service_role;
create trigger short_seller_postcard_guard before insert or update on public.longboard_chat_messages
 for each row execute function public.guard_short_seller_postcard();

create function public.post_chat_short_seller_postcard(p_day date,p_kind text,p_body text,p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare note_id uuid:=gen_random_uuid();
begin
 perform pg_advisory_xact_lock(740304,p_day-date '2000-01-01');
 if exists(select from public.chat_short_seller_postcards where day=p_day and created_at>now()-interval '30 minutes')
 then return jsonb_build_object('posted',false,'reason','gap'); end if;
 if exists(select from public.chat_short_seller_postcards where day=p_day and
   (kind='close' or (kind=p_kind and created_at>now()-interval '2 hours')))
 then return jsonb_build_object('posted',false,'reason','repeat'); end if;
 insert into public.chat_short_seller_postcards(message_id,day,kind,body,data) values(note_id,p_day,p_kind,btrim(p_body),p_data);
 insert into public.longboard_chat_messages(id,room_slug,author_label,body,bot_slug)
 values(note_id,'shortscout','Booker Bot',btrim(p_body),'ss-postcard');
 return jsonb_build_object('posted',true,'messageId',note_id);
end $$;
revoke all on function public.post_chat_short_seller_postcard(date,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.post_chat_short_seller_postcard(date,text,text,jsonb) to service_role;

-- The table now includes small alerts. Require 150k by the cutoff, retaining the
-- original first price even if it was recorded before the stock qualified.
-- PL/pgSQL resolves the optional facts columns at execution, not migration time.
create function public.short_seller_postcard_stocks(p_day date,p_until timestamptz)
returns table(ticker text,price numeric,alerts integer,country text,cash_months_left numeric,
 float_shares numeric,float_seen_at timestamptz,any_not_after_hours boolean,after_hours_high numeric)
language plpgsql stable security invoker set search_path='' as $$
begin
 return query
 with messages as (
  select substring(m.body from '^🚨 ([A-Z. ]+?) \(\+') sym,m.id,m.created_at,
   replace(substring(m.body from 'Volume: ([0-9,]{1,20})'),',','')::numeric vol,
   m.body ~ 'After[- ]Hours' ah,
   replace(substring(m.body from 'Extended Price: \$([0-9][0-9,]{0,14}(?:\.[0-9]{1,8})?)'),',','')::numeric ext,
   replace(substring(m.body from 'Price: \$([0-9][0-9,]{0,14}(?:\.[0-9]{1,8})?)'),',','')::numeric regular
  from public.longboard_chat_messages m where m.room_slug='gainers' and m.reply_to_id is null and not m.removed
   and m.created_at>=p_day::timestamp at time zone 'America/New_York' and m.created_at<p_until
 ), qualified as (
  select sym,(array_agg(coalesce(ext,regular) order by created_at,id))[1] first_price,
   count(*)::integer n,bool_or(not ah) daytime,max(ext) filter(where ah) high
  from messages group by sym having max(vol)>=150000
 )
 select g.ticker,q.first_price,q.n,g.country,g.cash_months_left,g.float_shares,f.float_seen_at,q.daytime,q.high
 from public.chat_gainers_table(p_day) g join qualified q on q.sym=g.ticker
 left join public.chat_gainers_facts f on f.ticker=g.ticker order by g.ticker;
end $$;
revoke all on function public.short_seller_postcard_stocks(date,timestamptz) from public,anon,authenticated;
grant execute on function public.short_seller_postcard_stocks(date,timestamptz) to service_role;
