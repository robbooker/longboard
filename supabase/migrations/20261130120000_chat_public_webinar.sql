-- #549 Public Webinar room ('public-webinar') and open email-code door ('public').
--
-- One new room (id 20, 'public-webinar'): live-video stage room with open chat, searchable,
-- summaries, embeddings, push notifications (same plumbing as 'webinars').
-- Access rule in ONE SQL function, public.chat_account_has_public_webinar: every signed-in
-- non-bot chat account that holds a Longboard profile, any paid ShortScout tier, or any active
-- entitlement in member_entitlements (including 'public-webinar', club, rockwell, future doors).
-- Bots follow only their allowed_rooms list; admins have every room.
--
-- Also adds:
--  * member_products / member_product_entitlements seed for 'public-webinar'
--  * 'public-door' in member_entitlements.granted_by (no purchase_id required)
--  * public.member_open_door_code_requests + public.claim_open_door_code_slot (durable per-IP
--    and global safety caps for open-door email codes)
--  * public.member_open_public_door_session (atomically creates/finds member_people, grants the
--    door's entitlement if missing, links chat_accounts and opens chat_sessions; refuses Longboard)
--  * public.chat_account_has_non_public_membership + guard in longboard_chat_dm_action so
--    public-only webinar guests cannot receive DM requests either.
--
-- Rollback: supabase/rollbacks/20261130120000_chat_public_webinar.down.sql.

-- Fail before changing anything if any replaced function, constraint or policy moved since #541.
do $$
declare
 fn record;
 chk record;
 actual text;
begin
 for fn in
  select * from (values
   ('chat_account_has_room',               '7c0ba2b9251819e154efe12516fdc04d', false),
   ('chat_account_room_recipient_eligible','435558d2afe93f841e6f64f9a5f44e55', false),
   ('chat_account_rooms',                  '556066c00ef6531069bd5346293c8c16', false),
   ('longboard_chat_room_member_count',    'b95997b9af290a32eae6a141f6869b40', false),
   ('longboard_chat_room_member_names',    '91058452c3a2a5c4ca30004fdc1116e0', false),
   ('longboard_chat_room_members',         'b9838152f8645ca3c7f40b3a0ddc9782', false),
   ('longboard_chat_room_members_ordered', '8d89107358c515ab9722674c26cd3865', false),
   ('queue_chat_push',                     '2600ec7440033b9a340d37f7b81ec018', false),
   ('search_longboard_chat',               'ae7675182200cb2319e7212ef0ae6a77', false),
   ('search_longboard_chat_semantic',      'f1185f3db598ac0ccbf3c26d327288fa', true),
   ('queue_longboard_chat_embedding',      '09a55a675390fa6a2c1ebcf220230b33', false),
   ('claim_longboard_chat_embeddings',     'd2f447e9727bb664d0994128c781655c', false),
   ('longboard_chat_dm_action',            '12cfd22e4f7c7cbcc10ebcf3fe32981c', false)
  ) as expected(name, hash, normalize_vector)
 loop
  select case when fn.normalize_vector
   then md5(replace(pg_get_functiondef(p.oid),'extensions.vector','vector'))
   else md5(pg_get_functiondef(p.oid)) end
  into actual
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname=fn.name;
  if actual is distinct from fn.hash then
   raise exception '20261130120000_chat_public_webinar: % is not the expected definition (got %, expected %)', fn.name, actual, fn.hash;
  end if;
 end loop;

 for chk in
  select * from (values
   ('longboard_chat_room_state',      'longboard_chat_room_slug_check',                    '25fc5d3732a87eb63abbf59949328d29'),
   ('chat_room_reads',                'chat_room_reads_room_slug_check',                   '25fc5d3732a87eb63abbf59949328d29'),
   ('chat_favorites',                 'chat_favorites_room_slug_check',                    '25fc5d3732a87eb63abbf59949328d29'),
   ('chat_conversation_pins',         'chat_conversation_pins_room_slug_check',            '546711460d5d9bb0baac9e3475e32014'),
   ('chat_room_notification_levels',  'chat_room_notification_levels_room_slug_check',     'd2c5f40a72e5a70b9a81402ad37f7861'),
   ('chat_login_requests',            'chat_login_requests_return_room_check',             '952ad3bc368ab606f4d43359d34e3904'),
   ('chat_attachments',               'chat_attachments_room_slug_check',                  '0b0231a5edbf8dc25feda05eef82dea2'),
   ('chat_room_mentions',             'chat_room_mentions_room_slug_check',                '849ff632b6fd8426ce783a16055cb06b'),
   ('chat_room_summary_cache',        'chat_room_summary_cache_room_slug_check',           '123de80e42412f4dc7ab26837de46a55'),
   ('chat_summary_deliveries',        'chat_summary_deliveries_room_slug_check',           '123de80e42412f4dc7ab26837de46a55'),
   ('member_entitlements',            'member_entitlements_granted_by_check',              '8a2a7b378ca6cb857b02dd023fedef69'),
   ('member_entitlements',            'member_entitlements_check',                         '2f83de0550ac3187f345acb64fb6e326')
  ) as expected(tbl, con, hash)
 loop
  select md5(pg_get_constraintdef(c.oid)) into actual
  from pg_constraint c join pg_class t on t.oid=c.conrelid join pg_namespace n on n.oid=t.relnamespace
  where n.nspname='public' and t.relname=chk.tbl and c.conname=chk.con;
  if actual is distinct from chk.hash then
   raise exception '20261130120000_chat_public_webinar: %.% is not the expected definition (got %, expected %)', chk.tbl, chk.con, actual, chk.hash;
  end if;
 end loop;

 select md5(qual) into actual from pg_policies
 where schemaname='public' and tablename='longboard_chat_messages' and policyname='members read chat messages';
 if actual is distinct from '4e5c2ee61c571f08e72d619fdc3616ab' then
  raise exception '20261130120000_chat_public_webinar: policy "members read chat messages" is not the expected definition (got %)', actual;
 end if;
end $$;

-- 1. Room-slug check constraints: add 'public-webinar'.
alter table public.longboard_chat_room_state drop constraint longboard_chat_room_slug_check;
alter table public.longboard_chat_room_state add constraint longboard_chat_room_slug_check
 CHECK ((room_slug = ANY (ARRAY['main'::text, 'social'::text, 'shortscout'::text, 'lb-announcements'::text, 'ss-announcements'::text, 'gainers'::text, 'lb-recordings'::text, 'ss-recordings'::text, 'whats-new'::text, 'developers'::text, 'admins'::text, 'lb-review'::text, 'club'::text, 'runner-watch'::text, 'ai-insights'::text, 'webinars'::text, 'club-recordings'::text, 'rockwell'::text, 'rockwell-announcements'::text, 'public-webinar'::text])));

alter table public.chat_room_reads drop constraint chat_room_reads_room_slug_check;
alter table public.chat_room_reads add constraint chat_room_reads_room_slug_check
 CHECK ((room_slug = ANY (ARRAY['main'::text, 'social'::text, 'shortscout'::text, 'lb-announcements'::text, 'ss-announcements'::text, 'gainers'::text, 'lb-recordings'::text, 'ss-recordings'::text, 'whats-new'::text, 'developers'::text, 'admins'::text, 'lb-review'::text, 'club'::text, 'runner-watch'::text, 'ai-insights'::text, 'webinars'::text, 'club-recordings'::text, 'rockwell'::text, 'rockwell-announcements'::text, 'public-webinar'::text])));

alter table public.chat_favorites drop constraint chat_favorites_room_slug_check;
alter table public.chat_favorites add constraint chat_favorites_room_slug_check
 CHECK ((room_slug = ANY (ARRAY['main'::text, 'social'::text, 'shortscout'::text, 'lb-announcements'::text, 'ss-announcements'::text, 'gainers'::text, 'lb-recordings'::text, 'ss-recordings'::text, 'whats-new'::text, 'developers'::text, 'admins'::text, 'lb-review'::text, 'club'::text, 'runner-watch'::text, 'ai-insights'::text, 'webinars'::text, 'club-recordings'::text, 'rockwell'::text, 'rockwell-announcements'::text, 'public-webinar'::text])));

alter table public.chat_conversation_pins drop constraint chat_conversation_pins_room_slug_check;
alter table public.chat_conversation_pins add constraint chat_conversation_pins_room_slug_check
 CHECK (((room_slug IS NULL) OR (room_slug = ANY (ARRAY['main'::text, 'social'::text, 'shortscout'::text, 'lb-announcements'::text, 'ss-announcements'::text, 'gainers'::text, 'lb-recordings'::text, 'ss-recordings'::text, 'whats-new'::text, 'developers'::text, 'admins'::text, 'lb-review'::text, 'club'::text, 'runner-watch'::text, 'ai-insights'::text, 'webinars'::text, 'club-recordings'::text, 'rockwell'::text, 'rockwell-announcements'::text, 'public-webinar'::text]))));

alter table public.chat_room_notification_levels drop constraint chat_room_notification_levels_room_slug_check;
alter table public.chat_room_notification_levels add constraint chat_room_notification_levels_room_slug_check
 CHECK ((room_slug = ANY (ARRAY['main'::text, 'social'::text, 'shortscout'::text, 'gainers'::text, 'lb-announcements'::text, 'ss-announcements'::text, 'lb-recordings'::text, 'ss-recordings'::text, 'whats-new'::text, 'developers'::text, 'admins'::text, 'lb-review'::text, 'club'::text, 'runner-watch'::text, 'ai-insights'::text, 'webinars'::text, 'club-recordings'::text, 'rockwell'::text, 'rockwell-announcements'::text, 'public-webinar'::text])));

alter table public.chat_login_requests drop constraint chat_login_requests_return_room_check;
alter table public.chat_login_requests add constraint chat_login_requests_return_room_check
 CHECK ((return_room = ANY (ARRAY['main'::text, 'social'::text, 'shortscout'::text, 'lb-announcements'::text, 'ss-announcements'::text, 'gainers'::text, 'lb-recordings'::text, 'ss-recordings'::text, 'whats-new'::text, 'developers'::text, 'admins'::text, 'lb-review'::text, 'club'::text, 'runner-watch'::text, 'ai-insights'::text, 'webinars'::text, 'club-recordings'::text, 'rockwell'::text, 'rockwell-announcements'::text, 'public-webinar'::text])));

alter table public.chat_attachments drop constraint chat_attachments_room_slug_check;
alter table public.chat_attachments add constraint chat_attachments_room_slug_check
 CHECK ((room_slug = ANY (ARRAY['main'::text, 'social'::text, 'shortscout'::text, 'lb-announcements'::text, 'ss-announcements'::text, 'lb-recordings'::text, 'ss-recordings'::text, 'whats-new'::text, 'developers'::text, 'admins'::text, 'lb-review'::text, 'runner-watch'::text, 'club'::text, 'ai-insights'::text, 'webinars'::text, 'club-recordings'::text, 'rockwell'::text, 'rockwell-announcements'::text, 'public-webinar'::text])));

alter table public.chat_room_mentions drop constraint chat_room_mentions_room_slug_check;
alter table public.chat_room_mentions add constraint chat_room_mentions_room_slug_check
 CHECK ((room_slug = ANY (ARRAY['main'::text, 'social'::text, 'shortscout'::text, 'lb-announcements'::text, 'ss-announcements'::text, 'lb-recordings'::text, 'ss-recordings'::text, 'developers'::text, 'admins'::text, 'lb-review'::text, 'runner-watch'::text, 'club'::text, 'ai-insights'::text, 'webinars'::text, 'club-recordings'::text, 'rockwell'::text, 'rockwell-announcements'::text, 'public-webinar'::text])));

alter table public.chat_room_summary_cache drop constraint chat_room_summary_cache_room_slug_check;
alter table public.chat_room_summary_cache add constraint chat_room_summary_cache_room_slug_check
 CHECK ((room_slug = ANY (ARRAY['main'::text, 'social'::text, 'shortscout'::text, 'developers'::text, 'admins'::text, 'lb-review'::text, 'runner-watch'::text, 'webinars'::text, 'rockwell'::text, 'public-webinar'::text])));

alter table public.chat_summary_deliveries drop constraint chat_summary_deliveries_room_slug_check;
alter table public.chat_summary_deliveries add constraint chat_summary_deliveries_room_slug_check
 CHECK ((room_slug = ANY (ARRAY['main'::text, 'social'::text, 'shortscout'::text, 'developers'::text, 'admins'::text, 'lb-review'::text, 'runner-watch'::text, 'webinars'::text, 'rockwell'::text, 'public-webinar'::text])));

insert into public.longboard_chat_room_state(id,room_slug) values(20,'public-webinar');

-- 2. Entitlement seed & 'public-door' grant origin (no purchase_id required).
insert into public.member_products(key,name) values('public-webinar','Public Webinar') on conflict (key) do nothing;
insert into public.member_product_entitlements(product_key,entitlement_key) values('public-webinar','public-webinar') on conflict do nothing;

alter table public.member_entitlements drop constraint member_entitlements_granted_by_check;
alter table public.member_entitlements add constraint member_entitlements_granted_by_check
 CHECK ((granted_by = ANY (ARRAY['stripe'::text, 'admin'::text, 'public-door'::text])));

alter table public.member_entitlements drop constraint member_entitlements_check;
alter table public.member_entitlements add constraint member_entitlements_check
 CHECK (((granted_by = ANY (ARRAY['admin'::text, 'public-door'::text])) OR (purchase_id IS NOT NULL)));

-- 3. Direct-read RLS policy: 'public-webinar' is readable by admins and every Longboard profile (same as 'webinars').
alter policy "members read chat messages" on public.longboard_chat_messages
 using ((EXISTS ( SELECT 1
   FROM profiles p
  WHERE ((p.id = ( SELECT auth.uid() AS uid)) AND (((p.role = 'admin'::text) AND (longboard_chat_messages.room_slug = ANY (ARRAY['main'::text, 'social'::text, 'shortscout'::text, 'lb-announcements'::text, 'ss-announcements'::text, 'gainers'::text, 'lb-recordings'::text, 'ss-recordings'::text, 'whats-new'::text, 'developers'::text, 'admins'::text, 'lb-review'::text, 'club'::text, 'runner-watch'::text, 'ai-insights'::text, 'webinars'::text, 'club-recordings'::text, 'rockwell'::text, 'rockwell-announcements'::text, 'public-webinar'::text]))) OR (longboard_chat_messages.room_slug = ANY (ARRAY['social'::text, 'gainers'::text, 'whats-new'::text, 'developers'::text, 'lb-review'::text, 'club'::text, 'runner-watch'::text, 'webinars'::text, 'public-webinar'::text])) OR ((longboard_chat_messages.room_slug = 'main'::text) AND (EXISTS ( SELECT 1
           FROM user_tags t
          WHERE ((t.user_id = p.id) AND (t.tag = ANY (ARRAY['boardroom-cohort-1'::text, 'boardroom-cohort-2'::text])))))))))));

-- 4. #549 THE PUBLIC WEBINAR RULE, in one place.
-- True when the account is NOT a bot AND proves a real membership or active entitlement:
--  * a Longboard profile (public.profiles), OR
--  * any paid ShortScout tier (monthly, annual, lifetime, mastermind), OR
--  * any active (non-revoked, started, non-expired) entitlement in member_entitlements
--    (covers 'public-webinar', club, rockwell, and future doors).
-- An orphaned chat_accounts row whose membership lapsed or whose entitlement was revoked gets false.
-- Admins and bot accounts are decided before this is asked in chat_account_has_room / chat_account_rooms.
-- The app's copy of the rule: publicWebinarRoomAccess in lib/chatAccess.ts.
create function public.chat_account_has_public_webinar(p_account uuid, p_recipient boolean default false) returns boolean
language sql stable security invoker set search_path='' as $$
 select not exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account)
  and (
   exists(select 1 from public.profiles where id=p_account)
   or coalesce(
    case when p_recipient then public.chat_shortscout_recipient_identity(p_account)
         else public.chat_shortscout_identity(p_account) end->>'membership_level',
    ''
   ) in ('monthly','annual','lifetime','mastermind')
   or cardinality(public.member_account_entitlements(p_account)) > 0
  );
