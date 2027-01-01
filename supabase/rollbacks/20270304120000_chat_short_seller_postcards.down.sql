drop function public.short_seller_postcard_stocks(date,timestamptz);
drop function public.post_chat_short_seller_postcard(date,text,text,jsonb);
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
