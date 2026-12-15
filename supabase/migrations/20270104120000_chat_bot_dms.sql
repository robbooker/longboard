-- Booker Bot direct messages: allow authorized bot accounts (chat_bot_accounts.can_dm = true)
-- to send one-way direct messages to members via public.send_chat_bot_dm (service_role only).
--
--  * chat_bot_accounts gains can_dm boolean not null default false, and its allowed_rooms check
--    allows an empty room array when can_dm is true (so a DM-only bot like Booker Bot has no room
--    access, never appears in room member lists, @ mentions, or the DM directory).
--  * chat_bot_refuse_conversation allows a can_dm bot as requester_id only when inserting an
--    already-accepted conversation inside send_chat_bot_dm (transaction-local chat.bot_dm_send='1')
--    to a non-bot recipient; all other bot conversations remain refused.
--  * send_chat_bot_dm(p_bot_member, p_target_member, p_body, p_client_id) is service_role only:
--    validates sender (can_dm bot), target (existing, not merged-away, non-bot member who can
--    open direct messages), body
--    (trimmed 1..10000 chars), idempotency on (sender_id, client_id), and blocks; finds or creates
--    the conversation already accepted, inserts the message, updates read/updated_at cursors
--    (firing the normal DM push and activity-counter triggers), and returns canonical JSON.
--  * longboard_chat_dm_action and reserve_chat_dm_attachment refuse member sends/requests/uploads
--    to a bot (bot_dm_read_only for sends and can_dm bot requests; requests_unavailable preserved
--    for non-DM bot requests). Read, block, unblock, and report remain allowed.
--  * longboard_chat_inbox includes otherBot boolean so the UI renders the bot label and read-only
--    notice in place of the composer.
--  * longboard_chat_dm_directory explicitly excludes all chat_bot_accounts.
--  * chat_push_target, chat_favorite_target, chat_activity_counts, and chat_activity_inbox accept
--    a can_dm bot as the other DM participant so push notifications, pins, and favorites work like
--    a normal DM.
--
-- No new tables or foreign keys to chat_accounts/longboard_chat_members are added;
-- chat_merge_account_columns() already classifies chat_bot_accounts.account_id as 'keep'.
-- Rollback: supabase/rollbacks/20270104120000_chat_bot_dms.down.sql

set lock_timeout = '5s';

-- 1. Allow a bot account to be authorized for outbound DMs, optionally with zero rooms.
alter table public.chat_bot_accounts
 add column if not exists can_dm boolean not null default false;

alter table public.chat_bot_accounts
 drop constraint if exists chat_bot_accounts_allowed_rooms_check;

alter table public.chat_bot_accounts
 add constraint chat_bot_accounts_allowed_rooms_check
 check (cardinality(allowed_rooms) between 0 and 10 and (can_dm or cardinality(allowed_rooms) >= 1));

-- 2. Conversation guard: only send_chat_bot_dm may open an accepted conversation from a can_dm bot
--    to a non-bot member. Every other conversation touching a bot stays refused.
create or replace function public.chat_bot_refuse_conversation() returns trigger
language plpgsql security definer set search_path='' as $$
declare req_bot boolean; req_can_dm boolean; rec_bot boolean;
begin
 select b.account_id is not null, coalesce(b.can_dm, false)
  into req_bot, req_can_dm
  from public.longboard_chat_members m
  left join public.chat_bot_accounts b on b.account_id = m.user_id
  where m.id = new.requester_id;
 select exists(
  select 1 from public.longboard_chat_members m
  join public.chat_bot_accounts b on b.account_id = m.user_id
  where m.id = new.recipient_id
 ) into rec_bot;
 if coalesce(rec_bot, false) then
  raise exception 'requests_unavailable';
 end if;
 if coalesce(req_bot, false) then
  if not coalesce(req_can_dm, false) then
   raise exception 'requests_unavailable';
  end if;
  if tg_op = 'INSERT' and (new.status <> 'accepted' or coalesce(current_setting('chat.bot_dm_send', true), '') <> '1') then
   raise exception 'requests_unavailable';
  end if;
 end if;
 return new;
end $$;
revoke all on function public.chat_bot_refuse_conversation() from public, anon, authenticated;

-- 3. Service-role-only outbound DM function for authorized bots.
create or replace function public.send_chat_bot_dm(
 p_bot_member uuid,
 p_target_member uuid,
 p_body text,
 p_client_id uuid
) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
 trimmed text;
 bot_can_dm boolean;
 target_row public.longboard_chat_members;
 c public.longboard_chat_conversations;
 msg public.longboard_chat_direct_messages;