$$;

-- #549 Whether an account holds a real membership or entitlement beyond 'public-webinar'.
-- Used to keep public-only webinar guests out of Direct Messages, Reader, and file attachments.
-- The app's copy of the rule: hasNonPublicMembership in lib/chatAccess.ts.
create function public.chat_account_has_non_public_membership(p_account uuid) returns boolean
language sql stable security invoker set search_path='' as $$
 select not exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account)
  and (
   exists(select 1 from public.profiles where id=p_account)
   or coalesce(public.chat_shortscout_identity(p_account)->>'membership_level','') in ('monthly','annual','lifetime','mastermind')
   or exists(
    select 1 from unnest(public.member_account_entitlements(p_account)) as k
    where k <> 'public-webinar'
   )
  );
$$;

revoke all on function public.chat_account_has_public_webinar(uuid,boolean),
 public.chat_account_has_non_public_membership(uuid) from public,anon,authenticated;
grant execute on function public.chat_account_has_public_webinar(uuid,boolean),
 public.chat_account_has_non_public_membership(uuid) to service_role;

-- 5. Durable open-door code-request rate limits (per-IP and global caps across serverless instances).
create table public.member_open_door_code_requests(
 id uuid primary key default gen_random_uuid(),
 door text not null check (door ~ '^[a-z0-9][a-z0-9-]{1,40}$'),
 ip_hash text not null check (ip_hash ~ '^[0-9a-f]{64}$'),
 created_at timestamptz not null default now()
);
create index member_open_door_code_requests_door_created_idx
 on public.member_open_door_code_requests(door, created_at desc);
