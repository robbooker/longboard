begin;
set local lock_timeout='5s';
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
alter function public.chat_ai_room_call(text,boolean,text,jsonb) rename to chat_ai_call;
grant execute on function public.chat_ai_settings(uuid,boolean,boolean,boolean,jsonb), public.chat_ai_call(text,boolean,text,jsonb) to service_role;
drop table public.chat_ai_threads,public.chat_ai_messages,public.chat_ai_wakes;
commit;
