-- Booker Stock Club pick phone push notifications.
--
-- What this adds:
--  1. Widens public.chat_push_jobs(kind) to allow 'club_pick' alongside 'dm', 'room', 'gainers'.
--  2. Adds public.queue_chat_club_pick_push(p_message_id uuid) (SECURITY DEFINER, service_role only,
--     search_path = '') to queue one 'club_pick' push job per subscribed device for every non-bot
--     account with 'club' access that has not muted 'club'. Uses ON CONFLICT DO NOTHING on
--     (subscription_id, kind, source_id) so retries never queue duplicates. Writes zero
--     chat_room_mentions rows so picks do not appear as personal mentions in the bell UI.
--  3. Extends public.chat_push_target(kind, source, actor) with a 'club_pick' branch returning
--     '/chat?room=club&thread='||m.id while re-checking pick existence, non-deletion, 'club'
--     recipient eligibility, non-bot status, and 'club' mute state at delivery time.
--  4. Extends public.prepare_chat_push_job(job_id, worker) with a 'club_pick' branch returning
--     the saved pick's ticker, price, changePct and sourceId (public market data, regardless of
--     private message preview setting).
--
-- Safe to run twice: MD5 drift guards accept either the exact pre-migration or exact post-migration
-- definitions and abort before making any change if any target has drifted.
-- Rollback: supabase/rollbacks/20261227120000_chat_club_pick_push.down.sql.

set lock_timeout = '5s';

do $$
declare
 c_kind text;
 target_md5 text;
 prepare_md5 text;
 kind_before constant text := md5($c$CHECK ((kind = ANY (ARRAY['dm'::text, 'room'::text, 'gainers'::text])))$c$);
 kind_after constant text := md5($c$CHECK ((kind = ANY (ARRAY['dm'::text, 'room'::text, 'gainers'::text, 'club_pick'::text])))$c$);
 target_before constant text := 'e1c33f04c44c843d8317c712bbb1001f';
 target_after constant text := '3717ca8db9839671a6fe4ad0ad949dbe';
 prepare_before constant text := '5a5b5fdefd1f9fe27739a8fc32cb92dd';
 prepare_after constant text := '6371cfa9a4d517fee975944fd4df7014';
begin
 -- Verify every modified object before making any change.
 select md5(pg_get_constraintdef(oid)) into c_kind
 from pg_constraint
 where conrelid = 'public.chat_push_jobs'::regclass
  and conname = 'chat_push_jobs_kind_check';
 if c_kind is null or c_kind not in (kind_before, kind_after) then
  raise exception '20261227120000_chat_club_pick_push: chat_push_jobs_kind_check is not the expected definition (got %, expected % or %)', c_kind, kind_before, kind_after;
 end if;

 select md5(pg_get_functiondef(p.oid)) into target_md5
 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname = 'chat_push_target';
 if target_md5 is null or target_md5 not in (target_before, target_after) then
  raise exception '20261227120000_chat_club_pick_push: chat_push_target is not the expected definition (got %, expected % or %)', target_md5, target_before, target_after;
 end if;

 select md5(pg_get_functiondef(p.oid)) into prepare_md5
 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname = 'prepare_chat_push_job';
 if prepare_md5 is null or prepare_md5 not in (prepare_before, prepare_after) then
  raise exception '20261227120000_chat_club_pick_push: prepare_chat_push_job is not the expected definition (got %, expected % or %)', prepare_md5, prepare_before, prepare_after;
 end if;

 if c_kind = kind_before then
  alter table public.chat_push_jobs drop constraint chat_push_jobs_kind_check,
   add constraint chat_push_jobs_kind_check check (kind in ('dm','room','gainers','club_pick'));
 end if;
end $$;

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
 ) when kind='club_pick' then (
  select '/chat?room=club&thread='||m.id
  from public.longboard_chat_messages m
  where m.id=source and m.room_slug='club' and m.bot_slug='club' and m.deleted_at is null and not m.removed
  and exists(select 1 from public.chat_club_picks p where p.message_id=m.id)
  and public.chat_account_room_recipient_eligible(actor,'club')
  and not exists(select 1 from public.chat_bot_accounts bot where bot.account_id=actor)
  and not exists(select 1 from public.chat_room_notification_levels l where l.account_id=actor and l.room_slug='club' and l.level='muted')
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
declare j public.chat_push_jobs;s public.chat_push_subscriptions;destination text;sender text;message text;attachments boolean;room text;category text;pick jsonb;result jsonb;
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
 if j.kind='club_pick' then
  select jsonb_build_object('ticker',p.ticker,'price',p.data->'price','changePct',p.data->'changePct') into pick
  from public.chat_club_picks p where p.message_id=j.source_id;
  if pick is null then return null;end if;
  return result||jsonb_build_object('pick',pick,'sourceId',j.source_id);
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

create or replace function public.queue_chat_club_pick_push(p_message_id uuid)
 returns integer
 language plpgsql
 security definer
 set search_path = ''
as $function$
declare
 queued integer := 0;
begin
 if p_message_id is null then
  return 0;
 end if;
 if not exists (
  select 1
  from public.chat_club_picks p
  join public.longboard_chat_messages m on m.id = p.message_id
  where p.message_id = p_message_id
   and m.room_slug = 'club'
   and m.bot_slug = 'club'
   and m.deleted_at is null
   and not m.removed
   and m.created_at > now() - interval '10 minutes'
 ) then
  return 0;
 end if;

 insert into public.chat_push_jobs(subscription_id, kind, source_id)
 select s.id, 'club_pick', p_message_id
 from public.chat_push_subscriptions s
 where public.chat_account_room_recipient_eligible(s.account_id, 'club')
  and not exists (
   select 1 from public.chat_bot_accounts bot where bot.account_id = s.account_id
  )
  and not exists (
   select 1 from public.chat_room_notification_levels l
   where l.account_id = s.account_id and l.room_slug = 'club' and l.level = 'muted'
  )
 on conflict (subscription_id, kind, source_id) do nothing;

 get diagnostics queued = row_count;
 return queued;
end $function$;

revoke all on function
 public.chat_push_target(text,uuid,uuid),
 public.prepare_chat_push_job(uuid,uuid),
 public.queue_chat_club_pick_push(uuid)
from public, anon, authenticated;

grant execute on function
 public.chat_push_target(text,uuid,uuid),
 public.prepare_chat_push_job(uuid,uuid),
 public.queue_chat_club_pick_push(uuid)
to service_role;