create index member_open_door_code_requests_door_ip_created_idx
 on public.member_open_door_code_requests(door, ip_hash, created_at desc);
alter table public.member_open_door_code_requests enable row level security;
revoke all on table public.member_open_door_code_requests from public,anon,authenticated;
grant select,insert,delete on table public.member_open_door_code_requests to service_role;

create function public.claim_open_door_code_slot(
 p_door text,
 p_ip_hash text,
 p_ip_limit integer,
 p_global_limit integer,
 p_window_seconds integer default 3600
) returns text
language plpgsql security invoker set search_path='' as $$
declare
 since_at timestamptz;
 prune_before timestamptz;
 global_count integer;
 ip_count integer;
begin
 if p_door is null or p_door !~ '^[a-z0-9][a-z0-9-]{1,40}$' then raise exception 'invalid_door'; end if;
 if p_ip_hash is null or p_ip_hash !~ '^[0-9a-f]{64}$' then raise exception 'invalid_ip_hash'; end if;
 if p_ip_limit is null or p_ip_limit < 1 or p_global_limit is null or p_global_limit < 1
  or p_window_seconds is null or p_window_seconds < 1 then raise exception 'invalid_limit'; end if;
 perform pg_advisory_xact_lock(hashtextextended('open-door-code:' || p_door, 0));
 since_at := now() - make_interval(secs => p_window_seconds);
 prune_before := now() - make_interval(secs => greatest(p_window_seconds, 3600) * 2);
 delete from public.member_open_door_code_requests where door=p_door and created_at < prune_before;
 select count(*)::integer into global_count
  from public.member_open_door_code_requests
  where door=p_door and created_at > since_at;
 if global_count >= p_global_limit then return 'global_rate_limited'; end if;
 select count(*)::integer into ip_count
  from public.member_open_door_code_requests
  where door=p_door and ip_hash=p_ip_hash and created_at > since_at;
 if ip_count >= p_ip_limit then return 'ip_rate_limited'; end if;
 insert into public.member_open_door_code_requests(door,ip_hash) values(p_door,p_ip_hash);
 return 'ok';
