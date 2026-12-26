-- Profiles: no signed-in session can change the email on a profile row, an admin's included.
--
-- 20270202120000_profiles_email_guard.sql stopped a member changing the email on their own profile
-- and left admins able to change anyone's, their own included. The email on a profile is the
-- identity member access is matched on, so a session that can rewrite one (its own row, or any
-- other row it can then sign in as) can take on access that was given to another person. Some of
-- that access is deliberately not an admin's to take. No screen or route in the app changes a
-- profile's email through anybody's session; the app never needs this.
--
-- What this changes: replaces public.prevent_role_self_escalation(), the function behind the
-- trigger profiles_prevent_role_escalation. The role rule is word for word what it was. The email
-- rule now refuses a change from ANY signed-in session:
--  - a member who is not an admin gets the same refusal as before ('only admins can change email');
--  - an admin now gets 'profile email can only be changed by the server'.
-- "Change" means the stored value differs at all; sending the same email back still passes.
--
-- Who can still do what (nothing else changes):
--  - An admin can still change any member's role from their own session.
--  - Members and admins can still update the other columns the policies let them.
--  - The server (service role), SQL run by hand (the dashboard's SQL editor included) and the
--    function that creates a profile for a new sign-in account carry no member sign-in
--    (auth.uid() is null), so they can still set or correct an email, exactly as before.
--  - public.protect_owner_profile() and its trigger are not touched.
--
-- No data is changed and no table is rewritten. Independent of the deploy: either order.
-- Safe to run twice.
--
-- Rollback: supabase/rollbacks/20270207120000_profiles_email_server_only.down.sql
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
  then
    if not is_admin(auth.uid()) then
      raise exception 'only admins can change email';
    end if;
    raise exception 'profile email can only be changed by the server';
  end if;
  return new;
end;
$$;

commit;
