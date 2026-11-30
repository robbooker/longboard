-- #570 Webinar attendees: admins see who is watching during and after a broadcast.
--
--  1. public.chat_stage_attendees: one row per (broadcast notice_id, account_id).
--     Tracks display_name at the time, is_admin, first_joined_at, last_seen_at,
--     total_seconds watched (summed across leaves and rejoins; multiple open seats
--     for the same account never double-count seconds), active_seats, and active_joined_at.
--     RLS enabled with no policies: service role only.
--  2. Service-role functions:
--     - chat_stage_attendee_join: records a viewer seat joining the room's open broadcast
--     - chat_stage_attendee_leave: records a viewer seat leaving (summing elapsed seconds
--       once the account's last connected seat leaves)
--     - chat_stage_attendee_sync: reconciles an open broadcast against LiveKit's current
--       connected viewer identities (recovers missed join/leave webhooks)
--  3. Trigger on public.chat_stage_broadcasts (AFTER UPDATE OF ended_at): when a broadcast
--     closes (ended_at transitions from NULL to NOT NULL), every attendee still marked active
--     is reconciled with last_seen_at = ended_at so nobody is left "watching" forever.
--  4. Existing functions changed (MD5-guarded below; restored verbatim in rollback):
--     - chat_merge_account_columns (20261112120000_chat_agents): classifies
--       chat_stage_attendees.account_id as 'move'.
--     - chat_merge_linked_profile (20261111170000_chat_merge_linked_profiles): when both linked
--       accounts attended the same broadcast, combines them onto the surviving account's row
--       (earliest first_joined_at, latest last_seen_at, summed total_seconds, is_admin if either,
--       surviving account's display_name, and any still-active seats/joined time) before the
--       logged move removes the duplicate ShortScout row. Fully reversible via chat_unmerge_linked_profile.
--
-- Rollback: supabase/rollbacks/20261207120000_chat_stage_attendees.down.sql

-- Fail before changing anything if either replaced merge function moved since #444/#450.
do $$
declare
 fn record;
 actual text;
begin
 for fn in
  select * from (values
   ('chat_merge_account_columns', '6d4f2758bbc37cff41d9197902809d2d'),
   ('chat_merge_linked_profile',  '2c4def3e7c070363de28bc13de961871')
  ) as expected(name, hash)
 loop
  select md5(pg_get_functiondef(p.oid))
  into actual
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = fn.name;
  if actual is distinct from fn.hash then
   raise exception 'unexpected definition for public.%: expected md5 %, got %', fn.name, fn.hash, coalesce(actual, '<missing>');
  end if;
 end loop;
end $$;

create table public.chat_stage_attendees (
 notice_id uuid not null references public.chat_stage_broadcasts(notice_id) on delete cascade,
 account_id uuid not null references public.chat_accounts(id) on delete cascade,
 display_name text not null,
 is_admin boolean not null default false,
 first_joined_at timestamptz not null,
 last_seen_at timestamptz not null,
 total_seconds integer not null default 0 check (total_seconds >= 0),
 active_seats text[] not null default '{}'::text[],
 active_joined_at timestamptz,
 primary key (notice_id, account_id)
);

create index chat_stage_attendees_active on public.chat_stage_attendees(notice_id) where active_joined_at is not null;
alter table public.chat_stage_attendees enable row level security;
revoke all on public.chat_stage_attendees from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.chat_stage_attendees to service_role;

-- Record one viewer seat joining the open broadcast of p_room.
-- p_identity must be "<member_uuid>#<8-hex>" (stage-broadcast and other identities return false).
create function public.chat_stage_attendee_join(
 p_room text,
 p_identity text,
 p_display_name text default null,
 p_at timestamptz default now()
) returns boolean
language plpgsql security invoker set search_path = '' as $$
declare
 v_notice uuid;
 v_member_id uuid;
 v_account_id uuid;
 v_name text;
 v_admin boolean;
 v_at timestamptz := coalesce(p_at, now());
begin
 if p_room is null or p_identity is null or p_identity !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}#[0-9a-f]{8}$' then
  return false;
 end if;
 select b.notice_id into v_notice
 from public.chat_stage_broadcasts b
 where b.room_slug = p_room and b.ended_at is null
 order by b.created_at desc
 limit 1;
 if v_notice is null then return false; end if;

 v_member_id := split_part(p_identity, '#', 1)::uuid;
 select m.user_id,
        coalesce(nullif(btrim(m.display_name), ''), nullif(btrim(p_display_name), ''), 'A member'),
        exists(
         select 1
         from public.chat_accounts a
         join public.profiles p on p.id = a.longboard_user_id
         where a.id = m.user_id and p.role = 'admin'
        )
 into v_account_id, v_name, v_admin
 from public.longboard_chat_members m
 where m.id = v_member_id;
 if v_account_id is null then return false; end if;

 insert into public.chat_stage_attendees (
  notice_id, account_id, display_name, is_admin,
  first_joined_at, last_seen_at, total_seconds, active_seats, active_joined_at
 ) values (
  v_notice, v_account_id, left(v_name, 100), coalesce(v_admin, false),
  v_at, v_at, 0, array[p_identity], v_at
 )
 on conflict (notice_id, account_id) do update set
  display_name = left(coalesce(nullif(btrim(excluded.display_name), ''), public.chat_stage_attendees.display_name), 100),
  is_admin = excluded.is_admin,
  first_joined_at = least(public.chat_stage_attendees.first_joined_at, excluded.first_joined_at),
  last_seen_at = greatest(public.chat_stage_attendees.last_seen_at, excluded.last_seen_at),
  active_seats = case
   when p_identity = any(public.chat_stage_attendees.active_seats) then public.chat_stage_attendees.active_seats
   else array_append(public.chat_stage_attendees.active_seats, p_identity)
  end,
  active_joined_at = coalesce(public.chat_stage_attendees.active_joined_at, excluded.active_joined_at);

 return true;
end $$;

-- Record one viewer seat leaving the open broadcast of p_room.
-- Only when the account's last connected seat leaves does active_joined_at close and accumulate seconds.
create function public.chat_stage_attendee_leave(
 p_room text,
 p_identity text,
 p_at timestamptz default now()
) returns boolean
language plpgsql security invoker set search_path = '' as $$
declare
 v_notice uuid;
 v_member_id uuid;
 v_account_id uuid;
 v_at timestamptz := coalesce(p_at, now());
begin
 if p_room is null or p_identity is null or p_identity !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}#[0-9a-f]{8}$' then
  return false;
 end if;
 select b.notice_id into v_notice
 from public.chat_stage_broadcasts b
 where b.room_slug = p_room and b.ended_at is null
 order by b.created_at desc
 limit 1;
 if v_notice is null then return false; end if;

 v_member_id := split_part(p_identity, '#', 1)::uuid;
 select m.user_id into v_account_id
 from public.longboard_chat_members m
 where m.id = v_member_id;
 if v_account_id is null then return false; end if;

 update public.chat_stage_attendees
 set
  total_seconds = case
   when cardinality(array_remove(active_seats, p_identity)) = 0
    then total_seconds + greatest(0, floor(extract(epoch from (v_at - active_joined_at)))::integer)
   else total_seconds
  end,
  last_seen_at = greatest(last_seen_at, v_at),
  active_seats = array_remove(active_seats, p_identity),
  active_joined_at = case
   when cardinality(array_remove(active_seats, p_identity)) = 0 then null
   else active_joined_at
  end
 where notice_id = v_notice
  and account_id = v_account_id
  and active_joined_at is not null;

 return found;
