-- Rollback for 20270207120000_profiles_email_server_only.sql: the guard is again the one from
-- 20270202120000_profiles_email_guard.sql (a member cannot change a profile email, an admin can).
-- The trigger itself is left in place.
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

commit;