end $$;

-- 6. Open-door sign-in after code verification: creates/updates member_people, grants the door's
-- entitlement if missing (granted_by = 'public-door'), links chat_accounts and opens chat_sessions.
-- Refuses Longboard accounts so they sign in with Longboard instead.
create function public.member_open_public_door_session(
 p_email text,
 p_name text,
 p_entitlement text,
 p_note text,
 p_session_hash text,
 p_expires_at timestamptz
) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
 v_email text;
 v_name text;
 v_note text;
 v_product text;
 person public.member_people;
 account uuid;
begin
 if p_session_hash is null or p_session_hash !~ '^[0-9a-f]{64}$' then raise exception 'invalid_session'; end if;
 if p_entitlement is null or p_entitlement !~ '^[a-z0-9][a-z0-9-]{1,40}$' then raise exception 'invalid_entitlement'; end if;
 v_email := lower(btrim(coalesce(p_email,'')));
 if v_email = '' or char_length(v_email) > 320 then raise exception 'invalid_email'; end if;
 v_name := nullif(btrim(coalesce(p_name,'')),'');
 v_note := nullif(left(btrim(coalesce(p_note,'')), 500),'');
 if exists(select 1 from public.profiles where lower(btrim(email))=v_email) then
  return jsonb_build_object('status','longboard_account');
 end if;
 perform pg_advisory_xact_lock(hashtextextended('public-door-email:' || v_email, 0));
 select * into person from public.member_people where email=v_email for update;
 if not found then
  insert into public.member_people(email,name) values(v_email,v_name) returning * into person;
 elsif person.name is null and v_name is not null then
  update public.member_people set name=v_name,updated_at=now() where id=person.id returning * into person;
 end if;
 if not exists(
  select 1 from public.member_entitlements e
  where e.person_id=person.id and e.entitlement_key=p_entitlement
   and e.revoked_at is null and e.starts_at<=now() and (e.ends_at is null or e.ends_at>now())
 ) then
  select key into v_product from public.member_products where key=p_entitlement;
  insert into public.member_entitlements(person_id,entitlement_key,product_key,granted_by,note)
  values(person.id,p_entitlement,v_product,'public-door',v_note);
 end if;
 account := person.chat_account_id;
 if account is null then
  insert into public.chat_accounts default values returning id into account;
  update public.member_people set chat_account_id=account,linked_at=now(),updated_at=now() where id=person.id;
 end if;
 insert into public.chat_sessions(token_hash,account_id,expires_at) values(p_session_hash,account,p_expires_at);
 return jsonb_build_object(
  'status','ok',
  'account',account,
  'member',exists(select 1 from public.longboard_chat_members m where m.user_id=account),
  'name',person.name
 );
end $$;

revoke all on function public.claim_open_door_code_slot(text,text,integer,integer,integer),
 public.member_open_public_door_session(text,text,text,text,text,timestamptz) from public,anon,authenticated;
grant execute on function public.claim_open_door_code_slot(text,text,integer,integer,integer),
 public.member_open_public_door_session(text,text,text,text,text,timestamptz) to service_role;

