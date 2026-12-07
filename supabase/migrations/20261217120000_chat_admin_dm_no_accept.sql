-- #608: an admin's direct message to a member needs no acceptance.
-- * A new DM an admin starts is accepted at once, so they can keep writing and send files.
-- * An admin's own request that is still waiting opens when they open or write in it again,
--   and the waiting ones that exist today open now (below).
-- * Unchanged: members' DMs to each other still need accepting; a member who switched
--   message requests off still can't be messaged; a block either way still stops everything;
--   a request a member declined stays declined.
-- Rollback: supabase/rollbacks/20261217120000_chat_admin_dm_no_accept.down.sql (restores the
-- function; conversations it opened stay open).

-- Fail before changing anything if the function moved since this was written.
do $$
begin
 -- f25c...: the function before #608; b779...: the same after this migration's rollback (which
 -- keeps refusing a missing action).
 if md5(pg_get_functiondef('public.longboard_chat_dm_action'::regproc)) not in ('f25c6065722e226d9daff098480fbdee','b77927ff7581ab9eb2ab53cad69e8121') then
  raise exception '20261217120000_chat_admin_dm_no_accept: longboard_chat_dm_action is not the expected definition';
 end if;
end $$;

CREATE OR REPLACE FUNCTION public.longboard_chat_dm_action(p_user_id uuid, p_action text, p_target uuid DEFAULT NULL::uuid, p_body text DEFAULT NULL::text, p_client_id uuid DEFAULT NULL::uuid, p_value boolean DEFAULT NULL::boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  actor uuid; other uuid; other_account uuid; c public.longboard_chat_conversations;
  msg public.longboard_chat_direct_messages; allowed boolean; latest bigint;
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
  if p_action='request' then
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

-- Open the admins' requests that are waiting today, on the same terms as above.
update public.longboard_chat_conversations c set status='accepted', updated_at=now()
from public.longboard_chat_members req
join public.profiles p on p.id=req.user_id and p.role='admin'
where c.status='pending' and req.id=c.requester_id
  and exists(select 1 from public.longboard_chat_members r where r.id=c.recipient_id and r.accepts_requests)
  and not exists(select 1 from public.longboard_chat_blocks b
    where (b.blocker_id=c.requester_id and b.blocked_id=c.recipient_id) or (b.blocker_id=c.recipient_id and b.blocked_id=c.requester_id));
