begin;
set local lock_timeout='5s';
do $$ begin
 if exists(select from pg_extension where extname='pg_cron') then perform cron.unschedule('chat-ai-prune-wakes'); end if;
end $$;
drop function public.chat_ai_prune_wakes();
delete from public.chat_ai_wakes;
drop trigger chat_ai_user_delete on auth.users;
drop trigger chat_ai_merge on public.chat_profile_merges;
drop trigger chat_ai_client_change on public.chat_ai_tokens;
drop trigger chat_ai_retire on public.chat_agents;
drop trigger chat_ai_secret_delete on public.chat_ai_wakes;
drop function public.chat_ai_forget_wake(),public.chat_ai_private(uuid,boolean,boolean,boolean,jsonb),
 public.chat_ai_settings(uuid,boolean,boolean,boolean,jsonb),public.chat_ai_call(text,boolean,text,jsonb),
 public.chat_ai_wake_save(uuid,text,jsonb),public.chat_ai_wake_claim(uuid,boolean,uuid),
 public.chat_ai_summary(uuid),public.chat_ai_message(public.chat_ai_messages);
alter function public.chat_ai_connection_settings(uuid,boolean,boolean,boolean,jsonb) rename to chat_ai_settings;
do $$
declare original text:=pg_get_functiondef('public.chat_ai_room_call(text,boolean,text,jsonb)'::regprocedure);
begin
 if strpos(original,$src$count(*) filter(where tool not in ('my_messages','send_to_owner')),
        coalesce(sum(messages) filter(where tool not in ('my_messages','send_to_owner')),0)$src$)=0 then raise exception 'unexpected room quota definition'; end if;
 execute replace(original,$src$count(*) filter(where tool not in ('my_messages','send_to_owner')),
        coalesce(sum(messages) filter(where tool not in ('my_messages','send_to_owner')),0)$src$,$src$count(*),coalesce(sum(messages),0)$src$);
end $$;
alter function public.chat_ai_room_call(text,boolean,text,jsonb) rename to chat_ai_call;
grant execute on function public.chat_ai_settings(uuid,boolean,boolean,boolean,jsonb), public.chat_ai_call(text,boolean,text,jsonb) to service_role;
drop table public.chat_ai_threads,public.chat_ai_messages,public.chat_ai_wakes;
commit;
