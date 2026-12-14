-- Automatically clear webinar chat comments from Booker Stock Club (`club`) after a broadcast
-- has been ended for at least 10 minutes (deferred sweep, never at close).
--
-- What this adds:
--  1. Extends public.chat_message_actions(action) check constraint to allow 'webinar_clear'
--     alongside 'edit', 'delete', 'admin_delete', using NOT VALID + VALIDATE CONSTRAINT so
--     adding the constraint does not hold an ACCESS EXCLUSIVE lock while scanning.
--  2. Adds nullable public.chat_stage_broadcasts.chat_cleared_at timestamptz and stamps
--     chat_cleared_at = now() on all pre-existing ended broadcasts (all rooms) so old
--     broadcasts from before this migration are never touched. Also adds a BEFORE UPDATE
--     trigger that resets chat_cleared_at to null if an ended broadcast is reopened
--     (ended_at NOT NULL -> NULL), covering the late-look reconnect path in
--     lib/chatStageNotify.ts (stageBroadcastVerdict) where a row cleared 10+ minutes after
--     ending can still be reopened if LiveKit started within 10 minutes of ended_at.
--  3. Adds public.clear_chat_club_webinar_chat(p_broadcast uuid) returns integer
--     (SECURITY DEFINER, search_path = '', service_role only):
--     - refuses (returns 0, leaves chat_cleared_at null) unless room_slug = 'club', ended_at
--       is set, ended_at < now() - interval '10 minutes', and chat_cleared_at is null;
--     - lower bound is greatest(started_at, created_at - interval '2 minutes');
--     - if ended_at - lower_bound > interval '8 hours', marks chat_cleared_at, raises WARNING
--       with the broadcast id, and returns 0 without deleting anything;
--     - deletes human, unpinned, non-notice messages in room 'club':
--       * chat admins (longboard_chat_members -> profiles.role = 'admin'): [lower, ended_at]
--         (no grace period so post-webinar admin recaps are kept);
--       * non-admins (including rows with no member row): [lower, now()] (capped before any
--         later club broadcast's window) so late-noticed ends still clear member comments;
--     - matches admin hard-delete semantics (ancestor locks, child-before-parent order,
--       FK cascades, event-stream tombstones, 'webinar_clear' audit rows with null actor_id,
--       and soft-deleted ancestor removed = true cleanup).
--  4. Adds public.clear_due_chat_club_webinar_chats() returns integer
--     (SECURITY DEFINER, search_path = '', service_role only) which sweeps all due ended
--     'club' broadcasts when no 'club' broadcast is currently open, retrying any prior
--     failed/unfinished clear on the next run.
--
-- Safe to run twice: MD5 drift guard on chat_message_actions_action_check accepts either the
-- exact pre-migration or exact post-migration definition and aborts before making any change
-- if the constraint has drifted.
-- Rollback: supabase/rollbacks/20261228120000_chat_club_webinar_clear.down.sql.

set lock_timeout = '5s';

do $$
declare
 c_action text;
 action_before constant text := md5($c$CHECK ((action = ANY (ARRAY['edit'::text, 'delete'::text, 'admin_delete'::text])))$c$);
 action_after constant text := md5($c$CHECK ((action = ANY (ARRAY['edit'::text, 'delete'::text, 'admin_delete'::text, 'webinar_clear'::text])))$c$);
begin
 select md5(pg_get_constraintdef(oid)) into c_action
 from pg_constraint
 where conrelid = 'public.chat_message_actions'::regclass
  and conname = 'chat_message_actions_action_check';
 if c_action is null or c_action not in (action_before, action_after) then
  raise exception '20261228120000_chat_club_webinar_clear: chat_message_actions_action_check is not the expected definition (got %, expected % or %)', c_action, action_before, action_after;
 end if;

 if c_action = action_before then
  alter table public.chat_message_actions
   drop constraint chat_message_actions_action_check,
   add constraint chat_message_actions_action_check
    check (action in ('edit', 'delete', 'admin_delete', 'webinar_clear')) not valid;
 end if;
end $$;

alter table public.chat_message_actions
 validate constraint chat_message_actions_action_check;

do $$
begin
 if not exists (
  select 1 from pg_attribute
  where attrelid = 'public.chat_stage_broadcasts'::regclass
   and attname = 'chat_cleared_at'
   and not attisdropped
 ) then
  alter table public.chat_stage_broadcasts add column chat_cleared_at timestamptz;
  -- Mark every already-ended broadcast (all rooms) as cleared so historical broadcasts
  -- from before this migration are never touched.
  update public.chat_stage_broadcasts
  set chat_cleared_at = now()
  where ended_at is not null;
 end if;
end $$;

create or replace function public.reset_chat_club_webinar_cleared()
 returns trigger
 language plpgsql
 security invoker
 set search_path = ''
as $function$
begin
 new.chat_cleared_at := null;
 return new;
end $function$;

drop trigger if exists chat_stage_broadcasts_reset_club_cleared on public.chat_stage_broadcasts;
create trigger chat_stage_broadcasts_reset_club_cleared
 before update of ended_at on public.chat_stage_broadcasts
 for each row
 when (old.ended_at is not null and new.ended_at is null)
 execute function public.reset_chat_club_webinar_cleared();

create or replace function public.clear_chat_club_webinar_chat(p_broadcast uuid)
 returns integer
 language plpgsql
 security definer
 set search_path = ''
as $function$
declare
 b public.chat_stage_broadcasts;
 v_now timestamptz := now();
 v_lower timestamptz;
 v_next_lower timestamptz;
 target record;
 m public.longboard_chat_messages;
 ancestor public.longboard_chat_messages;
 parent_id uuid;
 deleted_count integer := 0;
begin
 if p_broadcast is null then
  return 0;
 end if;

 select * into b
 from public.chat_stage_broadcasts
 where notice_id = p_broadcast
 for update;

 if not found
  or b.room_slug <> 'club'
  or b.ended_at is null
  or b.chat_cleared_at is not null
  or b.ended_at >= v_now - interval '10 minutes'
 then
  return 0;
 end if;

 v_lower := greatest(b.started_at, b.created_at - interval '2 minutes');

 if b.ended_at - v_lower > interval '8 hours' then
  update public.chat_stage_broadcasts
  set chat_cleared_at = v_now
  where notice_id = b.notice_id;
  raise warning 'clear_chat_club_webinar_chat: skipping broadcast % because window exceeds 8 hours (lower=%, ended_at=%)',
   b.notice_id, v_lower, b.ended_at;
  return 0;
 end if;

 -- If a later club broadcast exists, cap non-admin deletion before that broadcast's window
 -- so clearing an older stale-closed row never deletes comments from a later broadcast.
 select min(greatest(b2.started_at, b2.created_at - interval '2 minutes'))
 into v_next_lower
 from public.chat_stage_broadcasts b2
 where b2.room_slug = 'club'
  and b2.notice_id <> b.notice_id
  and b2.created_at > b.created_at
  and greatest(b2.started_at, b2.created_at - interval '2 minutes') > b.ended_at;

 -- Delete replies before their parents (reply depth descending) so tombstones preserve
 -- reply_to_id and ON DELETE SET NULL does not fire needlessly on rows being deleted together.
 for target in
  with recursive candidates as (
   select msg.id, msg.reply_to_id, msg.created_at
   from public.longboard_chat_messages msg
   where msg.room_slug = 'club'
    and msg.id <> b.notice_id
    and msg.bot_slug is null
    and msg.agent_id is null
    and msg.created_at >= v_lower
    and (
     -- Known and accepted: if a stream ends, an admin posts, and the stream resumes on the
     -- same row within 10 minutes, that admin post falls inside the final [v_lower, ended_at]
     -- window and is deleted.
     msg.created_at <= b.ended_at
     or (
      -- Non-admin posts up to the moment of clearing (members can only post while live, and
      -- a late-noticed end can leave their posts after ended_at). No member row = non-admin.
      msg.created_at <= v_now
      and (v_next_lower is null or msg.created_at < v_next_lower)
      and not (
       msg.member_id is not null
       and exists (
        select 1
        from public.longboard_chat_members cm
        join public.profiles pr on pr.id = cm.user_id
        where cm.id = msg.member_id and pr.role = 'admin'
       )
      )
     )
    )
    and not exists (
     select 1 from public.chat_room_message_pins p where p.message_id = msg.id
    )
  ),
  depths as (
   select c.id, c.reply_to_id, c.created_at, 0 as depth, array[c.id] as visited
   from candidates c
   union all
   select d.id, p.reply_to_id, d.created_at, d.depth + 1, d.visited || p.id
   from depths d
   join public.longboard_chat_messages p on p.id = d.reply_to_id
   where not p.id = any(d.visited)
  ),
  ordered as (
   select id, max(depth) as depth, min(created_at) as created_at
   from depths
   group by id
  )
  select id
  from ordered
  order by depth desc, created_at desc, id desc
 loop
  perform public.lock_chat_message_ancestors(target.id, 'club');
  select * into m
  from public.longboard_chat_messages msg
  where msg.id = target.id
   and msg.room_slug = 'club'
   and msg.id <> b.notice_id
   and msg.bot_slug is null
   and msg.agent_id is null
   and msg.created_at >= v_lower
   and (
    msg.created_at <= b.ended_at
    or (
     msg.created_at <= v_now
     and (v_next_lower is null or msg.created_at < v_next_lower)
     and not (
      msg.member_id is not null
      and exists (
       select 1
       from public.longboard_chat_members cm
       join public.profiles pr on pr.id = cm.user_id
       where cm.id = msg.member_id and pr.role = 'admin'
      )
     )
    )
   )
   and not exists (
    select 1 from public.chat_room_message_pins p where p.message_id = msg.id
   )
  for update;

  if not found then
   continue;
  end if;

  delete from public.longboard_chat_messages where id = m.id;
  insert into public.chat_message_actions(message_id, room_slug, actor_id, action)
  values (m.id, m.room_slug, null, 'webinar_clear');

  -- Same ancestor cleanup as admin hard delete: a soft-deleted ancestor stops occupying
  -- space once its last surviving reply disappears.
  parent_id := m.reply_to_id;
  while parent_id is not null loop
   select * into ancestor from public.longboard_chat_messages where id = parent_id for update;
   exit when not found
    or ancestor.deleted_at is null
    or ancestor.removed
    or exists (
     select 1 from public.longboard_chat_messages
     where reply_to_id = ancestor.id and not removed
    );
   update public.longboard_chat_messages
   set removed = true, revision = revision + 1
   where id = ancestor.id;
   parent_id := ancestor.reply_to_id;
  end loop;

  deleted_count := deleted_count + 1;
 end loop;

 update public.chat_stage_broadcasts
 set chat_cleared_at = v_now
 where notice_id = b.notice_id;

 return deleted_count;
end $function$;

create or replace function public.clear_due_chat_club_webinar_chats()
 returns integer
 language plpgsql
 security definer
 set search_path = ''
as $function$
declare
 b record;
 total_deleted integer := 0;
begin
 -- Never clear while a club broadcast is open.
 if exists (
  select 1 from public.chat_stage_broadcasts
  where room_slug = 'club' and ended_at is null
 ) then
  return 0;
 end if;

 for b in
  select notice_id
  from public.chat_stage_broadcasts
  where room_slug = 'club'
   and ended_at is not null
   and ended_at < now() - interval '10 minutes'
   and chat_cleared_at is null
  order by ended_at asc, notice_id asc
 loop
  total_deleted := total_deleted + public.clear_chat_club_webinar_chat(b.notice_id);
 end loop;

 return total_deleted;
end $function$;

revoke all on function
 public.clear_chat_club_webinar_chat(uuid),
 public.clear_due_chat_club_webinar_chats(),
 public.reset_chat_club_webinar_cleared()
from public, anon, authenticated;

grant execute on function
 public.clear_chat_club_webinar_chat(uuid),
 public.clear_due_chat_club_webinar_chats(),
 public.reset_chat_club_webinar_cleared()
to service_role;
