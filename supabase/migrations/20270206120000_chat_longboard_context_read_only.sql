-- Chat sign-in check: write the chat account only when it is missing.
--
-- public.chat_longboard_request_context answers "who is asking" for every chat request made with
-- a Rob Booker sign-in. Its last definition (20261109100000_members_stripe.sql) ran
--   insert into public.chat_accounts ... on conflict (id) do nothing
-- on every call. When the database is in read-only mode Postgres refuses any INSERT, even one that
-- would change nothing, so every one of these members was locked out of reading the chat.
--
-- What this changes: the insert now runs only when the member has no chat account row yet (a first
-- visit). Every later call only reads, so it keeps working while the database is read-only.
--
-- What stays the same: the answers (every mode and every field), the row made for a new member
-- (id and longboard_user_id both the member's id), and safety when two first visits arrive at once
-- (the insert keeps "on conflict (id) do nothing"). Security definer, the empty search_path, the
-- argument names and the grants are unchanged (create or replace keeps the grants). A member's
-- very first visit still needs a writable database, as before. No data is changed.
-- Independent of the deploy: either order. Safe to run twice.
--
-- Rollback: supabase/rollbacks/20270206120000_chat_longboard_context_read_only.down.sql
begin;
set local lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.chat_longboard_request_context(p_user uuid, p_session uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare profile public.profiles;
begin
 if not exists(select 1 from auth.sessions s join auth.users u on u.id=s.user_id
   where s.id=p_session and s.user_id=p_user and (s.not_after is null or s.not_after>now())
    and u.deleted_at is null and (u.banned_until is null or u.banned_until<=now()))
 then return jsonb_build_object('mode','unauthenticated'); end if;
 -- #330: a bot account only ever works through its API token.
 if exists(select 1 from public.chat_bot_accounts b where b.account_id=p_user) then return jsonb_build_object('mode','unauthenticated'); end if;
 select * into profile from public.profiles where id=p_user;
 if not found then return jsonb_build_object('mode','no_profile'); end if;
 -- Only a first visit writes, so a read-only database still answers for everyone who has a row.
 -- Concurrent first visits are safe; never overwrite an existing link.
 if not exists(select 1 from public.chat_accounts a where a.id=p_user) then
  insert into public.chat_accounts(id,longboard_user_id) values(p_user,p_user) on conflict (id) do nothing;
 end if;
 return jsonb_build_object('mode','ok',
  'user',jsonb_build_object('id',profile.id,'email',profile.email,'role',profile.role),
  'boardroom',exists(select 1 from public.user_tags where user_id=p_user and tag in ('boardroom-cohort-1','boardroom-cohort-2')),
  'shortscout',public.begin_chat_shortscout_renewal(p_user,null),
  'member',to_jsonb(public.member_account_entitlements(p_user)));
end $function$;

commit;
