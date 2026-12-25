-- Rollback for 20270205120000_essays_scheduled_admin_only.sql: the essays read policy as it was
-- (every signed-in session reads every row).
begin;
set local lock_timeout = '5s';

drop policy if exists "authenticated read" on public.essays;
create policy "authenticated read" on public.essays
  for select
  using (auth.role() = 'authenticated');

commit;