begin
 if p_body is null or p_client_id is null then
  raise exception 'invalid_message';
 end if;
 trimmed := btrim(p_body);
 if char_length(trimmed) not between 1 and 10000 then
  raise exception 'invalid_message';
 end if;

 if p_bot_member is null then
  raise exception 'bot_dm_not_allowed';
 end if;
 select b.can_dm into bot_can_dm
  from public.longboard_chat_members m
  join public.chat_bot_accounts b on b.account_id = m.user_id
  where m.id = p_bot_member and m.merged_into is null;
 if not found or not coalesce(bot_can_dm, false) then
  raise exception 'bot_dm_not_allowed';
 end if;

 if p_target_member is null or p_target_member = p_bot_member then
  raise exception 'invalid_recipient';
 end if;
 select * into target_row from public.longboard_chat_members where id = p_target_member;
 if not found then
  raise exception 'target_not_found';
 end if;
 if target_row.merged_into is not null then
  raise exception 'target_merged';
 end if;
 if exists(select 1 from public.chat_bot_accounts b where b.account_id = target_row.user_id) then
  raise exception 'target_is_bot';
 end if;
 -- A member without the Social room cannot open direct messages at all (the same rule the people
 -- directory and DM push use), so the note would sit unseen: say so instead of reporting "sent".
 if not public.chat_account_room_recipient_eligible(target_row.user_id, 'social') then
  raise exception 'target_no_dm_access';
 end if;

 -- Same lock order as longboard_chat_dm_action: actor, then pair.
 perform pg_advisory_xact_lock(hashtextextended('chat-dm-actor:' || p_bot_member::text, 0));
 perform pg_advisory_xact_lock(
  hashtextextended('chat-dm-pair:' || least(p_bot_member, p_target_member)::text || ':' || greatest(p_bot_member, p_target_member)::text, 0)
 );

 select * into c from public.longboard_chat_conversations
  where least(requester_id, recipient_id) = least(p_bot_member, p_target_member)
    and greatest(requester_id, recipient_id) = greatest(p_bot_member, p_target_member)
  for update;

 -- Idempotency on (sender_id, client_id): same conversation + same body returns existing message;
 -- different body or conversation raises invalid_client_id.
 select * into msg from public.longboard_chat_direct_messages
  where sender_id = p_bot_member and client_id = p_client_id;
 if found then
  if c.id is null or msg.conversation_id is distinct from c.id then
   raise exception 'invalid_client_id';
  end if;
  if msg.deleted_at is null and msg.edited_at is null and msg.body is not distinct from trimmed then
   return jsonb_build_object(
    'status', 'duplicate',
    'sent', false,
    'conversationId', c.id,
    'message', jsonb_build_object(
     'id', msg.id, 'seq', msg.seq, 'sender_id', msg.sender_id, 'client_id', msg.client_id,
     'body', msg.body, 'created_at', msg.created_at, 'edited_at', msg.edited_at,
     'deleted_at', msg.deleted_at, 'revision', msg.revision, 'attachment_ids', msg.attachment_ids
    )
   );
  end if;
  raise exception 'invalid_client_id';
 end if;

 -- Respect member blocks without creating a conversation or inserting a message.
 if exists(
  select 1 from public.longboard_chat_blocks b
  where (b.blocker_id = p_target_member and b.blocked_id = p_bot_member)
     or (b.blocker_id = p_bot_member and b.blocked_id = p_target_member)
 ) then
  return jsonb_build_object(
   'status', 'blocked',
   'sent', false,
   'conversationId', c.id,
   'message', null
  );
 end if;

 if c.id is null then
  perform set_config('chat.bot_dm_send', '1', true);
  insert into public.longboard_chat_conversations(requester_id, recipient_id, status)
   values (p_bot_member, p_target_member, 'accepted')
   returning * into c;
  perform set_config('chat.bot_dm_send', '', true);
 elsif c.status <> 'accepted' then
  update public.longboard_chat_conversations set status = 'accepted', updated_at = now()
   where id = c.id returning * into c;
 end if;

 insert into public.longboard_chat_direct_messages(conversation_id, sender_id, client_id, body)
  values (c.id, p_bot_member, p_client_id, trimmed)
  returning * into msg;

 update public.longboard_chat_conversations set
  updated_at = now(),
  requester_read_seq = case when requester_id = p_bot_member then msg.seq else requester_read_seq end,
  recipient_read_seq = case when recipient_id = p_bot_member then msg.seq else recipient_read_seq end
 where id = c.id;

 return jsonb_build_object(
  'status', 'sent',
  'sent', true,
  'conversationId', c.id,
  'message', jsonb_build_object(
   'id', msg.id, 'seq', msg.seq, 'sender_id', msg.sender_id, 'client_id', msg.client_id,
   'body', msg.body, 'created_at', msg.created_at, 'edited_at', msg.edited_at,
   'deleted_at', msg.deleted_at, 'revision', msg.revision, 'attachment_ids', msg.attachment_ids
  )
 );