end $$;

-- Reconcile an open broadcast against LiveKit's authoritative list of connected viewer identities.
-- Adds any viewer whose join webhook was missed, and closes any active row whose leave webhook was missed.
create function public.chat_stage_attendee_sync(
 p_notice_id uuid,
 p_identities text[],
 p_at timestamptz default now()
) returns integer
language plpgsql security invoker set search_path = '' as $$
declare
 v_room text;
 v_ended timestamptz;
 v_identities text[] := coalesce(p_identities, '{}'::text[]);
 v_id text;
 v_at timestamptz := coalesce(p_at, now());
 v_active integer := 0;
begin
 if p_notice_id is null then return 0; end if;
 select room_slug, ended_at into v_room, v_ended
 from public.chat_stage_broadcasts
 where notice_id = p_notice_id;
 if not found or v_ended is not null then return 0; end if;

 foreach v_id in array v_identities loop
  perform public.chat_stage_attendee_join(v_room, v_id, null, v_at);
 end loop;

 with pruned as (
  select account_id,
         coalesce(array(select s from unnest(active_seats) s where s = any(v_identities)), '{}'::text[]) as kept
  from public.chat_stage_attendees
  where notice_id = p_notice_id and active_joined_at is not null
 )
 update public.chat_stage_attendees a
 set
  total_seconds = case
   when cardinality(p.kept) = 0
    then a.total_seconds + greatest(0, floor(extract(epoch from (v_at - a.active_joined_at)))::integer)
   else a.total_seconds
  end,
  last_seen_at = greatest(a.last_seen_at, v_at),
  active_seats = p.kept,
  active_joined_at = case when cardinality(p.kept) = 0 then null else a.active_joined_at end
 from pruned p
 where a.notice_id = p_notice_id
  and a.account_id = p.account_id
  and a.active_seats is distinct from p.kept;

 select count(*)::integer into v_active
 from public.chat_stage_attendees
 where notice_id = p_notice_id and active_joined_at is not null;

 return v_active;
