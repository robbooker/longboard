
-- Personal AI receives a label for market feeds. Keep the figures private and
-- distinguish postcards from alerts without changing the room or search rules.
do $$
declare
 reader text:=pg_get_functiondef('public.chat_ai_room_call(text,boolean,text,jsonb)'::regprocedure);
 old_label text:=$q$when item.symbol is null then 'Market alert'$q$;
 new_label text:=$q$when item.bot_slug='club' and exists(select 1 from public.chat_club_postcards c where c.message_id=item.id) then 'Stock Club postcard'
     $q$||old_label;
begin
 if strpos(reader,new_label)=0 then raise exception 'unexpected personal AI room reader'; end if;
 execute replace(reader,new_label,old_label);
end $$;
drop function public.post_chat_club_postcard(date,text,text,text,jsonb,integer);
do $$
declare
 guard text:=pg_get_functiondef('public.enforce_chat_club_post()'::regprocedure);
 old_test text:='exists(select 1 from public.chat_club_picks p where p.message_id=new.id)';
 new_test text:='('||old_test||' or exists(select 1 from public.chat_club_postcards c where c.message_id=new.id))';
begin
 if strpos(guard,new_test)=0 then raise exception 'unexpected club guard'; end if;
 execute replace(guard,new_test,old_test);
end $$;
delete from public.longboard_chat_messages m using public.chat_club_postcards c where m.id=c.message_id;
drop table public.chat_club_postcards;

create or replace function public.save_chat_gainers_float(p_ticker text,p_float_shares numeric)
returns void language plpgsql security invoker set search_path='' as $$
begin
 insert into public.chat_gainers_facts as f(ticker,float_shares,float_checked_at)
 values(p_ticker,p_float_shares,now())
 on conflict(ticker) do update set float_shares=coalesce(excluded.float_shares,f.float_shares),
  float_checked_at=now(),updated_at=now();
end $$;
alter table public.chat_gainers_facts drop column float_seen_at;
