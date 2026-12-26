-- Rollback for 20270202120000_profiles_email_guard.sql: the guard looks at role only again.
-- The trigger itself is left in place, as it was before.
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
  return new;
end;
$$;

commit;
