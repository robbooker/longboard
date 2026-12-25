-- Profiles: only the owner can change the owner's own profile row.
--
-- The policy "profiles: admin updates any" lets any admin's session update any profile row, the
-- owner's included, so another admin could make the owner an ordinary member with one direct write.
--
-- Who the owner is: the database already names exactly one owner, the row with role = 'owner' in
-- public.chat_feature_members (one at most, by the index chat_feature_one_owner; server only).
-- That row points at a chat account, and the chat account points at the owner's profile
-- (chat_accounts.longboard_user_id). No new owner marker is added here.
--
-- What this changes: a new function, public.protect_owner_profile(), and its own trigger,
-- profiles_protect_owner, on public.profiles. public.prevent_role_self_escalation() and its
-- trigger are not touched. For the owner's row only:
--  - an update that changes role, email or id is refused when it comes from a signed-in session
--    that is not the owner's ('only the owner can change the owner account');
--  - a delete from a signed-in session that is not the owner's is refused the same way.
-- Everything else passes: the owner's own session, every other member's row, other columns of the
-- owner's row, and the server (service role) or SQL run by hand, which carry no member sign-in
-- (auth.uid() is null), exactly as the existing role guard treats them.
--
-- If there is no owner row, or the owner tables do not exist, nothing is protected and nothing is
-- refused: this trigger can only ever refuse a write to the one owner row.
--
-- No data is changed. Independent of the deploy: either order. Safe to run twice.
--
-- Rollback: supabase/rollbacks/20270204120200_profiles_owner_guard.down.sql
begin;
set local lock_timeout = '5s';

create or replace function public.protect_owner_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_owner uuid;
begin
  -- The server and SQL run by hand carry no member sign-in.
  if v_actor is null then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  if to_regclass('public.chat_feature_members') is not null and to_regclass('public.chat_accounts') is not null then
    execute 'select a.longboard_user_id from public.chat_feature_members m join public.chat_accounts a on a.id = m.account_id where m.role = ''owner'' limit 1'
      into v_owner;
  end if;
  if v_owner is not null and old.id = v_owner and v_actor <> v_owner then
    if tg_op = 'DELETE'
       or new.role is distinct from old.role
       or new.email is distinct from old.email
       or new.id is distinct from old.id
    then
      raise exception 'only the owner can change the owner account';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

revoke all on function public.protect_owner_profile() from public, anon, authenticated;

drop trigger if exists profiles_protect_owner on public.profiles;
create trigger profiles_protect_owner
  before update or delete on public.profiles
  for each row
  execute function public.protect_owner_profile();

commit;
