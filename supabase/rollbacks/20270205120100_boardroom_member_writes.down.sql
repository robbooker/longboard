-- Rollback for 20270205120100_boardroom_member_writes.sql: the two insert policies as they were,
-- and the task trigger, its function and the cohort helper removed.
begin;
set local lock_timeout = '5s';

drop policy if exists "members insert feature requests for own cohort" on public.boardroom_feature_requests;
create policy "members insert feature requests for own cohort"
  on public.boardroom_feature_requests for insert
  to authenticated
  with check (
    submitted_by = auth.uid()
    and exists (
      select 1 from public.user_tags
      where user_tags.user_id = auth.uid()
        and user_tags.tag = 'boardroom-' || cohort
    )
  );

drop policy if exists "users insert own votes" on public.boardroom_feature_request_votes;
create policy "users insert own votes"
  on public.boardroom_feature_request_votes for insert
  to authenticated
  with check (user_id = auth.uid());

drop function if exists public.boardroom_request_in_my_cohort(uuid);

drop trigger if exists boardroom_tasks_pin_fields on public.boardroom_tasks;
drop function if exists public.boardroom_tasks_pin_fields();

commit;