end $$;

-- Reconcile all still-active attendees when a broadcast closes (ended_at NULL -> NOT NULL).
create function public.chat_stage_attendees_reconcile_close() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
 update public.chat_stage_attendees
 set
  total_seconds = total_seconds + greatest(0, floor(extract(epoch from (new.ended_at - active_joined_at)))::integer),
  last_seen_at = greatest(last_seen_at, new.ended_at),
  active_seats = '{}'::text[],
  active_joined_at = null
 where notice_id = new.notice_id and active_joined_at is not null;
 return new;
end $$;

create trigger chat_stage_broadcasts_reconcile_attendees
 after update of ended_at on public.chat_stage_broadcasts
 for each row
 when (old.ended_at is null and new.ended_at is not null)
 execute function public.chat_stage_attendees_reconcile_close();

revoke all on function
 public.chat_stage_attendee_join(text, text, text, timestamptz),
 public.chat_stage_attendee_leave(text, text, timestamptz),
 public.chat_stage_attendee_sync(uuid, text[], timestamptz),
 public.chat_stage_attendees_reconcile_close()
 from public, anon, authenticated;
grant execute on function
 public.chat_stage_attendee_join(text, text, text, timestamptz),
 public.chat_stage_attendee_leave(text, text, timestamptz),
 public.chat_stage_attendee_sync(uuid, text[], timestamptz),
 public.chat_stage_attendees_reconcile_close()
 to service_role;

