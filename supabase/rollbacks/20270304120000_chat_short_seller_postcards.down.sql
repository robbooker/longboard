set local lock_timeout = '5s';

-- Personal AI receives a label for market feeds. Keep the figures private and
-- distinguish postcards from alerts without changing the room or search rules.
do $$
declare
 reader text:=pg_get_functiondef('public.chat_ai_room_call(text,boolean,text,jsonb)'::regprocedure);
 -- Leave the club's adjacent label and fallback intact for its own rollback.
 old_label text:=$q$when not coalesce(item.feed,false) then item.body$q$;
 new_label text:=old_label||$q$
     when item.bot_slug='ss-postcard' then 'Short Sellers postcard'$q$;
begin
 if strpos(reader,new_label)=0 then raise exception 'unexpected personal AI room reader'; end if;
 execute replace(reader,new_label,old_label);
end $$;

create or replace function public.post_chat_club_postcard(p_day date,p_kind text,p_ticker text,p_body text,p_data jsonb,p_gap_seconds integer)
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

drop function public.short_seller_postcard_stocks(date,timestamptz);
drop function public.post_chat_short_seller_postcard(date,text,text,jsonb,text,text[]);
delete from public.longboard_chat_messages m using public.chat_short_seller_postcards c where m.id=c.message_id;
set constraints all immediate;
drop trigger short_seller_postcard_guard on public.longboard_chat_messages;
drop function public.guard_short_seller_postcard();
drop table public.chat_short_seller_postcards;
do $$
declare guard text;
 branch text:=$q$ OR ((room_slug = 'shortscout'::text) AND (guest_id IS NULL) AND (member_id IS NULL) AND (bot_slug = 'ss-postcard'::text))$q$;
begin
 select pg_get_constraintdef(oid) into strict guard from pg_constraint
 where conrelid='public.longboard_chat_messages'::regclass and conname='longboard_chat_messages_actor_check';
 if strpos(guard,branch)=0 then raise exception 'unexpected actor check'; end if;
 alter table public.longboard_chat_messages drop constraint longboard_chat_messages_actor_check;
 execute 'alter table public.longboard_chat_messages add constraint longboard_chat_messages_actor_check '||replace(guard,branch,'');
end $$;