-- 7. Room access & room-list functions: add 'public-webinar' via public.chat_account_has_public_webinar.
CREATE OR REPLACE FUNCTION public.chat_account_has_room(p_account uuid, p_room text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
 SET plan_cache_mode TO 'force_generic_plan'
AS $function$
begin
 return (
with tier as (select public.chat_shortscout_identity(p_account)->>'membership_level' value) select case
 when p_room not in ('main','social','shortscout','lb-announcements','lb-recordings','ss-announcements','ss-recordings','gainers','whats-new','developers','lb-review','club','runner-watch','admins','ai-insights','webinars','club-recordings','rockwell','rockwell-announcements','public-webinar') or p_room is null then false
 -- #332: only admins, and never a bot, whatever its list says. Checked before every other rule.
 when p_room='admins' then not exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account) and exists(select 1 from public.chat_accounts a join public.profiles p on p.id=a.longboard_user_id where a.id=p_account and p.role='admin')
 -- #330: a bot account has only its listed rooms. Checked before the admin rule, so nothing overrides it.
 when exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account) then exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account and p_room=any(b.allowed_rooms))
 when exists(select 1 from public.chat_accounts a join public.profiles p on p.id=a.longboard_user_id where a.id=p_account and p.role='admin') then true
 when p_room in ('main','lb-announcements','lb-recordings') then exists(
  select 1 from public.chat_accounts a join public.profiles p on p.id=a.longboard_user_id join public.user_tags t on t.user_id=p.id
  where a.id=p_account and t.tag in ('boardroom-cohort-1','boardroom-cohort-2'))
 when p_room in ('social','gainers','whats-new','developers','lb-review','club','runner-watch','webinars','club-recordings') then exists(select 1 from public.profiles where id=p_account)
  or exists(select 1 from tier where value in ('monthly','annual','lifetime','mastermind'))
  -- #384: Booker Stock Club members. Read only when the rules above said no.
  or (p_room='gainers' and public.member_account_has_entitlement(p_account,'gainers'))
  -- #386: Booker Stock Club room: the club-room entitlement, or the Gainers rule (also the 'gainers'
  -- entitlement), so every current Gainers member keeps it.
  -- #537: Webinars and the club's recordings room have exactly the club's rule.
  or (p_room in ('club','webinars','club-recordings') and (public.member_account_has_entitlement(p_account,'club-room') or public.member_account_has_entitlement(p_account,'gainers')))
 -- #541: the two Rockwell rooms. One rule for both, kept in public.chat_account_has_rockwell.
 when p_room in ('rockwell','rockwell-announcements') then public.chat_account_has_rockwell(p_account)
 -- #549: Public Webinar: every signed-in non-bot with a membership or active entitlement.
 when p_room='public-webinar' then public.chat_account_has_public_webinar(p_account)
 when p_room in ('shortscout','ss-announcements','ss-recordings','ai-insights') then exists(select 1 from tier where value='mastermind')
 else false end
 );
end
$function$
;

CREATE OR REPLACE FUNCTION public.chat_account_room_recipient_eligible(p_account uuid, p_room text)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select case
 when p_room not in ('main','social','shortscout','lb-announcements','lb-recordings','ss-announcements','ss-recordings','gainers','whats-new','developers','lb-review','club','runner-watch','admins','ai-insights','webinars','club-recordings','rockwell','rockwell-announcements','public-webinar') or p_room is null then false
 -- #332: only admins, and never a bot, whatever its list says. Checked before every other rule.
 when p_room='admins' then not exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account) and exists(select 1 from public.chat_accounts a join public.profiles p on p.id=a.longboard_user_id where a.id=p_account and p.role='admin')
 -- #330: a bot account has only its listed rooms. Checked before the admin rule, so nothing overrides it.
 when exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account) then exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account and p_room=any(b.allowed_rooms))
 when exists(select 1 from public.chat_accounts a join public.profiles p on p.id=a.longboard_user_id where a.id=p_account and p.role='admin') then true
 when p_room in ('main','lb-announcements','lb-recordings') then exists(
  select 1 from public.chat_accounts a join public.profiles p on p.id=a.longboard_user_id join public.user_tags t on t.user_id=p.id
  where a.id=p_account and t.tag in ('boardroom-cohort-1','boardroom-cohort-2'))
 when p_room in ('social','gainers','whats-new','developers','lb-review','club','runner-watch','webinars','club-recordings') then exists(select 1 from public.profiles where id=p_account)
  or coalesce(public.chat_shortscout_recipient_identity(p_account)->>'membership_level','') in ('monthly','annual','lifetime','mastermind')
  -- #384: Booker Stock Club members.
  or (p_room='gainers' and public.member_account_has_entitlement(p_account,'gainers'))
  -- #386: Booker Stock Club room: the club-room entitlement, or the Gainers rule (also the 'gainers'
  -- entitlement), so every current Gainers member keeps it.
  -- #537: Webinars and the club's recordings room have exactly the club's rule.
  or (p_room in ('club','webinars','club-recordings') and (public.member_account_has_entitlement(p_account,'club-room') or public.member_account_has_entitlement(p_account,'gainers')))
 -- #541: the two Rockwell rooms. One rule for both, kept in public.chat_account_has_rockwell.
 when p_room in ('rockwell','rockwell-announcements') then public.chat_account_has_rockwell(p_account,true)
 -- #549: Public Webinar: recipient form of the rule.
 when p_room='public-webinar' then public.chat_account_has_public_webinar(p_account,true)
 when p_room in ('shortscout','ss-announcements','ss-recordings','ai-insights') then coalesce(public.chat_shortscout_recipient_identity(p_account)->>'membership_level','')='mastermind'
 else false end;
$function$
;

CREATE OR REPLACE FUNCTION public.chat_account_rooms(p_account uuid, p_rooms text[])
 RETURNS text[]
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
 SET plan_cache_mode TO 'force_generic_plan'
