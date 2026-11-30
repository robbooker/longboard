-- #570 Webinar attendees: admins see who is watching during and after a broadcast.
--
-- Additive only (no existing functions or tables modified):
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
--
-- Rollback: supabase/rollbacks/20261207120000_chat_stage_attendees.down.sql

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