end $$;
revoke all on function public.send_chat_bot_dm(uuid, uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.send_chat_bot_dm(uuid, uuid, text, uuid) to service_role;

-- 4. Refuse member sends and requests to bots in longboard_chat_dm_action (latest from 20261217120000).
CREATE OR REPLACE FUNCTION public.longboard_chat_dm_action(p_user_id uuid, p_action text, p_target uuid DEFAULT NULL::uuid, p_body text DEFAULT NULL::text, p_client_id uuid DEFAULT NULL::uuid, p_value boolean DEFAULT NULL::boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  actor uuid; other uuid; other_account uuid; c public.longboard_chat_conversations;
  msg public.longboard_chat_direct_messages; allowed boolean; latest bigint;
  other_is_bot boolean := false; other_bot_can_dm boolean := false;
  -- #608: an admin's DM to a member needs no acceptance.
  is_admin boolean := exists(select 1 from public.profiles where id=p_user_id and role='admin');
begin
  -- #608 (Codex): a missing action used to slip past every action check below.
  if p_action is null then raise exception 'invalid_action'; end if;
  select id into actor from public.longboard_chat_members where user_id=p_user_id;
  if actor is null or not public.chat_account_has_room(p_user_id,'social') then raise exception 'member_required'; end if;
  -- Serialize a sender's rate limits across tabs/devices.
  perform pg_advisory_xact_lock(hashtextextended('chat-dm-actor:' || actor::text,0));
  if p_action='settings' then
    if p_value is null then raise exception 'invalid_settings'; end if;
    update public.longboard_chat_members set accepts_requests=p_value where id=actor;
    return jsonb_build_object('ok',true);
  end if;
  if p_action='request' then other:=p_target;
  else
    select * into c from public.longboard_chat_conversations where id=p_target and (requester_id=actor or recipient_id=actor);
    if not found then raise exception 'conversation_not_found'; end if;
    other:=case when c.requester_id=actor then c.recipient_id else c.requester_id end;
  end if;
  if other is null or other=actor then raise exception 'invalid_recipient'; end if;
  -- Requests in both directions, blocks, acceptance and sends use one pair lock.
  perform pg_advisory_xact_lock(hashtextextended('chat-dm-pair:' || least(actor,other)::text || ':' || greatest(actor,other)::text,0));
  select b.account_id is not null, coalesce(b.can_dm, false)
    into other_is_bot, other_bot_can_dm
    from public.longboard_chat_members m
    left join public.chat_bot_accounts b on b.account_id=m.user_id
    where m.id=other;
  if p_action='request' then
    if coalesce(other_is_bot, false) then
      if coalesce(other_bot_can_dm, false) then raise exception 'bot_dm_read_only'; end if;
      raise exception 'requests_unavailable';
    end if;
    select * into c from public.longboard_chat_conversations where least(requester_id,recipient_id)=least(actor,other) and greatest(requester_id,recipient_id)=greatest(actor,other);
    if found then
      -- #608: an admin reopening their own waiting request opens it, unless either side blocked
      -- the other or the member has switched message requests off.
      if is_admin and c.requester_id=actor and c.status='pending'
         and not exists(select 1 from public.longboard_chat_blocks where (blocker_id=actor and blocked_id=other) or (blocker_id=other and blocked_id=actor))
         and exists(select 1 from public.longboard_chat_members where id=other and accepts_requests) then
        update public.longboard_chat_conversations set status='accepted', updated_at=now() where id=c.id;
      end if;
      return jsonb_build_object('conversationId',c.id);
    end if;
  else
    select * into c from public.longboard_chat_conversations where id=p_target for update;
  end if;
  if p_action='block' then
    insert into public.longboard_chat_blocks(blocker_id,blocked_id) values(actor,other) on conflict do nothing;
    update public.longboard_chat_conversations set updated_at=now() where id=c.id;
    return jsonb_build_object('conversationId',c.id);
  elsif p_action='unblock' then
    delete from public.longboard_chat_blocks where blocker_id=actor and blocked_id=other;
    update public.longboard_chat_conversations set updated_at=now() where id=c.id;
    return jsonb_build_object('conversationId',c.id);
  elsif p_action='report' then
    if p_body is null or char_length(btrim(p_body)) not between 1 and 1000 then raise exception 'invalid_report'; end if;
    insert into public.longboard_chat_reports(reporter_id,conversation_id,reason) values(actor,c.id,btrim(p_body))
      on conflict(reporter_id,conversation_id) do update set reason=excluded.reason;
    return jsonb_build_object('conversationId',c.id);
  elsif p_action='read' then
    -- Acknowledge only a message actually rendered by this client, never unseen arrivals.
    select seq into latest from public.longboard_chat_direct_messages where id=p_client_id and conversation_id=c.id;
    if latest is null then raise exception 'message_not_found'; end if;
    update public.longboard_chat_conversations set
      requester_read_seq=case when requester_id=actor then greatest(requester_read_seq,latest) else requester_read_seq end,
      recipient_read_seq=case when recipient_id=actor then greatest(recipient_read_seq,latest) else recipient_read_seq end
    where id=c.id;
    return jsonb_build_object('conversationId',c.id);
  end if;
  if p_action='send' and coalesce(other_is_bot, false) then raise exception 'bot_dm_read_only'; end if;
  if exists(select 1 from public.longboard_chat_blocks where (blocker_id=actor and blocked_id=other) or (blocker_id=other and blocked_id=actor)) then raise exception 'conversation_unavailable'; end if;
  if p_action in ('accept','decline') then
    if actor<>c.recipient_id or c.status<>'pending' then raise exception 'request_not_pending'; end if;
    update public.longboard_chat_conversations set status=case when p_action='accept' then 'accepted' else 'declined' end, updated_at=now() where id=c.id;
    return jsonb_build_object('conversationId',c.id);
  end if;
  if p_action not in ('request','send') then raise exception 'invalid_action'; end if;
  if p_body is null or char_length(btrim(p_body)) not between 1 and 10000 or p_client_id is null then raise exception 'invalid_message'; end if;
  -- #608: an admin's own waiting request opens when they write again (blocks were checked above).
  if p_action='send' and c.status='pending' and is_admin and c.requester_id=actor
     and exists(select 1 from public.longboard_chat_members where id=other and accepts_requests) then
    update public.longboard_chat_conversations set status='accepted', updated_at=now() where id=c.id returning * into c;
  end if;
  if p_action='send' and c.status<>'accepted' then raise exception 'request_not_accepted'; end if;
  select * into msg from public.longboard_chat_direct_messages where sender_id=actor and client_id=p_client_id;
  if found then
    if msg.conversation_id is distinct from c.id then raise exception 'invalid_client_id'; end if;
    return jsonb_build_object('conversationId',c.id);
  end if;
  if (select count(*) from public.longboard_chat_direct_messages where sender_id=actor and created_at>now()-interval '10 minutes')>=60 then raise exception 'rate_limited'; end if;
  if p_action='request' then
    select accepts_requests, user_id into allowed, other_account from public.longboard_chat_members where id=other for share;
    if not coalesce(allowed,false) or not public.chat_account_has_non_public_membership(other_account) then raise exception 'requests_unavailable'; end if;
    if (select count(*) from public.longboard_chat_conversations where requester_id=actor and created_at>now()-interval '1 day')>=10 then raise exception 'request_rate_limited'; end if;
    insert into public.longboard_chat_conversations(requester_id,recipient_id,status)
      values(actor,other,case when is_admin then 'accepted' else 'pending' end) returning * into c;
  end if;
  insert into public.longboard_chat_direct_messages(conversation_id,sender_id,client_id,body) values(c.id,actor,p_client_id,btrim(p_body)) returning * into msg;
  update public.longboard_chat_conversations set updated_at=now(),
    requester_read_seq=case when requester_id=actor then msg.seq else requester_read_seq end,
    recipient_read_seq=case when recipient_id=actor then msg.seq else recipient_read_seq end
  where id=c.id;
  return jsonb_build_object('conversationId',c.id);
end;
$function$;
revoke all on function public.longboard_chat_dm_action(uuid, text, uuid, text, uuid, boolean) from public, anon, authenticated;
grant execute on function public.longboard_chat_dm_action(uuid, text, uuid, text, uuid, boolean) to service_role;

-- 5. Refuse member file uploads into a read-only bot conversation.
create or replace function public.reserve_chat_dm_attachment(sender uuid,conversation uuid,name text,mime text,bytes integer)
returns public.chat_attachments language plpgsql security invoker set search_path='' as $$
declare c public.longboard_chat_conversations; other uuid; result public.chat_attachments; next_id uuid:=gen_random_uuid();
begin
 if not exists(select 1 from public.longboard_chat_members where id=sender and public.chat_account_has_room(user_id,'social')) then raise exception 'member_required'; end if;
 perform pg_advisory_xact_lock(hashtextextended('chat-dm-actor:'||sender::text,0));
 select * into c from public.longboard_chat_conversations where id=conversation and sender in(requester_id,recipient_id);
 if not found then raise exception 'conversation_not_found'; end if;
 other:=case when c.requester_id=sender then c.recipient_id else c.requester_id end;
 perform pg_advisory_xact_lock(hashtextextended('chat-dm-pair:'||least(sender,other)::text||':'||greatest(sender,other)::text,0));
 select * into c from public.longboard_chat_conversations where id=conversation for update;
 if exists(select 1 from public.longboard_chat_members m join public.chat_bot_accounts b on b.account_id=m.user_id where m.id=other) then raise exception 'bot_dm_read_only'; end if;
 if c.status<>'accepted' then raise exception 'request_not_accepted'; end if;
 if exists(select 1 from public.longboard_chat_blocks where (blocker_id=sender and blocked_id=other) or (blocker_id=other and blocked_id=sender)) then raise exception 'conversation_unavailable'; end if;
 perform pg_advisory_xact_lock(hashtextextended('chat-files:'||sender::text,0));
 insert into public.chat_attachment_daily_usage(member_id,day,uploads) values(sender,(now() at time zone 'UTC')::date,1)
 on conflict(member_id,day) do update set uploads=public.chat_attachment_daily_usage.uploads+1 where public.chat_attachment_daily_usage.uploads<100;
 if not found then raise exception 'attachment_rate_limited'; end if;
 insert into public.chat_attachments(id,member_id,conversation_id,filename,mime_type,byte_size,upload_path)
 values(next_id,sender,conversation,name,mime,bytes,'quarantine/'||next_id::text) returning * into result;
 return result;
end $$;
revoke all on function public.reserve_chat_dm_attachment(uuid, uuid, text, text, integer) from public, anon, authenticated;
grant execute on function public.reserve_chat_dm_attachment(uuid, uuid, text, text, integer) to service_role;

-- 6. Expose otherBot in longboard_chat_inbox (latest from 20261001161221).
create or replace function public.longboard_chat_inbox(p_user_id uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select coalesce(jsonb_agg(item order by updated_at desc),'[]'::jsonb) from (
    select c.updated_at, jsonb_build_object(
      'id',c.id, 'status',c.status, 'incoming',c.recipient_id=me.id,
      'otherId',other.id, 'otherName',other.display_name,
      'otherBot',exists(select 1 from public.chat_bot_accounts b where b.account_id=other.user_id),
      'blockedByMe',exists(select 1 from public.longboard_chat_blocks b where b.blocker_id=me.id and b.blocked_id=other.id),
      'unavailable',exists(select 1 from public.longboard_chat_blocks b where (b.blocker_id=me.id and b.blocked_id=other.id) or (b.blocker_id=other.id and b.blocked_id=me.id)),
      'lastBody',(select case when d.body='' and cardinality(d.attachment_ids)>0 then '[Attachment]' else d.body end from public.longboard_chat_direct_messages d where d.conversation_id=c.id and d.deleted_at is null order by d.seq desc limit 1),
      'updatedAt',c.updated_at,
      'latestIncomingSeq',case when c.status='declined' or exists(select 1 from public.longboard_chat_blocks b where (b.blocker_id=me.id and b.blocked_id=other.id) or (b.blocker_id=other.id and b.blocked_id=me.id)) then 0 else coalesce((select max(d.seq) from public.longboard_chat_direct_messages d where d.conversation_id=c.id and d.sender_id<>me.id and d.deleted_at is null),0) end,
      'unread',case when c.status='declined' then 0 else (select count(*) from public.longboard_chat_direct_messages d where d.conversation_id=c.id and d.sender_id<>me.id and d.deleted_at is null and d.seq>case when c.requester_id=me.id then c.requester_read_seq else c.recipient_read_seq end) end
    ) as item
    from public.longboard_chat_members me
    join public.longboard_chat_conversations c on c.requester_id=me.id or c.recipient_id=me.id
    join public.longboard_chat_members other on other.id=case when c.requester_id=me.id then c.recipient_id else c.requester_id end
    where me.user_id=p_user_id
  ) conversations;
$$;
revoke all on function public.longboard_chat_inbox(uuid) from public, anon, authenticated;
grant execute on function public.longboard_chat_inbox(uuid) to service_role;

-- 7. Explicitly exclude all bots from the DM people directory (latest from 20261001190002).
create or replace function public.longboard_chat_dm_directory(p_user_id uuid,p_query text default '')
returns table(id uuid,display_name text) language plpgsql stable security invoker set search_path='' as $$
declare actor uuid;
begin
 if p_query is null or char_length(btrim(p_query)) not between 2 and 28 then raise exception 'invalid_query'; end if;
 select m.id into actor from public.longboard_chat_members m where m.user_id=p_user_id;
 if actor is null or not public.chat_account_has_room(p_user_id,'social') then raise exception 'member_required'; end if;
 return query
 select m.id,m.display_name from public.longboard_chat_members m
 left join public.longboard_chat_conversations c on least(c.requester_id,c.recipient_id)=least(actor,m.id) and greatest(c.requester_id,c.recipient_id)=greatest(actor,m.id)
 where m.id<>actor
   and not exists(select 1 from public.chat_bot_accounts b where b.account_id=m.user_id)
   -- Literal substring matching: %, _ and backslashes are never LIKE wildcards.
   and strpos(lower(m.display_name),lower(btrim(p_query)))>0
   and public.chat_account_room_recipient_eligible(m.user_id,'social')
   and (c.id is null or c.status in ('pending','accepted'))
   and (m.accepts_requests or c.status in ('pending','accepted'))
   and not exists(select 1 from public.longboard_chat_blocks b where (b.blocker_id=actor and b.blocked_id=m.id) or (b.blocker_id=m.id and b.blocked_id=actor))
 order by lower(m.display_name),m.id limit 20;
end $$;
revoke all on function public.longboard_chat_dm_directory(uuid, text) from public, anon, authenticated;
grant execute on function public.longboard_chat_dm_directory(uuid, text) to service_role;

-- 8. Allow push delivery for DMs sent by a can_dm bot (latest from 20261227120000).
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
  and exists(
   select 1 from public.longboard_chat_members sender
   where sender.id=d.sender_id
     and (
      public.chat_account_room_recipient_eligible(sender.user_id,'social')
      or exists(select 1 from public.chat_bot_accounts bot where bot.account_id=sender.user_id and bot.can_dm)
     )
  )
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
$function$;
revoke all on function public.chat_push_target(text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.chat_push_target(text, uuid, uuid) to service_role;

-- 9. Allow members to pin/favorite a can_dm bot DM conversation (latest from 20261001190002 & 20261203120000).
create or replace function public.chat_favorite_target(p_user_id uuid,p_room text,p_conversation uuid)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare actor uuid; other_name text;
begin
 select id into actor from public.longboard_chat_members where user_id=p_user_id;
 if actor is null then return null; end if;
 if p_room is not null and p_conversation is null then
  if public.chat_account_has_room(p_user_id,p_room) then return jsonb_build_object('kind','room','room',p_room); end if;
 elsif p_conversation is not null and p_room is null and public.chat_account_has_room(p_user_id,'social') then
  select other.display_name into other_name from public.longboard_chat_conversations c
  join public.longboard_chat_members other on other.id=case when c.requester_id=actor then c.recipient_id else c.requester_id end
  where c.id=p_conversation and actor in(c.requester_id,c.recipient_id) and c.status='accepted'
  and (
   public.chat_account_room_recipient_eligible(other.user_id,'social')
   or exists(select 1 from public.chat_bot_accounts bot where bot.account_id=other.user_id and bot.can_dm)
  )
  and not exists(select 1 from public.longboard_chat_blocks b where (b.blocker_id=c.requester_id and b.blocked_id=c.recipient_id) or (b.blocker_id=c.recipient_id and b.blocked_id=c.requester_id));
  if found then return jsonb_build_object('kind','dm','conversationId',p_conversation,'label',other_name); end if;
 end if;
 return null;
end $$;
revoke all on function public.chat_favorite_target(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.chat_favorite_target(uuid, text, uuid) to service_role;

CREATE OR REPLACE FUNCTION public.chat_activity_counts(actor uuid, rooms text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
 SET plan_cache_mode TO 'force_generic_plan'
AS $function$
begin
 return (
 with access as materialized (
  -- DMs need Social. Social in the list was checked by the app; without it, the inbox's own check.
  select case when 'social'=any(rooms) then true else public.chat_account_has_room(actor,'social') end social_ok
 ),
 levels as materialized (
  select coalesce(jsonb_object_agg(p.room_slug,p.level),'{}'::jsonb) room_levels,
   coalesce(array_agg(p.room_slug) filter (where p.level='muted' or (p.level='mentions' and p.room_slug in ('lb-announcements','ss-announcements','lb-recordings','ss-recordings','club-recordings','rockwell-announcements','ic-announcements','short-selling-news','options-alerts'))),'{}'::text[]) quiet_mentions,
   coalesce(array_agg(p.room_slug) filter (where p.level in ('muted','mentions')),'{}'::text[]) quiet_reactions
  from public.chat_room_notification_levels p where p.account_id=actor and p.room_slug=any(rooms)
 ),
 counters as materialized (select t.kind,t.scope,t.unread,t.through_seq from public.chat_activity_counters t where t.account_id=actor),
 mentions as (
  select c.scope room,c.unread,c.through_seq from counters c
  where c.kind='mention' and c.scope=any(rooms) and c.scope<>all((select quiet_mentions from levels)::text[])
 ),
 reactions as (
  select c.unread,c.through_seq from counters c
  where (c.kind='room_reaction' and c.scope=any(rooms) and c.scope<>all((select quiet_reactions from levels)::text[]))
   or (c.kind='dm_reaction' and (select social_ok from access))
 ),
 dms as (select c.scope,c.unread,c.through_seq from counters c where c.kind='dm' and (select social_ok from access)),
 me as (select id from public.longboard_chat_members where user_id=actor),
 pinned as (
  -- Same rule as the inbox: accepted, not blocked either way, recipient eligible for Social or a can_dm bot.
  select p.conversation_id id,coalesce(d.unread,0) unread
  from public.chat_conversation_pins p join me on true
  join public.longboard_chat_conversations c on c.id=p.conversation_id and c.status='accepted' and me.id in (c.requester_id,c.recipient_id)
  join public.longboard_chat_members other on other.id=case when c.requester_id=me.id then c.recipient_id else c.requester_id end
  left join dms d on d.scope=c.id::text
  where p.account_id=actor and (select social_ok from access)
   and not exists(select 1 from public.longboard_chat_blocks b where (b.blocker_id=me.id and b.blocked_id=other.id) or (b.blocker_id=other.id and b.blocked_id=me.id))
   and (
    public.chat_account_room_recipient_eligible(other.user_id,'social')
    or exists(select 1 from public.chat_bot_accounts bot where bot.account_id=other.user_id and bot.can_dm)
   )
  order by p.id limit 50
 )
 select jsonb_build_object(
  'roomLevels',(select room_levels from levels),
  'replyNotifications',coalesce((select replies from public.chat_activity_preferences where account_id=actor),true),
  'mentionCount',coalesce((select sum(unread) from mentions),0),'mentionThrough',coalesce((select max(through_seq) from mentions),0),
  'roomCounts',coalesce((select jsonb_object_agg(room,unread) from mentions),'{}'::jsonb),
  'roomThrough',coalesce((select jsonb_object_agg(room,through_seq) from mentions),'{}'::jsonb),
  'pinnedDmUnread',coalesce((select jsonb_object_agg(id,unread) from pinned),'{}'::jsonb),
  'dmCount',coalesce((select sum(unread) from dms),0),'dmThrough',coalesce((select max(through_seq) from dms),0),
  'reactionCount',coalesce((select sum(unread) from reactions),0),'reactionThrough',coalesce((select max(through_seq) from reactions),0)
 )
 );
end
$function$;
revoke all on function public.chat_activity_counts(uuid, text[]) from public, anon, authenticated;
grant execute on function public.chat_activity_counts(uuid, text[]) to service_role;

CREATE OR REPLACE FUNCTION public.chat_activity_inbox(actor uuid, rooms text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
 SET plan_cache_mode TO 'force_generic_plan'
AS $function$
begin
 return (
 -- HEALTH-2026-11-09-1: one access call for every requested room plus Social (DMs need Social
 -- whether or not it was asked for). Social, when it was not asked for, never reaches a room list:
 -- every room read below also requires the room to be in rooms.
 with access as materialized (
  select allowed_rooms,'social'=any(allowed_rooms) social_ok
  from (select public.chat_account_rooms(actor,case when 'social'=any(rooms) then rooms else array_append(rooms,'social') end) allowed_rooms) checked
 ),
 me as (select id from public.longboard_chat_members where user_id=actor),
 -- Members this person blocked or is blocked by, read once (was one blocks probe per listed row).
 blocked as materialized (
  select coalesce(array_agg(case when b.blocker_id=me.id then b.blocked_id else b.blocker_id end),'{}'::uuid[]) ids
  from public.longboard_chat_blocks b join me on b.blocker_id=me.id or b.blocked_id=me.id
 ),
 -- ROOM-NOTIFY: one primary-key read of this person's room levels. "quiet_mentions" leaves the
 -- bell: muted rooms, and mentions-only announcement/recordings rooms (their rows are a post
 -- for everyone, never a personal mention). "quiet_reactions" also drops mentions-only rooms.
 levels as materialized (
  select coalesce(jsonb_object_agg(p.room_slug,p.level),'{}'::jsonb) room_levels,
   coalesce(array_agg(p.room_slug) filter (where p.level='muted' or (p.level='mentions' and p.room_slug in ('lb-announcements','ss-announcements','lb-recordings','ss-recordings','club-recordings','rockwell-announcements','ic-announcements','short-selling-news','options-alerts'))),'{}'::text[]) quiet_mentions,
   coalesce(array_agg(p.room_slug) filter (where p.level in ('muted','mentions')),'{}'::text[]) quiet_reactions
  from public.chat_room_notification_levels p where p.account_id=actor and p.room_slug=any(rooms)
 ),
 -- HEALTH-2026-11-09-1: the unread mentions, counted per room in one pass. Only the room and number
 -- are read (no author, no text), room by room from the partial index on unread rows (the generic
 -- plan used to read every alert the person ever had and drop the read ones). Each room once,
 -- even if rooms names it twice. A reply-to message is read only when someone is blocked.
 unread_mention_rooms as materialized (
  select r.room,count(*) total,max(n.seq) latest
  from (select distinct a.room from unnest((select allowed_rooms from access)::text[]) a(room)
   where a.room=any(rooms) and a.room<>all((select quiet_mentions from levels)::text[])) r
  join public.chat_room_mentions n on n.account_id=actor and n.room_slug=r.room and n.read_at is null
  join public.longboard_chat_messages m on m.id=n.message_id
  where m.deleted_at is null and not m.removed
   and not coalesce(m.member_id=any((select ids from blocked)::uuid[]),false)
   and (cardinality((select ids from blocked)::uuid[])=0 or not exists(select 1 from public.longboard_chat_messages parent
    where parent.id=n.thread_root_id and parent.member_id=any((select ids from blocked)::uuid[])))
  group by r.room
 ),
 -- HEALTH-2026-11-02-1: the newest 50, walking this person's alerts newest first and stopping at
 -- 50 that qualify. OFFSET 0 keeps the message checks above the ordered read, so a busy person no
 -- longer pays for every alert they ever had. seq is unique: the same 50 rows as before.
 listed_mentions as (
  select n.id,n.seq,n.message_id,n.room_slug,n.category,n.thread_root_id,n.read_at,n.created_at,left(coalesce(sender.display_name,m.author_label),100) author_label,m.body,
   case when parent.deleted_at is null then parent.body else null end parent_body
  from (
   select x.* from public.chat_room_mentions x
   where x.account_id=actor and x.room_slug=any(rooms)
    and x.room_slug=any((select allowed_rooms from access)::text[])
    and x.room_slug<>all((select quiet_mentions from levels)::text[])
   order by x.seq desc offset 0
  ) n join public.longboard_chat_messages m on m.id=n.message_id
  left join public.longboard_chat_members sender on sender.id=m.member_id and m.bot_slug is null
  left join public.longboard_chat_messages parent on parent.id=n.thread_root_id
  where m.deleted_at is null and not m.removed
   and not coalesce(m.member_id=any((select ids from blocked)::uuid[]),false)
   and not coalesce(parent.member_id=any((select ids from blocked)::uuid[]),false)
  order by n.seq desc limit 50
 ), conversations as (
  select c.*,me.id as my_id,left(other.display_name,100) as other_name,other.user_id as other_account,
   case when c.requester_id=me.id then c.requester_read_seq else c.recipient_read_seq end as read_seq
  from me join public.longboard_chat_conversations c on c.requester_id=me.id or c.recipient_id=me.id
  join public.longboard_chat_members other on other.id=case when c.requester_id=me.id then c.recipient_id else c.requester_id end
  where c.status<>'declined' and (select social_ok from access)
   and other.id<>all((select ids from blocked)::uuid[])
 ), dm_counts as (
  select c.id,c.other_name,c.status,d.unread,d.through_seq,d.latest_at
  from conversations c cross join lateral (
   select count(*) unread,max(d.seq) through_seq,max(d.created_at) latest_at
   from public.longboard_chat_direct_messages d
   where d.conversation_id=c.id and d.sender_id<>c.my_id and d.seq>c.read_seq and d.deleted_at is null
  ) d where d.unread>0
 ), latest_incoming as (
  select c.id,c.other_name,c.status,d.seq,d.created_at,d.id message_id,d.body,d.attachment_ids from conversations c
  cross join lateral (
   select d.seq,d.created_at,d.id,d.body,d.attachment_ids from public.longboard_chat_direct_messages d
   where d.conversation_id=c.id and d.sender_id<>c.my_id and d.deleted_at is null
   order by d.seq desc limit 1
  ) d
 ), dms as (
  select c.id,c.other_name,c.status,coalesce(unread.unread,0) unread,c.seq through_seq,c.created_at latest_at,c.message_id,left(case when c.body='' and cardinality(c.attachment_ids)>0 then 'Shared an attachment' else c.body end,240) preview
  from latest_incoming c
  left join dm_counts unread on unread.id=c.id
 ), pinned_candidates as materialized (
  -- HEALTH-2026-10-19-3: join the pins first so the recipient check below runs only for pinned
  -- conversations (it used to run for every conversation before the pin join).
  select p.id pin_id,c.id,c.other_account
  from public.chat_conversation_pins p join conversations c on c.id=p.conversation_id
  where p.account_id=actor and c.status='accepted'
 ), pinned_dms as (
  -- Same actor, participant, accepted-state, blocks and recipient policy as chat_pins.
  -- Join before the preview limit; zero is explicit, never inferred from a missing preview.
  select c.id,coalesce(d.unread,0) unread
  from pinned_candidates c
  left join dm_counts d on d.id=c.id
  where public.chat_account_room_recipient_eligible(c.other_account,'social')
   or exists(select 1 from public.chat_bot_accounts bot where bot.account_id=c.other_account and bot.can_dm)
  order by c.pin_id limit 50
 ), -- HEALTH-2026-11-02-1: the newest 50 of each kind, walking newest first and stopping at 50. The
 -- newest 50 overall are among them (seq is unique), so the list is the same rows as before.
 reactions as materialized (
  select * from (
   (select n.id,n.seq,'room'::text kind,m.room_slug room,null::uuid conversation_id,m.id message_id,
     left(reactor.display_name,100) author,n.emoji,left(case when m.body='' and cardinality(m.attachment_ids)>0 then 'Shared an attachment' else m.body end,240) preview,n.created_at,n.read_at is not null as read
    from (select x.* from public.chat_reaction_notifications x where x.account_id=actor and x.room_message_id is not null order by x.seq desc offset 0) n
    join me on true
    join public.longboard_chat_messages m on m.id=n.room_message_id and m.member_id=me.id
    join public.longboard_chat_members reactor on reactor.id=n.reactor_member_id
    where m.deleted_at is null and not m.removed
     and m.room_slug=any(rooms) and m.room_slug=any((select allowed_rooms from access)::text[])
     and m.room_slug<>all((select quiet_reactions from levels)::text[])
     and reactor.id<>all((select ids from blocked)::uuid[])
    order by n.seq desc limit 50)
   union all
   (select n.id,n.seq,'dm'::text,null::text,c.id,m.id,left(reactor.display_name,100),n.emoji,
     left(case when m.body='' and cardinality(m.attachment_ids)>0 then 'Shared an attachment' else m.body end,240),n.created_at,n.read_at is not null
    from (select x.* from public.chat_reaction_notifications x where x.account_id=actor and x.dm_message_id is not null order by x.seq desc offset 0) n
    join me on true
    join public.longboard_chat_direct_messages m on m.id=n.dm_message_id and m.sender_id=me.id
    join public.longboard_chat_conversations c on c.id=m.conversation_id and me.id in(c.requester_id,c.recipient_id)
    join public.longboard_chat_members reactor on reactor.id=n.reactor_member_id and reactor.id in(c.requester_id,c.recipient_id)
    where m.deleted_at is null and c.status='accepted'
     and (select social_ok from access)
     and reactor.id<>all((select ids from blocked)::uuid[])
    order by n.seq desc limit 50)
  ) both_kinds order by seq desc limit 50
 ),
 -- The unread count and cursor: only unread rows, from the partial index on them.
 -- HEALTH-2026-11-09-1: the reactor's member row is not read here. reactor_member_id is NOT NULL
 -- with a foreign key to longboard_chat_members (ON DELETE CASCADE), so that join never dropped a
 -- row; the blocks and participant checks use the same id.
 unread_reactions as materialized (
  select n.seq
  from (select x.* from public.chat_reaction_notifications x where x.account_id=actor and x.read_at is null and x.room_message_id is not null offset 0) n join me on true
  join public.longboard_chat_messages m on m.id=n.room_message_id and m.member_id=me.id
  where m.deleted_at is null and not m.removed
   and m.room_slug=any(rooms) and m.room_slug=any((select allowed_rooms from access)::text[])
   and m.room_slug<>all((select quiet_reactions from levels)::text[])
   and n.reactor_member_id<>all((select ids from blocked)::uuid[])
  union all
  select n.seq
  from (select x.* from public.chat_reaction_notifications x where x.account_id=actor and x.read_at is null and x.dm_message_id is not null offset 0) n join me on true
  join public.longboard_chat_direct_messages m on m.id=n.dm_message_id and m.sender_id=me.id
  join public.longboard_chat_conversations c on c.id=m.conversation_id and me.id in(c.requester_id,c.recipient_id)
  where m.deleted_at is null and c.status='accepted' and n.reactor_member_id in(c.requester_id,c.recipient_id)
   and (select social_ok from access)
   and n.reactor_member_id<>all((select ids from blocked)::uuid[])
 )
 select jsonb_build_object(
  'roomLevels',(select room_levels from levels),
  'replyNotifications',coalesce((select replies from public.chat_activity_preferences where account_id=actor),true),
  'mentions',coalesce((select jsonb_agg(item order by seq desc) from (select seq,jsonb_build_object('id',id,'seq',seq,'messageId',message_id,'room',room_slug,'author',author_label,'preview',left(body,240),'createdAt',created_at,'category',category,'parentPreview',left(parent_body,96),'threadRootId',thread_root_id,'read',read_at is not null) item from listed_mentions) listed),'[]'::jsonb),
  'mentionCount',(select coalesce(sum(total),0)::bigint from unread_mention_rooms),'mentionThrough',coalesce((select max(latest) from unread_mention_rooms),0),
  'roomCounts',(select coalesce(jsonb_object_agg(room,total),'{}'::jsonb) from unread_mention_rooms),
  'roomThrough',(select coalesce(jsonb_object_agg(room,latest),'{}'::jsonb) from unread_mention_rooms),
  'dms',coalesce((select jsonb_agg(item order by latest_at desc) from (select latest_at,jsonb_build_object('id',id,'name',other_name,'unread',unread,'throughSeq',through_seq,'pending',status='pending','messageId',message_id,'preview',preview,'createdAt',latest_at) item from dms order by latest_at desc limit 100) listed),'[]'::jsonb),
  'pinnedDmUnread',coalesce((select jsonb_object_agg(id,unread) from pinned_dms),'{}'::jsonb),
  'dmCount',coalesce((select sum(unread) from dm_counts),0),'dmThrough',coalesce((select max(through_seq) from dm_counts),0),
  'reactions',coalesce((select jsonb_agg(item order by seq desc) from (select seq,jsonb_strip_nulls(jsonb_build_object('id',id,'seq',seq,'kind',kind,'room',room,'conversationId',conversation_id,'messageId',message_id,'author',author,'emoji',emoji,'preview',preview,'createdAt',created_at,'read',read)) item from reactions) listed),'[]'::jsonb),
  'reactionCount',(select count(*) from unread_reactions),'reactionThrough',coalesce((select max(seq) from unread_reactions),0)
 )
 );
end
$function$;
revoke all on function public.chat_activity_inbox(uuid, text[]) from public, anon, authenticated;
grant execute on function public.chat_activity_inbox(uuid, text[]) to service_role;