AS $function$
begin
 -- The rooms of p_rooms that chat_account_has_room(p_account, room) allows, in order. The same rule
 -- as chat_account_has_room; each fact is read once, and only if a room needs it.
 return (
 with tier as materialized (select public.chat_shortscout_identity(p_account)->>'membership_level' value),
 bot as materialized (select b.allowed_rooms from public.chat_bot_accounts b where b.account_id=p_account),
 admin as materialized (select exists(select 1 from public.chat_accounts a join public.profiles p on p.id=a.longboard_user_id where a.id=p_account and p.role='admin') yes),
 cohort as materialized (select exists(
  select 1 from public.chat_accounts a join public.profiles p on p.id=a.longboard_user_id join public.user_tags t on t.user_id=p.id
  where a.id=p_account and t.tag in ('boardroom-cohort-1','boardroom-cohort-2')) yes),
 profile as materialized (select exists(select 1 from public.profiles where id=p_account) yes),
 -- #541: the Rockwell rule (public.chat_account_has_rockwell), read once and only if a Rockwell room is asked for.
 rockwell as materialized (select public.chat_account_has_rockwell(p_account) yes),
 -- #549: the Public Webinar rule (public.chat_account_has_public_webinar), read once.
 public_webinar as materialized (select public.chat_account_has_public_webinar(p_account) yes)
 select coalesce(array(select u.room from unnest(p_rooms) with ordinality u(room,ord) where case
  when u.room not in ('main','social','shortscout','lb-announcements','lb-recordings','ss-announcements','ss-recordings','gainers','whats-new','developers','lb-review','club','runner-watch','admins','ai-insights','webinars','club-recordings','rockwell','rockwell-announcements','public-webinar') or u.room is null then false
  -- #332: only admins, and never a bot, whatever its list says. Checked before every other rule.
  when u.room='admins' then not exists(select 1 from bot) and (select yes from admin)
  -- #330: a bot account has only its listed rooms. Checked before the admin rule, so nothing overrides it.
  when exists(select 1 from bot) then exists(select 1 from bot where u.room=any(bot.allowed_rooms))
  when (select yes from admin) then true
  when u.room in ('main','lb-announcements','lb-recordings') then (select yes from cohort)
  when u.room in ('social','gainers','whats-new','developers','lb-review','club','runner-watch','webinars','club-recordings') then (select yes from profile)
   or exists(select 1 from tier where value in ('monthly','annual','lifetime','mastermind'))
   -- #384: Booker Stock Club members. Read only when the rules above said no.
   or (u.room='gainers' and public.member_account_has_entitlement(p_account,'gainers'))
   -- #386: the club-room entitlement, or the Gainers rule (also the 'gainers' entitlement).
   -- #537: Webinars and the club's recordings room have exactly the club's rule.
   or (u.room in ('club','webinars','club-recordings') and (public.member_account_has_entitlement(p_account,'club-room') or public.member_account_has_entitlement(p_account,'gainers')))
  -- #541: the two Rockwell rooms. One rule for both.
  when u.room in ('rockwell','rockwell-announcements') then (select yes from rockwell)
  -- #549: Public Webinar.
  when u.room='public-webinar' then (select yes from public_webinar)
  when u.room in ('shortscout','ss-announcements','ss-recordings','ai-insights') then exists(select 1 from tier where value='mastermind')
  else false end
  order by u.ord),'{}'::text[])
 );
end
$function$
;

CREATE OR REPLACE FUNCTION public.longboard_chat_room_member_count(p_user_id uuid, p_room text)
 RETURNS bigint
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare actor uuid; total bigint;
begin
 if p_room is null or p_room not in ('main','social','shortscout','lb-announcements','lb-recordings','ss-announcements','ss-recordings','gainers','whats-new','developers','lb-review','club','runner-watch','admins','ai-insights','webinars','club-recordings','rockwell','rockwell-announcements','public-webinar') then raise exception 'invalid_room'; end if;
 if not public.chat_account_has_room(p_user_id,p_room) then raise exception 'room_access_required'; end if;
 select m.id into actor from public.longboard_chat_members m where m.user_id=p_user_id;
 if actor is null then raise exception 'member_required'; end if;
 select count(*) into total from public.longboard_chat_members m
 where public.chat_account_room_recipient_eligible(m.user_id,p_room)
   and not exists(select 1 from public.chat_bot_accounts bot where bot.account_id=m.user_id)
   and not exists(select 1 from public.longboard_chat_blocks b where (b.blocker_id=actor and b.blocked_id=m.id) or (b.blocker_id=m.id and b.blocked_id=actor));
 return total;
end $function$
;

CREATE OR REPLACE FUNCTION public.longboard_chat_room_member_names(p_user_id uuid, p_room text, p_ids uuid[])
 RETURNS TABLE(id uuid, display_name text)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare actor uuid;
begin
 if p_room is null or p_room not in ('main','social','shortscout','lb-announcements','lb-recordings','ss-announcements','ss-recordings','gainers','whats-new','developers','lb-review','club','runner-watch','admins','ai-insights','webinars','club-recordings','rockwell','rockwell-announcements','public-webinar') then raise exception 'invalid_room'; end if;
 if p_ids is null or cardinality(p_ids) > 50 then raise exception 'invalid_query'; end if;
 if not public.chat_account_has_room(p_user_id,p_room) then raise exception 'room_access_required'; end if;
 select m.id into actor from public.longboard_chat_members m where m.user_id=p_user_id;
 if actor is null then raise exception 'member_required'; end if;
 return query
 select m.id, m.display_name from public.longboard_chat_members m
 where m.id = any(p_ids)
   and public.chat_account_room_recipient_eligible(m.user_id,p_room)
   and not exists(select 1 from public.longboard_chat_blocks b where (b.blocker_id=actor and b.blocked_id=m.id) or (b.blocker_id=m.id and b.blocked_id=actor))
 order by m.id;