-- #444's profile merge classifies every column that points at an account. Current definition
-- (20261112120000_chat_agents.sql) with chat_stage_attendees.account_id added ('move').
create or replace function public.chat_merge_account_columns() returns table(table_name regclass, column_name text, action text)
language plpgsql stable security invoker set search_path='' as $$
declare r record; decided text;
begin
 for r in
  select c.conrelid::regclass t, a.attname::text col
  from pg_constraint c join pg_attribute a on a.attrelid=c.conrelid and a.attnum=c.conkey[1]
  where c.contype='f' and cardinality(c.conkey)=1 and c.confrelid='public.chat_accounts'::regclass
  group by 1,2 order by 1::text,2
 loop
  decided:=case regexp_replace(r.t::text,'^public\.','')||'.'||r.col
   -- The person's own things: notifications, read positions, devices, pins, settings.
   when 'chat_room_mentions.account_id' then 'move'
   when 'chat_room_reads.account_id' then 'move'
   when 'chat_reaction_notifications.account_id' then 'move'
   when 'chat_favorites.account_id' then 'move'
   when 'chat_conversation_pins.account_id' then 'move'
   when 'chat_room_notification_levels.account_id' then 'move'
   when 'chat_push_subscriptions.account_id' then 'move'
   when 'chat_activity_preferences.account_id' then 'move'
   when 'chat_card_layouts.account_id' then 'move'
   when 'chat_summary_requests.account_id' then 'move'
   when 'chat_summary_deliveries.account_id' then 'move'
   when 'chat_room_message_pins.pinned_by' then 'move'
   when 'chat_feature_notifications.account_id' then 'move'
   when 'chat_feature_notification_mutes.account_id' then 'move'
   when 'chat_feature_notification_preferences.account_id' then 'move'
   when 'reader_progress.account_id' then 'move'
   -- #450: the agents a member muted are theirs.
   when 'chat_agent_mutes.account_id' then 'move'
   -- #570: webinar attendance moves to the surviving account (combined per broadcast on collision).
   when 'chat_stage_attendees.account_id' then 'move'
   -- Moved by the merge itself (sign-ins, the profile row) or worked out again (bell counters).
   when 'chat_sessions.account_id' then 'special'
   when 'longboard_chat_members.user_id' then 'special'
   when 'chat_activity_counters.account_id' then 'special'
   -- Stay with the ShortScout account: its identity and link, access grants and audit history.
   when 'chat_provider_identities.account_id' then 'keep'
   when 'chat_shortscout_membership_links.lb_account_id' then 'keep'
   when 'chat_shortscout_membership_links.source_account_id' then 'keep'
   when 'chat_bot_accounts.account_id' then 'keep'
   when 'chat_api_tokens.account_id' then 'keep'
   when 'chat_api_access.account_id' then 'keep'
   -- #450: agents belong to a Longboard account (developer access), the one a merge keeps.
   when 'chat_agents.owner_id' then 'keep'
   when 'chat_agents.admin_paused_by' then 'keep'
   when 'chat_agent_settings.updated_by' then 'keep'
   when 'chat_feature_members.account_id' then 'keep'
   when 'chat_feature_requests.approved_by' then 'keep'
   when 'chat_feature_requests.archived_by' then 'keep'
   when 'chat_feature_requests.created_by' then 'keep'
   when 'chat_feature_messages.author_id' then 'keep'
   when 'chat_feature_releases.approved_by' then 'keep'
   when 'chat_message_actions.actor_id' then 'keep'
   when 'longboard_chat_search_budget.user_id' then 'keep'
   when 'member_people.chat_account_id' then 'keep'
   when 'reader_books.created_by' then 'keep'
   else null end;
  if decided is null then raise exception 'merge_unclassified_account_column: %.%',r.t,r.col; end if;
  table_name:=r.t; column_name:=r.col; action:=decided; return next;
 end loop;
end $$;

-- Current definition (20261111170000_chat_merge_linked_profiles.sql), plus #570 combining
-- chat_stage_attendees when both linked accounts have a row for the same broadcast.
create or replace function public.chat_merge_linked_profile(p_lb_account uuid) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare l public.chat_shortscout_membership_links; m public.chat_profile_merges; kept public.longboard_chat_members;
 retired public.longboard_chat_members; v_mode text; ss uuid; k uuid; r uuid; col record; res jsonb;
 moved integer:=0; removed integer:=0; v_detail jsonb:='{}'; c record; other uuid; target public.longboard_chat_conversations; n integer;
 rerun boolean:=false; placeholder uuid; k_last timestamptz; r_last timestamptz; take_retired boolean:=false; k_name text; k_avatar text;
