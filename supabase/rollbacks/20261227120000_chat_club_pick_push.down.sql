-- Must be rolled back before 20261206120000_chat_options_push.down.sql and 20261020130000_chat_gainers_push.down.sql.
-- Rollback for 20261227120000_chat_club_pick_push.sql.
-- Drops public.queue_chat_club_pick_push(uuid), removes 'club_pick' push jobs and restores
-- chat_push_jobs_kind_check, public.chat_push_target() and public.prepare_chat_push_job()
-- to their exact pre-migration definitions.

set lock_timeout = '5s';

drop function if exists public.queue_chat_club_pick_push(uuid);
delete from public.chat_push_jobs where kind = 'club_pick';

alter table public.chat_push_jobs drop constraint chat_push_jobs_kind_check;
alter table public.chat_push_jobs add constraint chat_push_jobs_kind_check
 check (kind in ('dm','room','gainers'));

CREATE OR REPLACE FUNCTION public.chat_push_target(kind text, source uuid, actor uuid)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select case when kind='dm' then (
  select '/chat?dm='||c.id from public.longboard_chat_direct_messages d
  join public.longboard_chat_conversations c on c.id=d.conversation_id
  join public.longboard_chat_members me on me.user_id=actor and me.id in(c.requester_id,c.recipient_id)
  where d.id=source and d.deleted_at is null and c.status='accepted' and d.sender_id<>me.id
  and public.chat_account_room_recipient_eligible(actor,'social')
  and exists(select 1 from public.longboard_chat_members sender where sender.id=d.sender_id and public.chat_account_room_recipient_eligible(sender.user_id,'social'))
  and d.seq>case when c.requester_id=me.id then c.requester_read_seq else c.recipient_read_seq end
  and not exists(select 1 from public.longboard_chat_blocks b where (b.blocker_id=me.id and b.blocked_id=d.sender_id) or (b.blocked_id=me.id and b.blocker_id=d.sender_id))
 ) when kind='gainers' then (
  select '/chat?room=gainers'
  from public.longboard_chat_messages m
  where m.id=source and m.room_slug='gainers' and m.bot_slug='gainers' and m.deleted_at is null and not m.removed
  and public.chat_account_room_recipient_eligible(actor,'gainers')
  and not exists(select 1 from public.chat_room_notification_levels l where l.account_id=actor and l.room_slug='gainers' and l.level='muted')
 ) else (
  select '/chat?room='||n.room_slug||'&thread='||coalesce(n.thread_root_id,m.reply_to_id,m.id)
  from public.chat_room_mentions n join public.longboard_chat_messages m on m.id=n.message_id
  join public.longboard_chat_members me on me.user_id=actor
  left join public.longboard_chat_messages root on root.id=n.thread_root_id
  left join public.chat_activity_preferences p on p.account_id=actor
  where n.id=source and n.account_id=actor and n.read_at is null and m.member_id is distinct from me.id
  and public.chat_account_room_recipient_eligible(actor,n.room_slug) and (n.category<>'reply' or coalesce(p.replies,true))
  -- ROOM-NOTIFY: re-checked just before delivery, so muting (and mentions-only on options-alerts) stops a queued push too.
  and not exists(select 1 from public.chat_room_notification_levels l where l.account_id=actor and l.room_slug=n.room_slug and (l.level='muted' or (n.room_slug='options-alerts' and l.level='mentions')))
  and not exists(select 1 from public.longboard_chat_blocks b where (b.blocker_id=me.id and b.blocked_id in(m.member_id,root.member_id)) or (b.blocked_id=me.id and b.blocker_id in(m.member_id,root.member_id)))
 ) end;
$function$
;

create or replace function public.prepare_chat_push_job(job_id uuid,worker uuid) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare j public.chat_push_jobs;s public.chat_push_subscriptions;destination text;sender text;message text;attachments boolean;room text;category text;result jsonb;
begin
 select * into j from public.chat_push_jobs where id=job_id and lease_token=worker and lease_until>now() and completed_at is null and created_at>now()-interval '5 minutes';
 if j.id is null then return null;end if;
 select * into s from public.chat_push_subscriptions where id=j.subscription_id;
 if s.id is null then return null;end if;
 if j.kind='gainers' and not s.gainers then return null;end if;
 destination:=public.chat_push_target(j.kind,j.source_id,s.account_id);
 if destination is null then return null;end if;
 result:=jsonb_build_object('url',destination,'kind',j.kind,'preview',s.preview_mode,'subscription',jsonb_build_object('endpoint',s.endpoint,'keys',jsonb_build_object('p256dh',s.p256dh,'auth',s.auth)));
 if j.kind='gainers' then
  select left(d.body,600) into message from public.longboard_chat_messages d where d.id=j.source_id;
  return result||jsonb_build_object('body',message);
 end if;
 if s.preview_mode not in ('sender','message') or s.preview_mode is null then return result;end if;
 if j.kind='dm' then
  select left(m.display_name,100),case when s.preview_mode='message' then left(d.body,2000) end,cardinality(d.attachment_ids)>0 into sender,message,attachments
  from public.longboard_chat_direct_messages d join public.longboard_chat_members m on m.id=d.sender_id where d.id=j.source_id and d.deleted_at is null;
 else
  select left(coalesce(m.display_name,d.author_label),100),case when s.preview_mode='message' then left(d.body,2000) end,cardinality(d.attachment_ids)>0,n.room_slug,n.category into sender,message,attachments,room,category
  from public.chat_room_mentions n join public.longboard_chat_messages d on d.id=n.message_id left join public.longboard_chat_members m on m.id=d.member_id where n.id=j.source_id and n.account_id=s.account_id;
 end if;
 if not found then return null;end if;
 result:=result||jsonb_build_object('sender',sender);
 if j.kind='room' then result:=result||jsonb_build_object('room',room,'category',category);end if;
 if s.preview_mode='message' then result:=result||jsonb_build_object('body',message,'hasAttachments',coalesce(attachments,false));end if;
 return result;
end $$;

revoke all on function public.chat_push_target(text,uuid,uuid), public.prepare_chat_push_job(uuid,uuid) from public, anon, authenticated;
grant execute on function public.chat_push_target(text,uuid,uuid), public.prepare_chat_push_job(uuid,uuid) to service_role;