end $function$
;

CREATE OR REPLACE FUNCTION public.longboard_chat_room_members(p_user_id uuid, p_room text, p_cursor uuid DEFAULT NULL::uuid, p_query text DEFAULT ''::text)
 RETURNS TABLE(id uuid, display_name text)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare actor uuid;
begin
 if p_room is null or p_room not in ('main','social','shortscout','lb-announcements','lb-recordings','ss-announcements','ss-recordings','gainers','whats-new','developers','lb-review','club','runner-watch','admins','ai-insights','webinars','club-recordings','rockwell','rockwell-announcements','public-webinar') then raise exception 'invalid_room'; end if;
 if p_query is null or char_length(p_query)>28 then raise exception 'invalid_query'; end if;
 if not public.chat_account_has_room(p_user_id,p_room) then raise exception 'room_access_required'; end if;
 select m.id into actor from public.longboard_chat_members m where m.user_id=p_user_id;
 if actor is null then raise exception 'member_required'; end if;
 return query
 select m.id,m.display_name from public.longboard_chat_members m
 where (p_cursor is null or m.id>p_cursor)
   and strpos(lower(m.display_name),lower(btrim(p_query)))>0
   and public.chat_account_room_recipient_eligible(m.user_id,p_room)
   and not exists(select 1 from public.longboard_chat_blocks b where (b.blocker_id=actor and b.blocked_id=m.id) or (b.blocker_id=m.id and b.blocked_id=actor))
 -- UUID keysets remain stable across name edits; the UI sorts the loaded names.
 order by m.id limit 51;
end $function$
;

