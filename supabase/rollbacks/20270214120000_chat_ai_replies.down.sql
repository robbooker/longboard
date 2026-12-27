begin;
set local lock_timeout='5s';
-- Do not silently turn published AI replies into ordinary member messages.
do $$ begin
 if exists(select from public.chat_ai_posts p join public.longboard_chat_messages m on m.id=p.message_id)
 then raise exception 'moderate existing personal replies before rollback'; end if;
end $$;
drop trigger "A_chat_ai_remove_replies" on public.longboard_chat_messages;
drop function public.chat_ai_remove_replies();
alter table public.chat_ai_calls drop column draft_created;
drop trigger chat_ai_public_name on public.chat_agents;
drop trigger chat_ai_reply_access on public.chat_agents;
drop function public.chat_ai_admin(uuid,jsonb),public.chat_ai_name_key(text),public.chat_ai_name_available(uuid,text),
 public.chat_ai_public_name_guard(),public.chat_ai_writable(public.chat_agents),public.chat_ai_expire(public.chat_agents),
 public.chat_ai_expire_on_change(),public.chat_ai_remaining(uuid,uuid,uuid),public.chat_ai_post_link(text,uuid),
 public.chat_ai_publish(uuid,uuid,text,boolean,uuid,boolean);
drop function public.chat_ai_settings(uuid,boolean,boolean,boolean,jsonb);
alter function public.chat_ai_settings_before_replies(uuid,boolean,boolean,boolean,jsonb) rename to chat_ai_settings;
grant execute on function public.chat_ai_settings(uuid,boolean,boolean,boolean,jsonb) to service_role;
drop function public.chat_ai_call(text,boolean,text,jsonb);
alter function public.chat_ai_call_before_replies(text,boolean,text,jsonb) rename to chat_ai_call;
grant execute on function public.chat_ai_call(text,boolean,text,jsonb) to service_role;
drop function public.chat_ai_private(uuid,boolean,boolean,boolean,jsonb);
alter function public.chat_ai_private_before_replies(uuid,boolean,boolean,boolean,jsonb) rename to chat_ai_private;
grant execute on function public.chat_ai_private(uuid,boolean,boolean,boolean,jsonb) to service_role;
drop function public.chat_agent_message_identities(uuid[]);
alter function public.chat_agent_message_identities_before_replies(uuid[]) rename to chat_agent_message_identities;
grant execute on function public.chat_agent_message_identities(uuid[]) to service_role;
do $$
declare r record; source text;
begin
 for r in select * from (values
  ('public.chat_room_message_pins_list(uuid,text)',$old$'memberId',case when m.agent_id is null then m.member_id end,$old$,$new$'memberId',m.member_id,$new$),
  ('public.chat_room_message_pins_list(uuid,text)',$old$case when m.agent_id is null and m.bot_slug is null then coalesce(member.display_name,m.author_label)$old$,$new$case when m.bot_slug is null then coalesce(member.display_name,m.author_label)$new$),
  ('public.chat_room_message_pins_list(uuid,text)',$old$  ) || case when m.agent_id is null then '{}'::jsonb else jsonb_build_object('agent',
   jsonb_build_object('id',m.agent_id,'name',m.author_label,'owner',coalesce(member.display_name,'')) ||
   case when public.chat_ai_public_reply(m.id) then '{"kind":"personal"}'::jsonb else '{}'::jsonb end) end item$old$,$new$  ) item$new$),
  ('public.chat_thread_summaries(text,uuid[])',$old$    case when r.agent_id is not null then jsonb_build_object('agent',r.agent_id,'name',r.author_label)
     else jsonb_build_object('member', r.member_id, 'guest', r.guest_id, 'bot', r.bot_slug, 'name', case when r.bot_slug is null then coalesce(n.display_name, r.author_label) else r.author_label end) end$old$,$new$    jsonb_build_object('member', r.member_id, 'guest', r.guest_id, 'bot', r.bot_slug, 'name', case when r.bot_slug is null then coalesce(n.display_name, r.author_label) else r.author_label end)$new$),
  ('public.chat_room_events_after(text,bigint,integer)',$old$'member_id', m.member_id, 'agent_id', m.agent_id, 'author_label', m.author_label$old$,$new$'member_id', m.member_id, 'author_label', m.author_label$new$),
  ('public.send_chat_room_message(uuid,text,text,uuid,uuid[],uuid)',$old$where guest_id=member.id and created_at>=clock_timestamp()-interval '10 minutes'
    and (agent_id is null or nullif(current_setting('chat.personal_send',true),'') is not null
     or nullif(current_setting('chat.agent_id',true),'') is not null or not public.chat_ai_public_reply(id))$old$,$new$where guest_id=member.id and created_at>=clock_timestamp()-interval '10 minutes'$new$),
  ('public.chat_agent_stamp_message()',$old$begin
 -- A one-use permit exists only inside the locked personal publish transaction.
 if nullif(current_setting('chat.personal_send',true),'') is not null then
  update public.chat_ai_posts p set message_id=new.id,post_seq=new.unread_seq
   from public.chat_agents a,public.longboard_chat_members m
   where p.client_id=new.client_id and p.client_id::text=current_setting('chat.personal_send',true)
    and p.message_id is null and a.id=p.agent_id and a.kind='personal' and a.deleted_at is null
    and m.user_id=a.owner_id and m.id=new.member_id and new.guest_id=m.id
    and new.bot_slug is null and new.agent_id is null and p.root_id=new.reply_to_id and p.room=new.room_slug
    and exists(select from public.longboard_chat_messages r where r.id=p.root_id and r.member_id=m.id
     and r.reply_to_id is null and r.agent_id is null and r.bot_slug is null and not r.removed and r.deleted_at is null)
   returning p.agent_id,p.name into new.agent_id,new.author_label;
  if not found then raise exception 'agent_send_required'; end if;
  return new;
 end if;
$old$,$new$begin
$new$),
  ('public.record_chat_room_mentions()',$old$begin
 if new.agent_id is not null and public.chat_ai_public_reply(new.id) then return new; end if;
$old$,$new$begin
$new$),
  ('public.record_chat_message_tags()',$old$begin
 if new.agent_id is not null and public.chat_ai_public_reply(new.id) then return new; end if;
$old$,$new$begin
$new$),
  ('public.record_chat_agent_mentions()',$old$begin
 if new.agent_id is not null and public.chat_ai_public_reply(new.id) then return new; end if;
$old$,$new$begin
$new$),
  ('public.prepare_chat_buddy_status()',$old$begin
 if new.agent_id is not null and public.chat_ai_public_reply(new.id) then return new; end if;
$old$,$new$begin
$new$),
  ('public.record_chat_room_replies()',$old$begin
 if new.agent_id is not null and public.chat_ai_public_reply(new.id) then
  insert into public.chat_room_mentions(account_id,message_id,room_slug,category,thread_root_id)
   select user_id,new.id,new.room_slug,'reply',new.reply_to_id from public.longboard_chat_members where id=new.member_id;
  return new;
 end if;
$old$,$new$begin
$new$),
  ('public.change_chat_message(uuid,uuid,text,text,text,text,boolean,integer)',$old$ if p_action='edit' then
  if m.agent_id is not null and public.chat_ai_public_reply(m.id) then raise exception 'message_forbidden'; end if;
$old$,$new$ if p_action='edit' then
$new$),
  ('public.chat_room_unread(uuid,text[])',$old$and m.member_id is distinct from (select id from me)
  and (m.agent_id is null or not public.chat_ai_public_reply(m.id))$old$,$new$and m.member_id is distinct from (select id from me)$new$),
  ('public.chat_activity_inbox(uuid,text[])',$old$left(case when m.agent_id is not null and public.chat_ai_public_reply(m.id) then m.author_label
    else coalesce(sender.display_name,m.author_label) end,100) author_label,
   case when m.agent_id is not null and public.chat_ai_public_reply(m.id) then m.author_label||' answered under your post' else m.body end as body,$old$,$new$left(coalesce(sender.display_name,m.author_label),100) author_label,m.body,$new$),
  ('public.chat_ai_message(public.chat_ai_messages)',$old$'createdAt',m.created_at)
  ||case when m.draft is null then '{}'::jsonb else jsonb_build_object('draft',m.draft) end$old$,$new$'createdAt',m.created_at)$new$)
 ) v(fn,needle,replacement) loop
  source:=pg_get_functiondef(r.fn::regprocedure);
  if array_length(string_to_array(source,r.needle),1)<>2 then raise exception 'unexpected body for %',r.fn; end if;
  execute replace(source,r.needle,r.replacement);
 end loop;
end $$;

drop view public.chat_model_room_messages;
drop function public.chat_ai_public_reply(uuid);
drop table public.chat_ai_posts;
delete from public.chat_ai_messages where draft is not null;
alter table public.chat_ai_messages drop constraint chat_ai_message_shape,drop column draft, drop column draft_family,
 add constraint chat_ai_messages_check1 check((author='owner' and client_id is not null and reply_to is null)
    or (author='ai' and client_id is null and reply_to is not null));
alter table public.chat_agents drop column reply_mode;
commit;
