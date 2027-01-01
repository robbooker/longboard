-- When a float was really read. A lookup that finds none keeps the older number and moves only
-- float_checked_at, so that date cannot tell whether the number is from before a split.
alter table public.chat_gainers_facts add column float_seen_at timestamptz;
create or replace function public.save_chat_gainers_float(p_ticker text,p_float_shares numeric)
returns void language plpgsql security invoker set search_path='' as $$
begin
 insert into public.chat_gainers_facts as f(ticker,float_shares,float_checked_at,float_seen_at)
 values(p_ticker,p_float_shares,now(),case when p_float_shares is not null then now() end)
 on conflict(ticker) do update set float_shares=coalesce(excluded.float_shares,f.float_shares),
  float_seen_at=coalesce(excluded.float_seen_at,f.float_seen_at),
  float_checked_at=now(),updated_at=now();
end $$;

-- Save the card before the message so the existing BEFORE INSERT guard can verify it.
create table public.chat_club_postcards(
 message_id uuid primary key references public.longboard_chat_messages(id) on delete cascade deferrable initially deferred,
 day date not null,
 kind text not null check(kind in ('update','today','company','float','splits','float-traded','inst-own','cash','country','seen-before','high','close','week')),
 ticker text check(ticker ~ '^[A-Z][A-Z. ]{0,11}$'),
 data jsonb not null check(jsonb_typeof(data)='object' and pg_column_size(data)<65536),
 created_at timestamptz not null default now(),
 check((ticker is not null) = (kind in ('update','company','seen-before','high')))
);
create index chat_club_postcards_day on public.chat_club_postcards(day,created_at);
alter table public.chat_club_postcards enable row level security;
revoke all on public.chat_club_postcards from public,anon,authenticated,service_role;
grant select,insert on public.chat_club_postcards to service_role;

-- Preserve all webinar, reply, admin and update checks. Fail closed on an unexpected guard.
do $$
declare
 guard text:=pg_get_functiondef('public.enforce_chat_club_post()'::regprocedure);
 old_test text:='exists(select 1 from public.chat_club_picks p where p.message_id=new.id)';
 new_test text:='('||old_test||' or exists(select 1 from public.chat_club_postcards c where c.message_id=new.id))';
begin
 if strpos(guard,old_test)=0 then raise exception 'unexpected club guard'; end if;
 execute replace(guard,old_test,new_test);
end $$;

create function public.post_chat_club_postcard(p_day date,p_kind text,p_ticker text,p_body text,p_data jsonb,p_gap_seconds integer)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare note_id uuid:=gen_random_uuid(); latest timestamptz; last_pick timestamptz;
begin
 if p_gap_seconds is null or p_gap_seconds<300 or p_body is null or char_length(btrim(p_body)) not between 1 and 2000
 then raise exception 'invalid_club_postcard'; end if;
 perform 1 from public.chat_club_days where day=p_day for update;
 if not found or not exists(select 1 from public.chat_club_picks where day=p_day and (p_ticker is null or ticker=p_ticker))
 then return jsonb_build_object('posted',false,'reason','no_pick'); end if;
 select max(created_at) into last_pick from public.chat_club_picks where day=p_day;
 select greatest(last_pick,
                 (select max(created_at) from public.chat_club_postcards where day=p_day)) into latest;
 if latest>now()-make_interval(secs=>p_gap_seconds)
 then return jsonb_build_object('posted',false,'reason','gap'); end if;
 -- A stock's own cards and the closing cards go out once a day. A comparison card may go again once a
 -- newer alert has joined the list, and two of them also every 2 hours.
 if exists(select 1 from public.chat_club_postcards where day=p_day and kind=p_kind and ticker is not distinct from p_ticker
           and (p_ticker is not null or p_kind in ('close','week')
                or (created_at>last_pick and (p_kind not in ('today','float-traded') or created_at>now()-interval '2 hours'))))
 then return jsonb_build_object('posted',false,'reason','repeat'); end if;
 insert into public.chat_club_postcards(message_id,day,kind,ticker,data) values(note_id,p_day,p_kind,p_ticker,p_data);
 insert into public.longboard_chat_messages(id,room_slug,author_label,body,bot_slug)
 values(note_id,'club','Booker Stock Club',btrim(p_body),'club');
 return jsonb_build_object('posted',true,'messageId',note_id);
end $$;
revoke all on function public.post_chat_club_postcard(date,text,text,text,jsonb,integer) from public,anon,authenticated;
grant execute on function public.post_chat_club_postcard(date,text,text,text,jsonb,integer) to service_role;

-- Personal AI receives a label for market feeds. Keep the figures private and
-- distinguish postcards from alerts without changing the room or search rules.
do $$
declare
 reader text:=pg_get_functiondef('public.chat_ai_room_call(text,boolean,text,jsonb)'::regprocedure);
 old_label text:=$q$when item.symbol is null then 'Market alert'$q$;
 new_label text:=$q$when item.bot_slug='club' and exists(select 1 from public.chat_club_postcards c where c.message_id=item.id) then 'Stock Club postcard'
     $q$||old_label;
begin
 if strpos(reader,old_label)=0 then raise exception 'unexpected personal AI room reader'; end if;
 execute replace(reader,old_label,new_label);
end $$;
