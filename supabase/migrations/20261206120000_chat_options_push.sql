-- #569 Phone notification for a new Options Guy alert.
--
-- What this changes:
--  1. public.queue_chat_push: allows chat_room_mentions rows in 'options-alerts' to queue
--     phone push jobs (kind = 'room'), skipping accounts whose room notification level is
--     'muted' OR 'mentions' (matching the bell's quiet list). The 10-minute rule in
--     notify_chat_announcement already prevents old/backfilled posts from writing bell rows,
--     so old posts queue no push. Other announcement rooms remain unchanged.
--  2. public.chat_push_target: extends the delivery-time mute re-check so switching
--     'options-alerts' to 'mentions' (as well as 'muted') after queuing drops the pending
--     push before delivery.
--
-- Rollback: supabase/rollbacks/20261206120000_chat_options_push.down.sql.

-- 1. MD5 guards against the exact function definitions left by #567.
do $guard$
declare
 fn record;
 actual text;
begin
 for fn in
  select * from (values
   ('queue_chat_push',  'ee9819ab146ff87208263116dc2fd0d2'),
   ('chat_push_target', 'df86de5d876528329009b5d7b3d8a979')
  ) as t(name, hash)
 loop
  select md5(pg_get_functiondef(p.oid)) into actual
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = fn.name;
  if actual is distinct from fn.hash then
   raise exception '20261206120000_chat_options_push: % is not the expected definition (got %, expected %)', fn.name, actual, fn.hash;
  end if;
 end loop;
end $guard$;

-- 2. Queue phone push jobs for fresh 'options-alerts' bell entries (skipping muted and mentions-only).
CREATE OR REPLACE FUNCTION public.queue_chat_push()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare recipient uuid;
begin
 if tg_table_name='chat_room_mentions' then
  -- Announcements are a later opt-in; only personal alerts in the first version.
  -- #524: and, in Booker Stock Club, the bell entries of a live-video notice (nothing else there).
  -- #569: and The Options Guy Alerts (fresh posts that rang the bell; muted and mentions-only stay quiet).
  if new.room_slug not in ('main','social','shortscout','developers','lb-review','runner-watch','admins','ai-insights','webinars','rockwell','public-webinar','ic-chat','ic-webinar','options-alerts')
   and not (new.room_slug='club' and exists(select 1 from public.chat_stage_broadcasts b where b.notice_id=new.message_id))
  then return new;end if;
  insert into public.chat_push_jobs(subscription_id,kind,source_id) select id,'room',new.id from public.chat_push_subscriptions where account_id=new.account_id
   and not exists(select 1 from public.chat_room_notification_levels p where p.account_id=new.account_id and p.room_slug=new.room_slug and (p.level='muted' or (new.room_slug='options-alerts' and p.level='mentions')))
  on conflict do nothing;
 else
  select m.user_id into recipient from public.longboard_chat_conversations c join public.longboard_chat_members m on m.id=case when c.requester_id=new.sender_id then c.recipient_id else c.requester_id end where c.id=new.conversation_id and c.status='accepted';
  insert into public.chat_push_jobs(subscription_id,kind,source_id) select id,'dm',new.id from public.chat_push_subscriptions where account_id=recipient on conflict do nothing;
 end if;return new;
end $function$
;

-- 3. Delivery-time re-check: muting or switching 'options-alerts' to mentions-only drops queued pushes too.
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

revoke all on function public.queue_chat_push(), public.chat_push_target(text,uuid,uuid) from public, anon, authenticated;
grant execute on function public.queue_chat_push(), public.chat_push_target(text,uuid,uuid) to service_role;
