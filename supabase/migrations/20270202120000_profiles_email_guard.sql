-- Profiles: a member can no longer change the email on their own profile row.
--
-- public.profiles lets a signed-in member update their own row (policy "profiles: user updates
-- own"), and the one guard on that update, the trigger profiles_prevent_role_escalation, looked at
-- role only. The email on a profile is an identity the app trusts. It is set once, from the member's
-- sign-in account, when the profile is created, and no screen lets a member edit it.
--
-- What this changes:
--  1. Replaces public.prevent_role_self_escalation(), the function behind that trigger. The role
--     rule is word for word what it was. One rule is added beside it: a change to email is refused
--     ('only admins can change email') when the caller is a signed-in member who is not an admin.
--     "Change" means the stored value differs at all (letter case and spaces included); an update
--     that sends the same email back is not a change and passes.
--  2. Makes sure the trigger is on the table. It already is wherever the first migration ran, so
--     this step does nothing there; it is only created when it is missing and public.is_admin exists.
--
-- Who can still do what (nothing else changes):
--  - A member can still update the other columns of their own row; the policy and the table grants
--    are untouched.
--  - An admin can still change any member's email or role from their own session.
--  - The server (service role), SQL run by hand, and the function that creates a profile for a new
--    sign-in account carry no member sign-in (auth.uid() is null), so they pass, exactly as they
--    already do for role.
--
-- No data is changed and no table is rewritten. Safe in either order with the deploy: the app never
-- changes a profile's email through a member's own session. Safe to run twice.
--
-- Rollback: supabase/rollbacks/20270202120000_profiles_email_guard.down.sql
begin;
set local lock_timeout = '5s';

create or replace function public.prevent_role_self_escalation()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.role is distinct from old.role
     and auth.uid() is not null
     and not is_admin(auth.uid())
  then
    raise exception 'only admins can change role';
  end if;
  if new.email is distinct from old.email
     and auth.uid() is not null
     and not is_admin(auth.uid())
  then
    raise exception 'only admins can change email';
  end if;
  return new;
end;
$$;

do $$
begin
  if to_regprocedure('public.is_admin(uuid)') is not null
     and not exists (
       select 1 from pg_trigger
        where tgrelid = 'public.profiles'::regclass
          and tgname = 'profiles_prevent_role_escalation'
          and not tgisinternal
     )
  then
    create trigger profiles_prevent_role_escalation
      before update on public.profiles
      for each row
      execute function public.prevent_role_self_escalation();
  end if;
end
$$;

commit;