begin
 set local lock_timeout = '5s';
 perform pg_advisory_xact_lock(hashtextextended('chat-profile-merge:'||p_lb_account::text,0));
 select * into l from public.chat_shortscout_membership_links where lb_account_id=p_lb_account for update;
 if not found or l.revoked_at is not null then raise exception 'merge_link_not_active'; end if;
 if not exists(select 1 from public.chat_accounts a join public.profiles p on p.id=a.longboard_user_id where a.id=l.lb_account_id and a.id=a.longboard_user_id)
  or not exists(select 1 from public.chat_accounts where id=l.source_account_id and longboard_user_id is null)
 then raise exception 'merge_accounts_invalid'; end if;
 if exists(select 1 from public.chat_bot_accounts where account_id in (l.lb_account_id,l.source_account_id)) then raise exception 'merge_bot_account'; end if;
 ss:=l.source_account_id;
 select * into m from public.chat_profile_merges where lb_account_id=p_lb_account and undone_at is null for update;
 if found then
  rerun:=true; v_mode:=m.mode; k:=m.kept_member_id; r:=m.retired_member_id;
 else
  select * into kept from public.longboard_chat_members where user_id=l.lb_account_id for update;
  select * into retired from public.longboard_chat_members where user_id=ss for update;
  if kept.merged_into is not null then raise exception 'merge_kept_profile_retired'; end if;
  v_mode:=case when kept.id is not null and retired.id is not null then 'merge' when retired.id is not null then 'adopt' else 'attach' end;
  k:=coalesce(kept.id,retired.id); r:=case when v_mode='merge' then retired.id end;
  insert into public.chat_profile_merges(mode,lb_account_id,source_account_id,kept_member_id,retired_member_id,kept_name,retired_name)
  values(v_mode,l.lb_account_id,ss,k,r,coalesce(kept.display_name,retired.display_name),case when v_mode='merge' then retired.display_name end)
  returning * into m;
 end if;
 if r is not null then perform 1 from public.longboard_chat_members where id in (k,r) for update; end if;
 if v_mode='merge' and not rerun then
  -- Which name and picture stay: the profile posted from most recently (before anything moves).
  k_last:=greatest((select max(created_at) from public.longboard_chat_messages where member_id=k),
   (select max(created_at) from public.longboard_chat_direct_messages where sender_id=k));
  r_last:=greatest((select max(created_at) from public.longboard_chat_messages where member_id=r),
   (select max(created_at) from public.longboard_chat_direct_messages where sender_id=r));
  take_retired:=r_last is not null and (k_last is null or r_last>k_last);
  update public.chat_profile_merges set name_from=case when take_retired then 'shortscout' else 'longboard' end,
   kept_name=case when take_retired then retired.display_name else kept.display_name end,
   retired_name=case when take_retired then kept.display_name else retired.display_name end
  where id=m.id returning * into m;
 end if;

 -- Triggers off for this transaction only: no guard, notification, push or cascade on old rows.
 set local session_replication_role = replica;

 if v_mode='adopt' and not rerun then
  -- The ShortScout profile is the only one: it moves to the Longboard account as it is.
  moved:=moved+public.chat_merge_set(m.id,'public.longboard_chat_members','user_id',to_jsonb(l.lb_account_id),format('id=%L',k));
 end if;

 if r is not null then
  -- -- Collisions that need more than "keep the Longboard row" --
  -- Blocks between the two profiles.
  removed:=removed+public.chat_merge_delete(m.id,'public.longboard_chat_blocks',format('(blocker_id=%L and blocked_id=%L) or (blocker_id=%2$L and blocked_id=%1$L)',k,r));
  -- A like or reaction stays on if either profile had it on.
  moved:=moved+public.chat_merge_set(m.id,'public.longboard_chat_reactions','active','true'::jsonb,
   format('guest_id=%L and not active and message_id in (select message_id from public.longboard_chat_reactions where guest_id=%L and active)',k,r));
  moved:=moved+public.chat_merge_set(m.id,'public.chat_message_reaction_choices','active','true'::jsonb,
   format('member_id=%L and not active and exists(select 1 from public.chat_message_reaction_choices o where o.member_id=%L and o.active and o.emoji=chat_message_reaction_choices.emoji
     and o.room_message_id is not distinct from chat_message_reaction_choices.room_message_id and o.dm_message_id is not distinct from chat_message_reaction_choices.dm_message_id)',k,r));
  -- A single-choice poll both voted in keeps the Longboard vote.
  removed:=removed+public.chat_merge_delete(m.id,'public.chat_poll_votes',
   format('member_id=%L and poll_id in (select v.poll_id from public.chat_poll_votes v join public.chat_polls p on p.id=v.poll_id where v.member_id=%L and not p.multi)',r,k));
  -- A client id both profiles used (for retries) gets a fresh one rather than losing a message.
  moved:=moved+public.chat_merge_set(m.id,'public.longboard_chat_messages','client_id',to_jsonb(gen_random_uuid()),
   format('member_id=%L and client_id in (select client_id from public.longboard_chat_messages where member_id=%L and client_id is not null)',r,k));
  moved:=moved+public.chat_merge_set(m.id,'public.longboard_chat_direct_messages','client_id',to_jsonb(gen_random_uuid()),
   format('sender_id=%L and client_id in (select client_id from public.longboard_chat_direct_messages where sender_id=%L)',r,k));

  -- -- Direct messages --
  for c in select * from public.longboard_chat_conversations where r in (requester_id,recipient_id) order by created_at,id loop
   other:=case when c.requester_id=r then c.recipient_id else c.requester_id end;
   if other=k then
    -- A conversation between the two profiles would be with oneself: removed (kept in the log).
    removed:=removed+public.chat_merge_delete(m.id,'public.longboard_chat_conversations',format('id=%L',c.id));
    continue;
   end if;
   select * into target from public.longboard_chat_conversations
    where least(requester_id,recipient_id)=least(k,other) and greatest(requester_id,recipient_id)=greatest(k,other) for update;
   if target.id is null then continue; end if; -- moved with the other columns below
   -- Both profiles talked to this person: one conversation, the Longboard one.
   for col in select x.table_name, x.column_name from (values
     ('public.longboard_chat_direct_messages'::regclass,'conversation_id'),('public.chat_attachments'::regclass,'conversation_id'),
     ('public.chat_clarity_drafts'::regclass,'conversation_id'),('public.chat_favorites'::regclass,'conversation_id'),
     ('public.chat_conversation_pins'::regclass,'conversation_id'),('public.longboard_chat_reports'::regclass,'conversation_id')) x(table_name,column_name)
   loop
    res:=public.chat_merge_move(m.id,col.table_name,col.column_name,c.id,target.id);
    moved:=moved+(res->>'moved')::int; removed:=removed+(res->>'removed')::int;
   end loop;
   -- Read positions take the furthest; an accepted request stays accepted.
   moved:=moved+public.chat_merge_set(m.id,'public.longboard_chat_conversations',
    case when target.requester_id=k then 'requester_read_seq' else 'recipient_read_seq' end,
    to_jsonb(greatest(case when target.requester_id=k then target.requester_read_seq else target.recipient_read_seq end,case when c.requester_id=r then c.requester_read_seq else c.recipient_read_seq end)),
    format('id=%L',target.id));
   moved:=moved+public.chat_merge_set(m.id,'public.longboard_chat_conversations',
    case when target.requester_id=other then 'requester_read_seq' else 'recipient_read_seq' end,
    to_jsonb(greatest(case when target.requester_id=other then target.requester_read_seq else target.recipient_read_seq end,case when c.requester_id=other then c.requester_read_seq else c.recipient_read_seq end)),
    format('id=%L',target.id));
   if c.status='accepted' or (c.status='pending' and target.status='declined') then
    moved:=moved+public.chat_merge_set(m.id,'public.longboard_chat_conversations','status',to_jsonb(c.status),format('id=%L',target.id));
   end if;
   moved:=moved+public.chat_merge_set(m.id,'public.longboard_chat_conversations','updated_at',to_jsonb(greatest(c.updated_at,target.updated_at)),format('id=%L',target.id));
   removed:=removed+public.chat_merge_delete(m.id,'public.longboard_chat_conversations',format('id=%L',c.id));
  end loop;

  -- -- Every member-id column --
  for col in select * from public.chat_merge_member_columns() loop
   res:=public.chat_merge_move(m.id,col.table_name,col.column_name,r,k);
   if (res->>'moved')::int+(res->>'removed')::int>0 then v_detail:=v_detail||jsonb_build_object(col.table_name::text||'.'||col.column_name,res); end if;
   moved:=moved+(res->>'moved')::int; removed:=removed+(res->>'removed')::int;
  end loop;
 end if;

 -- -- The ShortScout account's own rows --
 -- Read positions take the furthest of the two.
 for c in select k2.room_slug, greatest(k2.through_seq,s2.through_seq) best from public.chat_room_reads k2
   join public.chat_room_reads s2 on s2.room_slug=k2.room_slug and s2.account_id=ss where k2.account_id=l.lb_account_id and s2.through_seq>k2.through_seq loop
  moved:=moved+public.chat_merge_set(m.id,'public.chat_room_reads','through_seq',to_jsonb(c.best),format('account_id=%L and room_slug=%L',l.lb_account_id,c.room_slug));
 end loop;
 -- #570: webinar attendance in the same broadcast combines onto the surviving account's row
 -- (earliest first_joined_at, latest last_seen_at, summed seconds, admin if either, surviving display_name).
 for c in select
   k2.notice_id,
   least(k2.first_joined_at, s2.first_joined_at) first_joined_at,
   greatest(k2.last_seen_at, s2.last_seen_at) last_seen_at,
   (k2.total_seconds + s2.total_seconds) total_seconds,
   (k2.is_admin or s2.is_admin) is_admin,
   least(k2.active_joined_at, s2.active_joined_at) active_joined_at,
   coalesce(array(select distinct s from unnest(k2.active_seats || s2.active_seats) s order by 1), '{}'::text[]) active_seats
  from public.chat_stage_attendees k2
  join public.chat_stage_attendees s2 on s2.notice_id=k2.notice_id and s2.account_id=ss
  where k2.account_id=l.lb_account_id
 loop
  moved:=moved+public.chat_merge_set(m.id,'public.chat_stage_attendees','first_joined_at',to_jsonb(c.first_joined_at),format('notice_id=%L and account_id=%L',c.notice_id,l.lb_account_id));
  moved:=moved+public.chat_merge_set(m.id,'public.chat_stage_attendees','last_seen_at',to_jsonb(c.last_seen_at),format('notice_id=%L and account_id=%L',c.notice_id,l.lb_account_id));
  moved:=moved+public.chat_merge_set(m.id,'public.chat_stage_attendees','total_seconds',to_jsonb(c.total_seconds),format('notice_id=%L and account_id=%L',c.notice_id,l.lb_account_id));
  moved:=moved+public.chat_merge_set(m.id,'public.chat_stage_attendees','is_admin',to_jsonb(c.is_admin),format('notice_id=%L and account_id=%L',c.notice_id,l.lb_account_id));
  if c.active_joined_at is not null then
   moved:=moved+public.chat_merge_set(m.id,'public.chat_stage_attendees','active_joined_at',to_jsonb(c.active_joined_at),format('notice_id=%L and account_id=%L',c.notice_id,l.lb_account_id));
  end if;
  moved:=moved+public.chat_merge_set(m.id,'public.chat_stage_attendees','active_seats',to_jsonb(c.active_seats),format('notice_id=%L and account_id=%L',c.notice_id,l.lb_account_id));
 end loop;
 for col in select * from public.chat_merge_account_columns() where action='move' loop
  res:=public.chat_merge_move(m.id,col.table_name,col.column_name,ss,l.lb_account_id);
  if (res->>'moved')::int+(res->>'removed')::int>0 then v_detail:=v_detail||jsonb_build_object(col.table_name::text||'.'||col.column_name,res); end if;
  moved:=moved+(res->>'moved')::int; removed:=removed+(res->>'removed')::int;
 end loop;
 if r is not null then
  -- A reaction alert for one's own message, now that both sides are the same person.
  removed:=removed+public.chat_merge_delete(m.id,'public.chat_reaction_notifications',format('account_id=%L and reactor_member_id=%L',l.lb_account_id,k));
 end if;
 -- Live ShortScout sign-ins carry on as the Longboard account, with ShortScout access only.
 n:=public.chat_merge_set(m.id,'public.chat_sessions','shortscout_only','true'::jsonb,format('account_id=%L and revoked_at is null and expires_at>now()',ss));
 n:=n+public.chat_merge_set(m.id,'public.chat_sessions','account_id',to_jsonb(l.lb_account_id),format('account_id=%L and revoked_at is null and expires_at>now()',ss));
 if n>0 then v_detail:=v_detail||jsonb_build_object('chat_sessions',n/2); end if;
 moved:=moved+n;

 -- The retired profile stays, marked, with an empty placeholder account (no rooms, no lists).
 if r is not null and not rerun then
  insert into public.chat_accounts default values returning id into placeholder;
  update public.chat_profile_merges set placeholder_account_id=placeholder where id=m.id;
  moved:=moved+public.chat_merge_set(m.id,'public.longboard_chat_members','merged_into',to_jsonb(k),format('id=%L',r));
  moved:=moved+public.chat_merge_set(m.id,'public.longboard_chat_members','merged_at',to_jsonb(now()),format('id=%L',r));
  moved:=moved+public.chat_merge_set(m.id,'public.longboard_chat_members','user_id',to_jsonb(placeholder),format('id=%L',r));
  if take_retired then
   -- The ShortScout name and picture were used last: the two rows swap them. The retired row's
   -- name is freed first (a temporary name), so the one-name-per-member rule holds at every step.
   k_name:=kept.display_name; k_avatar:=kept.avatar_path;
   perform public.chat_merge_set(m.id,'public.longboard_chat_members','display_name',to_jsonb(left('merged '||r::text,28)),format('id=%L',r));
   perform public.chat_merge_set(m.id,'public.longboard_chat_members','display_name',to_jsonb(retired.display_name),format('id=%L',k));
   perform public.chat_merge_set(m.id,'public.longboard_chat_members','avatar_path',coalesce(to_jsonb(retired.avatar_path),'null'::jsonb),format('id=%L',k));
   perform public.chat_merge_set(m.id,'public.longboard_chat_members','name_revision',to_jsonb(coalesce(kept.name_revision,0)+1),format('id=%L',k));
   perform public.chat_merge_set(m.id,'public.longboard_chat_members','display_name',to_jsonb(k_name),format('id=%L',r));
   perform public.chat_merge_set(m.id,'public.longboard_chat_members','avatar_path',coalesce(to_jsonb(k_avatar),'null'::jsonb),format('id=%L',r));
  end if;
  -- Both names in the kept profile's history (#439), so old tags and "was ..." still find them.
  perform public.chat_merge_insert(m.id,'public.chat_member_names',jsonb_build_object('member_id',k,'name_key',lower(nm),'display_name',nm))
  from unnest(array[kept.display_name,retired.display_name]) nm where to_regclass('public.chat_member_names') is not null;
 end if;

 set local session_replication_role = origin;
 -- The bell's counters, worked out again for both accounts.
 if to_regprocedure('public.chat_activity_counter_refresh_account(uuid,text)') is not null then
  perform public.chat_activity_counter_refresh_account(l.lb_account_id,null);
  perform public.chat_activity_counter_refresh_account(ss,null);
 end if;
 update public.chat_profile_merges set rows_moved=rows_moved+moved, rows_removed=rows_removed+removed,
  runs=runs+case when rerun then 1 else 0 end, detail=chat_profile_merges.detail||v_detail, updated_at=now()
 where id=m.id returning * into m;
 return jsonb_build_object('mergeId',m.id,'mode',m.mode,'kept',m.kept_name,'retired',m.retired_name,'rerun',rerun,
  'nameFrom',m.name_from,'moved',moved,'removed',removed,'detail',v_detail);
end $$;

revoke all on function
 public.chat_merge_account_columns(),
 public.chat_merge_linked_profile(uuid)
 from public, anon, authenticated, service_role;