CREATE OR REPLACE FUNCTION public.longboard_chat_room_members_ordered(p_user_id uuid, p_room text, p_query text DEFAULT ''::text, p_online_ids uuid[] DEFAULT '{}'::uuid[], p_after_rank integer DEFAULT NULL::integer, p_after_name text DEFAULT NULL::text, p_after_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(id uuid, display_name text, sort_rank integer, sort_name text)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare actor uuid;
begin
 if p_room is null or p_room not in ('main','social','shortscout','lb-announcements','lb-recordings','ss-announcements','ss-recordings','gainers','whats-new','developers','lb-review','club','runner-watch','admins','ai-insights','webinars','club-recordings','rockwell','rockwell-announcements','public-webinar') then raise exception 'invalid_room'; end if;
 if p_query is null or char_length(p_query)>28 or p_online_ids is null or cardinality(p_online_ids)>5000 then raise exception 'invalid_query'; end if;
 if ((p_after_rank is null and p_after_name is null and p_after_id is null) or
   (p_after_rank in (0,1) and p_after_name is not null and p_after_id is not null)) is not true then raise exception 'invalid_cursor'; end if;
 if not public.chat_account_has_room(p_user_id,p_room) then raise exception 'room_access_required'; end if;
 select m.id into actor from public.longboard_chat_members m where m.user_id=p_user_id;
 if actor is null then raise exception 'member_required'; end if;
 return query
 select m.id,m.display_name,case when m.id=any(p_online_ids) then 0 else 1 end,lower(m.display_name)
 from public.longboard_chat_members m
 where strpos(lower(m.display_name),lower(btrim(p_query)))>0
   and public.chat_account_room_recipient_eligible(m.user_id,p_room)
   and not exists(select 1 from public.longboard_chat_blocks b where (b.blocker_id=actor and b.blocked_id=m.id) or (b.blocker_id=m.id and b.blocked_id=actor))
   and (p_after_id is null or
     (case when m.id=any(p_online_ids) then 0 else 1 end,lower(m.display_name) collate "C",m.id) >
     (p_after_rank,p_after_name collate "C",p_after_id))
 order by case when m.id=any(p_online_ids) then 0 else 1 end,lower(m.display_name) collate "C",m.id
 limit 51;
end $function$
;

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
  if new.room_slug not in ('main','social','shortscout','developers','lb-review','runner-watch','admins','ai-insights','webinars','rockwell','public-webinar')
   and not (new.room_slug='club' and exists(select 1 from public.chat_stage_broadcasts b where b.notice_id=new.message_id))
  then return new;end if;
  insert into public.chat_push_jobs(subscription_id,kind,source_id) select id,'room',new.id from public.chat_push_subscriptions where account_id=new.account_id
   and not exists(select 1 from public.chat_room_notification_levels p where p.account_id=new.account_id and p.room_slug=new.room_slug and p.level='muted')
  on conflict do nothing;
 else
  select m.user_id into recipient from public.longboard_chat_conversations c join public.longboard_chat_members m on m.id=case when c.requester_id=new.sender_id then c.recipient_id else c.requester_id end where c.id=new.conversation_id and c.status='accepted';
  insert into public.chat_push_jobs(subscription_id,kind,source_id) select id,'dm',new.id from public.chat_push_subscriptions where account_id=recipient on conflict do nothing;
 end if;return new;
end $function$
;

CREATE OR REPLACE FUNCTION public.search_longboard_chat(p_query text, p_room text DEFAULT 'main'::text, p_before timestamp with time zone DEFAULT NULL::timestamp with time zone, p_before_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(id uuid, room_slug text, author_label text, body text, created_at timestamp with time zone)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
 select m.id,m.room_slug,m.author_label,m.body,m.created_at from public.longboard_chat_messages m
 where not m.removed and m.deleted_at is null and char_length(btrim(p_query)) between 2 and 200
 and m.room_slug in ('main','social','shortscout','developers','lb-review','runner-watch','webinars','rockwell','public-webinar','admins') and m.room_slug=any(case p_room when 'all' then array['main','social'] when 'lb-social' then array['main','social'] when 'ss-social' then array['shortscout','social'] else array[p_room] end)
 and m.search_document @@ websearch_to_tsquery('simple',p_query)
 and (p_before is null or (m.created_at,m.id)<(p_before,p_before_id))
 order by m.created_at desc,m.id desc limit 21;
$function$
;

CREATE OR REPLACE FUNCTION public.search_longboard_chat_semantic(p_query text, p_embedding extensions.vector, p_room text DEFAULT 'main'::text)
 RETURNS TABLE(id uuid, room_slug text, author_label text, body text, created_at timestamp with time zone)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
 with semantic as (
  select m.id,row_number() over(order by e.embedding <=> p_embedding,m.id) as rank
  from public.longboard_chat_embeddings e join public.longboard_chat_messages m on m.id=e.message_id
  where not m.removed and m.deleted_at is null and e.embedding is not null and e.model='text-embedding-3-small'
   and m.room_slug in ('main','social','shortscout','developers','lb-review','runner-watch','webinars','rockwell','public-webinar','admins') and m.room_slug=any(case p_room when 'all' then array['main','social'] when 'lb-social' then array['main','social'] when 'ss-social' then array['shortscout','social'] else array[p_room] end)
   and e.content_hash=md5(m.author_label || E'\n' || m.body)
   and e.embedding <=> p_embedding < 0.75
  order by e.embedding <=> p_embedding,m.id limit 40
 ), keywords as (
  select m.id,row_number() over(order by ts_rank_cd(m.search_document,websearch_to_tsquery('simple',p_query)) desc,m.created_at desc,m.id) as rank
  from public.longboard_chat_messages m
  where not m.removed and m.deleted_at is null and m.room_slug in ('main','social','shortscout','developers','lb-review','runner-watch','webinars','rockwell','public-webinar','admins') and m.room_slug=any(case p_room when 'all' then array['main','social'] when 'lb-social' then array['main','social'] when 'ss-social' then array['shortscout','social'] else array[p_room] end)
   and m.search_document @@ websearch_to_tsquery('simple',p_query)
  order by ts_rank_cd(m.search_document,websearch_to_tsquery('simple',p_query)) desc,m.created_at desc,m.id limit 40
 ), scores as (
  select coalesce(s.id,k.id) id,coalesce(1.0/(60+s.rank),0)+coalesce(1.0/(60+k.rank),0) score
  from semantic s full join keywords k on k.id=s.id
 ) select m.id,m.room_slug,m.author_label,m.body,m.created_at
 from scores s join public.longboard_chat_messages m on m.id=s.id
 where not m.removed and m.deleted_at is null and char_length(btrim(p_query)) between 2 and 200
 order by s.score desc,m.created_at desc,m.id limit 20;
$function$
;

CREATE OR REPLACE FUNCTION public.queue_longboard_chat_embedding()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
 if new.deleted_at is not null or new.removed or new.room_slug not in ('main','social','shortscout','developers','lb-review','runner-watch','webinars','rockwell','public-webinar','admins') then
  delete from public.longboard_chat_embeddings where message_id=new.id;
 else
  insert into public.longboard_chat_embeddings(message_id,content_hash)
  values(new.id,md5(new.author_label || E'\n' || new.body))
  on conflict(message_id) do update set content_hash=excluded.content_hash,embedding=null,
   lease_id=null,available_at=now(),attempts=0,indexed_at=null,input_tokens=0;
 end if;
 return new;
end; $function$
;

CREATE OR REPLACE FUNCTION public.claim_longboard_chat_embeddings()
 RETURNS TABLE(message_id uuid, content_hash text, lease_id uuid, content text)
 LANGUAGE sql
 SET search_path TO 'public'
AS $function$
 with pending as (
  select e.message_id from public.longboard_chat_embeddings e
  join public.longboard_chat_messages m on m.id=e.message_id
  where not m.removed and m.deleted_at is null and m.room_slug in ('main','social','shortscout','developers','lb-review','runner-watch','webinars','rockwell','public-webinar','admins')
   and e.content_hash=md5(m.author_label || E'\n' || m.body) and e.embedding is null and e.attempts<8 and e.available_at<=now()
  order by e.available_at,e.message_id limit 32 for update of e skip locked
 ), claimed as (
  update public.longboard_chat_embeddings e set lease_id=gen_random_uuid(),
   available_at=now()+interval '5 minutes',attempts=e.attempts+1
  from pending p where e.message_id=p.message_id
  returning e.message_id,e.content_hash,e.lease_id
 ) select c.message_id,c.content_hash,c.lease_id,m.author_label || E'\n' || m.body
 from claimed c join public.longboard_chat_messages m on m.id=c.message_id;
$function$
;

-- 8. #549: public-only webinar guests cannot receive DM requests either.
CREATE OR REPLACE FUNCTION public.longboard_chat_dm_action(p_user_id uuid, p_action text, p_target uuid DEFAULT NULL::uuid, p_body text DEFAULT NULL::text, p_client_id uuid DEFAULT NULL::uuid, p_value boolean DEFAULT NULL::boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  actor uuid; other uuid; other_account uuid; c public.longboard_chat_conversations;
  msg public.longboard_chat_direct_messages; allowed boolean; latest bigint;
begin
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
    if found then return jsonb_build_object('conversationId',c.id); end if;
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
    insert into public.longboard_chat_conversations(requester_id,recipient_id) values(actor,other) returning * into c;
  end if;
  insert into public.longboard_chat_direct_messages(conversation_id,sender_id,client_id,body) values(c.id,actor,p_client_id,btrim(p_body)) returning * into msg;
  update public.longboard_chat_conversations set updated_at=now(),
    requester_read_seq=case when requester_id=actor then msg.seq else requester_read_seq end,
    recipient_read_seq=case when recipient_id=actor then msg.seq else recipient_read_seq end
  where id=c.id;
  return jsonb_build_object('conversationId',c.id);
end;
$function$
;
